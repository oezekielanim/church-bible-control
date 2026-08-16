'use strict';
/**
 * Scripture history and favourites (spec section 10).
 *
 * History records what actually went on screen, not what was previewed - the
 * list is a service record as much as a convenience, and an operator scanning
 * it mid-service needs it to mean "this was live".
 */

const refLib = require('../bible/reference');

const PREVIEW_CHARS = 140;

class HistoryStore {
  constructor(db, { limit = 200 } = {}) {
    this.db = db;
    this.limit = limit;
  }

  /**
   * Record a displayed passage.
   *
   * Re-showing the same passage in the same translation moves the existing
   * entry to the top rather than adding a duplicate, so the list stays useful
   * when an operator toggles a verse on and off during a sermon.
   */
  record(payload, { origin = 'dock' } = {}) {
    if (!payload || !payload.refKey) return null;

    const preview = (payload.verses || [])
      .map((v) => v.text)
      .join(' ')
      .slice(0, PREVIEW_CHARS);

    const now = Date.now();
    this.db.prepare('DELETE FROM history WHERE ref_key = ? AND version_id = ?').run(payload.refKey, payload.versionId);
    const info = this.db
      .prepare(
        `INSERT INTO history(ref_key, reference, version_id, passage_json, preview, shown_at, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        payload.refKey,
        payload.reference,
        payload.versionId,
        JSON.stringify(payload.passage),
        preview,
        now,
        origin,
      );

    this._trim();
    return { id: Number(info.lastInsertRowid), shownAt: now };
  }

  _trim() {
    this.db
      .prepare(
        `DELETE FROM history WHERE id NOT IN (
           SELECT id FROM history ORDER BY shown_at DESC LIMIT ?
         )`,
      )
      .run(this.limit);
  }

  /**
   * Recent entries, newest first.
   * @param {object} opts
   * @param {string} [opts.query] - filter by reference text (spec: search history)
   */
  list({ limit = 50, offset = 0, query = null, versionId = null } = {}) {
    const where = [];
    const params = [];
    if (query) {
      where.push('(reference LIKE ? OR preview LIKE ?)');
      params.push(`%${query}%`, `%${query}%`);
    }
    if (versionId) {
      where.push('version_id = ?');
      params.push(versionId);
    }
    const sql =
      `SELECT id, ref_key, reference, version_id, passage_json, preview, shown_at, origin FROM history` +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ` ORDER BY shown_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return this.db.prepare(sql).all(...params).map(hydrate);
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM history WHERE id = ?').get(id);
    return row ? hydrate(row) : null;
  }

  remove(id) {
    this.db.prepare('DELETE FROM history WHERE id = ?').run(id);
    return { removed: id };
  }

  clear() {
    this.db.exec('DELETE FROM history');
    return { cleared: true };
  }

  count() {
    return this.db.prepare('SELECT COUNT(*) n FROM history').get().n;
  }
}

class FavoritesStore {
  constructor(db) {
    this.db = db;
  }

  /** Pin a passage. Idempotent - pinning twice keeps one entry. */
  add(payload, { label = null } = {}) {
    if (!payload || !payload.refKey) return null;
    const maxPos = this.db.prepare('SELECT COALESCE(MAX(position), 0) p FROM favorites').get().p;

    this.db
      .prepare(
        `INSERT INTO favorites(ref_key, reference, version_id, passage_json, label, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(ref_key, version_id) DO UPDATE SET
           label = COALESCE(excluded.label, favorites.label),
           reference = excluded.reference`,
      )
      .run(
        payload.refKey,
        payload.reference,
        payload.versionId,
        JSON.stringify(payload.passage),
        label,
        maxPos + 1,
        Date.now(),
      );

    return this.find(payload.refKey, payload.versionId);
  }

  find(refKey, versionId) {
    const row = this.db.prepare('SELECT * FROM favorites WHERE ref_key = ? AND version_id = ?').get(refKey, versionId);
    return row ? hydrate(row) : null;
  }

  isFavorite(refKey, versionId) {
    return Boolean(this.db.prepare('SELECT 1 FROM favorites WHERE ref_key = ? AND version_id = ?').get(refKey, versionId));
  }

  /** Pin/unpin in one call - what the star button in the dock needs. */
  toggle(payload) {
    if (this.isFavorite(payload.refKey, payload.versionId)) {
      this.removeByRef(payload.refKey, payload.versionId);
      return { favorite: false };
    }
    this.add(payload);
    return { favorite: true };
  }

  list() {
    return this.db.prepare('SELECT * FROM favorites ORDER BY position, created_at').all().map(hydrate);
  }

  remove(id) {
    this.db.prepare('DELETE FROM favorites WHERE id = ?').run(id);
    return { removed: id };
  }

  removeByRef(refKey, versionId) {
    this.db.prepare('DELETE FROM favorites WHERE ref_key = ? AND version_id = ?').run(refKey, versionId);
    return { removed: refKey };
  }

  rename(id, label) {
    this.db.prepare('UPDATE favorites SET label = ? WHERE id = ?').run(label || null, id);
    return this.db.prepare('SELECT * FROM favorites WHERE id = ?').get(id);
  }

  /** Persist a drag-and-drop reorder. */
  reorder(ids) {
    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare('UPDATE favorites SET position = ? WHERE id = ?');
      ids.forEach((id, i) => stmt.run(i + 1, id));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.list();
  }

  clear() {
    this.db.exec('DELETE FROM favorites');
    return { cleared: true };
  }
}

function hydrate(row) {
  let passage = null;
  try {
    passage = JSON.parse(row.passage_json);
  } catch {
    passage = null;
  }
  return {
    id: row.id,
    refKey: row.ref_key,
    reference: row.reference,
    versionId: row.version_id,
    passage,
    preview: row.preview ?? null,
    label: row.label ?? null,
    position: row.position ?? null,
    shownAt: row.shown_at ?? null,
    createdAt: row.created_at ?? null,
    origin: row.origin ?? null,
    /** Rebuilt from the stored passage so a renamed book still resolves. */
    valid: Boolean(passage && passage.bookId),
  };
}

module.exports = { HistoryStore, FavoritesStore, refLib };
