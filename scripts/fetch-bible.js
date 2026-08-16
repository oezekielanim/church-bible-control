#!/usr/bin/env node
'use strict';
/**
 * Build a bundled public-domain Bible from an upstream source.
 *
 *   node scripts/fetch-bible.js kjv
 *
 * Output is written to bibles/<id>.json in Bible Control's compact canonical
 * format, which the first-run seeder imports into a SQLite database.
 *
 * ONLY public-domain translations belong here. Copyrighted translations
 * (NIV, NKJV, ESV, and the Akuapem Twi Bible) must be added by the church
 * through Bible Library > Import or an API key - see docs/LICENSING.md.
 */

const fs = require('node:fs');
const path = require('node:path');
const bookTable = require('../server/bible/books');

const OUT_DIR = path.resolve(__dirname, '..', 'bibles');

const SOURCES = {
  kjv: {
    id: 'kjv',
    name: 'King James Version',
    abbrev: 'KJV',
    language: 'en',
    languageName: 'English',
    licence: 'public-domain',
    copyright: 'Public domain. In the United Kingdom the KJV is subject to Crown copyright; see docs/LICENSING.md.',
    attribution: 'King James Version (1769 Blayney edition), public domain.',
    /** One JSON file per book, keyed by English book name. */
    url: (book) => `https://raw.githubusercontent.com/aruljohn/Bible-kjv/master/${encodeURIComponent(book)}.json`,
    // Upstream strips every space: "1 Samuel" -> "1Samuel",
    // "Song of Solomon" -> "SongofSolomon" (note the lowercase joining words).
    fileName: (book) => book.replace(/\s+/g, ''),
  },
};

async function fetchJson(url, attempt = 1) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 500 * attempt));
      return fetchJson(url, attempt + 1);
    }
    throw new Error(`${url}: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

async function build(key) {
  const source = SOURCES[key];
  if (!source) {
    console.error(`Unknown source "${key}". Available: ${Object.keys(SOURCES).join(', ')}`);
    process.exit(1);
  }

  console.log(`Building ${source.name} (${source.abbrev})`);
  const books = [];
  let totalVerses = 0;

  for (const book of bookTable.BOOKS) {
    const remote = source.fileName(book.name);
    process.stdout.write(`  ${book.name.padEnd(20)}`);

    let data;
    try {
      data = await fetchJson(source.url(remote));
    } catch (err) {
      console.log(`FAILED  ${err.message}`);
      process.exitCode = 1;
      continue;
    }

    const chapters = (data.chapters || []).map((ch) =>
      (ch.verses || []).map((v) => String(v.text || '').replace(/\s+/g, ' ').trim()),
    );
    const verses = chapters.reduce((n, c) => n + c.length, 0);
    totalVerses += verses;

    books.push({ id: book.id, name: book.name, chapters });
    console.log(`${String(chapters.length).padStart(3)} ch  ${String(verses).padStart(5)} v`);
  }

  const out = {
    id: source.id,
    name: source.name,
    abbrev: source.abbrev,
    language: source.language,
    languageName: source.languageName,
    licence: source.licence,
    copyright: source.copyright,
    attribution: source.attribution,
    books,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${source.id}.json`);
  fs.writeFileSync(file, JSON.stringify(out), 'utf8');

  const mb = (fs.statSync(file).size / 1024 / 1024).toFixed(1);
  console.log(`\nWrote ${file}`);
  console.log(`${books.length} books, ${totalVerses.toLocaleString()} verses, ${mb} MB`);
}

build(process.argv[2] || 'kjv').catch((err) => {
  console.error(err);
  process.exit(1);
});
