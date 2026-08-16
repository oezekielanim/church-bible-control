'use strict';
/**
 * Offline translation provider backed by a single SQLite file.
 *
 * This is the path that must never fail: a church with no internet on a Sunday
 * morning still gets scripture on screen. Every query here is synchronous,
 * prepared once, and bounded - no chapter lookup touches more than a few
 * hundred rows.
 */

const dbLib = require('../../storage/db');
const bookTable = require('../books');
const { fold, buildMatchQuery } = require('../text');
const { Errors } = require('../../core/errors');
const { logger } = require('../../core/logger');

const log = logger('bible:local');

/**
 * Verses are addressed by a single sortable integer so a cross-chapter range
 * ("John 3:16-4:2") is one indexed BETWEEN instead of three OR'd predicates.
 * 1000 is comfortably above the longest chapter in any versification we support
 * (Psalm 119 has 176 verses).
 */
const VERSE_STRIDE = 1000;
const posKey = (chapter, verse) => chapter * VERSE_STRIDE + verse;

class LocalSqliteProvider {
  /**
   * @param {object} record - the `library` row for this translation
   * @param {string} file   - absolute path to the translation database
   */
  constructor(record, file) {
    this.id = record.id;
    this.record = record;
    this.file = file;
    this.kind = 'local';
    this.offlineCapable = true;
    this.db = null;
    this.stmts = null;
    this._books = null;
  }

  /** Opened lazily so 12 installed translations do not mean 12 open handles. */
  _ensureOpen() {
    if (this.db) return;
    this.db = dbLib.open(this.file, { readonly: true, create: false });

    const schema = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    if (!schema) throw Errors.databaseCorrupt(this.id, 'missing meta.schema_version');

    this.stmts = {
      range: this.db.prepare(`
        SELECT book_id, chapter, verse, text
        FROM verses
        WHERE book_id = ?
          AND chapter BETWEEN ? AND ?
          AND (chapter * ${VERSE_STRIDE} + verse) BETWEEN ? AND ?
        ORDER BY chapter, verse
      `),
      bounds: this.db.prepare(
        'SELECT first_verse, last_verse FROM chapter_bounds WHERE book_id = ? AND chapter = ?',
      ),
      chapterCount: this.db.prepare('SELECT chapters FROM books WHERE id = ?'),
      books: this.db.prepare('SELECT id, ord, name, abbrev, chapters FROM books ORDER BY ord'),
      search: this.db.prepare(`
        SELECT v.book_id, v.chapter, v.verse, v.text, bm25(verses_fts) AS score
        FROM verses_fts
        JOIN verses v ON v.id = verses_fts.rowid
        WHERE verses_fts MATCH ?
        ORDER BY score
        LIMIT ?
      `),
      searchInBook: this.db.prepare(`
        SELECT v.book_id, v.chapter, v.verse, v.text, bm25(verses_fts) AS score
        FROM verses_fts
        JOIN verses v ON v.id = verses_fts.rowid
        WHERE verses_fts MATCH ? AND v.book_id = ?
        ORDER BY score
        LIMIT ?
      `),
    };

    // Book names as printed in THIS translation feed the parser, so an operator
    // can type "Yohane" the moment a Twi Bible is installed.
    const local = {};
    for (const b of this.stmts.books.all()) local[b.id] = b.name;
    bookTable.setLocalNames(this.id, local);

    log.debug(`opened ${this.id} (${this.file})`);
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        /* ignore */
      }
      this.db = null;
      this.stmts = null;
    }
  }

  /** Always true - the file is on disk. */
  async isAvailable() {
    return true;
  }

  books() {
    this._ensureOpen();
    if (!this._books) {
      this._books = this.stmts.books.all().map((b) => ({
        id: b.id,
        order: b.ord,
        name: b.name,
        localName: b.name,
        englishName: (bookTable.byId(b.id) || {}).name || b.name,
        abbrev: b.abbrev,
        chapters: b.chapters,
      }));
    }
    return this._books;
  }

  /** Number of chapters this translation actually contains for a book. */
  chapterCount(bookId) {
    this._ensureOpen();
    const row = this.stmts.chapterCount.get(bookId);
    return row ? row.chapters : 0;
  }

  /** Real first/last verse for a chapter, or null when the chapter is absent. */
  chapterBounds(bookId, chapter) {
    this._ensureOpen();
    const row = this.stmts.bounds.get(bookId, chapter);
    return row ? { first: row.first_verse, last: row.last_verse } : null;
  }

  /**
   * Fetch the verses of a passage, in order, de-duplicated across overlapping
   * comma segments.
   * @returns {Array<{bookId,chapter,verse,text}>}
   */
  fetch(passage) {
    this._ensureOpen();
    const out = [];
    const seen = new Set();

    for (const seg of passage.segments) {
      const startChapter = seg.startChapter;
      const endChapter = seg.endChapter ?? seg.startChapter;

      // A null verse means "the whole chapter", so widen to the stride bounds.
      const from = posKey(startChapter, seg.startVerse ?? 0);
      const to = posKey(endChapter, seg.endVerse ?? VERSE_STRIDE - 1);

      const rows = this.stmts.range.all(passage.bookId, startChapter, endChapter, from, to);
      for (const r of rows) {
        const k = `${r.chapter}:${r.verse}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ bookId: r.book_id, chapter: r.chapter, verse: r.verse, text: r.text });
      }
    }
    return out;
  }

  /**
   * Keyword search across the translation (spec section 24 groundwork, and the
   * fallback when the search box does not parse as a reference).
   */
  search(query, { limit = 40, bookId = null } = {}) {
    this._ensureOpen();
    const folded = buildMatchQuery(query, { prefix: true });
    if (!folded) return [];
    // Restrict MATCH to the folded column so an ASCII query hits Twi text.
    const expr = `folded : (${folded})`;
    let rows;
    try {
      rows = bookId
        ? this.stmts.searchInBook.all(expr, bookId, limit)
        : this.stmts.search.all(expr, limit);
    } catch (err) {
      // A malformed MATCH must never surface as a crash mid-service.
      log.warn(`search failed for ${JSON.stringify(query)}:`, err.message);
      return [];
    }
    return rows.map((r) => ({
      bookId: r.book_id,
      chapter: r.chapter,
      verse: r.verse,
      text: r.text,
      score: r.score,
    }));
  }

  /** Statistics for the Bible Library screen. */
  stats() {
    this._ensureOpen();
    const v = this.db.prepare('SELECT COUNT(*) n FROM verses').get();
    const b = this.db.prepare('SELECT COUNT(*) n FROM books').get();
    return { verses: v.n, books: b.n };
  }
}

module.exports = { LocalSqliteProvider, posKey, VERSE_STRIDE, fold };
