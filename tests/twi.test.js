'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const textLib = require('../server/bible/text');
const sqliteFormat = require('../server/importer/formats/sqliteFile');
const jsonFormat = require('../server/importer/formats/json');
const xmlFormat = require('../server/importer/formats/xml');
const { validate } = require('../server/importer/validate');
const { resolveBook } = require('../server/importer/bookMap');

/**
 * Akuapem Twi support (spec section 13).
 *
 * The real Akuapem Twi Bible is copyrighted and is never bundled, so these
 * tests exercise the machinery with a small synthetic module carrying genuine
 * Twi orthography: the open vowels ɛ/ɔ, Twi book names, and NFD/NFC variance.
 */

// ── text folding ───────────────────────────────────────────────────────────

test('folds Twi orthography for ASCII search', () => {
  assert.equal(textLib.fold('Onyankopɔn'), 'onyankopon');
  assert.equal(textLib.fold('ɛdɔɔ'), 'edoo');
  assert.equal(textLib.fold('Ɔdɔ'), 'odo');
  assert.equal(textLib.fold('Mmebusɛm'), 'mmebusem');
  assert.equal(textLib.fold('Adiyisɛm'), 'adiyisem');
  // Tone marks are combining diacritics and must fold away too.
  assert.equal(textLib.fold('ɛ́yɛ'), 'eye');
  // English is untouched apart from case.
  assert.equal(textLib.fold('For God so loved'), 'for god so loved');
});

test('normalises to NFC so equal text compares equal', () => {
  const composed = 'é';                 // U+00E9
  const decomposed = 'é';         // e + combining acute
  assert.notEqual(composed, decomposed);
  assert.equal(textLib.normalize(composed), textLib.normalize(decomposed));
  assert.equal(textLib.fold(composed), textLib.fold(decomposed));
});

test('builds a safe FTS query from operator input', () => {
  assert.equal(textLib.buildMatchQuery('Onyankopɔn'), '"onyankopon"*');
  assert.equal(textLib.buildMatchQuery('good shepherd'), '"good" AND "shepherd"*');
  // FTS operators the operator did not intend are neutralised, not passed on.
  assert.equal(textLib.buildMatchQuery('NEAR OR *'), '"near" AND "or"*');
  assert.equal(textLib.buildMatchQuery('   '), null);
  assert.equal(textLib.buildMatchQuery('say "this"'), '"say" AND "this"*');
});

test('strips imported markup but keeps the words', () => {
  assert.equal(textLib.stripMarkup('For God <i>so</i> loved'), 'For God so loved');
  assert.equal(textLib.stripMarkup('the world<f>footnote</f> that'), 'the world that');
  assert.equal(textLib.stripMarkup('Jesus<S>2424</S> wept'), 'Jesus wept');
  assert.equal(textLib.stripMarkup('¶ And it came'), 'And it came');
});

test('escapes HTML so scripture is never markup', () => {
  assert.equal(textLib.escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(textLib.escapeHtml('a & b'), 'a &amp; b');
});

// ── SQLite module import ───────────────────────────────────────────────────

/**
 * Build a MySword-shaped module: `Bible(Book, Chapter, Verse, Scripture)` with
 * 1-66 book numbers, plus a Details table. This is the exact shape most
 * Ghanaian-language Bible modules ship in.
 */
function makeMySwordModule(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE Details (Title TEXT, Abbreviation TEXT, Language TEXT, Description TEXT);
    CREATE TABLE Bible (Book INT, Chapter INT, Verse INT, Scripture TEXT);
  `);
  db.prepare('INSERT INTO Details VALUES (?, ?, ?, ?)').run(
    'Akuapem Twi Test Module',
    'TWITEST',
    'tw',
    'Synthetic fixture for automated tests',
  );

  const insert = db.prepare('INSERT INTO Bible VALUES (?, ?, ?, ?)');
  // Book 43 is John in canonical 1-66 order.
  insert.run(43, 3, 16, 'Na sɛɛ na Onyankopɔn dɔɔ wiase, na ɔde ne Ba a ɔwoo no koro no mae.');
  insert.run(43, 3, 17, 'Na Onyankopɔn ansoma ne Ba no wiase sɛ ɔmmu wiase atɛn.');
  insert.run(19, 23, 1, 'Awurade ne me hwɛfo, biribiara renhia me.');
  insert.run(50, 4, 13, 'Metumi ade nyinaa yɛ wɔ nea ɔhyɛ me den no mu.');

  // Pad to clear the validator's "is this really a Bible?" floor.
  for (let chapter = 1; chapter <= 21; chapter++) {
    for (let verse = 1; verse <= 12; verse++) {
      if (chapter === 3 && (verse === 16 || verse === 17)) continue;
      insert.run(43, chapter, verse, `Yohane ${chapter}:${verse} nsɛm a ɛwɔ hɔ.`);
    }
  }
  db.close();
}

test('imports a MySword-shaped Twi module', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-twi-'));
  const file = path.join(dir, 'twi.bbl.mybible');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  makeMySwordModule(file);
  const result = sqliteFormat.read(file);

  assert.equal(result.meta.name, 'Akuapem Twi Test Module');
  assert.equal(result.meta.abbrev, 'TWITEST');
  assert.equal(result.meta.language, 'tw');

  const john316 = result.rows.find((r) => r.bookId === 'JHN' && r.chapter === 3 && r.verse === 16);
  assert.ok(john316, 'John 3:16 was imported');
  assert.match(john316.text, /Onyankopɔn/, 'Twi characters survived the round trip');

  assert.ok(result.rows.some((r) => r.bookId === 'PSA' && r.chapter === 23));
  assert.ok(result.rows.some((r) => r.bookId === 'PHP' && r.chapter === 4 && r.verse === 13));
});

test('validation accepts the Twi module and flags it as Twi', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-twi-'));
  const file = path.join(dir, 'twi.bbl.mybible');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  makeMySwordModule(file);
  const { rows, bookNames } = sqliteFormat.read(file);
  const report = validate(rows, { bookNames, filename: 'twi.bbl.mybible' });

  assert.equal(report.ok, true, report.errors.join(' '));
  assert.equal(report.stats.twiCharacters, true, 'Twi letters were detected');
  assert.equal(report.stats.nonAscii, true);
  assert.ok(report.stats.verses >= 100);
  // A partial module should warn but not block.
  assert.ok(report.warnings.length > 0);
});

test('MyBible.zone numbering and local book names are honoured', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-mb-'));
  const file = path.join(dir, 'twi.SQLite3');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE info (name TEXT, value TEXT);
    CREATE TABLE books (book_number INT, short_name TEXT, long_name TEXT);
    CREATE TABLE verses (book_number INT, chapter INT, verse INT, text TEXT);
  `);
  db.prepare('INSERT INTO info VALUES (?, ?)').run('description', 'Twi MyBible Fixture');
  // 500 is John and 230 is Psalms in MyBible numbering - deliberately above 66
  // so the detector must NOT read them as canonical order.
  db.prepare('INSERT INTO books VALUES (?, ?, ?)').run(500, 'Yoh', 'Yohane');
  db.prepare('INSERT INTO books VALUES (?, ?, ?)').run(230, 'Nnw', 'Nnwom');

  const insert = db.prepare('INSERT INTO verses VALUES (?, ?, ?, ?)');
  for (let chapter = 1; chapter <= 21; chapter++) {
    for (let verse = 1; verse <= 8; verse++) insert.run(500, chapter, verse, `Yohane ${chapter}:${verse}`);
  }
  insert.run(230, 23, 1, 'Awurade ne me hwɛfo.');
  db.close();

  const result = sqliteFormat.read(file);
  assert.ok(result.rows.every((r) => r.bookId === 'JHN' || r.bookId === 'PSA'),
    'MyBible numbering mapped to the right books');
  assert.equal(result.bookNames.JHN, 'Yohane');
  assert.equal(result.bookNames.PSA, 'Nnwom');
});

test('book numbering detection distinguishes the two schemes', () => {
  // 1-66 canonical
  assert.equal(resolveBook(43, 'canonical'), 'JHN');
  assert.equal(resolveBook(19, 'canonical'), 'PSA');
  // MyBible
  assert.equal(resolveBook(500, 'mybible'), 'JHN');
  assert.equal(resolveBook(230, 'mybible'), 'PSA');
  // Deuterocanonical numbers we do not carry resolve to nothing rather than
  // silently landing on the wrong book.
  assert.equal(resolveBook(170, 'mybible'), null);
  // Names, including Twi
  assert.equal(resolveBook('Yohane'), 'JHN');
  assert.equal(resolveBook('JHN'), 'JHN');
  assert.equal(resolveBook('John.3.16'), 'JHN');
});

// ── other formats ──────────────────────────────────────────────────────────

test('reads Zefania XML with Twi text', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <XMLBIBLE biblename="Twi Fixture">
      <INFORMATION><title>Twi Fixture</title><language>tw</language></INFORMATION>
      <BIBLEBOOK bnumber="43" bname="Yohane">
        <CHAPTER cnumber="3">
          <VERS vnumber="16">Onyankopɔn dɔɔ wiase<NOTE>this note must not appear</NOTE></VERS>
          <VERS vnumber="17">Na ɔansoma ne Ba no</VERS>
        </CHAPTER>
      </BIBLEBOOK>
    </XMLBIBLE>`;

  const result = xmlFormat.read(xml);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].bookId, 'JHN');
  assert.equal(result.rows[0].text.trim(), 'Onyankopɔn dɔɔ wiase');
  assert.equal(result.bookNames.JHN, 'Yohane');
  assert.ok(!result.rows[0].text.includes('note'), 'footnotes are excluded');
});

test('reads OSIS with milestone verses and skips notes', () => {
  const xml = `<osis><osisText osisIDWork="test">
      <header><work><title>Test</title></work></header>
      <div type="book" osisID="John">
        <chapter osisID="John.3">
          <verse sID="John.3.16" osisID="John.3.16"/>For God so loved<note>omit me</note> the world.<verse eID="John.3.16"/>
          <verse sID="John.3.17" osisID="John.3.17"/>For God sent not his Son.<verse eID="John.3.17"/>
        </chapter>
      </div>
    </osisText></osis>`;

  const result = xmlFormat.read(xml);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].bookId, 'JHN');
  assert.match(result.rows[0].text, /For God so loved/);
  assert.ok(!result.rows[0].text.includes('omit me'));
});

test('reads USX', () => {
  const xml = `<usx version="3.0">
      <book code="JHN" style="id">John</book>
      <para style="h">Yohane</para>
      <chapter number="3" style="c" sid="JHN 3"/>
      <para style="p"><verse number="16" style="v" sid="JHN 3:16"/>Onyankopɔn dɔɔ wiase<note caller="+" style="f">skip</note><verse eid="JHN 3:16"/></para>
    </usx>`;

  const result = xmlFormat.read(xml);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].bookId, 'JHN');
  assert.equal(result.rows[0].chapter, 3);
  assert.equal(result.rows[0].verse, 16);
  assert.match(result.rows[0].text, /Onyankopɔn/);
  assert.ok(!result.rows[0].text.includes('skip'));
  assert.equal(result.bookNames.JHN, 'Yohane');
});

test('reads every supported JSON shape', () => {
  // A: flat rows
  const flat = jsonFormat.read([{ book: 'John', chapter: 3, verse: 16, text: 'flat' }]);
  assert.equal(flat.rows[0].bookId, 'JHN');

  // B/C: book documents
  const doc = jsonFormat.read({
    books: [{ id: 'JHN', name: 'Yohane', chapters: [['c1v1', 'c1v2'], ['c2v1']] }],
  });
  assert.equal(doc.rows.length, 3);
  assert.equal(doc.rows[2].chapter, 2);
  assert.equal(doc.bookNames.JHN, 'Yohane');

  // D: nested map
  const nested = jsonFormat.read({ Genesis: { 1: { 1: 'In the beginning' } } });
  assert.equal(nested.rows[0].bookId, 'GEN');
  assert.equal(nested.rows[0].text, 'In the beginning');

  // E: chapter map with array verses
  const chapterMap = jsonFormat.read({ John: { 3: ['v1', 'v2'] } });
  assert.equal(chapterMap.rows.length, 2);
  assert.equal(chapterMap.rows[1].verse, 2);
});

test('validation rejects files that are not Bibles', () => {
  const tooSmall = validate([{ bookId: 'JHN', chapter: 3, verse: 16, text: 'one verse' }]);
  assert.equal(tooSmall.ok, false);
  assert.match(tooSmall.errors.join(' '), /Only 1 verses/);

  assert.equal(validate([]).ok, false);
  assert.equal(validate(null).ok, false);
});

test('validation drops duplicates and reports them', () => {
  const rows = [];
  for (let i = 1; i <= 150; i++) rows.push({ bookId: 'JHN', chapter: 1, verse: i, text: `v${i}` });
  rows.push({ bookId: 'JHN', chapter: 1, verse: 1, text: 'duplicate' });
  rows.push({ bookId: 'PSA', chapter: 1, verse: 1, text: 'psalm' });

  const report = validate(rows);
  assert.equal(report.stats.duplicates, 1);
  assert.equal(report.rows.filter((r) => r.chapter === 1 && r.verse === 1 && r.bookId === 'JHN').length, 1);
  assert.equal(report.rows.find((r) => r.bookId === 'JHN' && r.verse === 1).text, 'v1', 'first wins');
});
