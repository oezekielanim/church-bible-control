'use strict';
/**
 * Scripture text handling: Unicode normalisation, search folding and the
 * sanitisation applied before any verse reaches the browser display.
 *
 * Akuapem Twi notes (spec section 13)
 * -----------------------------------
 * Twi uses two letters that are NOT in ASCII and are NOT decomposable
 * diacritics: `ɛ` (U+025B open e) and `ɔ` (U+0254 open o). SQLite's
 * `remove_diacritics` tokenizer option does nothing for them, so a naive FTS
 * index cannot be searched from a UK/US keyboard.
 *
 * We therefore index a *folded* copy of every verse next to the original:
 *   Onyankopɔn dɔɔ wiase  ->  onyankopon doo wiase
 * The operator types `onyankopon`, we fold the query the same way, and it
 * matches. The original Unicode text is what gets stored, returned and
 * displayed - folding exists only inside the search index.
 *
 * Tone marks (á, ɛ́, ɔ̀) appear in some editions and not others; those ARE
 * combining marks, so NFD + mark-stripping handles them.
 */

/** Letters outside ASCII that Ghanaian orthographies use, mapped to a base. */
const LETTER_FOLD = new Map([
  ['ɛ', 'e'],
  ['Ɛ', 'e'],
  ['ɔ', 'o'],
  ['Ɔ', 'o'],
  ['ŋ', 'n'], // Ewe/Dagbani; harmless for Twi
  ['Ŋ', 'n'],
  ['ɖ', 'd'],
  ['Ɖ', 'd'],
  ['ƒ', 'f'],
  ['Ƒ', 'f'],
  ['ɣ', 'g'],
  ['Ɣ', 'g'],
  ['ʋ', 'v'],
  ['Ʋ', 'v'],
  ['ɩ', 'i'],
  ['Ɩ', 'i'],
  ['ʊ', 'u'],
  ['Ʊ', 'u'],
]);

const LETTER_FOLD_RE = new RegExp(`[${[...LETTER_FOLD.keys()].join('')}]`, 'g');
const COMBINING_MARKS = /\p{Mn}/gu;

/**
 * Canonical storage form. Always NFC so that `ɛ́` typed as base+mark and `ɛ́`
 * typed precomposed compare equal, and so fonts render one consistent shape.
 */
function normalize(text) {
  if (text == null) return '';
  return String(text).normalize('NFC');
}

/**
 * Search-index / search-query form. Lowercase ASCII-ish, tone marks removed,
 * Twi letters folded. Punctuation is kept as spaces so tokenisation is stable.
 */
function fold(text) {
  if (text == null) return '';
  return String(text)
    .normalize('NFC')
    .replace(LETTER_FOLD_RE, (ch) => LETTER_FOLD.get(ch))
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase();
}

/**
 * Strip the markup conventions found in imported Bible files so the display
 * gets clean text:
 *   <i>...</i>, <f>...</f> footnotes, {...} translator additions,
 *   [[...]] variant markers, Strong's numbers, pilcrows.
 * Italicised "supplied" words (KJV convention) keep their text, lose the tags.
 */
function stripMarkup(text) {
  if (text == null) return '';
  return String(text)
    .replace(/<f>.*?<\/f>/gs, '') // MySword/MyBible footnotes
    .replace(/<RF>.*?<Rf>/gs, '') // Zefania footnotes
    .replace(/<n>.*?<\/n>/gs, '') // notes
    .replace(/<S>\d+<\/S>/g, '') // Strong's numbers
    .replace(/\{[^{}]*\}/g, '') // translator additions markers
    .replace(/\[\[.*?\]\]/gs, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '') // any remaining tag
    .replace(/[¶]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * HTML-escape. Everything rendered in the Browser Source goes through this -
 * scripture text is data, never markup (spec section 23).
 */
function escapeHtml(text) {
  if (text == null) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build an FTS5 MATCH expression from operator input.
 *
 * Everything is quoted so that FTS operators a user did not intend (`*`, `:`,
 * `NEAR`, `-`) cannot leak into the query or throw a syntax error mid-service.
 * Multiple words become an implicit AND; a trailing prefix match is added to
 * the last token so results narrow as the operator types.
 */
function buildMatchQuery(input, { prefix = true } = {}) {
  const tokens = fold(input)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (!tokens.length) return null;
  return tokens
    .map((t, i) => {
      const quoted = `"${t.replace(/"/g, '""')}"`;
      return prefix && i === tokens.length - 1 ? `${quoted}*` : quoted;
    })
    .join(' AND ');
}

/**
 * Rough display metrics used by the auto-fit logic in the display engine.
 * Counting graphemes rather than UTF-16 units keeps Twi digraphs and any
 * combining marks from inflating the estimate.
 */
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;

function displayLength(text) {
  if (!text) return 0;
  if (!segmenter) return String(text).length;
  let n = 0;
  for (const _ of segmenter.segment(String(text))) n++;
  return n;
}

module.exports = { normalize, fold, stripMarkup, escapeHtml, buildMatchQuery, displayLength };
