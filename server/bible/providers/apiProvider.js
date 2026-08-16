'use strict';
/**
 * Translation provider backed by a licensed online Bible API.
 *
 * This is how a church legally uses NIV / NKJV / ESV and similar copyrighted
 * translations: the church holds the licence or API key, the publisher serves
 * the text, and nothing copyrighted is bundled with this plugin
 * (spec section 2).
 *
 * Two API shapes are built in, plus a generic adapter:
 *   api.bible  - API.Bible / Digital Bible Platform (covers many translations,
 *                including several African-language Bibles)
 *   esv        - Crossway's ESV API
 *   custom     - a URL template the administrator supplies
 *
 * Security (spec section 23): the API key never leaves this process. The dock
 * and the display request scripture from the local server; only the local
 * server talks to the publisher.
 */

const { Errors } = require('../../core/errors');
const bookTable = require('../books');
const refLib = require('../reference');
const { normalize, stripMarkup } = require('../text');
const { logger } = require('../../core/logger');

const log = logger('bible:api');

const REQUEST_TIMEOUT_MS = 8000;

/** api.bible uses USFM-ish book codes; ours are already OSIS-compatible. */
const OSIS_TO_APIBIBLE = {
  PSA: 'PSA',
  SNG: 'SNG',
  EZK: 'EZK',
  JOL: 'JOL',
  NAM: 'NAM',
  MRK: 'MRK',
  JHN: 'JHN',
  JAS: 'JAS',
  '1JN': '1JN',
  '2JN': '2JN',
  '3JN': '3JN',
};

const OSIS_TO_ESV = {
  PSA: 'Psalm',
  SNG: 'Song of Solomon',
  EZK: 'Ezekiel',
  JOL: 'Joel',
  NAM: 'Nahum',
  MRK: 'Mark',
  JHN: 'John',
  JAS: 'James',
};

class ApiProvider {
  /**
   * @param {object} record  - `library` row
   * @param {object} deps
   * @param {function(): (string|null)} deps.getApiKey - resolves the decrypted key on demand
   */
  constructor(record, { getApiKey }) {
    this.id = record.id;
    this.record = record;
    this.kind = 'api';
    this.offlineCapable = false;
    this.apiProvider = record.api_provider || 'api.bible';
    this.remoteId = record.api_version_id;
    this.getApiKey = getApiKey;
    this._books = null;
    this._lastFailure = null;
  }

  close() {}

  async isAvailable() {
    try {
      await this._request(this._pingUrl(), {});
      return true;
    } catch {
      return false;
    }
  }

  /**
   * API translations have no local structure table, so fall back to the
   * canonical chapter counts. Navigation still works; a chapter that the remote
   * does not have simply returns SCRIPTURE_NOT_FOUND.
   */
  books() {
    if (!this._books) {
      this._books = bookTable.list(this.id).map((b) => ({
        id: b.id,
        order: b.order,
        name: b.localName,
        localName: b.localName,
        englishName: b.name,
        abbrev: b.id,
        chapters: b.chapters,
      }));
    }
    return this._books;
  }

  chapterCount(bookId) {
    const b = bookTable.byId(bookId);
    return b ? b.chapters : 0;
  }

  /**
   * Unknown without a round trip. Returning null tells the engine to trust the
   * verse numbers it was given rather than clamping them.
   */
  chapterBounds() {
    return null;
  }

  // -- HTTP ---------------------------------------------------------------

  async _request(url, headers) {
    const key = this.getApiKey();
    if (!key) throw Errors.apiKeyInvalid(this.apiProvider);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { headers, signal: controller.signal });
    } catch (err) {
      this._lastFailure = err.message;
      // AbortError, DNS failure, offline - all the same to the operator.
      throw Errors.apiUnavailable(this.apiProvider, err);
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401 || res.status === 403) throw Errors.apiKeyInvalid(this.apiProvider);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw Errors.apiUnavailable(this.apiProvider, new Error(`HTTP ${res.status}`));
    }
    return res.json();
  }

  _pingUrl() {
    if (this.apiProvider === 'esv') return 'https://api.esv.org/v3/passage/text/?q=John+3:16';
    return `https://api.scripture.api.bible/v1/bibles/${encodeURIComponent(this.remoteId)}`;
  }

  _headers() {
    const key = this.getApiKey();
    if (this.apiProvider === 'esv') return { Authorization: `Token ${key}` };
    if (this.apiProvider === 'custom') {
      const h = {};
      const name = this.record.meta?.authHeader || 'Authorization';
      h[name] = (this.record.meta?.authPrefix || '') + key;
      return h;
    }
    return { 'api-key': key };
  }

  // -- Retrieval ----------------------------------------------------------

  /**
   * Fetch a passage. Async, unlike the local provider - the engine awaits both
   * uniformly so a slow network can never block OBS's UI thread
   * (spec section 22).
   */
  async fetchAsync(passage) {
    switch (this.apiProvider) {
      case 'esv':
        return this._fetchEsv(passage);
      case 'custom':
        return this._fetchCustom(passage);
      default:
        return this._fetchApiBible(passage);
    }
  }

  async _fetchApiBible(passage) {
    const out = [];
    for (const seg of passage.segments) {
      const range = this._apiBibleRange(passage.bookId, seg);
      const url =
        `https://api.scripture.api.bible/v1/bibles/${encodeURIComponent(this.remoteId)}/passages/${encodeURIComponent(range)}` +
        '?content-type=json&include-notes=false&include-titles=false&include-verse-numbers=true&include-chapter-numbers=false';

      const body = await this._request(url, this._headers());
      if (!body || !body.data) continue;
      out.push(...this._parseApiBibleContent(body.data, passage.bookId));
    }
    if (!out.length) {
      throw Errors.scriptureNotFound(refLib.format(passage), this.record.abbrev || this.id);
    }
    return out;
  }

  _apiBibleRange(bookId, seg) {
    const code = OSIS_TO_APIBIBLE[bookId] || bookId;
    if (seg.startVerse === null) {
      return seg.endChapter !== seg.startChapter
        ? `${code}.${seg.startChapter}-${code}.${seg.endChapter}`
        : `${code}.${seg.startChapter}`;
    }
    const start = `${code}.${seg.startChapter}.${seg.startVerse}`;
    const end = `${code}.${seg.endChapter}.${seg.endVerse ?? seg.startVerse}`;
    return start === end ? start : `${start}-${end}`;
  }

  /** api.bible returns a nested content tree; flatten it to verse rows. */
  _parseApiBibleContent(data, bookId) {
    const rows = [];
    let current = null;

    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node.attrs && node.attrs.verseId) {
        // verseId looks like "JHN.3.16"
        const parts = String(node.attrs.verseId).split('.');
        const chapter = Number(parts[1]);
        const verse = Number(parts[2]);
        if (Number.isInteger(chapter) && Number.isInteger(verse)) {
          current = rows.find((r) => r.chapter === chapter && r.verse === verse);
          if (!current) {
            current = { bookId, chapter, verse, text: '' };
            rows.push(current);
          }
        }
      }
      if (node.type === 'text' && typeof node.text === 'string' && current) {
        current.text += node.text;
      }
      if (node.items) walk(node.items);
      if (node.content && typeof node.content !== 'string') walk(node.content);
    };

    walk(data.content);

    // Some Bibles return a flat HTML string instead of a content tree.
    if (!rows.length && typeof data.content === 'string') {
      return this._parseVerseMarkup(data.content, bookId, data.id);
    }

    return rows.map((r) => ({ ...r, text: normalize(stripMarkup(r.text)) })).filter((r) => r.text);
  }

  /** Fallback: split an HTML blob on verse-number spans. */
  _parseVerseMarkup(html, bookId, passageId) {
    const startChapter = Number(String(passageId || '').split('.')[1]) || 1;
    const rows = [];
    const re = /<span[^>]*class="v"[^>]*>\s*(\d+)\s*<\/span>([\s\S]*?)(?=<span[^>]*class="v"|$)/g;
    let m;
    while ((m = re.exec(html))) {
      const text = normalize(stripMarkup(m[2]));
      if (text) rows.push({ bookId, chapter: startChapter, verse: Number(m[1]), text });
    }
    if (!rows.length) {
      const text = normalize(stripMarkup(html));
      if (text) rows.push({ bookId, chapter: startChapter, verse: 1, text });
    }
    return rows;
  }

  async _fetchEsv(passage) {
    const name = OSIS_TO_ESV[passage.bookId] || (bookTable.byId(passage.bookId) || {}).name;
    const q = refLib.format(passage, { bookName: name });
    const url =
      `https://api.esv.org/v3/passage/text/?q=${encodeURIComponent(q)}` +
      '&include-passage-references=false&include-verse-numbers=true&include-first-verse-numbers=true' +
      '&include-footnotes=false&include-headings=false&include-short-copyright=false&indent-paragraphs=0';

    const body = await this._request(url, this._headers());
    if (!body || !body.passages || !body.passages.length) {
      throw Errors.scriptureNotFound(q, this.record.abbrev || this.id);
    }

    // ESV text mode marks verses as "[16] For God so loved...".
    const rows = [];
    const blob = body.passages.join('\n');
    const re = /\[(\d+)\]\s*([\s\S]*?)(?=\[\d+\]|$)/g;
    let m;
    const chapter = passage.start.chapter;
    while ((m = re.exec(blob))) {
      const text = normalize(m[2].replace(/\s+/g, ' ').trim());
      if (text) rows.push({ bookId: passage.bookId, chapter, verse: Number(m[1]), text });
    }
    if (!rows.length) {
      rows.push({
        bookId: passage.bookId,
        chapter,
        verse: passage.start.verse || 1,
        text: normalize(blob.replace(/\s+/g, ' ').trim()),
      });
    }
    return rows;
  }

  /**
   * Generic adapter. The administrator supplies a URL template using
   * {book} {chapter} {verse} {endVerse} {version} placeholders and tells us
   * where the verse array lives in the response.
   */
  async _fetchCustom(passage) {
    const meta = this.record.meta || {};
    if (!meta.urlTemplate) throw Errors.badRequest('This custom Bible source has no URL template configured.');

    const seg = passage.segments[0];
    const url = meta.urlTemplate
      .replace('{version}', encodeURIComponent(this.remoteId || ''))
      .replace('{book}', encodeURIComponent(passage.bookId))
      .replace('{bookName}', encodeURIComponent((bookTable.byId(passage.bookId) || {}).name || ''))
      .replace('{chapter}', String(seg.startChapter))
      .replace('{verse}', String(seg.startVerse ?? 1))
      .replace('{endVerse}', String(seg.endVerse ?? seg.startVerse ?? 1));

    const body = await this._request(url, this._headers());
    if (!body) throw Errors.scriptureNotFound(refLib.format(passage), this.record.abbrev || this.id);

    const arrayPath = meta.versesPath || 'verses';
    const list = arrayPath.split('.').reduce((acc, k) => (acc ? acc[k] : undefined), body);
    if (!Array.isArray(list)) {
      throw Errors.apiUnavailable(this.apiProvider, new Error(`no verse array at "${arrayPath}"`));
    }

    const vKey = meta.verseKey || 'verse';
    const tKey = meta.textKey || 'text';
    return list
      .map((row) => ({
        bookId: passage.bookId,
        chapter: Number(row[meta.chapterKey || 'chapter'] ?? seg.startChapter),
        verse: Number(row[vKey]),
        text: normalize(stripMarkup(String(row[tKey] ?? ''))),
      }))
      .filter((r) => r.text && Number.isInteger(r.verse));
  }

  /** API keyword search - supported by api.bible only. */
  async searchAsync(query, { limit = 40 } = {}) {
    if (this.apiProvider !== 'api.bible') return [];
    const url =
      `https://api.scripture.api.bible/v1/bibles/${encodeURIComponent(this.remoteId)}/search` +
      `?query=${encodeURIComponent(query)}&limit=${limit}&sort=relevance`;
    const body = await this._request(url, this._headers());
    if (!body || !body.data || !Array.isArray(body.data.verses)) return [];
    return body.data.verses.map((v) => {
      const parts = String(v.id).split('.');
      return {
        bookId: parts[0],
        chapter: Number(parts[1]),
        verse: Number(parts[2]),
        text: normalize(stripMarkup(v.text || '')),
        score: 0,
      };
    });
  }

  stats() {
    return { verses: null, books: 66, remote: true, lastFailure: this._lastFailure };
  }
}

/**
 * List the Bibles a key can actually reach.
 *
 * Without this an administrator has to hunt down an opaque identifier like
 * "de4e12af7f28f599-02" in a provider's web console before they can add a
 * translation. Asking a church volunteer to do that ten minutes before a
 * service is not a workable design.
 *
 * @param {string} provider  'api.bible' | 'esv' | 'custom'
 * @param {string} apiKey
 * @returns {Promise<Array<{id,name,abbrev,language,languageName}>>}
 */
async function fetchCatalog(provider, apiKey) {
  if (!apiKey) throw Errors.apiKeyInvalid(provider);

  if (provider === 'esv') {
    // Crossway serves exactly one translation, so there is nothing to list.
    // Verify the key works and return the single entry.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetch('https://api.esv.org/v3/passage/text/?q=John+3:16', {
        headers: { Authorization: `Token ${apiKey}` },
        signal: controller.signal,
      });
    } catch (err) {
      throw Errors.apiUnavailable('esv', err);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw Errors.apiKeyInvalid('esv');
    if (!res.ok) throw Errors.apiUnavailable('esv', new Error(`HTTP ${res.status}`));

    return [
      {
        id: 'esv',
        name: 'English Standard Version',
        abbrev: 'ESV',
        language: 'en',
        languageName: 'English',
      },
    ];
  }

  if (provider !== 'api.bible') {
    throw Errors.badRequest('This provider does not publish a list of available Bibles.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch('https://api.scripture.api.bible/v1/bibles', {
      headers: { 'api-key': apiKey },
      signal: controller.signal,
    });
  } catch (err) {
    throw Errors.apiUnavailable('api.bible', err);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401 || res.status === 403) throw Errors.apiKeyInvalid('api.bible');
  if (!res.ok) throw Errors.apiUnavailable('api.bible', new Error(`HTTP ${res.status}`));

  const body = await res.json();
  const list = Array.isArray(body && body.data) ? body.data : [];

  return list
    .map((bible) => {
      const language = bible.language || {};
      return {
        id: bible.id,
        name: bible.name || bible.nameLocal || bible.abbreviation,
        abbrev: bible.abbreviation || bible.abbreviationLocal || '',
        language: (language.id || 'en').slice(0, 5),
        languageName: language.name || null,
        description: bible.description || null,
        copyright: bible.copyright || null,
      };
    })
    .sort((a, b) => {
      // Twi and other Ghanaian languages first - that is what this church is
      // most likely hunting for in a long catalogue.
      const rank = (entry) => (/twi|akan|akuapem|asante|fante|ga|ewe|dagbani/i.test(`${entry.languageName} ${entry.name}`) ? 0 : 1);
      return rank(a) - rank(b) || String(a.name).localeCompare(String(b.name));
    });
}

module.exports = { ApiProvider, fetchCatalog };
