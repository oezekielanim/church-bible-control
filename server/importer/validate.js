'use strict';
/**
 * Validation gate for imported Bible files (spec section 15).
 *
 * A church volunteer will import a file they downloaded from somewhere, ten
 * minutes before a service. The job here is to answer two questions fast:
 * "is this actually a Bible?" and "is anything about it going to surprise the
 * operator on Sunday?" - and to never install something that will throw during
 * a live lookup.
 *
 * Errors block the import. Warnings are shown but let it proceed, because a
 * New-Testament-only Twi module is perfectly legitimate.
 */

const bookTable = require('../bible/books');

/** Below this, the file is almost certainly not a Bible. */
const MIN_VERSES = 100;
/** A complete Bible has 31,102 verses in KJV versification. */
const EXPECTED_VERSES = 31102;

function validate(rows, { bookNames = {}, filename = 'file' } = {}) {
  const errors = [];
  const warnings = [];
  const stats = {
    verses: 0,
    books: 0,
    chapters: 0,
    duplicates: 0,
    empty: 0,
    testaments: { OT: 0, NT: 0 },
    nonAscii: false,
    twiCharacters: false,
  };

  if (!Array.isArray(rows) || !rows.length) {
    errors.push('No verses could be read from the file.');
    return { ok: false, errors, warnings, stats, rows: [] };
  }

  const seen = new Set();
  const chapterSet = new Set();
  const bookSet = new Set();
  const clean = [];

  for (const row of rows) {
    if (!row || !row.bookId) continue;

    const book = bookTable.byId(row.bookId);
    if (!book) continue;

    const chapter = Number(row.chapter);
    const verse = Number(row.verse);
    if (!Number.isInteger(chapter) || chapter < 1 || chapter > 200) continue;
    if (!Number.isInteger(verse) || verse < 1 || verse > 400) continue;

    const text = typeof row.text === 'string' ? row.text : '';
    if (!text.trim()) {
      stats.empty++;
      continue;
    }

    const key = `${row.bookId}.${chapter}.${verse}`;
    if (seen.has(key)) {
      stats.duplicates++;
      continue; // first occurrence wins
    }
    seen.add(key);

    bookSet.add(row.bookId);
    chapterSet.add(`${row.bookId}.${chapter}`);
    stats.testaments[book.testament]++;

    if (!stats.nonAscii && /[^\x00-\x7F]/.test(text)) stats.nonAscii = true;
    if (!stats.twiCharacters && /[ɛɔƐƆ]/.test(text)) stats.twiCharacters = true;

    clean.push({ bookId: row.bookId, chapter, verse, text });
  }

  stats.verses = clean.length;
  stats.books = bookSet.size;
  stats.chapters = chapterSet.size;

  // ---- Blocking conditions ----------------------------------------------
  if (stats.verses < MIN_VERSES) {
    errors.push(
      `Only ${stats.verses} verses were readable (at least ${MIN_VERSES} expected). ` +
        'This does not look like a Bible file, or the format was misread.',
    );
  }
  if (stats.books < 2) {
    errors.push(`Only ${stats.books} book(s) were recognised. The book names or numbers could not be matched.`);
  }

  // ---- Advisory ----------------------------------------------------------
  if (stats.testaments.OT === 0) warnings.push('This file contains the New Testament only.');
  else if (stats.testaments.NT === 0) warnings.push('This file contains the Old Testament only.');
  else if (stats.verses < EXPECTED_VERSES * 0.9) {
    warnings.push(
      `${stats.verses.toLocaleString()} verses were imported; a complete Bible usually has about ` +
        `${EXPECTED_VERSES.toLocaleString()}. Some passages may be missing.`,
    );
  }

  if (stats.duplicates) {
    warnings.push(`${stats.duplicates} duplicate verse reference(s) were found; the first of each was kept.`);
  }
  if (stats.empty) warnings.push(`${stats.empty} verse(s) were empty and were skipped.`);
  if (bookSet.size && bookSet.size < 66) {
    const missing = bookTable.BOOKS.filter((b) => !bookSet.has(b.id));
    if (missing.length && missing.length <= 8) {
      warnings.push(`Missing book(s): ${missing.map((b) => b.name).join(', ')}.`);
    }
  }

  // Encoding sanity: mojibake from a Latin-1 file read as UTF-8, or the reverse.
  const sample = clean.slice(0, 500).map((r) => r.text).join(' ');
  if (/[ÃÂ][-¿]/.test(sample)) {
    warnings.push(
      'The text appears to be mis-encoded (UTF-8 read as Latin-1). Twi characters may display incorrectly. ' +
        'Re-export the source file as UTF-8.',
    );
  }
  if (/�/.test(sample)) {
    warnings.push('The text contains replacement characters (�) - some letters were lost before import.');
  }

  // Named book labels that we could not match are worth surfacing: they are the
  // usual cause of a Twi module importing with English book names.
  const unmatched = Object.keys(bookNames).filter((id) => !bookTable.byId(id));
  if (unmatched.length) warnings.push(`${unmatched.length} book name(s) in the file could not be matched to a book.`);

  return { ok: errors.length === 0, errors, warnings, stats, rows: clean };
}

module.exports = { validate, MIN_VERSES, EXPECTED_VERSES };
