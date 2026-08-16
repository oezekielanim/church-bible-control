'use strict';
/**
 * Bible import pipeline (spec section 15).
 *
 *   detect format -> read to canonical rows -> validate -> write a translation
 *   database -> register it in the library
 *
 * Writing always goes to a temporary file that is renamed into place only after
 * a successful build, so a failed or interrupted import can never leave a
 * half-written translation that breaks a Sunday service.
 */

const fs = require('node:fs');
const path = require('node:path');
const dbLib = require('../storage/db');
const bookTable = require('../bible/books');
const textLib = require('../bible/text');
const { validate } = require('./validate');
const jsonFormat = require('./formats/json');
const sqliteFormat = require('./formats/sqliteFile');
const xmlFormat = require('./formats/xml');
const { Errors } = require('../core/errors');
const { logger } = require('../core/logger');
const { safeJoin } = require('../core/paths');

const log = logger('import');

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'utf8');

/**
 * Identify a file by content, falling back to its extension. Content wins
 * because Bible modules are routinely renamed (.bbl.mybible is a SQLite file,
 * .bblx is a SQLite file, .json.txt happens).
 */
function detectFormat(file) {
  const ext = path.extname(file).toLowerCase();

  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(file, 'r');
    head = Buffer.alloc(4096);
    const read = fs.readSync(fd, head, 0, 4096, 0);
    head = head.subarray(0, read);
    fs.closeSync(fd);
  } catch (err) {
    throw Errors.unsupportedFile(path.basename(file), err.message);
  }

  if (head.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) return 'sqlite';

  const asText = head.toString('utf8').replace(/^﻿/, '').trimStart();
  if (asText.startsWith('{') || asText.startsWith('[')) return 'json';
  if (asText.startsWith('<')) {
    const kind = xmlFormat.detect(asText);
    if (kind) return kind;
    return 'xml';
  }

  // Extension as a last resort.
  if (['.json'].includes(ext)) return 'json';
  if (['.db', '.sqlite', '.sqlite3', '.bbl', '.mybible', '.bblx'].includes(ext)) return 'sqlite';
  if (['.xml', '.osis', '.usx', '.zefania'].includes(ext)) return 'xml';

  throw Errors.unsupportedFile(path.basename(file), `unrecognised content (extension "${ext}")`);
}

/** Read any supported file into `{rows, bookNames, meta}`. */
function readFile(file) {
  const format = detectFormat(file);
  const base = path.basename(file);
  log.info(`reading ${base} as ${format}`);

  try {
    switch (format) {
      case 'sqlite':
        return { format, ...sqliteFormat.read(file) };
      case 'json': {
        const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
        let data;
        try {
          data = JSON.parse(raw);
        } catch (err) {
          throw Errors.unsupportedFile(base, `invalid JSON: ${err.message}`);
        }
        return { format, ...jsonFormat.read(data) };
      }
      default: {
        const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
        return { format, ...xmlFormat.read(raw, { filename: base }) };
      }
    }
  } catch (err) {
    if (err.code && err.status) throw err; // already an AppError
    throw Errors.unsupportedFile(base, err.message);
  }
}

/**
 * A USX release is a directory of one file per book. Merge them.
 */
function readDirectory(dir) {
  const entries = fs
    .readdirSync(dir)
    .filter((n) => /\.(usx|xml|json)$/i.test(n))
    .sort();
  if (!entries.length) throw Errors.unsupportedFile(path.basename(dir), 'the folder contains no .usx, .xml or .json files');

  const rows = [];
  const bookNames = {};
  let meta = {};
  let format = null;

  for (const name of entries) {
    try {
      const part = readFile(path.join(dir, name));
      format = format || part.format;
      rows.push(...part.rows);
      Object.assign(bookNames, part.bookNames);
      meta = { ...part.meta, ...meta };
    } catch (err) {
      log.warn(`skipping ${name}: ${err.message}`);
    }
  }
  return { format: format || 'usx', rows, bookNames, meta };
}

/**
 * Inspect a file without installing it. Powers the import preview so the
 * administrator sees the verse count, detected language and any warnings
 * before committing.
 */
function inspect(source) {
  const stat = fs.statSync(source);
  const read = stat.isDirectory() ? readDirectory(source) : readFile(source);
  const report = validate(read.rows, { bookNames: read.bookNames, filename: path.basename(source) });

  return {
    format: read.format,
    meta: read.meta || {},
    bookNames: read.bookNames,
    ok: report.ok,
    errors: report.errors,
    warnings: report.warnings,
    stats: report.stats,
    suggested: suggestIdentity(read, report),
    /** Kept in memory only for an immediate install; not serialised to the UI. */
    _rows: report.rows,
  };
}

/**
 * Guess sensible library fields from the file's own metadata, so the admin
 * usually just presses Install.
 */
function suggestIdentity(read, report) {
  const meta = read.meta || {};
  const name = (meta.name || meta.translation || meta.title || '').trim();
  const abbrevRaw = (meta.abbrev || meta.abbreviation || '').trim();

  const looksTwi =
    report.stats.twiCharacters ||
    /twi|akuapem|akwapim|asante|ashanti|akan|fante|fanti/i.test(`${name} ${meta.language || ''} ${meta.description || ''}`);

  const language = looksTwi ? 'tw' : (meta.language || 'en').toLowerCase().slice(0, 5);
  const languageName = looksTwi ? guessTwiVariant(name) : null;

  const id = slug(name || abbrevRaw || (looksTwi ? 'twi' : 'bible'));
  const abbrev = (abbrevRaw || initials(name) || id.toUpperCase()).slice(0, 12);

  return {
    id,
    name: name || 'Imported Bible',
    abbrev,
    language,
    languageName,
    // Never guess "public domain" - an administrator must assert the licence.
    licence: 'unknown',
    copyright: meta.copyright || null,
  };
}

function guessTwiVariant(name) {
  if (/asante|ashanti/i.test(name)) return 'Asante Twi';
  if (/fante|fanti/i.test(name)) return 'Fante';
  if (/akuapem|akwapim|akuapim/i.test(name)) return 'Akuapem Twi';
  return 'Twi';
}

function slug(s) {
  return (
    String(s)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[ɛ]/g, 'e')
      .replace(/[ɔ]/g, 'o')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'bible'
  );
}

function initials(name) {
  const words = String(name || '')
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w));
  if (!words.length) return '';
  return words.map((w) => w[0].toUpperCase()).join('').slice(0, 6);
}

/**
 * Build a translation database from validated rows.
 *
 * @param {Array} rows           validated verse rows
 * @param {object} identity      library fields
 * @param {object} bookNames     canonical id -> name as printed in this Bible
 * @param {string} targetFile    destination .db path
 */
function write(rows, identity, bookNames, targetFile) {
  const tmp = `${targetFile}.importing`;
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(tmp + suffix, { force: true });

  const db = dbLib.open(tmp);
  try {
    dbLib.createBibleSchema(db);

    const insertMeta = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries({
      id: identity.id,
      name: identity.name,
      abbrev: identity.abbrev,
      language: identity.language,
      language_name: identity.languageName || '',
      licence: identity.licence || 'unknown',
      copyright: identity.copyright || '',
      attribution: identity.attribution || '',
      imported_at: String(Date.now()),
    })) {
      insertMeta.run(k, String(v ?? ''));
    }

    // Books present in the data, named as this translation names them.
    const present = new Map();
    for (const r of rows) {
      if (!present.has(r.bookId)) present.set(r.bookId, 0);
      present.set(r.bookId, present.get(r.bookId) + 1);
    }

    const insertBook = db.prepare('INSERT INTO books(id, ord, name, abbrev, chapters) VALUES (?, ?, ?, ?, 0)');
    for (const book of bookTable.BOOKS) {
      if (!present.has(book.id)) continue;
      const localName = (bookNames && bookNames[book.id]) || book.name;
      insertBook.run(book.id, book.order, textLib.normalize(localName), book.id);
    }

    // Bulk insert inside one transaction: ~31k rows lands in well under a second.
    const insertVerse = db.prepare('INSERT OR IGNORE INTO verses(book_id, chapter, verse, text, folded) VALUES (?, ?, ?, ?, ?)');
    db.exec('BEGIN');
    try {
      for (const r of rows) {
        const clean = textLib.normalize(textLib.stripMarkup(r.text));
        if (!clean) continue;
        insertVerse.run(r.bookId, r.chapter, r.verse, clean, textLib.fold(clean));
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    dbLib.finalizeBibleDb(db);

    const counts = db.prepare('SELECT (SELECT COUNT(*) FROM verses) v, (SELECT COUNT(*) FROM books) b').get();
    db.close();

    // Atomic swap. Rename over an existing file is fine on all three platforms
    // once no handle is open on the destination.
    for (const suffix of ['-wal', '-shm']) fs.rmSync(targetFile + suffix, { force: true });
    fs.rmSync(targetFile, { force: true });
    fs.renameSync(tmp, targetFile);

    return { verses: counts.v, books: counts.b };
  } catch (err) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(tmp + suffix, { force: true });
    throw err;
  }
}

/**
 * Full import: read, validate, build and register.
 *
 * @param {object} deps          { registry, biblesDir, engine }
 * @param {string} source        file or directory
 * @param {object} [overrides]   administrator-supplied identity fields
 */
function install({ registry, biblesDir, engine }, source, overrides = {}) {
  if (!fs.existsSync(source)) throw Errors.notFound(source);

  const report = inspect(source);
  if (!report.ok) throw Errors.importValidationFailed(report.errors.join(' '));

  const identity = { ...report.suggested, ...stripEmpty(overrides) };
  identity.id = slug(identity.id);
  if (!identity.id) throw Errors.badRequest('A version id is required.');

  // Refuse to silently replace a different translation that already owns this id.
  const existing = registry.row(identity.id);
  if (existing && !overrides.replace) {
    throw Errors.badRequest(
      `A translation with the id "${identity.id}" is already installed. Choose a different id, or confirm replacement.`,
    );
  }

  const filename = `${identity.id}.db`;
  const target = safeJoin(biblesDir, filename);
  fs.mkdirSync(biblesDir, { recursive: true });

  // Release any open handle before overwriting.
  registry.evict(identity.id);

  const counts = write(report._rows, identity, report.bookNames, target);

  const record = registry.upsert({
    id: identity.id,
    name: identity.name,
    abbrev: identity.abbrev,
    language: identity.language,
    language_name: identity.languageName,
    provider: 'local',
    source_path: filename,
    licence: identity.licence,
    copyright: identity.copyright,
    attribution: identity.attribution,
    verse_count: counts.verses,
    book_count: counts.books,
    direction: identity.direction || 'ltr',
    enabled: 1,
    meta: {
      importedFrom: path.basename(source),
      format: report.format,
      warnings: report.warnings,
      importedAt: Date.now(),
    },
  });

  if (engine) engine.invalidate(identity.id);
  log.info(`installed ${identity.id}: ${counts.verses} verses, ${counts.books} books`);

  return {
    ...record,
    stats: report.stats,
    warnings: report.warnings,
    format: report.format,
  };
}

function stripEmpty(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
}

module.exports = { install, inspect, readFile, readDirectory, detectFormat, write, slug };
