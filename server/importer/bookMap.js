'use strict';
/**
 * Book identification for imported files.
 *
 * Imported Bibles identify books in wildly different ways: a 1-66 index, the
 * MyBible/MyBible.zone numbering, an OSIS code, a USFM code, an English name, or
 * a name in the target language. Everything funnels through `resolveBook` so
 * the rest of the importer only ever deals with canonical ids.
 */

const bookTable = require('../bible/books');

/** Canonical order 1..66 - the numbering MySword, e-Sword and most JSON use. */
const BY_ORDER = bookTable.BOOKS.map((b) => b.id);

/**
 * MyBible.zone numbering. Note the Eastern ordering in the New Testament:
 * the catholic epistles (James..Jude) come BEFORE the Pauline ones, which is
 * why this cannot be derived arithmetically from canonical order.
 * Deuterocanonical numbers are intentionally absent - we skip those books.
 */
const MYBIBLE = {
  10: 'GEN', 20: 'EXO', 30: 'LEV', 40: 'NUM', 50: 'DEU',
  60: 'JOS', 70: 'JDG', 80: 'RUT', 90: '1SA', 100: '2SA',
  110: '1KI', 120: '2KI', 130: '1CH', 140: '2CH', 150: 'EZR',
  160: 'NEH', 190: 'EST', 220: 'JOB', 230: 'PSA', 240: 'PRO',
  250: 'ECC', 260: 'SNG', 290: 'ISA', 300: 'JER', 310: 'LAM',
  330: 'EZK', 340: 'DAN', 350: 'HOS', 360: 'JOL', 370: 'AMO',
  380: 'OBA', 390: 'JON', 400: 'MIC', 410: 'NAM', 420: 'HAB',
  430: 'ZEP', 440: 'HAG', 450: 'ZEC', 460: 'MAL',
  470: 'MAT', 480: 'MRK', 490: 'LUK', 500: 'JHN', 510: 'ACT',
  520: 'JAS', 530: '1PE', 540: '2PE', 550: '1JN', 560: '2JN',
  570: '3JN', 580: 'JUD',
  660: 'ROM', 670: '1CO', 680: '2CO', 690: 'GAL', 700: 'EPH',
  710: 'PHP', 720: 'COL', 730: '1TH', 740: '2TH', 750: '1TI',
  760: '2TI', 770: 'TIT', 780: 'PHM', 790: 'HEB', 800: 'REV',
};

/** USFM / Paratext codes that differ from our OSIS-style ids. */
const USFM = {
  '1SM': '1SA', '2SM': '2SA', '1KG': '1KI', '2KG': '2KI',
  '1CR': '1CH', '2CR': '2CH', PSM: 'PSA', PRV: 'PRO',
  ECL: 'ECC', SNG: 'SNG', SOS: 'SNG', SS: 'SNG',
  EZE: 'EZK', JOE: 'JOL', NAH: 'NAM', MAR: 'MRK', MRK: 'MRK',
  JOH: 'JHN', JHN: 'JHN', JAM: 'JAS', JAS: 'JAS',
  PHI: 'PHP', PHP: 'PHP', PHM: 'PHM', TIT: 'TIT',
  '1JO': '1JN', '2JO': '2JN', '3JO': '3JN', JUD: 'JUD',
  REV: 'REV', ACT: 'ACT',
};

/**
 * Decide which numeric scheme a file uses from the set of book numbers it
 * contains. Any number above 66 rules out canonical order.
 */
function detectNumbering(numbers) {
  const nums = [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))];
  if (!nums.length) return 'canonical';
  const max = Math.max(...nums);
  if (max <= 66) return 'canonical';
  // MyBible numbers are multiples of 10 (mostly) in the 10..800 range.
  const inRange = nums.filter((n) => MYBIBLE[n]).length;
  if (inRange >= nums.length * 0.8) return 'mybible';
  return 'canonical';
}

/**
 * Resolve any book designator to a canonical id.
 *
 * @param {string|number} value
 * @param {'canonical'|'mybible'|'auto'} [numbering]
 * @returns {string|null} canonical book id, or null for books we do not carry
 *          (deuterocanon, or unrecognised names)
 */
function resolveBook(value, numbering = 'auto') {
  if (value == null) return null;

  // Numeric designators.
  const asNumber = typeof value === 'number' ? value : /^\d+$/.test(String(value).trim()) ? Number(value) : null;
  if (asNumber !== null) {
    if (numbering === 'mybible') return MYBIBLE[asNumber] || null;
    if (numbering === 'canonical') return BY_ORDER[asNumber - 1] || null;
    // auto: prefer canonical for 1..66, fall back to MyBible.
    return BY_ORDER[asNumber - 1] || MYBIBLE[asNumber] || null;
  }

  const raw = String(value).trim();
  if (!raw) return null;

  const upper = raw.toUpperCase();
  if (bookTable.byId(upper)) return upper;
  if (USFM[upper]) return USFM[upper];

  // Try the whole string against the alias index first: that is what matches
  // real names, including Twi ones ("Yohane", "Nnwom", "1 Samuel").
  const whole = bookTable.resolve(raw);
  if (whole) return whole.id;

  // OSIS/USFM ids often arrive with the chapter and verse attached, as
  // "John.3.16" or "1Cor.13". Fall back to just the leading segment.
  const head = upper.split(/[.\s:]/)[0];
  if (!head) return null;
  if (bookTable.byId(head)) return head;
  if (USFM[head]) return USFM[head];

  const byHead = bookTable.resolve(head);
  return byHead ? byHead.id : null;
}

module.exports = { resolveBook, detectNumbering, MYBIBLE, BY_ORDER, USFM };
