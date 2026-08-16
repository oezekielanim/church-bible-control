'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dbLib = require('../server/storage/db');
const importer = require('../server/importer');
const { TranslationRegistry } = require('../server/bible/registry');
const { BibleEngine } = require('../server/bible/engine');
const { SecretStore } = require('../server/storage/secrets');
const { Settings } = require('../server/storage/settings');
const { HistoryStore, FavoritesStore } = require('../server/storage/history');
const { PlaylistStore } = require('../server/storage/playlists');
const { TemplateStore } = require('../server/storage/templates');
const { OutputStore } = require('../server/storage/outputs');
const { DisplayState } = require('../server/display/state');
const refLib = require('../server/bible/reference');

/**
 * Engine and storage integration, against a real Bible database built from the
 * bundled public-domain KJV. Skipped with a clear message if the dataset has
 * not been fetched, so a fresh checkout does not fail confusingly.
 */

const KJV_JSON = path.join(__dirname, '..', 'bibles', 'kjv.json');
const haveKjv = fs.existsSync(KJV_JSON);

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-engine-'));

  const db = dbLib.openControlDb(path.join(dir, 'control.db'));
  const biblesDir = path.join(dir, 'bibles');
  fs.mkdirSync(biblesDir, { recursive: true });

  const secrets = new SecretStore(db, path.join(dir, 'secrets.key'));
  const settings = new Settings(db);
  const registry = new TranslationRegistry({ db, secrets, biblesDir });
  const engine = new BibleEngine({ registry, cacheSize: 50 });

  // Windows keeps a lock on an open SQLite file, so every handle has to be
  // closed before the temp directory can go.
  t.after(() => {
    try {
      registry.closeAll();
    } catch {
      /* ignore */
    }
    try {
      db.close();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
    } catch {
      // A leftover temp directory is not worth failing a green test over.
    }
  });

  importer.install({ registry, biblesDir, engine }, KJV_JSON, {
    id: 'kjv',
    name: 'King James Version',
    abbrev: 'KJV',
    licence: 'public-domain',
  });

  return { dir, db, secrets, settings, registry, engine, biblesDir };
}

test('lookup returns a complete passage payload', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);

  const passage = await engine.lookup('kjv', refLib.parse('John 3:16'));
  assert.equal(passage.reference, 'John 3:16');
  assert.equal(passage.versionAbbrev, 'KJV');
  assert.equal(passage.bookName, 'John');
  assert.equal(passage.verses.length, 1);
  assert.equal(passage.singleVerse, true);
  assert.match(passage.verses[0].text, /^For God so loved the world/);
});

test('whole chapters and ranges resolve correctly', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);

  const psalm23 = await engine.lookup('kjv', refLib.parse('Psalm 23'));
  assert.equal(psalm23.verses.length, 6);
  assert.equal(psalm23.reference, 'Psalm 23');

  const psalm119 = await engine.lookup('kjv', refLib.parse('Psalm 119'));
  assert.equal(psalm119.verses.length, 176, 'the longest chapter in the Bible');

  const range = await engine.lookup('kjv', refLib.parse('John 3:16-18'));
  assert.equal(range.verses.length, 3);
  assert.equal(range.reference, 'John 3:16-18');

  const cross = await engine.lookup('kjv', refLib.parse('John 3:35-4:2'));
  assert.equal(cross.verses[0].chapter, 3);
  assert.equal(cross.verses[cross.verses.length - 1].chapter, 4);

  const list = await engine.lookup('kjv', refLib.parse('John 3:16,18'));
  assert.equal(list.verses.length, 2);
  assert.deepEqual(list.verses.map((v) => v.verse), [16, 18]);
});

test('an over-long range is clamped to what exists', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);
  // John 3 has 36 verses; asking for 16-99 must report what it actually shows.
  const passage = await engine.lookup('kjv', refLib.parse('John 3:16-99'));
  assert.equal(passage.verses[passage.verses.length - 1].verse, 36);
  assert.equal(passage.reference, 'John 3:16-36');
});

test('a missing passage raises a clear error', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);
  await assert.rejects(
    () => engine.lookup('kjv', refLib.parse('John 99:1')),
    (err) => err.code === 'SCRIPTURE_NOT_FOUND',
  );
  await assert.rejects(
    () => engine.lookup('nope', refLib.parse('John 3:16')),
    (err) => err.code === 'VERSION_UNAVAILABLE',
  );
});

test('navigation walks verses, chapters and book boundaries', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);
  const nav = async (refText, direction, unit = 'verse') => {
    const from = refLib.parse(refText);
    const result = unit === 'chapter'
      ? await engine.navigateChapter('kjv', from, direction)
      : await engine.navigate('kjv', from, direction);
    return result && result.reference;
  };

  assert.equal(await nav('John 3:16', 'next'), 'John 3:17');
  assert.equal(await nav('John 3:17', 'prev'), 'John 3:16');

  // A range moves by its own length.
  assert.equal(await nav('John 3:16-18', 'next'), 'John 3:19-21');

  // Chapter rollover, forwards and backwards.
  assert.equal(await nav('John 3:36', 'next'), 'John 4:1');
  assert.equal(await nav('John 4:1', 'prev'), 'John 3:36');

  // Book rollover.
  assert.equal(await nav('John 1:1', 'prev'), 'Luke 24:53');
  assert.equal(await nav('Luke 24:53', 'next'), 'John 1:1');

  // Whole-chapter movement.
  assert.equal(await nav('Psalm 23', 'next', 'chapter'), 'Psalm 24');
  assert.equal(await nav('Psalm 23', 'prev', 'chapter'), 'Psalm 22');

  // The ends of the Bible stop rather than wrap.
  assert.equal(await nav('Revelation 22:21', 'next'), null);
  assert.equal(await nav('Genesis 1:1', 'prev'), null);
});

test('keyword search finds verses and ranks them', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);

  const results = await engine.search('kjv', 'good shepherd', { limit: 10 });
  assert.ok(results.length > 0);
  assert.ok(results.some((r) => r.reference === 'John 10:11'));

  // Free text that is not a reference falls back to search rather than erroring.
  const resolved = await engine.resolve('kjv', 'good shepherd');
  assert.equal(resolved.kind, 'search');

  const asPassage = await engine.resolve('kjv', 'John 3:16');
  assert.equal(asPassage.kind, 'passage');
});

test('the cache serves repeat lookups', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);
  const passage = refLib.parse('John 3:16');

  await engine.lookup('kjv', passage);
  const before = engine.stats().cache.hits;
  await engine.lookup('kjv', passage);
  assert.equal(engine.stats().cache.hits, before + 1);

  engine.invalidate('kjv');
  assert.equal(engine.stats().cache.size, 0);
});

test('structure queries report real bounds', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { engine } = setup(t);
  assert.equal(engine.chapterCount('kjv', 'JHN'), 21);
  assert.equal(engine.chapterCount('kjv', 'PSA'), 150);
  assert.equal(engine.verseCount('kjv', 'JHN', 3), 36);
  assert.equal(engine.verseCount('kjv', 'PSA', 119), 176);
});

// ── storage ────────────────────────────────────────────────────────────────

test('history de-duplicates and orders newest first', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { db, engine } = setup(t);
  const history = new HistoryStore(db, { limit: 10 });

  const john = await engine.lookup('kjv', refLib.parse('John 3:16'));
  const psalm = await engine.lookup('kjv', refLib.parse('Psalm 23:1'));

  history.record(john);
  history.record(psalm);
  history.record(john); // showing it again moves it up, not a second row

  const list = history.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].reference, 'John 3:16');
  assert.equal(list[1].reference, 'Psalm 23:1');

  assert.equal(history.list({ query: 'Psalm' }).length, 1);
  history.clear();
  assert.equal(history.count(), 0);
});

test('history is trimmed to its limit', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { db, engine } = setup(t);
  const history = new HistoryStore(db, { limit: 5 });
  for (let verse = 1; verse <= 12; verse++) {
    history.record(await engine.lookup('kjv', refLib.make('JHN', 3, verse)));
  }
  assert.equal(history.count(), 5);
  assert.equal(history.list()[0].reference, 'John 3:12');
});

test('favourites toggle and reorder', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { db, engine } = setup(t);
  const favorites = new FavoritesStore(db);

  const john = await engine.lookup('kjv', refLib.parse('John 3:16'));
  const psalm = await engine.lookup('kjv', refLib.parse('Psalm 23:1'));

  assert.equal(favorites.toggle(john).favorite, true);
  assert.equal(favorites.isFavorite(john.refKey, 'kjv'), true);
  assert.equal(favorites.toggle(john).favorite, false);

  favorites.add(john);
  favorites.add(psalm);
  favorites.add(john); // idempotent
  assert.equal(favorites.list().length, 2);

  const ids = favorites.list().map((f) => f.id).reverse();
  const reordered = favorites.reorder(ids);
  assert.equal(reordered[0].reference, 'Psalm 23:1');
});

test('playlists import plain text and reorder', { skip: !haveKjv && 'run: npm run build-kjv' }, (t) => {
  const { db } = setup(t);
  const playlists = new PlaylistStore(db);

  const text = ['1. John 3:16', 'Romans 8:28', 'Psalm 23:1 - kjv', '# a comment', 'not a reference at all'].join('\n');
  const { playlist, skipped } = playlists.import(text, (r) => refLib.parse(r, {}), { name: 'Sunday' });

  assert.equal(playlist.name, 'Sunday');
  assert.equal(playlist.items.length, 3);
  assert.equal(playlist.items[0].reference, 'John 3:16');
  assert.equal(playlist.items[2].versionId, 'kjv', 'a trailing translation is honoured');
  assert.equal(skipped.length, 1);

  const ids = playlist.items.map((i) => i.id).reverse();
  const items = playlists.reorder(playlist.id, ids);
  assert.equal(items[0].reference, 'Psalm 23:1');

  const exported = playlists.export(playlist.id);
  assert.equal(exported.format, 'church-bible-control/playlist');
  assert.equal(exported.items.length, 3);
});

test('templates resolve against the base and protect built-ins', { skip: !haveKjv && 'run: npm run build-kjv' }, (t) => {
  const { db } = setup(t);
  const templates = new TemplateStore(db);

  const list = templates.list();
  assert.ok(list.length >= 4);
  for (const id of ['lower-third', 'fullscreen', 'minimal', 'branded']) {
    assert.ok(list.some((template) => template.id === id), `${id} ships built in`);
  }

  const resolved = templates.resolve('lower-third');
  assert.equal(resolved.builtin, true);
  assert.ok(resolved.config.fontFamily, 'unset keys fall back to the base');
  assert.equal(resolved.config.layout, 'lower-third');

  assert.throws(() => templates.save('lower-third', { name: 'x', config: {} }), /built-in/);
  assert.throws(() => templates.remove('minimal'), /cannot be deleted/);

  const copy = templates.duplicate('lower-third', 'Sunday Service');
  assert.equal(copy.builtin, false);
  templates.save(copy.id, { name: copy.name, config: { ...copy.config, fontSize: '99px' } });
  assert.equal(templates.resolve(copy.id).config.fontSize, '99px');

  // A deleted template must not leave the display unstyled.
  templates.remove(copy.id);
  assert.equal(templates.resolve(copy.id).id, 'lower-third');
});

test('display state separates preview from live', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { db, engine, settings } = setup(t);
  const history = new HistoryStore(db, { limit: 20 });
  const templates = new TemplateStore(db);
  const outputs = new OutputStore(db);
  const state = new DisplayState({ settings, history, templates, outputs });

  const john = await engine.lookup('kjv', refLib.parse('John 3:16'));
  const psalm = await engine.lookup('kjv', refLib.parse('Psalm 23:1'));

  state.setPreview(john);
  assert.equal(state.visible, false, 'previewing does not put scripture on screen');
  assert.equal(state.live, null);
  assert.equal(history.count(), 0, 'previewing is not recorded as shown');

  state.show();
  assert.equal(state.visible, true);
  assert.equal(state.live.reference, 'John 3:16');
  assert.equal(history.count(), 1);

  // Updating while live moves the audience with the operator.
  state.update(psalm);
  assert.equal(state.live.reference, 'Psalm 23:1');
  assert.equal(state.visible, true);

  state.toggleBlank();
  assert.equal(state.blanked, true);
  assert.equal(state.displayState('stream').visible, false, 'blanking hides it on screen');
  assert.ok(state.live, 'but the passage stays loaded');

  state.hide();
  assert.equal(state.visible, false);
  assert.equal(state.blanked, false);
  assert.ok(state.preview, 'hiding keeps the preview loaded');

  state.clear();
  assert.equal(state.preview, null);
  assert.equal(state.live, null);

  state.dispose();
});

test('display state resolves styles per output', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { db, engine, settings } = setup(t);
  const history = new HistoryStore(db, { limit: 20 });
  const templates = new TemplateStore(db);
  const outputs = new OutputStore(db);
  const state = new DisplayState({ settings, history, templates, outputs });

  state.show(await engine.lookup('kjv', refLib.parse('John 3:16')));

  const stream = state.displayState('stream');
  assert.equal(stream.template.id, 'lower-third');
  assert.equal(stream.visible, true);
  assert.ok(stream.style.fontSize);

  // The projector output carries its own template.
  const projector = state.displayState('projector');
  assert.equal(projector.template.id, 'fullscreen');
  assert.equal(projector.style.textAlign, 'center');

  // An unknown output falls back to the stream rather than showing nothing.
  assert.equal(state.displayState('typo').output.id, 'stream');

  // A global toggle overrides the template.
  settings.set('showVerseNumbers', false);
  assert.equal(state.displayState('stream').style.showVerseNumbers, false);

  state.dispose();
});

test('the live text-size multiplier scales the display style', { skip: !haveKjv && 'run: npm run build-kjv' }, async (t) => {
  const { db, engine, settings } = setup(t);
  const history = new HistoryStore(db, { limit: 20 });
  const templates = new TemplateStore(db);
  const outputs = new OutputStore(db);
  const state = new DisplayState({ settings, history, templates, outputs });

  state.show(await engine.lookup('kjv', refLib.parse('John 3:16')));

  const base = state.displayState('stream').style;
  assert.equal(base.fontSize, '42px', 'the built-in template size is unchanged at 1x');

  settings.set('fontScale', 1.5);
  const bigger = state.displayState('stream').style;
  assert.equal(bigger.fontSize, '63px');
  assert.equal(bigger.referenceFontSize, '39px', 'the reference scales with the body text');
  assert.equal(bigger.minFontSize, '33px', 'the auto-fit floor moves too');

  // It must work on a BUILT-IN template without duplicating it - that is the
  // whole point of keeping it out of the template.
  assert.equal(templates.raw('lower-third').builtin, true);
  assert.equal(templates.resolve('lower-third').config.fontSize, '42px', 'the template itself is untouched');

  // And it must survive a template switch.
  settings.set('activeTemplate', 'fullscreen');
  const onFullscreen = state.displayState('stream').style;
  assert.equal(onFullscreen.fontSize, '93px', '62px scaled by 1.5');

  state.dispose();
});

test('the text-size multiplier is clamped and rejects nonsense', () => {
  const { clampScale, scaleLength, MIN_SCALE, MAX_SCALE } = require('../server/display/state');

  assert.equal(clampScale(1), 1);
  assert.equal(clampScale(99), MAX_SCALE);
  assert.equal(clampScale(0.01), MIN_SCALE);
  // Anything that is not a usable number falls back to "no change" rather than
  // blanking the text on a live stream.
  for (const bad of [0, -5, NaN, null, undefined, 'abc', {}]) {
    assert.equal(clampScale(bad), 1, `input: ${String(bad)}`);
  }

  // Units are preserved so a template written in vw or em still scales.
  assert.equal(scaleLength('42px', 2), '84px');
  assert.equal(scaleLength('3.5vw', 2), '7vw');
  assert.equal(scaleLength('1.2em', 1.5), '1.8em');
  assert.equal(scaleLength('42', 2), '84px', 'a bare number is treated as px');
  // Expressions we cannot safely arithmetic on are left alone.
  assert.equal(scaleLength('clamp(1rem, 4vw, 3rem)', 2), 'clamp(1rem, 4vw, 3rem)');
  assert.equal(scaleLength('', 2), '');
  assert.equal(scaleLength(null, 2), null);
});

test('API credentials are encrypted at rest and never listed in the clear', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-secret-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
    } catch {
      /* ignore - the OS will clean the temp directory */
    }
  });

  const dbFile = path.join(dir, 'control.db');
  const db = dbLib.openControlDb(dbFile);
  const secrets = new SecretStore(db, path.join(dir, 'secrets.key'));

  secrets.set('api.bible', 'super-secret-key-1234');
  assert.equal(secrets.get('api.bible'), 'super-secret-key-1234');
  assert.equal(secrets.has('api.bible'), true);

  const listed = secrets.list();
  assert.equal(listed[0].hint, '1234');
  assert.equal(listed[0].key, undefined, 'the plaintext is never in a listing');

  // The stored row must not contain the plaintext.
  const row = db.prepare('SELECT ciphertext FROM api_credentials WHERE provider = ?').get('api.bible');
  assert.ok(!row.ciphertext.includes('super-secret'));
  db.close();

  const raw = fs.readFileSync(dbFile, 'latin1');
  assert.ok(!raw.includes('super-secret-key-1234'), 'the key is not recoverable from the database file');
});
