'use strict';
/**
 * Translation registry - the modular seam that lets a church add Bible versions
 * without touching plugin code (spec section 2).
 *
 * A "version" is a row in control.db `library` plus a provider instance that
 * knows how to fetch its text. Adding a new kind of source means writing one
 * provider class and registering it here; nothing else in the system changes.
 */

const path = require('node:path');
const fs = require('node:fs');
const { LocalSqliteProvider } = require('./providers/localSqlite');
const { ApiProvider } = require('./providers/apiProvider');
const bookTable = require('./books');
const { Errors } = require('../core/errors');
const { logger } = require('../core/logger');
const { safeJoin } = require('../core/paths');

const log = logger('registry');

class TranslationRegistry {
  constructor({ db, secrets, biblesDir }) {
    this.db = db;
    this.secrets = secrets;
    this.biblesDir = biblesDir;
    this.providers = new Map(); // id -> provider instance
  }

  // -- library rows -------------------------------------------------------

  _rows({ includeDisabled = false } = {}) {
    const sql = includeDisabled
      ? 'SELECT * FROM library ORDER BY sort_order, name'
      : 'SELECT * FROM library WHERE enabled = 1 ORDER BY sort_order, name';
    return this.db.prepare(sql).all().map(hydrate);
  }

  row(id) {
    const r = this.db.prepare('SELECT * FROM library WHERE id = ?').get(id);
    return r ? hydrate(r) : null;
  }

  /** Public listing for the version dropdown and the Bible Library screen. */
  list({ includeDisabled = false } = {}) {
    return this._rows({ includeDisabled }).map((r) => ({
      id: r.id,
      name: r.name,
      abbrev: r.abbrev,
      language: r.language,
      languageName: r.language_name,
      provider: r.provider,
      apiProvider: r.api_provider,
      enabled: Boolean(r.enabled),
      licence: r.licence,
      copyright: r.copyright,
      attribution: r.attribution,
      verseCount: r.verse_count,
      bookCount: r.book_count,
      direction: r.direction,
      offlineCapable: r.provider === 'local',
      /** An API version with no key configured cannot be used yet. */
      needsApiKey: r.provider === 'api' && !this.secrets.has(r.api_provider || 'api.bible'),
      installedAt: r.installed_at,
    }));
  }

  /**
   * Resolve a provider, opening it lazily. Throws VERSION_UNAVAILABLE rather
   * than returning null so every caller reports the same operator-facing error.
   */
  provider(id) {
    if (!id) throw Errors.versionUnavailable('(none)');
    if (this.providers.has(id)) return this.providers.get(id);

    const record = this.row(id);
    if (!record) throw Errors.versionUnavailable(id);
    if (!record.enabled) throw Errors.versionUnavailable(id);

    let instance;
    if (record.provider === 'local') {
      const file = this.resolveFile(record);
      if (!fs.existsSync(file)) {
        log.error(`library row "${id}" points at a missing file: ${file}`);
        throw Errors.versionUnavailable(id);
      }
      instance = new LocalSqliteProvider(record, file);
    } else if (record.provider === 'api') {
      const apiProvider = record.api_provider || 'api.bible';
      instance = new ApiProvider(record, { getApiKey: () => this.secrets.get(apiProvider) });
    } else {
      throw Errors.versionUnavailable(id);
    }

    this.providers.set(id, instance);
    return instance;
  }

  /** Absolute path of a local translation file, kept inside the bibles dir. */
  resolveFile(record) {
    const name = record.source_path || `${record.id}.db`;
    return path.isAbsolute(name) ? name : safeJoin(this.biblesDir, name);
  }

  /** True when the version can serve text right now (used for the UI badge). */
  isUsable(id) {
    try {
      const record = this.row(id);
      if (!record || !record.enabled) return false;
      if (record.provider === 'local') return fs.existsSync(this.resolveFile(record));
      return this.secrets.has(record.api_provider || 'api.bible');
    } catch {
      return false;
    }
  }

  // -- mutations ----------------------------------------------------------

  /** Insert or replace a library row. Called by the importer and by settings. */
  upsert(record) {
    const now = Date.now();
    const r = {
      language: 'en',
      provider: 'local',
      enabled: 1,
      licence: 'unknown',
      direction: 'ltr',
      sort_order: 100,
      verse_count: 0,
      book_count: 0,
      ...record,
    };

    this.db
      .prepare(
        `INSERT INTO library (
           id, name, abbrev, language, language_name, provider, source_path,
           api_provider, api_version_id, enabled, licence, copyright, attribution,
           verse_count, book_count, direction, sort_order, installed_at, meta_json
         ) VALUES (
           @id, @name, @abbrev, @language, @language_name, @provider, @source_path,
           @api_provider, @api_version_id, @enabled, @licence, @copyright, @attribution,
           @verse_count, @book_count, @direction, @sort_order, @installed_at, @meta_json
         )
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, abbrev = excluded.abbrev,
           language = excluded.language, language_name = excluded.language_name,
           provider = excluded.provider, source_path = excluded.source_path,
           api_provider = excluded.api_provider, api_version_id = excluded.api_version_id,
           licence = excluded.licence, copyright = excluded.copyright,
           attribution = excluded.attribution, verse_count = excluded.verse_count,
           book_count = excluded.book_count, direction = excluded.direction,
           meta_json = excluded.meta_json`,
      )
      .run({
        id: r.id,
        name: r.name,
        abbrev: r.abbrev,
        language: r.language,
        language_name: r.language_name ?? null,
        provider: r.provider,
        source_path: r.source_path ?? null,
        api_provider: r.api_provider ?? null,
        api_version_id: r.api_version_id ?? null,
        enabled: r.enabled ? 1 : 0,
        licence: r.licence,
        copyright: r.copyright ?? null,
        attribution: r.attribution ?? null,
        verse_count: r.verse_count,
        book_count: r.book_count,
        direction: r.direction,
        sort_order: r.sort_order,
        installed_at: r.installed_at ?? now,
        meta_json: r.meta ? JSON.stringify(r.meta) : (r.meta_json ?? null),
      });

    this.evict(r.id);
    return this.row(r.id);
  }

  setEnabled(id, enabled) {
    const record = this.row(id);
    if (!record) throw Errors.versionUnavailable(id);
    this.db.prepare('UPDATE library SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
    this.evict(id);
    return this.row(id);
  }

  /** Remove a translation, and its database file when it is a local install. */
  remove(id, { deleteFile = true } = {}) {
    const record = this.row(id);
    if (!record) throw Errors.versionUnavailable(id);

    this.evict(id);

    if (deleteFile && record.provider === 'local' && record.source_path) {
      try {
        const file = this.resolveFile(record);
        // Only delete files we installed into our own bibles directory.
        if (file.startsWith(path.resolve(this.biblesDir))) {
          fs.rmSync(file, { force: true });
          for (const suffix of ['-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
        }
      } catch (err) {
        log.warn(`could not delete the database file for ${id}:`, err.message);
      }
    }

    this.db.prepare('DELETE FROM library WHERE id = ?').run(id);
    bookTable.setLocalNames(id, null);
    log.info(`removed translation ${id}`);
    return { removed: id };
  }

  /** Drop the cached provider so the next access re-opens from disk. */
  evict(id) {
    const p = this.providers.get(id);
    if (p) {
      p.close();
      this.providers.delete(id);
    }
  }

  closeAll() {
    for (const p of this.providers.values()) p.close();
    this.providers.clear();
  }

  /**
   * Which other versions have this same passage available? Drives the quick
   * translation switcher (spec section 12).
   */
  alternatives(excludeId) {
    return this.list().filter((v) => v.id !== excludeId && !v.needsApiKey);
  }
}

function hydrate(row) {
  const out = { ...row };
  if (row.meta_json) {
    try {
      out.meta = JSON.parse(row.meta_json);
    } catch {
      out.meta = {};
    }
  } else {
    out.meta = {};
  }
  return out;
}

module.exports = { TranslationRegistry };
