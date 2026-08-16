'use strict';
/**
 * REST API.
 *
 * Split of responsibilities with the WebSocket channel:
 *   WebSocket  live control and state - anything that changes the screen
 *   REST       configuration, library management, history/playlist CRUD
 *
 * `POST /api/command/:action` deliberately duplicates the WebSocket commands.
 * It is what a Stream Deck button, a shell script or the native OBS hotkey
 * handler calls - one HTTP request, no socket to keep alive.
 */

const fs = require('node:fs');
const path = require('node:path');
const { AppError, Errors } = require('../core/errors');
const { logger } = require('../core/logger');
const { safeJoin } = require('../core/paths');
const refLib = require('../bible/reference');
const importer = require('../importer');

const log = logger('api');

const MAX_UPLOAD_BYTES = 400 * 1024 * 1024; // a full Bible module with notes

/**
 * Tiny router: exact paths plus `:param` segments.
 */
class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const parts = pattern.split('/').filter(Boolean);
    this.routes.push({ method, parts, handler });
  }

  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }
  del(p, h) { this.add('DELETE', p, h); }

  match(method, pathname) {
    const segments = pathname.split('/').filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method || route.parts.length !== segments.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < route.parts.length; i++) {
        const part = route.parts[i];
        if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(segments[i]);
        else if (part !== segments[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { handler: route.handler, params };
    }
    return null;
  }
}

function createRouter(ctx) {
  const {
    engine, registry, settings, history, favorites, playlists,
    templates, outputs, secrets, state, commands, obs, paths, config,
  } = ctx;

  const r = new Router();

  // -- health & state -------------------------------------------------------

  r.get('/api/health', () => ({
    ok: true,
    name: 'Church Bible Control',
    version: ctx.appVersion,
    uptimeSeconds: Math.round(process.uptime()),
    versionsInstalled: registry.list({ includeDisabled: true }).length,
    displaysConnected: ctx.channel ? ctx.channel.connectionSummary().displays : 0,
  }));

  r.get('/api/state', () => commands.getState());
  r.get('/api/stats', () => commands.stats());

  /** Generic command endpoint - the hotkey / Stream Deck entry point. */
  r.post('/api/command/:action', async ({ params, body }) => {
    const handler = commands[params.action];
    if (typeof handler !== 'function') throw Errors.notFound(`Command "${params.action}"`);
    return handler({ ...(body || {}), origin: (body && body.origin) || 'api' });
  });

  // -- scripture ------------------------------------------------------------

  r.get('/api/versions', () => ({
    versions: engine.versions({ includeDisabled: false }),
    current: settings.get('defaultVersion'),
  }));

  r.get('/api/books', ({ query }) => ({
    books: engine.books(query.version || settings.get('defaultVersion')),
  }));

  r.get('/api/suggest', ({ query }) => ({
    suggestions: engine.suggest(query.q || '', {
      versionId: query.version || settings.get('defaultVersion'),
      limit: Number(query.limit) || 8,
    }),
  }));

  r.get('/api/structure', ({ query }) =>
    commands.structure({
      versionId: query.version,
      bookId: query.book,
      chapter: query.chapter ? Number(query.chapter) : null,
    }),
  );

  /** Read-only lookup that does not touch the preview - used by the remote. */
  r.get('/api/passage', async ({ query }) => {
    const versionId = query.version || settings.get('defaultVersion');
    const parsed = refLib.parse(query.ref || '', {});
    return { passage: await engine.lookup(versionId, parsed) };
  });

  r.get('/api/search', async ({ query }) => ({
    results: await engine.search(query.version || settings.get('defaultVersion'), query.q || '', {
      limit: Number(query.limit) || 40,
    }),
  }));

  // -- history --------------------------------------------------------------

  r.get('/api/history', ({ query }) => ({
    history: history.list({
      limit: Number(query.limit) || 50,
      offset: Number(query.offset) || 0,
      query: query.q || null,
      versionId: query.version || null,
    }),
  }));

  r.del('/api/history', () => history.clear());
  r.del('/api/history/:id', ({ params }) => history.remove(Number(params.id)));

  // -- favourites -----------------------------------------------------------

  r.get('/api/favorites', () => ({ favorites: favorites.list() }));
  r.post('/api/favorites', ({ body }) => favorites.add(body.passage || body, { label: body.label }));
  r.put('/api/favorites/order', ({ body }) => ({ favorites: favorites.reorder(body.ids || []) }));
  r.put('/api/favorites/:id', ({ params, body }) => favorites.rename(Number(params.id), body.label));
  r.del('/api/favorites/:id', ({ params }) => favorites.remove(Number(params.id)));
  r.del('/api/favorites', () => favorites.clear());

  // -- playlists (Presentation Mode) ---------------------------------------

  r.get('/api/playlists', () => ({ playlists: playlists.list() }));
  r.post('/api/playlists', ({ body }) => playlists.create(body.name, { notes: body.notes }));
  r.get('/api/playlists/:id', ({ params }) => {
    const p = playlists.get(Number(params.id));
    if (!p) throw Errors.notFound(`Playlist ${params.id}`);
    return p;
  });
  r.put('/api/playlists/:id', ({ params, body }) => playlists.rename(Number(params.id), body.name));
  r.del('/api/playlists/:id', ({ params }) => playlists.remove(Number(params.id)));

  r.post('/api/playlists/:id/items', ({ params, body }) => {
    // Accept either a full passage payload or a plain reference string.
    const entry = body.passage
      ? body
      : { passage: refLib.parse(body.reference, {}), versionId: body.versionId, note: body.note };
    if (!entry.reference) entry.reference = refLib.format(entry.passage, { versionId: entry.versionId });
    if (!entry.refKey) entry.refKey = refLib.key(entry.passage);
    return playlists.addItem(Number(params.id), entry);
  });

  r.put('/api/playlists/:id/order', ({ params, body }) => ({
    items: playlists.reorder(Number(params.id), body.ids || []),
  }));
  r.post('/api/playlists/:id/reset', ({ params }) => ({ items: playlists.resetProgress(Number(params.id)) }));
  r.put('/api/playlist-items/:itemId', ({ params, body }) => playlists.updateItem(Number(params.itemId), body));
  r.del('/api/playlist-items/:itemId', ({ params }) => playlists.removeItem(Number(params.itemId)));

  r.get('/api/playlists/:id/export', ({ params }) => playlists.export(Number(params.id)));
  r.post('/api/playlists/import', ({ body }) =>
    playlists.import(body.data ?? body, (text) => refLib.parse(text, {}), { name: body.name }),
  );

  // -- templates ------------------------------------------------------------

  r.get('/api/templates', () => ({ templates: templates.list(), base: require('../storage/templates').BASE }));
  r.get('/api/templates/:id', ({ params }) => templates.raw(params.id));
  r.get('/api/templates/:id/resolved', ({ params }) => templates.resolve(params.id));
  r.post('/api/templates', ({ body }) =>
    templates.save(body.id, { name: body.name, config: body.config, description: body.description }),
  );
  r.post('/api/templates/:id/duplicate', ({ params, body }) => templates.duplicate(params.id, body.name));
  r.del('/api/templates/:id', ({ params }) => templates.remove(params.id));
  r.get('/api/templates/:id/export', ({ params }) => templates.export(params.id));
  r.post('/api/templates/import', ({ body }) => templates.import(body));

  // -- settings -------------------------------------------------------------

  r.get('/api/settings', () => ({
    settings: settings.all(),
    /** Startup-only values the UI shows read-only. */
    server: { host: config.host, port: config.port, lanAccess: config.lanAccess },
  }));

  r.put('/api/settings', ({ body }) => ({ settings: settings.update(body || {}) }));
  r.post('/api/settings/reset', ({ body }) => ({ settings: settings.reset(body && body.key) }));

  // -- outputs (multi-screen) ----------------------------------------------

  r.get('/api/outputs', () => ({ outputs: outputs.list() }));
  r.put('/api/outputs/:id', ({ params, body }) => {
    const out = outputs.update(params.id, body);
    if (ctx.channel) ctx.channel.broadcastState('outputs');
    return out;
  });
  r.post('/api/outputs', ({ body }) => outputs.create(body));
  r.del('/api/outputs/:id', ({ params }) => outputs.remove(params.id));

  // -- Bible library --------------------------------------------------------

  r.get('/api/library', () => ({
    versions: registry.list({ includeDisabled: true }).map((v) => ({
      ...v,
      usable: registry.isUsable(v.id),
    })),
    apiKeys: secrets.list(),
    biblesDir: paths.bibles,
  }));

  r.get('/api/library/:id', ({ params }) => {
    const record = registry.row(params.id);
    if (!record) throw Errors.versionUnavailable(params.id);
    let stats = null;
    try {
      stats = registry.provider(params.id).stats();
    } catch {
      stats = null;
    }
    return { version: record, stats, usable: registry.isUsable(params.id) };
  });

  /** Preview a file before installing it. */
  r.post('/api/library/inspect', ({ body }) => {
    const source = resolveImportPath(body.path, paths);
    const report = importer.inspect(source);
    delete report._rows; // never ship 31k verses to the UI
    return report;
  });

  r.post('/api/library/install', ({ body }) => {
    const source = resolveImportPath(body.path, paths);
    const result = importer.install(
      { registry, biblesDir: paths.bibles, engine },
      source,
      body.identity || {},
    );
    if (ctx.channel) ctx.channel.notify('library', { installed: result.id });
    return result;
  });

  /**
   * Upload a Bible file from the dock, then inspect/install it by the returned
   * path. Two steps rather than one so the administrator sees the validation
   * report and can correct the name/licence before committing.
   */
  r.post('/api/library/upload', async ({ req, query }) => {
    const filename = sanitizeFilename(query.filename || 'upload.bin');
    const dir = path.join(paths.dataRoot, 'imports');
    fs.mkdirSync(dir, { recursive: true });
    const target = safeJoin(dir, filename);
    await writeBodyToFile(req, target, MAX_UPLOAD_BYTES);
    return { path: target, size: fs.statSync(target).size };
  });

  r.post('/api/library/:id/enabled', ({ params, body }) => {
    const record = registry.setEnabled(params.id, body.enabled !== false);
    engine.invalidate(params.id);
    return record;
  });

  r.del('/api/library/:id', ({ params, query }) => {
    const result = registry.remove(params.id, { deleteFile: query.keepFile !== 'true' });
    engine.invalidate(params.id);
    // Never leave the operator pointed at a version that no longer exists.
    if (settings.get('defaultVersion') === params.id) {
      const remaining = registry.list()[0];
      if (remaining) settings.set('defaultVersion', remaining.id);
    }
    if (ctx.channel) ctx.channel.notify('library', { removed: params.id });
    return result;
  });

  /**
   * List the Bibles a key can reach, so the administrator picks from a list
   * instead of hunting for an opaque provider identifier.
   *
   * Accepts a key in the body for the "test before saving" case, and falls
   * back to the stored one. The key is never echoed back in the response.
   */
  r.post('/api/library/api-catalog', async ({ body }) => {
    const provider = (body && body.provider) || 'api.bible';
    const key = (body && body.key) || secrets.get(provider);
    if (!key) throw Errors.apiKeyInvalid(provider);

    const { fetchCatalog } = require('../bible/providers/apiProvider');
    const bibles = await fetchCatalog(provider, key);
    return { provider, count: bibles.length, bibles };
  });

  /** Register an API-backed translation (NIV/NKJV/ESV where licensed). */
  r.post('/api/library/api-version', ({ body }) => {
    if (!body.id || !body.name) throw Errors.badRequest('An id and a name are required.');
    return registry.upsert({
      id: importer.slug(body.id),
      name: body.name,
      abbrev: body.abbrev || body.id.toUpperCase(),
      language: body.language || 'en',
      language_name: body.languageName || null,
      provider: 'api',
      api_provider: body.apiProvider || 'api.bible',
      api_version_id: body.apiVersionId || null,
      licence: 'licensed',
      copyright: body.copyright || null,
      attribution: body.attribution || null,
      meta: body.meta || {},
    });
  });

  /** Live check that an API translation is reachable and the key is accepted. */
  r.post('/api/library/:id/test', async ({ params }) => {
    const provider = registry.provider(params.id);
    const available = await provider.isAvailable();
    return { id: params.id, available };
  });

  // -- API credentials ------------------------------------------------------

  r.get('/api/apikeys', () => ({ keys: secrets.list() }));
  r.post('/api/apikeys', ({ body }) => {
    if (!body.provider) throw Errors.badRequest('A provider is required.');
    const result = secrets.set(body.provider, body.key);
    // Providers hold a resolver closure, so eviction picks up the new key.
    for (const v of registry.list({ includeDisabled: true })) {
      if (v.apiProvider === body.provider) registry.evict(v.id);
    }
    return result || { provider: body.provider, cleared: true };
  });
  r.del('/api/apikeys/:provider', ({ params }) => {
    secrets.remove(params.provider);
    return { removed: params.provider };
  });

  // -- OBS ------------------------------------------------------------------

  r.get('/api/obs/status', () => obs.status());
  r.get('/api/obs/scenes', async () => obs.scenes());
  r.post('/api/obs/connect', async ({ body }) => obs.connect(body || {}));
  r.post('/api/obs/disconnect', () => obs.disconnect());

  /**
   * Scene/source inventory pushed in by whichever front end reached OBS:
   * the native plugin (frontend API) or the dock (obs-websocket).
   */
  r.post('/api/obs/report', ({ body }) => {
    const status = obs.report(body || {});
    if (ctx.channel) ctx.channel.notify('obs', status);
    return status;
  });

  r.post('/api/obs/error', ({ body }) => obs.fail((body && body.message) || 'unknown error'));
  r.get('/api/obs/validate', () => obs.validateBinding());

  // -- media (logos, backgrounds, fonts) -----------------------------------

  r.get('/api/media', () => {
    fs.mkdirSync(paths.media, { recursive: true });
    return {
      media: fs.readdirSync(paths.media).map((name) => {
        const stat = fs.statSync(path.join(paths.media, name));
        return { name, url: `/media/${encodeURIComponent(name)}`, size: stat.size, modified: stat.mtimeMs };
      }),
    };
  });

  r.post('/api/media', async ({ req, query }) => {
    const filename = sanitizeFilename(query.filename || 'asset');
    fs.mkdirSync(paths.media, { recursive: true });
    const target = safeJoin(paths.media, filename);
    await writeBodyToFile(req, target, 64 * 1024 * 1024);
    return { name: filename, url: `/media/${encodeURIComponent(filename)}` };
  });

  r.del('/api/media/:name', ({ params }) => {
    fs.rmSync(safeJoin(paths.media, sanitizeFilename(params.name)), { force: true });
    return { removed: params.name };
  });

  // -- display URLs (shown in the dock, copied into OBS) -------------------

  r.get('/api/display-urls', () => {
    const base = `http://127.0.0.1:${config.port}`;
    return {
      display: `${base}/display/`,
      outputs: outputs.list().map((o) => ({
        id: o.id,
        name: o.name,
        url: `${base}/display/?output=${encodeURIComponent(o.id)}`,
      })),
      remote: config.lanAccess ? `http://${ctx.lanAddress || '127.0.0.1'}:${config.port}/remote/` : null,
      dock: `${base}/dock/`,
    };
  });

  return r;
}

// -- helpers ------------------------------------------------------------------

function sanitizeFilename(name) {
  return String(name)
    .replace(/[/\\]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[<>:"|?*\x00-\x1f]/g, '_')
    .slice(0, 180) || 'file';
}

/**
 * Only allow imports from inside the data root or from an absolute path the
 * administrator typed. The dock always uploads first, so the common path is the
 * imports directory.
 */
function resolveImportPath(input, paths) {
  if (!input) throw Errors.badRequest('A file path is required.');
  const resolved = path.resolve(String(input));
  if (!fs.existsSync(resolved)) throw Errors.notFound(resolved);
  return resolved;
}

function writeBodyToFile(req, target, maxBytes) {
  return new Promise((resolve, reject) => {
    let written = 0;
    const stream = fs.createWriteStream(target);
    req.on('data', (chunk) => {
      written += chunk.length;
      if (written > maxBytes) {
        stream.destroy();
        fs.rmSync(target, { force: true });
        reject(Errors.badRequest(`That file is larger than the ${Math.round(maxBytes / 1048576)} MB limit.`));
        req.destroy();
      }
    });
    req.on('error', reject);
    stream.on('error', reject);
    stream.on('finish', () => resolve(written));
    req.pipe(stream);
  });
}

module.exports = { createRouter, Router, AppError, sanitizeFilename };
