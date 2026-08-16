'use strict';
/**
 * Presentation Mode sermon lists (spec section 11).
 *
 * A playlist is the scripture running order for one service: the operator
 * builds it before the sermon, then clicks or arrow-keys down it while the
 * preacher moves. Items store a full parsed passage, so a list survives a
 * change of translation, and an optional per-item version override so a mixed
 * English/Twi service can be prepared exactly as it will be delivered.
 */

const refLib = require('../bible/reference');
const { Errors } = require('../core/errors');

class PlaylistStore {
  constructor(db) {
    this.db = db;
  }

  // -- playlists ----------------------------------------------------------

  create(name, { notes = null } = {}) {
    const now = Date.now();
    const info = this.db
      .prepare('INSERT INTO playlists(name, notes, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(String(name || 'Sermon scriptures').slice(0, 120), notes, now, now);
    return this.get(Number(info.lastInsertRowid));
  }

  list() {
    return this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM playlist_items i WHERE i.playlist_id = p.id) AS item_count
         FROM playlists p ORDER BY p.updated_at DESC`,
      )
      .all()
      .map((r) => ({
        id: r.id,
        name: r.name,
        notes: r.notes,
        itemCount: r.item_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM playlists WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      items: this.items(id),
    };
  }

  rename(id, name) {
    this._touch(id);
    this.db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(String(name).slice(0, 120), id);
    return this.get(id);
  }

  remove(id) {
    this.db.prepare('DELETE FROM playlists WHERE id = ?').run(id);
    return { removed: id };
  }

  _touch(id) {
    this.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  }

  // -- items --------------------------------------------------------------

  items(playlistId) {
    return this.db
      .prepare('SELECT * FROM playlist_items WHERE playlist_id = ? ORDER BY position, id')
      .all(playlistId)
      .map(hydrateItem);
  }

  /**
   * Append a passage.
   * @param {object} entry {passage, reference, refKey, versionId?, note?}
   */
  addItem(playlistId, entry) {
    const playlist = this.db.prepare('SELECT id FROM playlists WHERE id = ?').get(playlistId);
    if (!playlist) throw Errors.notFound(`Playlist ${playlistId}`);
    if (!entry || !entry.passage) throw Errors.badRequest('A passage is required.');

    const pos = this.db
      .prepare('SELECT COALESCE(MAX(position), 0) p FROM playlist_items WHERE playlist_id = ?')
      .get(playlistId).p;

    const info = this.db
      .prepare(
        `INSERT INTO playlist_items(playlist_id, position, ref_key, reference, version_id, passage_json, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        playlistId,
        pos + 1,
        entry.refKey || refLib.key(entry.passage),
        entry.reference || refLib.format(entry.passage),
        entry.versionId || null,
        JSON.stringify(entry.passage),
        entry.note || null,
      );

    this._touch(playlistId);
    return hydrateItem(this.db.prepare('SELECT * FROM playlist_items WHERE id = ?').get(Number(info.lastInsertRowid)));
  }

  updateItem(itemId, patch) {
    const row = this.db.prepare('SELECT * FROM playlist_items WHERE id = ?').get(itemId);
    if (!row) throw Errors.notFound(`Playlist item ${itemId}`);

    this.db
      .prepare('UPDATE playlist_items SET note = ?, version_id = ?, done = ? WHERE id = ?')
      .run(
        patch.note !== undefined ? patch.note : row.note,
        patch.versionId !== undefined ? patch.versionId : row.version_id,
        patch.done !== undefined ? (patch.done ? 1 : 0) : row.done,
        itemId,
      );

    this._touch(row.playlist_id);
    return hydrateItem(this.db.prepare('SELECT * FROM playlist_items WHERE id = ?').get(itemId));
  }

  removeItem(itemId) {
    const row = this.db.prepare('SELECT playlist_id FROM playlist_items WHERE id = ?').get(itemId);
    this.db.prepare('DELETE FROM playlist_items WHERE id = ?').run(itemId);
    if (row) this._touch(row.playlist_id);
    return { removed: itemId };
  }

  /** Drag-and-drop reorder: `ids` is the complete new order. */
  reorder(playlistId, ids) {
    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare('UPDATE playlist_items SET position = ? WHERE id = ? AND playlist_id = ?');
      ids.forEach((id, i) => stmt.run(i + 1, id, playlistId));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this._touch(playlistId);
    return this.items(playlistId);
  }

  /** Reset the done flags before a repeat service. */
  resetProgress(playlistId) {
    this.db.prepare('UPDATE playlist_items SET done = 0 WHERE playlist_id = ?').run(playlistId);
    return this.items(playlistId);
  }

  // -- import / export (spec section 11) ----------------------------------

  /**
   * Portable JSON. References are exported as text so a list can be edited in
   * any text editor and shared between churches.
   */
  export(playlistId) {
    const playlist = this.get(playlistId);
    if (!playlist) throw Errors.notFound(`Playlist ${playlistId}`);
    return {
      format: 'church-bible-control/playlist',
      version: 1,
      name: playlist.name,
      notes: playlist.notes,
      exportedAt: new Date().toISOString(),
      items: playlist.items.map((i) => ({
        reference: i.reference,
        versionId: i.versionId,
        note: i.note,
      })),
    };
  }

  /**
   * Import a playlist. Accepts our own export format, a bare array of
   * references, or newline-separated plain text - a volunteer pasting a list
   * out of the sermon notes should just work.
   *
   * @param {object|Array|string} data
   * @param {function(string): object} parseRef - reference.parse bound to context
   */
  import(data, parseRef, { name = null } = {}) {
    let entries = [];
    let listName = name;

    if (typeof data === 'string') {
      entries = data
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
        // Tolerate "1. John 3:16" and "John 3:16 - KJV"
        .map((l) => ({ reference: l.replace(/^\d+[.)]\s*/, '') }));
    } else if (Array.isArray(data)) {
      entries = data.map((d) => (typeof d === 'string' ? { reference: d } : d));
    } else if (data && Array.isArray(data.items)) {
      entries = data.items;
      listName = listName || data.name;
    } else {
      throw Errors.badRequest('That does not look like a sermon scripture list.');
    }

    const playlist = this.create(listName || 'Imported list');
    const skipped = [];

    for (const entry of entries) {
      const raw = String(entry.reference || '').trim();
      if (!raw) continue;

      // "John 3:16 - KJV" / "John 3:16 (Akuapem Twi)" - split a trailing version.
      let refText = raw;
      let versionId = entry.versionId || null;
      const tail = /^(.*?)\s*[-—(\[]\s*([A-Za-z0-9 _-]{2,24})\s*[)\]]?$/.exec(raw);
      if (!versionId && tail) {
        refText = tail[1].trim();
        versionId = tail[2].trim();
      }

      try {
        const passage = parseRef(refText);
        this.addItem(playlist.id, {
          passage,
          reference: refLib.format(passage),
          refKey: refLib.key(passage),
          versionId,
          note: entry.note || null,
        });
      } catch {
        skipped.push(raw);
      }
    }

    return { playlist: this.get(playlist.id), skipped };
  }
}

function hydrateItem(row) {
  if (!row) return null;
  let passage = null;
  try {
    passage = JSON.parse(row.passage_json);
  } catch {
    passage = null;
  }
  return {
    id: row.id,
    playlistId: row.playlist_id,
    position: row.position,
    refKey: row.ref_key,
    reference: row.reference,
    versionId: row.version_id,
    passage,
    note: row.note,
    done: Boolean(row.done),
  };
}

module.exports = { PlaylistStore };
