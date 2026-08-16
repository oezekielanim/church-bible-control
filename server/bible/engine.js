'use strict';
/**
 * Bible Engine (spec section 19).
 *
 * The single entry point for anything that needs scripture: the dock, the REST
 * API, Presentation Mode, the remote. It owns reference resolution, retrieval
 * across provider kinds, navigation and caching, and it always returns the same
 * shape regardless of whether the text came from a local file or a licensed API.
 *
 * Every public method is async. Local lookups resolve on the microtask queue
 * (no I/O wait), API lookups actually await the network - callers never need to
 * know which, and the OBS UI thread is never blocked either way
 * (spec section 22).
 */

const refLib = require('./reference');
const bookTable = require('./books');
const { LruCache } = require('./cache');
const { Errors, AppError } = require('../core/errors');
const { logger } = require('../core/logger');

const log = logger('engine');

class BibleEngine {
  constructor({ registry, cacheSize = 500 }) {
    this.registry = registry;
    this.cache = new LruCache(cacheSize);
  }

  // -- metadata -----------------------------------------------------------

  versions({ includeDisabled = false } = {}) {
    return this.registry.list({ includeDisabled });
  }

  /** Books as this translation names them. */
  books(versionId) {
    const provider = this.registry.provider(versionId);
    return provider.books();
  }

  /** Chapter count for the Chapter dropdown. */
  chapterCount(versionId, bookId) {
    const provider = this.registry.provider(versionId);
    const n = provider.chapterCount(bookId);
    if (n) return n;
    const canonical = bookTable.byId(bookId);
    return canonical ? canonical.chapters : 0;
  }

  /** Verse count for the Verse dropdown; null when the provider cannot say. */
  verseCount(versionId, bookId, chapter) {
    const provider = this.registry.provider(versionId);
    const bounds = provider.chapterBounds(bookId, chapter);
    return bounds ? bounds.last : null;
  }

  /** Autocomplete for the search box (spec section 3). */
  suggest(fragment, { versionId = null, limit = 8 } = {}) {
    return bookTable.suggest(fragment, { versionId, limit });
  }

  // -- retrieval ----------------------------------------------------------

  /**
   * Resolve free text into a displayed passage.
   *
   * If the text parses as a reference we go straight to that passage. If it
   * does not, we fall back to a keyword search and return the candidates so the
   * dock can offer them - typing "good shepherd" should not be a dead end.
   *
   * @returns {{kind:'passage', passage:object} | {kind:'search', results:Array}}
   */
  async resolve(versionId, query, ctx = {}) {
    let parsed = null;
    try {
      parsed = refLib.parse(query, ctx);
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'INVALID_REFERENCE') throw err;
    }

    if (parsed) {
      const passage = await this.lookup(versionId, parsed);
      return { kind: 'passage', passage };
    }

    const results = await this.search(versionId, query, { limit: 25 });
    if (!results.length) throw Errors.invalidReference(query);
    return { kind: 'search', results, query };
  }

  /**
   * Fetch a parsed passage from a translation.
   * @param {string} versionId
   * @param {object} parsed - from reference.parse()/make()
   * @returns {Promise<object>} the display payload
   */
  async lookup(versionId, parsed) {
    const provider = this.registry.provider(versionId);
    const cacheKey = `${versionId}|${refLib.key(parsed)}`;

    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const verses = await this._fetch(provider, parsed);
    if (!verses.length) {
      throw Errors.scriptureNotFound(
        refLib.format(parsed, { versionId }),
        provider.record.abbrev || versionId,
      );
    }

    const payload = this._payload(provider, parsed, verses);
    this.cache.set(cacheKey, payload);
    return payload;
  }

  /** Uniform call across the sync local provider and the async API provider. */
  async _fetch(provider, parsed) {
    if (typeof provider.fetchAsync === 'function') return provider.fetchAsync(parsed);
    return provider.fetch(parsed);
  }

  /**
   * Build the wire payload. This exact shape is what the dock renders in the
   * preview and what the display source renders on stream, so the two can never
   * disagree about what is live.
   */
  _payload(provider, parsed, verses) {
    const record = provider.record;
    const versionId = provider.id;

    // Snap the passage to what actually came back. Asking for John 3:16-99 in a
    // chapter with 36 verses should show, and report, "John 3:16-36".
    const first = verses[0];
    const last = verses[verses.length - 1];
    const actual = parsed.chapterOnly
      ? parsed
      : refLib.build(
          parsed.bookId,
          parsed.segments.length > 1
            ? parsed.segments
            : [
                {
                  startChapter: first.chapter,
                  startVerse: first.verse,
                  endChapter: last.chapter,
                  endVerse: last.verse,
                },
              ],
          false,
        );

    const bookName = bookTable.displayName(parsed.bookId, versionId);
    const canonical = bookTable.byId(parsed.bookId);

    return {
      versionId,
      versionName: record.name,
      versionAbbrev: record.abbrev,
      language: record.language,
      languageName: record.language_name || null,
      direction: record.direction || 'ltr',
      copyright: record.copyright || null,
      attribution: record.attribution || null,

      bookId: parsed.bookId,
      bookName,
      bookNameEnglish: canonical ? canonical.name : parsed.bookId,

      reference: refLib.format(actual, { versionId }),
      referenceEnglish: refLib.format(actual),
      refKey: refLib.key(actual),

      passage: actual,
      chapterOnly: Boolean(parsed.chapterOnly),
      singleVerse: refLib.isSingleVerse(actual),

      verses: verses.map((v) => ({ chapter: v.chapter, verse: v.verse, text: v.text })),
      verseCount: verses.length,
    };
  }

  // -- search -------------------------------------------------------------

  async search(versionId, query, { limit = 40, bookId = null } = {}) {
    const provider = this.registry.provider(versionId);
    const rows =
      typeof provider.searchAsync === 'function'
        ? await provider.searchAsync(query, { limit, bookId })
        : provider.search(query, { limit, bookId });

    return rows.map((r) => {
      const passage = refLib.make(r.bookId, r.chapter, r.verse);
      return {
        versionId,
        bookId: r.bookId,
        chapter: r.chapter,
        verse: r.verse,
        text: r.text,
        reference: refLib.format(passage, { versionId }),
        refKey: refLib.key(passage),
      };
    });
  }

  // -- navigation (spec section 4) ----------------------------------------

  /**
   * Move to the adjacent verse or passage.
   *
   * Behaviour chosen to match how an operator actually follows a preacher:
   *  - A whole chapter moves a whole chapter.
   *  - A single verse moves one verse.
   *  - A range moves by its own length, so John 3:16-18 -> John 3:19-21.
   * All three roll across chapter and book boundaries.
   *
   * @param {'next'|'prev'} direction
   */
  async navigate(versionId, current, direction) {
    const parsed = current.passage || current;
    if (parsed.chapterOnly) return this.navigateChapter(versionId, parsed, direction);

    const provider = this.registry.provider(versionId);
    const seg = direction === 'next' ? parsed.segments[parsed.segments.length - 1] : parsed.segments[0];

    // Span is only meaningful inside one chapter; cross-chapter ranges step by 1.
    const span =
      seg.startChapter === seg.endChapter && seg.startVerse !== null && seg.endVerse !== null
        ? Math.max(1, seg.endVerse - seg.startVerse + 1)
        : 1;

    if (direction === 'next') {
      const chapter = seg.endChapter;
      const from = (seg.endVerse ?? 0) + 1;
      const bounds = provider.chapterBounds(parsed.bookId, chapter);

      if (!bounds || from <= bounds.last) {
        const to = bounds ? Math.min(bounds.last, from + span - 1) : from + span - 1;
        const candidate = refLib.make(parsed.bookId, chapter, from, to);
        const found = await this._tryLookup(versionId, candidate);
        if (found) return found;
      }
      return this._firstOfNextChapter(versionId, parsed.bookId, chapter, span);
    }

    const chapter = seg.startChapter;
    const to = (seg.startVerse ?? 1) - 1;
    if (to >= 1) {
      const bounds = provider.chapterBounds(parsed.bookId, chapter);
      const from = Math.max(bounds ? bounds.first : 1, to - span + 1);
      const candidate = refLib.make(parsed.bookId, chapter, from, to);
      const found = await this._tryLookup(versionId, candidate);
      if (found) return found;
    }
    return this._lastOfPrevChapter(versionId, parsed.bookId, chapter, span);
  }

  /** Whole-chapter movement, rolling across books. */
  async navigateChapter(versionId, current, direction) {
    const parsed = current.passage || current;
    const bookId = parsed.bookId;
    const chapter = direction === 'next' ? parsed.end.chapter + 1 : parsed.start.chapter - 1;
    const total = this.chapterCount(versionId, bookId);

    if (chapter >= 1 && chapter <= total) {
      const found = await this._tryLookup(versionId, refLib.make(bookId, chapter));
      if (found) return found;
    }

    const neighbour = direction === 'next' ? bookTable.next(bookId) : bookTable.prev(bookId);
    if (!neighbour) return null; // at Genesis 1 or Revelation 22 - stay put

    const target =
      direction === 'next' ? 1 : Math.max(1, this.chapterCount(versionId, neighbour.id) || neighbour.chapters);
    return this._tryLookup(versionId, refLib.make(neighbour.id, target));
  }

  async _firstOfNextChapter(versionId, bookId, chapter, span) {
    const total = this.chapterCount(versionId, bookId);
    if (chapter + 1 <= total) {
      const found = await this._tryLookup(versionId, refLib.make(bookId, chapter + 1, 1, span));
      if (found) return found;
    }
    const nextBook = bookTable.next(bookId);
    if (!nextBook) return null;
    return this._tryLookup(versionId, refLib.make(nextBook.id, 1, 1, span));
  }

  /**
   * Step back into the previous chapter. When the provider cannot report verse
   * bounds (API translations), fetch the whole chapter and take its tail -
   * one extra request, but navigation stays correct rather than guessing.
   */
  async _lastOfPrevChapter(versionId, bookId, chapter, span) {
    let targetBook = bookId;
    let targetChapter = chapter - 1;

    if (targetChapter < 1) {
      const prevBook = bookTable.prev(bookId);
      if (!prevBook) return null;
      targetBook = prevBook.id;
      targetChapter = this.chapterCount(versionId, targetBook) || prevBook.chapters;
    }

    const provider = this.registry.provider(versionId);
    const bounds = provider.chapterBounds(targetBook, targetChapter);
    if (bounds) {
      const from = Math.max(bounds.first, bounds.last - span + 1);
      return this._tryLookup(versionId, refLib.make(targetBook, targetChapter, from, bounds.last));
    }

    const whole = await this._tryLookup(versionId, refLib.make(targetBook, targetChapter));
    if (!whole || !whole.verses.length) return null;
    const tail = whole.verses.slice(-span);
    return this.lookup(
      versionId,
      refLib.make(targetBook, targetChapter, tail[0].verse, tail[tail.length - 1].verse),
    );
  }

  /** Lookup that answers null instead of throwing when a passage is absent. */
  async _tryLookup(versionId, parsed) {
    try {
      return await this.lookup(versionId, parsed);
    } catch (err) {
      if (err instanceof AppError && err.code === 'SCRIPTURE_NOT_FOUND') return null;
      throw err;
    }
  }

  // -- translation switching (spec section 12) ----------------------------

  /**
   * Same passage, different translation. Book ids are canonical, so this holds
   * even when the two Bibles print entirely different book names.
   */
  async switchVersion(newVersionId, current) {
    const parsed = current.passage || current;
    return this.lookup(newVersionId, parsed);
  }

  // -- diagnostics --------------------------------------------------------

  stats() {
    return {
      cache: this.cache.stats(),
      versions: this.registry.list({ includeDisabled: true }).length,
      openProviders: this.registry.providers.size,
    };
  }

  invalidate(versionId) {
    if (versionId) this.cache.invalidateVersion(versionId);
    else this.cache.clear();
  }
}

module.exports = { BibleEngine };
