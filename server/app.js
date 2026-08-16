'use strict';
/**
 * HTTP server: static assets for the dock/display/remote, the REST API, and
 * the upgrade point for the WebSocket channel.
 *
 * Security posture (spec section 23):
 *   - binds 127.0.0.1 unless LAN access is explicitly enabled with a token
 *   - Origin checking on API writes, so a web page the operator happens to have
 *     open cannot drive the church's stream
 *   - a strict CSP on the display page: no external loads, no inline handlers
 *   - path-traversal-proof static serving
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { AppError, Errors } = require('./core/errors');
const { logger } = require('./core/logger');
const { safeJoin } = require('./core/paths');

const log = logger('http');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

const MAX_JSON_BYTES = 8 * 1024 * 1024;

/**
 * Everything the display page is allowed to load. `data:` covers inlined
 * template images; `blob:` covers locally generated assets. No remote origins,
 * so a compromised template cannot beacon out from a live stream.
 */
const DISPLAY_CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'", // template styles are applied as CSS vars
  "script-src 'self'",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
  "frame-ancestors *", // the display is embedded in an OBS Browser Source
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** The dock additionally talks to obs-websocket, which is a different port. */
const DOCK_CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self' ws: wss: http://127.0.0.1:* http://localhost:*",
  "frame-ancestors *",
  "base-uri 'none'",
].join('; ');

function createApp(ctx) {
  const { router, config, paths } = ctx;

  const server = http.createServer(async (req, res) => {
    const started = process.hrtime.bigint();
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      return sendJson(res, 400, { error: { code: 'BAD_REQUEST', message: 'Malformed URL.' } });
    }

    // CORS: only same-origin and loopback pages may call the API. The Browser
    // Source and the dock are both served from here, so this is not restrictive
    // in practice - it just stops a random tab from issuing commands.
    const origin = req.headers.origin;
    if (origin) {
      if (isAllowedOrigin(origin, config)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      } else if (req.method !== 'GET' && url.pathname.startsWith('/api/')) {
        log.warn(`blocked cross-origin ${req.method} from ${origin}`);
        return sendJson(res, 403, {
          error: { code: 'FORBIDDEN', message: 'Cross-origin requests are not allowed.' },
        });
      }
    }

    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bible-Token');
      res.setHeader('Access-Control-Max-Age', '600');
      res.writeHead(204);
      return res.end();
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    try {
      // Off-machine requests need the token even for reads.
      if (!isLoopback(req) && !checkRemoteAuth(req, url, config)) {
        return sendJson(res, 403, {
          error: { code: 'FORBIDDEN', message: 'A valid remote token is required.' },
        });
      }

      if (url.pathname.startsWith('/api/')) {
        return await handleApi(req, res, url, ctx);
      }
      if (url.pathname.startsWith('/media/')) {
        return serveFile(res, safeJoin(paths.media, decodeURIComponent(url.pathname.slice(7))), req);
      }
      return serveStatic(req, res, url, ctx);
    } catch (err) {
      return sendError(res, err);
    } finally {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      if (ms > 250) log.debug(`${req.method} ${url.pathname} took ${ms.toFixed(0)}ms`);
    }
  });

  // A dead socket must never take OBS down with it.
  server.on('clientError', (err, socket) => {
    if (!socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  server.headersTimeout = 20000;
  server.requestTimeout = 0; // uploads of large Bible modules may take a while
  server.keepAliveTimeout = 65000;

  return server;
}

// -- API --------------------------------------------------------------------

async function handleApi(req, res, url, ctx) {
  const match = ctx.router.match(req.method, url.pathname);
  if (!match) {
    return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `No API route for ${url.pathname}.` } });
  }

  // Upload routes stream the body themselves.
  const streaming = url.pathname.endsWith('/upload') || url.pathname === '/api/media';
  const body = streaming ? null : await readJsonBody(req);

  const query = Object.fromEntries(url.searchParams.entries());
  const result = await match.handler({ req, res, params: match.params, query, body, url });

  if (res.writableEnded) return undefined;
  return sendJson(res, 200, result === undefined ? { ok: true } : result);
}

function readJsonBody(req) {
  if (req.method === 'GET' || req.method === 'DELETE') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        reject(Errors.badRequest('Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve(null);
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Errors.badRequest('Request body was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

// -- static -----------------------------------------------------------------

const PAGES = {
  '/': 'dock/index.html',
  '/dock': 'dock/index.html',
  '/dock/': 'dock/index.html',
  '/display': 'display/index.html',
  '/display/': 'display/index.html',
  '/remote': 'remote/index.html',
  '/remote/': 'remote/index.html',
};

function serveStatic(req, res, url, ctx) {
  const { paths } = ctx;
  const pathname = decodeURIComponent(url.pathname);

  const mapped = PAGES[pathname];
  const relative = mapped || pathname.replace(/^\/+/, '');
  if (!relative) return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });

  let file;
  try {
    file = safeJoin(paths.webRoot, relative);
  } catch {
    return sendJson(res, 403, { error: { code: 'FORBIDDEN', message: 'Invalid path.' } });
  }

  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    file = path.join(file, 'index.html');
  }
  if (!fs.existsSync(file)) {
    return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `${pathname} was not found.` } });
  }

  // Page-specific CSP.
  if (file.endsWith('.html')) {
    const isDisplay = file.includes(`${path.sep}display${path.sep}`);
    res.setHeader('Content-Security-Policy', isDisplay ? DISPLAY_CSP : DOCK_CSP);
  }
  return serveFile(res, file, req);
}

function serveFile(res, file, req) {
  if (!fs.existsSync(file)) {
    return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'File not found.' } });
  }
  const stat = fs.statSync(file);
  if (stat.isDirectory()) {
    return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'File not found.' } });
  }

  const ext = path.extname(file).toLowerCase();
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;

  if (req && req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    return res.end();
  }

  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('ETag', etag);
  // Media is content-addressed by name and may change; markup must never be
  // cached or an operator would keep seeing an old dock after an update.
  res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'no-cache, must-revalidate');
  res.setHeader('Content-Length', stat.size);

  if (req && req.method === 'HEAD') {
    res.writeHead(200);
    return res.end();
  }

  res.writeHead(200);
  const stream = fs.createReadStream(file);
  stream.on('error', () => res.destroy());
  return stream.pipe(res);
}

// -- helpers ----------------------------------------------------------------

function isLoopback(req) {
  const addr = req.socket.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isAllowedOrigin(origin, config) {
  try {
    const u = new URL(origin);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]') return true;
    // OBS's embedded browser uses a null/file origin for local docks.
    if (origin === 'null' || u.protocol === 'file:') return true;
    return Boolean(config.lanAccess);
  } catch {
    return false;
  }
}

function checkRemoteAuth(req, url, config) {
  if (!config.lanAccess || !config.remoteToken) return false;
  const header = req.headers['x-bible-token'];
  const query = url.searchParams.get('token');
  return header === config.remoteToken || query === config.remoteToken;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(status);
  res.end(body);
}

/**
 * Convert any thrown value into a clean JSON error. Nothing escapes to the
 * process level, because an unhandled rejection would take down the service
 * that OBS depends on (spec section 21: errors must not crash OBS).
 */
function sendError(res, err) {
  if (res.writableEnded) return;

  // safeJoin() rejects paths that escape their base directory. That is a
  // blocked request, not a server fault.
  if (err && err.code === 'EPATHESCAPE') {
    log.warn('blocked path traversal attempt');
    return sendJson(res, 403, { error: { code: 'FORBIDDEN', message: 'Invalid path.' } });
  }

  if (err instanceof AppError) {
    if (err.status >= 500) log.error(err.code, err.message, err.cause || '');
    else log.debug(err.code, err.message);
    return sendJson(res, err.status, err.toJSON());
  }
  log.error('unhandled request error', err);
  return sendJson(res, 500, Errors.internal(err).toJSON());
}

module.exports = { createApp, sendJson, sendError, serveFile };
