'use strict';
/**
 * JSON Bible reader.
 *
 * There is no standard JSON Bible format, so this accepts the five shapes that
 * actually circulate. Detection is structural, not by filename.
 *
 *  A. flat rows      [{book, chapter, verse, text}, ...]
 *                    also {verses: [...]} and {rows: [...]}
 *  B. book document  {book: "John", chapters: [{chapter, verses: [{verse, text}]}]}
 *  C. book array     [ <B>, <B>, ... ]  or {books: [ <B>, ... ]}
 *  D. nested map     {"Genesis": {"1": {"1": "In the beginning..."}}}
 *  E. chapter map    {"John": {"3": ["v1 text", "v2 text", ...]}}
 *
 * Numbers may be strings throughout - several published files quote everything.
 */

const { resolveBook, detectNumbering } = require('../bookMap');

const num = (v) => {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? '').trim(), 10);
  return Number.isInteger(n) ? n : null;
};

const pick = (obj, keys) => {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
};

const BOOK_KEYS = ['book', 'book_id', 'bookId', 'book_name', 'bookName', 'b', 'book_number', 'osis', 'abbrev'];
/**
 * Inside a book document `id` is unambiguous, so it joins the lookup there.
 * It is deliberately absent from BOOK_KEYS because in a flat row `id` is
 * usually the row's own primary key, not a book.
 */
const BOOK_DOC_KEYS = [...BOOK_KEYS, 'id'];
const CHAPTER_KEYS = ['chapter', 'chapter_number', 'c', 'chap'];
const VERSE_KEYS = ['verse', 'verse_number', 'v', 'vers'];
const TEXT_KEYS = ['text', 'scripture', 'content', 'verse_text', 't', 'value'];

/**
 * @param {any} data - parsed JSON
 * @returns {{rows: Array, meta: object, bookNames: object}}
 */
function read(data) {
  const rows = [];
  const bookNames = {}; // canonical id -> name as printed in this file
  const meta = {};

  // Metadata often rides alongside the text.
  if (data && !Array.isArray(data) && typeof data === 'object') {
    for (const key of ['name', 'translation', 'version', 'abbreviation', 'abbrev', 'language', 'lang', 'copyright', 'license', 'licence', 'description']) {
      if (typeof data[key] === 'string') meta[key] = data[key];
    }
  }

  const body = unwrap(data);

  if (Array.isArray(body)) {
    if (body.length && isBookDocument(body[0])) {
      for (const doc of body) readBookDocument(doc, rows, bookNames);
    } else {
      readFlatRows(body, rows, bookNames);
    }
  } else if (body && typeof body === 'object') {
    if (isBookDocument(body)) {
      readBookDocument(body, rows, bookNames);
    } else {
      readNestedMap(body, rows, bookNames);
    }
  }

  // Numbering scheme can only be judged once every book designator is in hand.
  resolveNumbering(rows, bookNames);

  return { rows, meta, bookNames };
}

/** Peel off the common wrapper keys. */
function unwrap(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return data;
  for (const key of ['verses', 'rows', 'books', 'data', 'bible', 'chapters']) {
    if (Array.isArray(data[key])) {
      // `chapters` at the top level means this is itself a book document.
      if (key === 'chapters') return data;
      return data[key];
    }
  }
  return data;
}

function isBookDocument(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Array.isArray(value.chapters) &&
      pick(value, BOOK_DOC_KEYS) !== undefined,
  );
}

/** Shape A: flat rows. */
function readFlatRows(list, rows, bookNames) {
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const bookRaw = pick(item, BOOK_KEYS);
    const chapter = num(pick(item, CHAPTER_KEYS));
    const verse = num(pick(item, VERSE_KEYS));
    const text = pick(item, TEXT_KEYS);
    if (bookRaw === undefined || chapter === null || verse === null || typeof text !== 'string') continue;

    rows.push({ bookRaw, chapter, verse, text });
    const label = pick(item, ['book_name', 'bookName', 'name']);
    if (typeof label === 'string') noteName(bookNames, bookRaw, label);
  }
}

/** Shape B: one book with a chapters array. */
function readBookDocument(doc, rows, bookNames) {
  const bookRaw = pick(doc, BOOK_DOC_KEYS);
  if (bookRaw === undefined) return;
  const label = pick(doc, ['book_name', 'bookName', 'name', 'book']);
  if (typeof label === 'string') noteName(bookNames, bookRaw, label);

  (doc.chapters || []).forEach((ch, chIndex) => {
    if (!ch) return;

    // Compact form: chapters is an array of verse-text arrays, so the chapter
    // number is positional. This is the format bundled Bibles ship in.
    if (Array.isArray(ch)) {
      ch.forEach((text, vIndex) => {
        if (typeof text === 'string' && text) {
          rows.push({ bookRaw, chapter: chIndex + 1, verse: vIndex + 1, text });
        }
      });
      return;
    }
    if (typeof ch !== 'object') return;

    const chapter = num(pick(ch, CHAPTER_KEYS)) ?? chIndex + 1;

    const verses = ch.verses || ch.v || [];
    if (Array.isArray(verses)) {
      verses.forEach((vs, idx) => {
        if (typeof vs === 'string') {
          rows.push({ bookRaw, chapter, verse: idx + 1, text: vs });
          return;
        }
        if (!vs || typeof vs !== 'object') return;
        const verse = num(pick(vs, VERSE_KEYS)) ?? idx + 1;
        const text = pick(vs, TEXT_KEYS);
        if (typeof text === 'string') rows.push({ bookRaw, chapter, verse, text });
      });
    } else if (verses && typeof verses === 'object') {
      for (const [vKey, text] of Object.entries(verses)) {
        const verse = num(vKey);
        if (verse !== null && typeof text === 'string') rows.push({ bookRaw, chapter, verse, text });
      }
    }
  });
}

/** Shapes D and E: {book: {chapter: {verse: text}}} or {book: {chapter: [text]}}. */
function readNestedMap(map, rows, bookNames) {
  for (const [bookKey, chapters] of Object.entries(map)) {
    if (!chapters || typeof chapters !== 'object') continue;
    noteName(bookNames, bookKey, bookKey);

    for (const [chKey, verses] of Object.entries(chapters)) {
      const chapter = num(chKey);
      if (chapter === null || !verses || typeof verses !== 'object') continue;

      if (Array.isArray(verses)) {
        verses.forEach((text, idx) => {
          if (typeof text === 'string') rows.push({ bookRaw: bookKey, chapter, verse: idx + 1, text });
        });
      } else {
        for (const [vKey, text] of Object.entries(verses)) {
          const verse = num(vKey);
          if (verse !== null && typeof text === 'string') rows.push({ bookRaw: bookKey, chapter, verse, text });
        }
      }
    }
  }
}

function noteName(bookNames, bookRaw, label) {
  if (!bookNames.__pending) Object.defineProperty(bookNames, '__pending', { value: [], enumerable: false });
  bookNames.__pending.push([bookRaw, label]);
}

/**
 * Convert every `bookRaw` to a canonical id in one pass, choosing the numbering
 * scheme from the whole file rather than row by row.
 */
function resolveNumbering(rows, bookNames) {
  const numeric = rows
    .map((r) => (typeof r.bookRaw === 'number' ? r.bookRaw : /^\d+$/.test(String(r.bookRaw)) ? Number(r.bookRaw) : null))
    .filter((n) => n !== null);
  const scheme = detectNumbering(numeric);

  const resolved = new Map();
  const lookup = (raw) => {
    const key = String(raw);
    if (!resolved.has(key)) resolved.set(key, resolveBook(raw, scheme));
    return resolved.get(key);
  };

  let write = 0;
  for (const row of rows) {
    const id = lookup(row.bookRaw);
    if (!id) continue; // deuterocanon or unknown - skipped, reported by validate
    row.bookId = id;
    rows[write++] = row;
  }
  rows.length = write;

  for (const [raw, label] of bookNames.__pending || []) {
    const id = lookup(raw);
    if (id && !bookNames[id]) bookNames[id] = label;
  }
}

module.exports = { read };
