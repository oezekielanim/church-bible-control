'use strict';
/**
 * SQLite access built on Node's built-in `node:sqlite` module.
 *
 * Choosing the built-in over better-sqlite3 is deliberate: a church media PC
 * should not need a C++ toolchain, and the OBS plugin installer should not ship
 * prebuilt native binaries per Node ABI. Requires Node >= 22.5.
 *
 * Two kinds of database exist:
 *   control.db    one per installation - settings, history, favourites,
 *                 playlists, templates, and the translation library index.
 *   <version>.db  one per installed translation - books + verses + FTS index.
 *                 Self-contained so a translation can be copied between
 *                 machines, or deleted, as a single file.
 */

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { logger } = require('../core/logger');
const { Errors } = require('../core/errors');

const log = logger('db');

/** Pragmas applied to every connection. */
function tune(db, { readonly = false } = {}) {
  // WAL lets the display/remote read while the dock writes history.
  if (!readonly) db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 4000');
  // 8 MiB page cache: a whole Bible's hot chapters stay resident, which is what
  // makes repeat lookups feel instant without a warm-up pass.
  db.exec('PRAGMA cache_size = -8000');
  db.exec('PRAGMA temp_store = MEMORY');
}

function open(file, { readonly = false, create = true } = {}) {
  if (!create && !fs.existsSync(file)) throw Errors.notFound(path.basename(file));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: readonly });
    tune(db, { readonly });
  } catch (err) {
    log.error('failed to open', file, err);
    throw Errors.databaseCorrupt(path.basename(file), err.message);
  }
  return db;
}

/**
 * Integrity gate for a translation database before it joins the library.
 * Cheap enough (`quick_check`) to run on every install without stalling.
 */
function verify(db, label) {
  try {
    const row = db.prepare('PRAGMA quick_check').get();
    const result = row && (row.quick_check || Object.values(row)[0]);
    if (result !== 'ok') throw new Error(`quick_check: ${result}`);
  } catch (err) {
    throw Errors.databaseCorrupt(label, err.message);
  }
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------

/**
 * Forward-only migrations keyed on `PRAGMA user_version`. Each entry is applied
 * inside a transaction; a failure leaves the database at the previous version
 * rather than half-migrated.
 */
function migrate(db, migrations, label) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = current; v < migrations.length; v++) {
    const step = migrations[v];
    log.info(`migrating ${label} ${v} -> ${v + 1}`);
    db.exec('BEGIN');
    try {
      step(db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      log.error(`migration ${v} -> ${v + 1} failed for ${label}`, err);
      throw Errors.databaseCorrupt(label, `migration ${v + 1}: ${err.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// control.db schema
// ---------------------------------------------------------------------------

const CONTROL_MIGRATIONS = [
  // v1 - initial
  (db) => {
    db.exec(`
      CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,          -- JSON-encoded
        updated_at INTEGER NOT NULL
      );

      -- Installed translations. One row per version; the text itself lives in
      -- its own file (local) or behind an API (remote).
      CREATE TABLE library (
        id           TEXT PRIMARY KEY,     -- e.g. 'kjv', 'twi-akuapem'
        name         TEXT NOT NULL,        -- 'King James Version'
        abbrev       TEXT NOT NULL,        -- 'KJV'
        language     TEXT NOT NULL DEFAULT 'en',
        language_name TEXT,                -- 'Akuapem Twi'
        provider     TEXT NOT NULL,        -- 'local' | 'api'
        source_path  TEXT,                 -- local: file under data/bibles
        api_provider TEXT,                 -- api: 'api.bible' | 'esv' | 'custom'
        api_version_id TEXT,               -- remote identifier for this version
        enabled      INTEGER NOT NULL DEFAULT 1,
        licence      TEXT,                 -- 'public-domain' | 'licensed' | 'unknown'
        copyright    TEXT,
        attribution  TEXT,
        verse_count  INTEGER DEFAULT 0,
        book_count   INTEGER DEFAULT 0,
        direction    TEXT NOT NULL DEFAULT 'ltr',
        sort_order   INTEGER NOT NULL DEFAULT 100,
        installed_at INTEGER NOT NULL,
        meta_json    TEXT                  -- importer notes, local book names
      );

      -- Recently displayed scripture (spec section 10).
      CREATE TABLE history (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        ref_key      TEXT NOT NULL,        -- reference.key(passage)
        reference    TEXT NOT NULL,        -- 'John 3:16' as displayed
        version_id   TEXT NOT NULL,
        passage_json TEXT NOT NULL,
        preview      TEXT,                 -- first ~120 chars, for the list
        shown_at     INTEGER NOT NULL,
        origin       TEXT NOT NULL DEFAULT 'dock'  -- dock | remote | playlist | hotkey
      );
      CREATE INDEX history_shown_at ON history(shown_at DESC);
      CREATE INDEX history_ref ON history(ref_key, version_id);

      CREATE TABLE favorites (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        ref_key      TEXT NOT NULL,
        reference    TEXT NOT NULL,
        version_id   TEXT NOT NULL,
        passage_json TEXT NOT NULL,
        label        TEXT,
        position     INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        UNIQUE(ref_key, version_id)
      );

      -- Presentation Mode sermon lists (spec section 11).
      CREATE TABLE playlists (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        notes      TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE playlist_items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_id  INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        position     INTEGER NOT NULL,
        ref_key      TEXT NOT NULL,
        reference    TEXT NOT NULL,
        version_id   TEXT,                 -- NULL = use the operator's current version
        passage_json TEXT NOT NULL,
        note         TEXT,
        done         INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX playlist_items_order ON playlist_items(playlist_id, position);

      -- Display templates (spec section 7).
      CREATE TABLE templates (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        builtin     INTEGER NOT NULL DEFAULT 0,
        config_json TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );

      -- Encrypted API credentials (spec section 23). Ciphertext only; the key
      -- lives in a separate file with restrictive permissions.
      CREATE TABLE api_credentials (
        provider   TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        iv         TEXT NOT NULL,
        tag        TEXT NOT NULL,
        hint       TEXT,                   -- last 4 chars, for the settings UI
        created_at INTEGER NOT NULL
      );

      -- Named output routes (spec section 17: stream / projector / confidence).
      CREATE TABLE outputs (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        template_id TEXT,
        enabled     INTEGER NOT NULL DEFAULT 1,
        obs_scene   TEXT,
        obs_source  TEXT,
        mode        TEXT NOT NULL DEFAULT 'live',  -- live | confidence
        config_json TEXT,
        sort_order  INTEGER NOT NULL DEFAULT 100
      );
    `);
  },
];

// ---------------------------------------------------------------------------
// Translation database schema
// ---------------------------------------------------------------------------

const BIBLE_SCHEMA_VERSION = 1;

/**
 * Create the schema for a translation database.
 *
 * `verses.folded` exists so Twi (and any other non-ASCII orthography) is
 * searchable from an ASCII keyboard - see bible/text.js. The FTS table uses
 * external content so we never store the text a third time.
 */
function createBibleSchema(db) {
  db.exec(`
    CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE books (
      id        TEXT PRIMARY KEY,      -- canonical id, e.g. 'JHN'
      ord       INTEGER NOT NULL,      -- canonical order 1..66
      name      TEXT NOT NULL,         -- name as printed in THIS translation
      abbrev    TEXT,
      chapters  INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX books_ord ON books(ord);

    CREATE TABLE verses (
      id       INTEGER PRIMARY KEY,
      book_id  TEXT NOT NULL REFERENCES books(id),
      chapter  INTEGER NOT NULL,
      verse    INTEGER NOT NULL,
      text     TEXT NOT NULL,          -- display text, NFC normalised
      folded   TEXT NOT NULL           -- search form, see bible/text.js fold()
    );
    CREATE UNIQUE INDEX verses_ref ON verses(book_id, chapter, verse);

    -- Chapter/verse bounds, so navigation never guesses. Populated on import,
    -- which means a translation with non-KJV versification still works.
    CREATE TABLE chapter_bounds (
      book_id     TEXT NOT NULL REFERENCES books(id),
      chapter     INTEGER NOT NULL,
      first_verse INTEGER NOT NULL,
      last_verse  INTEGER NOT NULL,
      PRIMARY KEY (book_id, chapter)
    );

    CREATE VIRTUAL TABLE verses_fts USING fts5(
      text,
      folded,
      content='verses',
      content_rowid='id',
      tokenize="unicode61 remove_diacritics 2"
    );
  `);
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('schema_version', String(BIBLE_SCHEMA_VERSION));
}

/** Rebuild derived tables after a bulk import. */
function finalizeBibleDb(db) {
  db.exec(`
    INSERT INTO verses_fts(verses_fts) VALUES('rebuild');

    DELETE FROM chapter_bounds;
    INSERT INTO chapter_bounds(book_id, chapter, first_verse, last_verse)
      SELECT book_id, chapter, MIN(verse), MAX(verse) FROM verses GROUP BY book_id, chapter;

    UPDATE books SET chapters = COALESCE(
      (SELECT MAX(chapter) FROM verses WHERE verses.book_id = books.id), 0);

    -- Drop books that ended up with no verses (partial imports).
    DELETE FROM books WHERE chapters = 0;
  `);
  db.exec('ANALYZE');
}

function openControlDb(file) {
  const db = open(file);
  verify(db, 'control.db');
  migrate(db, CONTROL_MIGRATIONS, 'control.db');
  return db;
}

module.exports = {
  open,
  verify,
  migrate,
  openControlDb,
  createBibleSchema,
  finalizeBibleDb,
  BIBLE_SCHEMA_VERSION,
};
