'use strict';
/**
 * Canonical book table.
 *
 * `id`       stable OSIS-style identifier used everywhere internally and in the
 *            wire protocol. Never localised, never renumbered.
 * `name`     English display name.
 * `chapters` KJV chapter count. Used only as a UI hint before a translation is
 *            loaded - real bounds always come from the installed database, so a
 *            translation with a different versification still navigates correctly.
 * `abbr`     Common abbreviations and alternate spellings for the parser.
 * `twi`      Akuapem Twi name as printed in the Twerɛ Kronkron.
 * `twiAbbr`  Additional Twi spellings/variants seen across editions.
 *
 * Twi names are defaults only. An imported Twi database that carries its own
 * book names overrides these (see importer/), and an administrator can edit the
 * mapping from Bible Library > Book names. Editions genuinely differ, so this
 * table is data, not doctrine.
 */

const BOOKS = [
  // ---- Pentateuch --------------------------------------------------------
  { id: 'GEN', name: 'Genesis', chapters: 50, testament: 'OT', abbr: ['gen', 'ge', 'gn'], twi: 'Genesis', twiAbbr: ['mose a edi kan'] },
  { id: 'EXO', name: 'Exodus', chapters: 40, testament: 'OT', abbr: ['exo', 'ex', 'exod'], twi: 'Exodus', twiAbbr: [] },
  { id: 'LEV', name: 'Leviticus', chapters: 27, testament: 'OT', abbr: ['lev', 'le', 'lv'], twi: 'Leviticus', twiAbbr: [] },
  { id: 'NUM', name: 'Numbers', chapters: 36, testament: 'OT', abbr: ['num', 'nu', 'nm', 'nb'], twi: 'Numeri', twiAbbr: ['num'] },
  { id: 'DEU', name: 'Deuteronomy', chapters: 34, testament: 'OT', abbr: ['deu', 'dt', 'de', 'deut'], twi: 'Deuteronomium', twiAbbr: ['deut'] },

  // ---- History -----------------------------------------------------------
  { id: 'JOS', name: 'Joshua', chapters: 24, testament: 'OT', abbr: ['jos', 'josh', 'jsh'], twi: 'Yosua', twiAbbr: ['yos'] },
  { id: 'JDG', name: 'Judges', chapters: 21, testament: 'OT', abbr: ['jdg', 'judg', 'jg'], twi: 'Atemmufo', twiAbbr: ['atemmufoɔ', 'atem'] },
  { id: 'RUT', name: 'Ruth', chapters: 4, testament: 'OT', abbr: ['rut', 'ru', 'rth'], twi: 'Rut', twiAbbr: [] },
  { id: '1SA', name: '1 Samuel', chapters: 31, testament: 'OT', abbr: ['1sa', '1sam', '1s', 'i samuel'], twi: 'Samuel I', twiAbbr: ['1 samuel', 'samuel a edi kan'] },
  { id: '2SA', name: '2 Samuel', chapters: 24, testament: 'OT', abbr: ['2sa', '2sam', '2s', 'ii samuel'], twi: 'Samuel II', twiAbbr: ['2 samuel'] },
  { id: '1KI', name: '1 Kings', chapters: 22, testament: 'OT', abbr: ['1ki', '1kg', '1kgs', '1k', 'i kings'], twi: 'Ahene I', twiAbbr: ['1 ahene', 'ahemfo i'] },
  { id: '2KI', name: '2 Kings', chapters: 25, testament: 'OT', abbr: ['2ki', '2kg', '2kgs', '2k', 'ii kings'], twi: 'Ahene II', twiAbbr: ['2 ahene', 'ahemfo ii'] },
  { id: '1CH', name: '1 Chronicles', chapters: 29, testament: 'OT', abbr: ['1ch', '1chr', '1chron'], twi: 'Beresosɛm I', twiAbbr: ['1 beresosem', 'beresosem i'] },
  { id: '2CH', name: '2 Chronicles', chapters: 36, testament: 'OT', abbr: ['2ch', '2chr', '2chron'], twi: 'Beresosɛm II', twiAbbr: ['2 beresosem', 'beresosem ii'] },
  { id: 'EZR', name: 'Ezra', chapters: 10, testament: 'OT', abbr: ['ezr', 'ez'], twi: 'Esra', twiAbbr: [] },
  { id: 'NEH', name: 'Nehemiah', chapters: 13, testament: 'OT', abbr: ['neh', 'ne'], twi: 'Nehemia', twiAbbr: [] },
  { id: 'EST', name: 'Esther', chapters: 10, testament: 'OT', abbr: ['est', 'es', 'esth'], twi: 'Ester', twiAbbr: [] },

  // ---- Wisdom ------------------------------------------------------------
  { id: 'JOB', name: 'Job', chapters: 42, testament: 'OT', abbr: ['job', 'jb'], twi: 'Hiob', twiAbbr: ['yob'] },
  // refName: what a reference says, when it differs from the book's title.
  // Nobody announces "Psalms 23" from a pulpit.
  { id: 'PSA', name: 'Psalms', refName: 'Psalm', chapters: 150, testament: 'OT', abbr: ['psa', 'ps', 'psalm', 'psalms', 'pslm', 'psm'], twi: 'Nnwom', twiAbbr: ['dwom', 'nnwom mu'] },
  { id: 'PRO', name: 'Proverbs', chapters: 31, testament: 'OT', abbr: ['pro', 'pr', 'prov', 'prv'], twi: 'Mmebusɛm', twiAbbr: ['mmebusem', 'mmeb'] },
  { id: 'ECC', name: 'Ecclesiastes', chapters: 12, testament: 'OT', abbr: ['ecc', 'ec', 'eccl', 'qoh'], twi: 'Ɔsɛnkafo', twiAbbr: ['osenkafo', 'ɔsɛnkafoɔ'] },
  { id: 'SNG', name: 'Song of Solomon', chapters: 8, testament: 'OT', abbr: ['sng', 'song', 'sos', 'canticles', 'song of songs'], twi: 'Nnwom mu Dwom', twiAbbr: ['nnwom mu dwom', 'salomo dwom'] },

  // ---- Major prophets ----------------------------------------------------
  { id: 'ISA', name: 'Isaiah', chapters: 66, testament: 'OT', abbr: ['isa', 'is'], twi: 'Yesaia', twiAbbr: ['yes'] },
  { id: 'JER', name: 'Jeremiah', chapters: 52, testament: 'OT', abbr: ['jer', 'je'], twi: 'Yeremia', twiAbbr: ['yer'] },
  { id: 'LAM', name: 'Lamentations', chapters: 5, testament: 'OT', abbr: ['lam', 'la'], twi: 'Kwadwom', twiAbbr: ['kwad'] },
  { id: 'EZK', name: 'Ezekiel', chapters: 48, testament: 'OT', abbr: ['ezk', 'eze', 'ezek'], twi: 'Hesekiel', twiAbbr: ['hes'] },
  { id: 'DAN', name: 'Daniel', chapters: 12, testament: 'OT', abbr: ['dan', 'da', 'dn'], twi: 'Daniel', twiAbbr: [] },

  // ---- Minor prophets ----------------------------------------------------
  { id: 'HOS', name: 'Hosea', chapters: 14, testament: 'OT', abbr: ['hos', 'ho'], twi: 'Hosea', twiAbbr: [] },
  { id: 'JOL', name: 'Joel', chapters: 3, testament: 'OT', abbr: ['jol', 'joel', 'jl'], twi: 'Yoel', twiAbbr: [] },
  { id: 'AMO', name: 'Amos', chapters: 9, testament: 'OT', abbr: ['amo', 'am'], twi: 'Amos', twiAbbr: [] },
  { id: 'OBA', name: 'Obadiah', chapters: 1, testament: 'OT', abbr: ['oba', 'ob', 'obad'], twi: 'Obadia', twiAbbr: [] },
  { id: 'JON', name: 'Jonah', chapters: 4, testament: 'OT', abbr: ['jon', 'jnh'], twi: 'Yona', twiAbbr: [] },
  { id: 'MIC', name: 'Micah', chapters: 7, testament: 'OT', abbr: ['mic', 'mi'], twi: 'Mika', twiAbbr: [] },
  { id: 'NAM', name: 'Nahum', chapters: 3, testament: 'OT', abbr: ['nam', 'na', 'nah'], twi: 'Nahum', twiAbbr: [] },
  { id: 'HAB', name: 'Habakkuk', chapters: 3, testament: 'OT', abbr: ['hab', 'hb'], twi: 'Habakuk', twiAbbr: [] },
  { id: 'ZEP', name: 'Zephaniah', chapters: 3, testament: 'OT', abbr: ['zep', 'zph', 'zeph'], twi: 'Sefania', twiAbbr: ['sef'] },
  { id: 'HAG', name: 'Haggai', chapters: 2, testament: 'OT', abbr: ['hag', 'hg'], twi: 'Hagai', twiAbbr: [] },
  { id: 'ZEC', name: 'Zechariah', chapters: 14, testament: 'OT', abbr: ['zec', 'zch', 'zech'], twi: 'Sakaria', twiAbbr: ['sak'] },
  { id: 'MAL', name: 'Malachi', chapters: 4, testament: 'OT', abbr: ['mal', 'ml'], twi: 'Malaki', twiAbbr: [] },

  // ---- Gospels & Acts ----------------------------------------------------
  { id: 'MAT', name: 'Matthew', chapters: 28, testament: 'NT', abbr: ['mat', 'mt', 'matt'], twi: 'Mateo', twiAbbr: ['mat', 'mateo'] },
  { id: 'MRK', name: 'Mark', chapters: 16, testament: 'NT', abbr: ['mrk', 'mk', 'mar', 'mark'], twi: 'Marko', twiAbbr: ['mar'] },
  { id: 'LUK', name: 'Luke', chapters: 24, testament: 'NT', abbr: ['luk', 'lk', 'luke'], twi: 'Luka', twiAbbr: ['luk'] },
  { id: 'JHN', name: 'John', chapters: 21, testament: 'NT', abbr: ['jhn', 'jn', 'joh', 'john'], twi: 'Yohane', twiAbbr: ['yoh', 'yohane'] },
  { id: 'ACT', name: 'Acts', chapters: 28, testament: 'NT', abbr: ['act', 'ac', 'acts'], twi: 'Asomafo Nnwuma', twiAbbr: ['asomafo', 'asomafoɔ nnwuma', 'asom'] },

  // ---- Pauline epistles --------------------------------------------------
  { id: 'ROM', name: 'Romans', chapters: 16, testament: 'NT', abbr: ['rom', 'ro', 'rm'], twi: 'Romafo', twiAbbr: ['romafoɔ', 'rom'] },
  { id: '1CO', name: '1 Corinthians', chapters: 16, testament: 'NT', abbr: ['1co', '1cor', '1c'], twi: 'Korintofo I', twiAbbr: ['1 korintofo', 'korintofoɔ i'] },
  { id: '2CO', name: '2 Corinthians', chapters: 13, testament: 'NT', abbr: ['2co', '2cor', '2c'], twi: 'Korintofo II', twiAbbr: ['2 korintofo', 'korintofoɔ ii'] },
  { id: 'GAL', name: 'Galatians', chapters: 6, testament: 'NT', abbr: ['gal', 'ga'], twi: 'Galatifo', twiAbbr: ['galatifoɔ', 'gal'] },
  { id: 'EPH', name: 'Ephesians', chapters: 6, testament: 'NT', abbr: ['eph', 'ep'], twi: 'Efesofo', twiAbbr: ['efesofoɔ', 'efe'] },
  { id: 'PHP', name: 'Philippians', chapters: 4, testament: 'NT', abbr: ['php', 'phil', 'pp'], twi: 'Filipifo', twiAbbr: ['filipifoɔ', 'fil'] },
  { id: 'COL', name: 'Colossians', chapters: 4, testament: 'NT', abbr: ['col', 'co'], twi: 'Kolosefo', twiAbbr: ['kolosefoɔ', 'kol'] },
  { id: '1TH', name: '1 Thessalonians', chapters: 5, testament: 'NT', abbr: ['1th', '1thess', '1ts'], twi: 'Tesalonikafo I', twiAbbr: ['1 tesalonikafo'] },
  { id: '2TH', name: '2 Thessalonians', chapters: 3, testament: 'NT', abbr: ['2th', '2thess', '2ts'], twi: 'Tesalonikafo II', twiAbbr: ['2 tesalonikafo'] },
  { id: '1TI', name: '1 Timothy', chapters: 6, testament: 'NT', abbr: ['1ti', '1tim', '1tm'], twi: 'Timoteo I', twiAbbr: ['1 timoteo'] },
  { id: '2TI', name: '2 Timothy', chapters: 4, testament: 'NT', abbr: ['2ti', '2tim', '2tm'], twi: 'Timoteo II', twiAbbr: ['2 timoteo'] },
  { id: 'TIT', name: 'Titus', chapters: 3, testament: 'NT', abbr: ['tit', 'ti'], twi: 'Tito', twiAbbr: [] },
  { id: 'PHM', name: 'Philemon', chapters: 1, testament: 'NT', abbr: ['phm', 'phlm', 'pm'], twi: 'Filemon', twiAbbr: ['file'] },

  // ---- General epistles & Revelation -------------------------------------
  { id: 'HEB', name: 'Hebrews', chapters: 13, testament: 'NT', abbr: ['heb', 'hb'], twi: 'Hebrifo', twiAbbr: ['hebrifoɔ', 'heb'] },
  { id: 'JAS', name: 'James', chapters: 5, testament: 'NT', abbr: ['jas', 'jm', 'jam'], twi: 'Yakobo', twiAbbr: ['yak'] },
  { id: '1PE', name: '1 Peter', chapters: 5, testament: 'NT', abbr: ['1pe', '1pet', '1pt', '1p'], twi: 'Petro I', twiAbbr: ['1 petro'] },
  { id: '2PE', name: '2 Peter', chapters: 3, testament: 'NT', abbr: ['2pe', '2pet', '2pt', '2p'], twi: 'Petro II', twiAbbr: ['2 petro'] },
  { id: '1JN', name: '1 John', chapters: 5, testament: 'NT', abbr: ['1jn', '1jo', '1joh', '1j'], twi: 'Yohane I', twiAbbr: ['1 yohane'] },
  { id: '2JN', name: '2 John', chapters: 1, testament: 'NT', abbr: ['2jn', '2jo', '2joh', '2j'], twi: 'Yohane II', twiAbbr: ['2 yohane'] },
  { id: '3JN', name: '3 John', chapters: 1, testament: 'NT', abbr: ['3jn', '3jo', '3joh', '3j'], twi: 'Yohane III', twiAbbr: ['3 yohane'] },
  { id: 'JUD', name: 'Jude', chapters: 1, testament: 'NT', abbr: ['jud', 'jde'], twi: 'Yuda', twiAbbr: [] },
  { id: 'REV', name: 'Revelation', chapters: 22, testament: 'NT', abbr: ['rev', 're', 'rv', 'apocalypse', 'revelations'], twi: 'Adiyisɛm', twiAbbr: ['adiyisem', 'adi'] },
];

BOOKS.forEach((b, i) => {
  b.order = i + 1;
});

const BY_ID = new Map(BOOKS.map((b) => [b.id, b]));

/**
 * Normalise a book-name fragment for matching.
 *
 * Two jobs at once:
 *  1. Strip punctuation/spacing so "1 John", "1John" and "I John" collide.
 *  2. Fold Twi orthography so an operator can type ASCII on a UK keyboard and
 *     still match a Twi book name. `ɛ`->e, `ɔ`->o, `Ɛ`/`Ɔ` likewise, plus NFD
 *     diacritic stripping for the acute/grave tone marks some editions print.
 *
 * We fold rather than require exact Unicode because a live operator will not
 * hunt for `ɔ` mid-service - but we still store and DISPLAY the true Unicode
 * form everywhere (spec section 13).
 */
function normalizeName(input) {
  if (input == null) return '';
  let s = String(input).toLowerCase().trim();
  // Roman numeral prefixes used by some Bible apps: "i john", "ii kings".
  s = s.replace(/^iii[\s.]+/, '3 ').replace(/^ii[\s.]+/, '2 ').replace(/^i[\s.]+/, '1 ');
  // Twi-specific letters -> nearest ASCII.
  s = s.replace(/[ɛƐ]/g, 'e').replace(/[ɔƆ]/g, 'o');
  // Strip combining diacritics (tone marks) without touching base letters.
  s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  // Collapse everything that is not a letter or digit.
  s = s.replace(/[^a-z0-9]/g, '');
  return s;
}

/**
 * Lookup index: normalised alias -> book id.
 * Built once at module load; ~600 entries, negligible memory.
 */
const ALIAS_INDEX = new Map();

function addAlias(alias, id) {
  const key = normalizeName(alias);
  if (!key) return;
  // First writer wins so canonical names beat loose abbreviations.
  if (!ALIAS_INDEX.has(key)) ALIAS_INDEX.set(key, id);
}

for (const b of BOOKS) {
  addAlias(b.name, b.id);
  addAlias(b.id, b.id);
  addAlias(b.twi, b.id);
  for (const a of b.abbr) addAlias(a, b.id);
  for (const a of b.twiAbbr) addAlias(a, b.id);
  // "1st John" / "2nd Kings" style.
  const m = /^([123])\s+(.*)$/.exec(b.name);
  if (m) {
    const [, num, rest] = m;
    const ordinal = { 1: '1st', 2: '2nd', 3: '3rd' }[num];
    addAlias(`${ordinal} ${rest}`, b.id);
    addAlias(`${'i'.repeat(Number(num))} ${rest}`, b.id);
  }
}

/** Per-translation overrides installed from imported databases. */
const OVERRIDES = new Map(); // versionId -> Map(bookId -> localName)

function setLocalNames(versionId, mapping) {
  if (!mapping) {
    OVERRIDES.delete(versionId);
    return;
  }
  const m = new Map();
  for (const [bookId, localName] of Object.entries(mapping)) {
    if (!BY_ID.has(bookId) || !localName) continue;
    m.set(bookId, String(localName));
    addAlias(localName, bookId); // imported names become searchable immediately
  }
  OVERRIDES.set(versionId, m);
}

/** Display name for a book in the context of a translation (dropdowns, lists). */
function displayName(bookId, versionId) {
  const book = BY_ID.get(bookId);
  if (!book) return bookId;
  const override = versionId && OVERRIDES.get(versionId);
  if (override && override.has(bookId)) return override.get(bookId);
  return book.name;
}

/**
 * Name used inside a rendered reference ("Psalm 23", not "Psalms 23").
 * A translation override always wins - an imported Twi database knows better
 * than this table what its own books are called.
 */
function referenceName(bookId, versionId) {
  const book = BY_ID.get(bookId);
  if (!book) return bookId;
  const override = versionId && OVERRIDES.get(versionId);
  if (override && override.has(bookId)) {
    const local = override.get(bookId);
    // An English Bible whose book table simply repeats our own title is not a
    // localisation, so the reference form still applies: "Psalm 23", not
    // "Psalms 23". A genuinely different name (Twi "Nnwom") always wins.
    if (local !== book.name) return local;
  }
  return book.refName || book.name;
}

/** Exact-ish resolution of a book name/abbreviation to a book id. */
function resolve(nameFragment) {
  const key = normalizeName(nameFragment);
  if (!key) return null;
  const id = ALIAS_INDEX.get(key);
  return id ? BY_ID.get(id) : null;
}

function byId(id) {
  return BY_ID.get(String(id || '').toUpperCase()) || null;
}

/**
 * Autocomplete (spec section 3): "Joh" -> John, 1 John, 2 John, 3 John.
 *
 * Ranking, best first:
 *   0  canonical/local name starts with the fragment
 *   1  any alias starts with the fragment
 *   2  name contains the fragment
 * Ties break on canonical book order, which puts "John" above "1 John" for
 * "joh" - the overwhelmingly likely intent.
 */
function suggest(fragment, { versionId = null, limit = 8 } = {}) {
  const key = normalizeName(fragment);
  if (!key) return [];
  const hits = [];

  for (const book of BOOKS) {
    const local = displayName(book.id, versionId);
    const candidates = new Set([
      normalizeName(book.name),
      normalizeName(local),
      normalizeName(book.twi),
      ...book.abbr.map(normalizeName),
      ...book.twiAbbr.map(normalizeName),
    ]);

    let rank = null;
    const primary = new Set([normalizeName(book.name), normalizeName(local)]);
    for (const c of candidates) {
      if (!c) continue;
      if (c.startsWith(key)) {
        const r = primary.has(c) ? 0 : 1;
        rank = rank === null ? r : Math.min(rank, r);
      } else if (rank === null && c.includes(key)) {
        rank = 2;
      }
    }

    if (rank !== null) {
      hits.push({
        id: book.id,
        name: book.name,
        localName: local,
        twi: book.twi,
        chapters: book.chapters,
        testament: book.testament,
        order: book.order,
        rank,
      });
    }
  }

  hits.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return hits.slice(0, limit);
}

/** Full book list, optionally localised for a translation. */
function list(versionId = null) {
  return BOOKS.map((b) => ({
    id: b.id,
    name: b.name,
    localName: displayName(b.id, versionId),
    twi: b.twi,
    chapters: b.chapters,
    testament: b.testament,
    order: b.order,
  }));
}

/** Neighbour lookup for chapter navigation across book boundaries. */
function next(bookId) {
  const b = byId(bookId);
  return b && b.order < BOOKS.length ? BOOKS[b.order] : null;
}
function prev(bookId) {
  const b = byId(bookId);
  return b && b.order > 1 ? BOOKS[b.order - 2] : null;
}

module.exports = {
  BOOKS,
  byId,
  list,
  resolve,
  suggest,
  next,
  prev,
  normalizeName,
  displayName,
  referenceName,
  setLocalNames,
};
