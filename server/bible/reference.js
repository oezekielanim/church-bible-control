'use strict';
/**
 * Scripture reference parsing and formatting.
 *
 * The operator types under time pressure while the preacher is already reading,
 * so the parser is deliberately forgiving. All of these resolve:
 *
 *   John 3:16          jn3:16        JHN 3.16       John 3 16
 *   John 3:16-18       john 3:16—18  Joh 3:16 - 18
 *   John 3             Psalm 23      1 John         III John 4
 *   3:16               16            (relative to the current book/chapter)
 *   Yohane 3:16        Nnwom 23:1    Mmebusem 3:5   (Akuapem Twi names)
 *   John 3:16,18       John 3:16-18,21
 *   John 3:16-4:2      (cross-chapter range)
 *
 * A parsed passage is:
 *   {
 *     bookId, segments: [{ startChapter, startVerse, endChapter, endVerse }],
 *     chapterOnly: bool,       // "John 3" - whole chapter
 *     start: {chapter, verse}, // convenience: first point
 *     end:   {chapter, verse}, // convenience: last point
 *   }
 * `startVerse === null` means "from the top of the chapter".
 */

const books = require('./books');
const { Errors } = require('../core/errors');

/** Normalise dashes, whitespace and separators before parsing. */
function clean(input) {
  return String(input ?? '')
    .replace(/[‐-―−]/g, '-') // ‐ ‑ ‒ – — ― − -> -
    .replace(/[：ː]/g, ':') // fullwidth / modifier colon
    // "3.16" and "3 . 16" are common shorthand for "3:16". Only between digits,
    // so the full stop in "St. John" or "Phil." is untouched.
    .replace(/(\d)\s*\.\s*(?=\d)/g, '$1:')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A numeric tail: chapter, optional :verse, optional -end, optional ,more.
 * Kept as one source string so we can anchor it to the end of the input.
 */
const NUM_TAIL = String.raw`\d+(?:\s*:\s*\d+)?(?:\s*-\s*\d+(?:\s*:\s*\d+)?)?(?:\s*,\s*\d+(?:\s*:\s*\d+)?(?:\s*-\s*\d+(?:\s*:\s*\d+)?)?)*`;
const NUM_TAIL_RE = new RegExp(`(${NUM_TAIL})\\s*$`);

/**
 * Split "Book" from "3:16".
 *
 * Handles the awkward case of "John 3 16" (space used as the chapter:verse
 * separator) by promoting a digit-space-digit run to digit:digit first. The
 * leading ordinal of "1 John" is never touched because it is followed by a
 * letter, not a digit.
 */
function split(text) {
  const promoted = text.replace(/(\d)\s+(?=\d)/g, '$1:');
  const m = NUM_TAIL_RE.exec(promoted);
  if (!m) return { bookPart: promoted.trim(), numPart: '' };
  return {
    bookPart: promoted.slice(0, m.index).trim(),
    numPart: m[1].replace(/\s+/g, ''),
  };
}

/**
 * Parse the numeric tail into segments.
 * `hasExplicitVerse` tells the caller whether the operator asked for a verse or
 * a whole chapter - "John 3" and "John 3:1" are different display intents.
 */
function parseSegments(numPart) {
  if (!numPart) return null;
  const segments = [];
  let hasExplicitVerse = false;
  // Carried across comma-separated chunks so "John 3:16,18" reads 18 as a verse
  // in chapter 3 rather than as chapter 18.
  let lastChapter = null;
  let lastHadVerse = false;

  for (const chunk of numPart.split(',')) {
    if (!chunk) continue;
    const [fromRaw, toRaw] = chunk.split('-');

    let from = parsePoint(fromRaw);
    if (!from) return null;
    if (lastHadVerse && from.verse === null) {
      from = { chapter: lastChapter, verse: from.chapter };
    }
    if (from.verse !== null) hasExplicitVerse = true;

    let seg;
    if (toRaw === undefined) {
      seg = {
        startChapter: from.chapter,
        startVerse: from.verse,
        endChapter: from.chapter,
        endVerse: from.verse,
      };
    } else {
      const to = parsePoint(toRaw);
      if (!to) return null;
      if (to.verse !== null) hasExplicitVerse = true;

      if (to.verse === null) {
        // "3:16-18" -> the bare 18 is a VERSE in the start chapter.
        // "3-5" (no verses anywhere) -> a chapter range.
        if (from.verse !== null) {
          seg = {
            startChapter: from.chapter,
            startVerse: from.verse,
            endChapter: from.chapter,
            endVerse: to.chapter,
          };
        } else {
          seg = {
            startChapter: from.chapter,
            startVerse: null,
            endChapter: to.chapter,
            endVerse: null,
          };
        }
      } else {
        // "3:16-4:2" -> genuine cross-chapter range.
        seg = {
          startChapter: from.chapter,
          startVerse: from.verse,
          endChapter: to.chapter,
          endVerse: to.verse,
        };
      }
    }
    segments.push(seg);
    lastChapter = seg.endChapter;
    lastHadVerse = seg.startVerse !== null;
  }

  return segments.length ? { segments, hasExplicitVerse } : null;
}

function parsePoint(raw) {
  if (!raw) return null;
  const m = /^(\d+)(?::(\d+))?$/.exec(raw.trim());
  if (!m) return null;
  const chapter = Number(m[1]);
  const verse = m[2] === undefined ? null : Number(m[2]);
  if (!Number.isInteger(chapter) || chapter < 1) return null;
  if (verse !== null && (!Number.isInteger(verse) || verse < 1)) return null;
  return { chapter, verse };
}

/**
 * Parse a free-text reference.
 *
 * @param {string} input
 * @param {object} [ctx] - current position, used to resolve partial input.
 * @param {string} [ctx.bookId]  - book assumed when the input has no book name
 * @param {number} [ctx.chapter] - chapter assumed for a bare verse number
 * @returns {object} passage
 * @throws {AppError} INVALID_REFERENCE
 */
function parse(input, ctx = {}) {
  const text = clean(input);
  if (!text) throw Errors.invalidReference(String(input ?? ''));

  const { bookPart, numPart } = split(text);

  // ---- Resolve the book -------------------------------------------------
  let book = null;
  if (bookPart) {
    book = books.resolve(bookPart);
    if (!book) {
      // Fall back to a unique autocomplete hit so "Philipp 4:13" still works.
      const hits = books.suggest(bookPart, { limit: 2 });
      if (hits.length === 1) book = books.byId(hits[0].id);
      else throw Errors.invalidReference(input);
    }
  } else if (ctx.bookId) {
    book = books.byId(ctx.bookId);
  }
  if (!book) throw Errors.invalidReference(input);

  // ---- Resolve the numbers ----------------------------------------------
  if (!numPart) {
    // Book name alone -> chapter 1 of that book.
    return build(book.id, [{ startChapter: 1, startVerse: null, endChapter: 1, endVerse: null }], true);
  }

  const parsed = parseSegments(numPart);
  if (!parsed) throw Errors.invalidReference(input);
  let { segments, hasExplicitVerse } = parsed;

  // A bare number with no book typed ("16") is a VERSE in the current chapter,
  // not chapter 16 - the operator is following along inside a passage.
  const bareNumber = !bookPart && !/[:,-]/.test(numPart);
  if (bareNumber && ctx.chapter) {
    const v = segments[0].startChapter;
    segments = [{ startChapter: ctx.chapter, startVerse: v, endChapter: ctx.chapter, endVerse: v }];
    hasExplicitVerse = true;
  }

  return build(book.id, segments, !hasExplicitVerse);
}

function build(bookId, segments, chapterOnly) {
  const first = segments[0];
  const last = segments[segments.length - 1];
  return {
    bookId,
    segments,
    chapterOnly: Boolean(chapterOnly),
    start: { chapter: first.startChapter, verse: first.startVerse },
    end: { chapter: last.endChapter, verse: last.endVerse },
  };
}

/** Build a passage programmatically (dropdown navigation, history replay). */
function make(bookId, chapter, verse = null, endVerse = null, endChapter = null) {
  const book = books.byId(bookId);
  if (!book) throw Errors.invalidReference(bookId);
  const ch = Math.max(1, Number(chapter) || 1);
  const v = verse == null ? null : Math.max(1, Number(verse));
  const ec = endChapter == null ? ch : Math.max(ch, Number(endChapter));
  const ev = endVerse == null ? v : Math.max(v ?? 1, Number(endVerse));
  return build(book.id, [{ startChapter: ch, startVerse: v, endChapter: ec, endVerse: ev }], v === null);
}

/**
 * Human reference string, localised to the translation's book names.
 * "John 3:16", "John 3:16-18", "John 3", "John 3:16-4:2", "John 3:16,18".
 */
function format(passage, { versionId = null, bookName = null } = {}) {
  if (!passage || !passage.bookId) return '';
  const name = bookName || books.referenceName(passage.bookId, versionId);
  const parts = passage.segments.map((seg, i) => {
    const showChapter = i === 0 || seg.startChapter !== passage.segments[i - 1].endChapter;

    if (seg.startVerse === null) {
      // Whole chapter, or a chapter range.
      return seg.endChapter !== seg.startChapter
        ? `${seg.startChapter}-${seg.endChapter}`
        : `${seg.startChapter}`;
    }
    const head = showChapter ? `${seg.startChapter}:${seg.startVerse}` : `${seg.startVerse}`;
    if (seg.endChapter === seg.startChapter) {
      return seg.endVerse && seg.endVerse !== seg.startVerse ? `${head}-${seg.endVerse}` : head;
    }
    return `${head}-${seg.endChapter}:${seg.endVerse}`;
  });
  return `${name} ${parts.join(',')}`.trim();
}

/** Compact, stable key for caching, history de-duplication and favourites. */
function key(passage) {
  if (!passage) return '';
  const segs = passage.segments
    .map((s) => `${s.startChapter}.${s.startVerse ?? '*'}-${s.endChapter}.${s.endVerse ?? '*'}`)
    .join('+');
  return `${passage.bookId}|${segs}`;
}

/** True when the passage is a single verse (affects next/prev behaviour). */
function isSingleVerse(passage) {
  if (!passage || passage.segments.length !== 1) return false;
  const s = passage.segments[0];
  return s.startVerse !== null && s.startChapter === s.endChapter && s.startVerse === s.endVerse;
}

module.exports = { parse, make, format, key, clean, isSingleVerse, build };
