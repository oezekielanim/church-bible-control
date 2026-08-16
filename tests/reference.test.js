'use strict';
const test = require('node:test');
const assert = require('node:assert');

const ref = require('../server/bible/reference');
const books = require('../server/bible/books');

/**
 * Reference parsing is the single most operator-visible piece of logic in the
 * plugin: everything the operator types goes through it, under time pressure,
 * mid-service. These cases are the ones a real church actually types.
 */

test('parses the standard forms', () => {
  const cases = [
    ['John 3:16', 'John 3:16'],
    ['john 3:16', 'John 3:16'],
    ['JHN 3:16', 'John 3:16'],
    ['jn3:16', 'John 3:16'],
    ['JHN 3.16', 'John 3:16'],
    ['John 3 16', 'John 3:16'],
    ['John 3:16-18', 'John 3:16-18'],
    ['John 3:16—18', 'John 3:16-18'],
    ['Joh 3:16 - 18', 'John 3:16-18'],
    ['John 3', 'John 3'],
    ['Psalm 23', 'Psalm 23'],
    ['Ps 23:1', 'Psalm 23:1'],
    ['1 John 2:1', '1 John 2:1'],
    ['1John 2:1', '1 John 2:1'],
    ['I John 2:1', '1 John 2:1'],
    ['III John 4', '3 John 4'],
    ['1 Sam 17:45', '1 Samuel 17:45'],
    ['2 Tim 3:16', '2 Timothy 3:16'],
    ['Rev 22:21', 'Revelation 22:21'],
    ['Philipp 4:13', 'Philippians 4:13'],
    ['Song of Solomon 2:1', 'Song of Solomon 2:1'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(ref.format(ref.parse(input)), expected, `input: ${input}`);
  }
});

test('parses verse lists and cross-chapter ranges', () => {
  const list = ref.parse('John 3:16,18');
  assert.equal(ref.format(list), 'John 3:16,18');
  assert.equal(list.segments.length, 2);
  // The bare 18 must be a verse in chapter 3, not chapter 18.
  assert.equal(list.segments[1].startChapter, 3);
  assert.equal(list.segments[1].startVerse, 18);

  const cross = ref.parse('John 3:16-4:2');
  assert.equal(ref.format(cross), 'John 3:16-4:2');
  assert.equal(cross.end.chapter, 4);
  assert.equal(cross.end.verse, 2);

  const mixed = ref.parse('John 3:16-18,21');
  assert.equal(ref.format(mixed), 'John 3:16-18,21');
  assert.equal(mixed.segments.length, 2);
});

test('resolves partial input against the current position', () => {
  // The operator is already in John 3 and types just a verse.
  assert.equal(ref.format(ref.parse('16', { bookId: 'JHN', chapter: 3 })), 'John 3:16');
  // With a colon it is chapter:verse in the current book.
  assert.equal(ref.format(ref.parse('4:2', { bookId: 'JHN', chapter: 3 })), 'John 4:2');
  // A bare number with no context at all is a chapter.
  assert.equal(ref.format(ref.parse('3', { bookId: 'JHN' })), 'John 3');
});

test('distinguishes a chapter from a verse', () => {
  assert.equal(ref.parse('John 3').chapterOnly, true);
  assert.equal(ref.parse('John 3:1').chapterOnly, false);
  assert.equal(ref.parse('John').chapterOnly, true);
});

test('rejects input that is not a reference', () => {
  for (const bad of ['', '   ', 'xyzzy', 'John chapter', '::', 'abc 1:2', 'the good shepherd']) {
    assert.throws(() => ref.parse(bad), (err) => err.code === 'INVALID_REFERENCE', `input: ${JSON.stringify(bad)}`);
  }
});

test('reference keys are stable and distinguish passages', () => {
  assert.equal(ref.key(ref.parse('John 3:16')), ref.key(ref.parse('jn 3.16')));
  assert.notEqual(ref.key(ref.parse('John 3:16')), ref.key(ref.parse('John 3:17')));
  assert.notEqual(ref.key(ref.parse('John 3')), ref.key(ref.parse('John 3:1')));
});

test('identifies single verses for navigation', () => {
  assert.equal(ref.isSingleVerse(ref.parse('John 3:16')), true);
  assert.equal(ref.isSingleVerse(ref.parse('John 3:16-18')), false);
  assert.equal(ref.isSingleVerse(ref.parse('John 3')), false);
});

test('make() builds passages programmatically', () => {
  assert.equal(ref.format(ref.make('JHN', 3, 16)), 'John 3:16');
  assert.equal(ref.format(ref.make('JHN', 3, 16, 18)), 'John 3:16-18');
  assert.equal(ref.format(ref.make('JHN', 3)), 'John 3');
  assert.throws(() => ref.make('NOPE', 1), (err) => err.code === 'INVALID_REFERENCE');
});

// ── Twi ────────────────────────────────────────────────────────────────────

test('resolves Akuapem Twi book names', () => {
  const cases = [
    ['Yohane 3:16', 'JHN'],
    ['Nnwom 23', 'PSA'],
    ['Mmebusɛm 3:5', 'PRO'],
    ['Mmebusem 3:5', 'PRO'], // ASCII-folded spelling
    ['Adiyisɛm 22:21', 'REV'],
    ['Adiyisem 22:21', 'REV'],
    ['Asomafo Nnwuma 2:1', 'ACT'],
    ['Romafo 8:28', 'ROM'],
    ['Mateo 6:33', 'MAT'],
    ['Ɔsɛnkafo 3:1', 'ECC'],
    ['Osenkafo 3:1', 'ECC'],
  ];
  for (const [input, bookId] of cases) {
    assert.equal(ref.parse(input).bookId, bookId, `input: ${input}`);
  }
});

test('English input resolves in a Twi Bible and formats with Twi book names', () => {
  // What an operator gets after installing a Twi module whose books table
  // carries Twi names.
  books.setLocalNames('twi-test', { JHN: 'Yohane', PSA: 'Nnwom', PHP: 'Filipifo' });
  try {
    const passage = ref.parse('John 3:16');
    assert.equal(passage.bookId, 'JHN');
    assert.equal(ref.format(passage, { versionId: 'twi-test' }), 'Yohane 3:16');
    assert.equal(ref.format(passage), 'John 3:16', 'English formatting is unaffected');

    // Psalm keeps its reference form in English but uses the Twi name here.
    assert.equal(ref.format(ref.parse('Psalm 23'), { versionId: 'twi-test' }), 'Nnwom 23');
  } finally {
    books.setLocalNames('twi-test', null);
  }
});

test('book autocomplete ranks the obvious answer first', () => {
  assert.deepEqual(books.suggest('Joh').map((b) => b.name), ['John', '1 John', '2 John', '3 John']);
  assert.equal(books.suggest('yoh')[0].name, 'John');
  assert.equal(books.suggest('phil')[0].name, 'Philippians');
  assert.equal(books.suggest('nnwom')[0].name, 'Psalms');
  assert.equal(books.suggest('1 cor')[0].name, '1 Corinthians');
  assert.deepEqual(books.suggest('zzzz'), []);
});
