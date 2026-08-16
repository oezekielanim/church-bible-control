'use strict';
/**
 * Named output routes (spec section 17).
 *
 * One passage, several destinations, each with its own template:
 *
 *   stream      lower-third overlay burned into the livestream
 *   projector   full-screen text for the hall
 *   confidence  current + next, for the preacher's monitor
 *
 * A display client declares which output it is via `?output=projector` in its
 * URL. The basic workflow never touches this - the `stream` output exists by
 * default and everything else is opt-in, so an operator who only streams sees
 * one preview and one SHOW button (spec: "must not complicate the basic
 * workflow").
 */

const DEFAULT_OUTPUTS = [
  {
    id: 'stream',
    name: 'Livestream',
    template_id: null, // null = follow the globally selected template
    mode: 'live',
    sort_order: 10,
    enabled: 1,
  },
  {
    id: 'projector',
    name: 'Projector',
    template_id: 'fullscreen',
    mode: 'live',
    sort_order: 20,
    enabled: 0,
  },
  {
    id: 'confidence',
    name: 'Confidence Monitor',
    template_id: 'minimal',
    mode: 'confidence', // shows what is live AND what is queued next
    sort_order: 30,
    enabled: 0,
  },
];

class OutputStore {
  constructor(db) {
    this.db = db;
    this._seed();
  }

  _seed() {
    const stmt = this.db.prepare(
      `INSERT INTO outputs(id, name, template_id, enabled, mode, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    );
    for (const o of DEFAULT_OUTPUTS) {
      stmt.run(o.id, o.name, o.template_id, o.enabled, o.mode, o.sort_order);
    }
  }

  list({ enabledOnly = false } = {}) {
    const sql = enabledOnly
      ? 'SELECT * FROM outputs WHERE enabled = 1 ORDER BY sort_order'
      : 'SELECT * FROM outputs ORDER BY sort_order';
    return this.db.prepare(sql).all().map(hydrate);
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM outputs WHERE id = ?').get(id);
    return row ? hydrate(row) : null;
  }

  /**
   * Resolve an output id from a display client's query string. An unknown or
   * missing id falls back to `stream`, so a mistyped Browser Source URL still
   * shows scripture rather than a blank screen.
   */
  resolve(id) {
    return this.get(id) || this.get('stream') || hydrate({ id: 'stream', name: 'Livestream', mode: 'live', enabled: 1 });
  }

  update(id, patch) {
    const row = this.db.prepare('SELECT * FROM outputs WHERE id = ?').get(id);
    if (!row) return this.create({ ...patch, id });

    this.db
      .prepare(
        `UPDATE outputs SET name = ?, template_id = ?, enabled = ?, obs_scene = ?, obs_source = ?, mode = ?, config_json = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? row.name,
        patch.templateId !== undefined ? patch.templateId : row.template_id,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : row.enabled,
        patch.obsScene !== undefined ? patch.obsScene : row.obs_scene,
        patch.obsSource !== undefined ? patch.obsSource : row.obs_source,
        patch.mode ?? row.mode,
        patch.config ? JSON.stringify(patch.config) : row.config_json,
        id,
      );
    return this.get(id);
  }

  create(entry) {
    const id = String(entry.id || entry.name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!id) return null;
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) s FROM outputs').get().s;
    this.db
      .prepare(
        `INSERT INTO outputs(id, name, template_id, enabled, obs_scene, obs_source, mode, config_json, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        id,
        entry.name || id,
        entry.templateId || null,
        entry.enabled === false ? 0 : 1,
        entry.obsScene || null,
        entry.obsSource || null,
        entry.mode || 'live',
        entry.config ? JSON.stringify(entry.config) : null,
        max + 10,
      );
    return this.get(id);
  }

  remove(id) {
    if (id === 'stream') return { removed: null, reason: 'The livestream output cannot be removed.' };
    this.db.prepare('DELETE FROM outputs WHERE id = ?').run(id);
    return { removed: id };
  }
}

function hydrate(row) {
  let config = {};
  try {
    config = row.config_json ? JSON.parse(row.config_json) : {};
  } catch {
    config = {};
  }
  return {
    id: row.id,
    name: row.name,
    templateId: row.template_id ?? null,
    enabled: Boolean(row.enabled),
    obsScene: row.obs_scene ?? null,
    obsSource: row.obs_source ?? null,
    mode: row.mode || 'live',
    config,
    sortOrder: row.sort_order ?? 100,
  };
}

module.exports = { OutputStore, DEFAULT_OUTPUTS };
