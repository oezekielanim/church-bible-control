'use strict';
/**
 * Encrypted storage for Bible API credentials (spec section 23).
 *
 * Threat model, stated plainly: this protects against a key being read out of a
 * plaintext config file that gets copied to a USB stick, emailed to a
 * volunteer, or committed to a repo. It does NOT protect against an attacker
 * who already has code execution as the operator's user account - the key file
 * sits next to the database because the service must start unattended when OBS
 * launches, with nobody there to type a passphrase.
 *
 * AES-256-GCM, one random key per installation, 0600 on POSIX and
 * owner-only ACL inherited from %APPDATA% on Windows.
 *
 * Keys are decrypted on demand and handed only to the API provider inside this
 * process. They are never written to a log, never sent over the WebSocket, and
 * never reach the dock or the Browser Source - the UI only ever sees a
 * four-character hint.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const { logger } = require('../core/logger');

const log = logger('secrets');

const ALGO = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;

class SecretStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db - control.db
   * @param {string} keyFile - path to the installation key
   */
  constructor(db, keyFile) {
    this.db = db;
    this.keyFile = keyFile;
    this._key = null;
    this._cache = new Map(); // provider -> plaintext, avoids re-decrypting per request
  }

  _loadKey() {
    if (this._key) return this._key;
    try {
      if (fs.existsSync(this.keyFile)) {
        const raw = fs.readFileSync(this.keyFile);
        const key = Buffer.from(raw.toString('utf8').trim(), 'base64');
        if (key.length === KEY_BYTES) {
          this._key = key;
          return key;
        }
        log.warn('installation key file was malformed; generating a new one (stored API keys must be re-entered)');
      }
    } catch (err) {
      log.warn('could not read the installation key file:', err.message);
    }

    const key = crypto.randomBytes(KEY_BYTES);
    fs.writeFileSync(this.keyFile, key.toString('base64'), { mode: 0o600 });
    try {
      fs.chmodSync(this.keyFile, 0o600); // no-op on Windows, meaningful elsewhere
    } catch {
      /* ignore */
    }
    this._key = key;
    return key;
  }

  /** Store (or replace) a provider credential. */
  set(provider, plaintext) {
    if (!provider) throw new Error('provider is required');
    const value = String(plaintext ?? '').trim();
    if (!value) {
      this.remove(provider);
      return null;
    }

    const key = this._loadKey();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGO, key, iv);
    const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    this.db
      .prepare(
        `INSERT INTO api_credentials(provider, ciphertext, iv, tag, hint, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           tag = excluded.tag,
           hint = excluded.hint,
           created_at = excluded.created_at`,
      )
      .run(
        provider,
        ct.toString('base64'),
        iv.toString('base64'),
        tag.toString('base64'),
        value.slice(-4),
        Date.now(),
      );

    this._cache.set(provider, value);
    log.info(`stored credential for ${provider} (••••${value.slice(-4)})`);
    return { provider, hint: value.slice(-4) };
  }

  /** @returns {string|null} the plaintext credential, or null if unset. */
  get(provider) {
    if (this._cache.has(provider)) return this._cache.get(provider);

    const row = this.db.prepare('SELECT ciphertext, iv, tag FROM api_credentials WHERE provider = ?').get(provider);
    if (!row) return null;

    try {
      const key = this._loadKey();
      const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(row.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
      const pt = Buffer.concat([
        decipher.update(Buffer.from(row.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      this._cache.set(provider, pt);
      return pt;
    } catch (err) {
      // Wrong key (restored database without its key file) or tampering.
      log.error(`could not decrypt the ${provider} credential:`, err.message);
      return null;
    }
  }

  remove(provider) {
    this.db.prepare('DELETE FROM api_credentials WHERE provider = ?').run(provider);
    this._cache.delete(provider);
  }

  /** Safe listing for the settings UI - hints only, never plaintext. */
  list() {
    return this.db
      .prepare('SELECT provider, hint, created_at FROM api_credentials ORDER BY provider')
      .all()
      .map((r) => ({ provider: r.provider, hint: r.hint, createdAt: r.created_at, configured: true }));
  }

  has(provider) {
    return Boolean(this.db.prepare('SELECT 1 FROM api_credentials WHERE provider = ?').get(provider));
  }
}

module.exports = { SecretStore };
