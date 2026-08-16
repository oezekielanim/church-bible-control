'use strict';
/**
 * Reader for third-party SQLite Bible modules.
 *
 * This is the most important importer for Ghanaian translations: Akuapem Twi,
 * Asante Twi, Ga, Ewe and Fante Bibles are widely distributed as MySword
 * (.bbl.mybible) or MyBible.zone (.SQLite3) modules, and a church that legally
 * owns one can point Bible Control straight at the file (spec sections 2, 13).
 *
 * Layouts handled:
 *   MySword / e-Sword   Bible(Book, Chapter, Verse, Scripture)
 *                       Details(Title, Abbreviation, Description, Language, ...)
 *   MyBible.zone        verses(book_number, chapter, verse, text)
 *                       books(book_number, short_name, long_name)
 *                       info(name, value)
 *   Bible Control's own verses(book_id, chapter, verse, text) + books + meta
 */

const dbLib = require('../../storage/db');
const { resolveBook, detectNumbering } = require('../bookMap');
const { Errors } = require('../../core/errors');

/** Case-insensitive table lookup - module authors are inconsistent. */
function tableIndex(db) {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all();
  const map = new Map();
  for (const r of rows) map.set(r.name.toLowerCase(), r.name);
  return map;
}

function columnsOf(db, table) {
  const cols = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all();
  const map = new Map();
  for (const c of cols) map.set(c.name.toLowerCase(), c.name);
  return map;
}

function read(file) {
  const db = dbLib.open(file, { readonly: true, create: false });
  try {
    dbLib.verify(db, file);
    const tables = tableIndex(db);

    if (tables.has('verses')) return readVersesTable(db, tables);
    if (tables.has('bible')) return readBibleTable(db, tables);

    throw Errors.unsupportedFile(file, 'no "verses" or "Bible" table found');
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/** MyBible.zone, and Bible Control's own export format. */
function readVersesTable(db, tables) {
  const table = tables.get('verses');
  const cols = columnsOf(db, table);

  const bookCol = cols.get('book_number') || cols.get('book_id') || cols.get('book');
  const chapterCol = cols.get('chapter');
  const verseCol = cols.get('verse');
  const textCol = cols.get('text') || cols.get('scripture');

  if (!bookCol || !chapterCol || !verseCol || !textCol) {
    throw Errors.unsupportedFile(table, `verses table is missing required columns (found: ${[...cols.keys()].join(', ')})`);
  }

  const raw = db
    .prepare(`SELECT "${bookCol}" AS b, "${chapterCol}" AS c, "${verseCol}" AS v, "${textCol}" AS t FROM "${table}"`)
    .all();

  const numeric = raw.map((r) => (typeof r.b === 'number' ? r.b : null)).filter((n) => n !== null);
  const scheme = detectNumbering(numeric);

  const rows = [];
  const cache = new Map();
  for (const r of raw) {
    const key = String(r.b);
    if (!cache.has(key)) cache.set(key, resolveBook(r.b, scheme));
    const bookId = cache.get(key);
    if (!bookId || typeof r.t !== 'string') continue;
    rows.push({ bookId, chapter: Number(r.c), verse: Number(r.v), text: r.t });
  }

  // Local book names - the whole reason a Twi module is worth importing.
  const bookNames = {};
  if (tables.has('books')) {
    const bt = tables.get('books');
    const bc = columnsOf(db, bt);
    const idCol = bc.get('book_number') || bc.get('book_id') || bc.get('id');
    const nameCol = bc.get('long_name') || bc.get('name') || bc.get('book_name');
    const abbrCol = bc.get('short_name') || bc.get('abbrev') || bc.get('abbreviation');
    if (idCol && (nameCol || abbrCol)) {
      for (const b of db.prepare(`SELECT * FROM "${bt}"`).all()) {
        const id = resolveBook(b[idCol], scheme);
        if (!id) continue;
        const label = (nameCol && b[nameCol]) || (abbrCol && b[abbrCol]);
        if (label) bookNames[id] = String(label).trim();
      }
    }
  }

  const meta = {};
  if (tables.has('info')) {
    for (const r of db.prepare(`SELECT name, value FROM "${tables.get('info')}"`).all()) {
      if (r && r.name) meta[String(r.name).toLowerCase()] = r.value;
    }
  }
  if (tables.has('meta')) {
    for (const r of db.prepare(`SELECT key, value FROM "${tables.get('meta')}"`).all()) {
      if (r && r.key) meta[String(r.key).toLowerCase()] = r.value;
    }
  }

  return { rows, bookNames, meta: normalizeMeta(meta) };
}

/** MySword / e-Sword: a single `Bible` table with 1-66 book numbers. */
function readBibleTable(db, tables) {
  const table = tables.get('bible');
  const cols = columnsOf(db, table);

  const bookCol = cols.get('book');
  const chapterCol = cols.get('chapter');
  const verseCol = cols.get('verse');
  const textCol = cols.get('scripture') || cols.get('text');

  if (!bookCol || !chapterCol || !verseCol || !textCol) {
    throw Errors.unsupportedFile(table, `Bible table is missing required columns (found: ${[...cols.keys()].join(', ')})`);
  }

  const raw = db
    .prepare(`SELECT "${bookCol}" AS b, "${chapterCol}" AS c, "${verseCol}" AS v, "${textCol}" AS t FROM "${table}"`)
    .all();

  const scheme = detectNumbering(raw.map((r) => (typeof r.b === 'number' ? r.b : null)).filter((n) => n !== null));

  const rows = [];
  const cache = new Map();
  for (const r of raw) {
    const key = String(r.b);
    if (!cache.has(key)) cache.set(key, resolveBook(r.b, scheme));
    const bookId = cache.get(key);
    if (!bookId || typeof r.t !== 'string') continue;
    rows.push({ bookId, chapter: Number(r.c), verse: Number(r.v), text: r.t });
  }

  const meta = {};
  if (tables.has('details')) {
    const d = db.prepare(`SELECT * FROM "${tables.get('details')}" LIMIT 1`).get() || {};
    for (const [k, v] of Object.entries(d)) meta[k.toLowerCase()] = v;
  }

  return { rows, bookNames: {}, meta: normalizeMeta(meta) };
}

/** Map the many metadata spellings onto our own field names. */
function normalizeMeta(meta) {
  const get = (...keys) => {
    for (const k of keys) {
      const v = meta[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return undefined;
  };
  return {
    name: get('title', 'description', 'name', 'long_name'),
    abbrev: get('abbreviation', 'abbrev', 'short_name'),
    language: get('language', 'lang', 'iso_language'),
    copyright: get('copyright', 'rights', 'publisher'),
    description: get('detailed_info', 'comments', 'about'),
    direction: get('right_to_left') === 'true' ? 'rtl' : undefined,
    raw: meta,
  };
}

module.exports = { read };
