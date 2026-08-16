'use strict';
/**
 * Operator and administrator settings.
 *
 * Stored as JSON values in a key/value table and cached in memory - settings
 * are read on every display update, so they must never hit disk on the hot path.
 */

const { logger } = require('../core/logger');

const log = logger('settings');

/**
 * Defaults. Anything the operator can change lives here so a fresh install is
 * immediately usable and a reset is one delete away.
 */
const DEFAULTS = {
  /** Currently selected translation. */
  defaultVersion: 'kjv',
  /** Template applied to the main stream output. */
  activeTemplate: 'lower-third',

  /** Show the reference/translation labels on the display. */
  showReference: true,
  showTranslation: true,
  showVerseNumbers: true,

  /**
   * Live text-size multiplier applied on top of whatever the active template
   * specifies. 1 = the template's own size.
   *
   * Deliberately separate from the template: an operator who needs bigger text
   * mid-service should not have to duplicate a built-in template to get it, and
   * the adjustment should survive switching templates.
   */
  fontScale: 1,

  /** Fade timings, milliseconds. 0 disables animation entirely. */
  transitionMs: 320,

  /**
   * Auto-hide after N seconds. 0 = stay until the operator hides it, which is
   * the safe default for a live service.
   */
  autoHideSeconds: 0,

  /** Blank the display when OBS switches away from the configured scene. */
  followSceneChanges: false,

  /** Presentation Mode: advance the playlist automatically on SHOW. */
  advancePlaylistOnShow: true,

  /** History retention. */
  historyLimit: 200,

  /** Keyboard shortcuts (spec section 9). Customisable. */
  shortcuts: {
    show: 'Ctrl+Enter',
    hide: 'Escape',
    nextVerse: 'Alt+ArrowRight',
    prevVerse: 'Alt+ArrowLeft',
    nextChapter: 'Alt+Shift+ArrowRight',
    prevChapter: 'Alt+Shift+ArrowLeft',
    clear: 'Ctrl+Shift+Backspace',
    focusSearch: 'Ctrl+L',
    toggleBlank: 'Ctrl+B',
    playlistNext: 'Ctrl+ArrowDown',
    playlistPrev: 'Ctrl+ArrowUp',
    fontLarger: 'Ctrl+=',
    fontSmaller: 'Ctrl+-',
    fontReset: 'Ctrl+0',
  },

  /** OBS binding (spec section 16). */
  obs: {
    scene: null,
    source: 'Church Bible Display',
    autoToggleSourceVisibility: false,
  },

  /** Remote controller (spec section 25). */
  remote: {
    enabled: false,
    requireToken: true,
  },

  /** UI preferences for the dock. */
  ui: {
    compact: false,
    previewScale: 1,
    confirmClear: false,
    fontScale: 1,
  },
};

class Settings {
  constructor(db) {
    this.db = db;
    this.cache = new Map();
    this.listeners = new Set();
    this._load();
  }

  _load() {
    this.cache.clear();
    for (const row of this.db.prepare('SELECT key, value FROM settings').all()) {
      try {
        this.cache.set(row.key, JSON.parse(row.value));
      } catch {
        log.warn(`ignoring unreadable setting "${row.key}"`);
      }
    }
  }

  /** Full settings object: defaults deep-merged with stored overrides. */
  all() {
    const out = structuredClone(DEFAULTS);
    for (const [key, value] of this.cache) {
      assignPath(out, key, value);
    }
    return out;
  }

  /**
   * Read one setting. Dotted paths are supported ("obs.source").
   */
  get(key, fallback = undefined) {
    if (this.cache.has(key)) return this.cache.get(key);
    const fromDefaults = readPath(DEFAULTS, key);
    if (fromDefaults !== undefined) return structuredClone(fromDefaults);
    return fallback;
  }

  /** Write one setting and notify listeners. */
  set(key, value) {
    const stmt = this.db.prepare(
      `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(key, JSON.stringify(value ?? null), Date.now());
    this.cache.set(key, value);
    this._emit({ [key]: value });
    return value;
  }

  /** Write several settings atomically. */
  update(patch) {
    const flat = flatten(patch);
    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      );
      const now = Date.now();
      for (const [key, value] of Object.entries(flat)) {
        stmt.run(key, JSON.stringify(value ?? null), now);
        this.cache.set(key, value);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this._emit(flat);
    return this.all();
  }

  reset(key) {
    if (key) {
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
      this.cache.delete(key);
    } else {
      this.db.exec('DELETE FROM settings');
      this.cache.clear();
    }
    this._emit(null);
    return this.all();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(changed) {
    for (const fn of this.listeners) {
      try {
        fn(changed, this.all());
      } catch (err) {
        log.error('settings listener threw', err);
      }
    }
  }
}

/**
 * Flatten a nested patch into dotted keys, but keep leaf objects that are
 * intentionally opaque (shortcuts is a map the UI replaces wholesale).
 */
const OPAQUE = new Set(['shortcuts']);

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !OPAQUE.has(k)) {
      flatten(v, key, out);
    } else {
      out[key] = v;
    }
  }
  return out;
}

function readPath(obj, dotted) {
  return String(dotted)
    .split('.')
    .reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), obj);
}

function assignPath(obj, dotted, value) {
  const parts = String(dotted).split('.');
  let node = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!node[parts[i]] || typeof node[parts[i]] !== 'object') node[parts[i]] = {};
    node = node[parts[i]];
  }
  node[parts[parts.length - 1]] = value;
}

module.exports = { Settings, DEFAULTS };
