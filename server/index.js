#!/usr/bin/env node
'use strict';
/**
 * Church Bible Control - service entry point.
 *
 * Started either by the native OBS plugin as a child process, or by hand:
 *   node server/index.js [--port 4316] [--lan --token SECRET] [--verbose]
 *
 * On success it prints one machine-readable line to stdout so the native plugin
 * can learn the port without parsing logs:
 *   BIBLE_CONTROL_READY {"port":4316,"dock":"http://127.0.0.1:4316/dock/"}
 */

const os = require('node:os');
const { ensureDataDirs, paths } = require('./core/paths');
const { logger, setLevel, setLogDir, closeStream } = require('./core/logger');
const configLib = require('./core/config');
const dbLib = require('./storage/db');
const { Settings } = require('./storage/settings');
const { SecretStore } = require('./storage/secrets');
const { HistoryStore, FavoritesStore } = require('./storage/history');
const { PlaylistStore } = require('./storage/playlists');
const { TemplateStore } = require('./storage/templates');
const { OutputStore } = require('./storage/outputs');
const { TranslationRegistry } = require('./bible/registry');
const { BibleEngine } = require('./bible/engine');
const { DisplayState } = require('./display/state');
const { createObsBridge } = require('./obs');
const { createCommands } = require('./api/commands');
const { createRouter } = require('./api/routes');
const { attachWebSocket } = require('./api/ws');
const { createApp } = require('./app');
const { seedIfEmpty } = require('./seed');

const APP_VERSION = require('../package.json').version;
const log = logger('main');

async function main() {
  ensureDataDirs();
  const config = configLib.load();

  setLevel(config.logLevel);
  setLogDir(paths.logs);

  log.info(`Church Bible Control ${APP_VERSION}`);
  log.info(`data: ${paths.dataRoot}`);

  // -- storage --------------------------------------------------------------
  const db = dbLib.openControlDb(paths.controlDb);

  const settings = new Settings(db);
  const secrets = new SecretStore(db, paths.secretsKey);
  const history = new HistoryStore(db, { limit: settings.get('historyLimit') });
  const favorites = new FavoritesStore(db);
  const playlists = new PlaylistStore(db);
  const templates = new TemplateStore(db);
  const outputs = new OutputStore(db);

  // -- bible engine ---------------------------------------------------------
  const registry = new TranslationRegistry({ db, secrets, biblesDir: paths.bibles });
  const engine = new BibleEngine({ registry, cacheSize: config.cacheSize });

  const seeded = seedIfEmpty({ registry, engine, settings, paths });
  if (seeded.installed.length) log.info(`seeded translations: ${seeded.installed.join(', ')}`);

  const versions = registry.list();
  if (!versions.length) {
    log.warn('No Bible translations are installed. Open Bible Library in the dock to import one.');
  } else {
    log.info(`${versions.length} translation(s) available: ${versions.map((v) => v.abbrev).join(', ')}`);
  }

  // Warm the default translation so the first search of the morning is as fast
  // as the hundredth.
  try {
    const defaultVersion = settings.get('defaultVersion');
    if (registry.isUsable(defaultVersion)) registry.provider(defaultVersion).books();
  } catch (err) {
    log.debug('could not warm the default translation:', err.message);
  }

  // -- runtime services -----------------------------------------------------
  const state = new DisplayState({ settings, history, templates, outputs });
  const obs = createObsBridge({ settings });

  /** Mutable per-run session state (which playlist is open, and where in it). */
  const session = { playlistId: null, playlistIndex: 0 };

  const ctx = {
    appVersion: APP_VERSION,
    config,
    paths,
    db,
    settings,
    secrets,
    history,
    favorites,
    playlists,
    templates,
    outputs,
    registry,
    engine,
    state,
    obs,
    session,
    channel: null, // set once the websocket layer is attached
  };

  ctx.commands = createCommands(ctx);
  ctx.router = createRouter(ctx);

  const server = createApp(ctx);
  ctx.channel = attachWebSocket(server, ctx);
  ctx.lanAddress = firstLanAddress();

  // -- listen ---------------------------------------------------------------
  await listen(server, config, log);

  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  log.info(`dock       ${base}/dock/`);
  log.info(`display    ${base}/display/`);
  if (config.lanAccess) log.info(`remote     http://${ctx.lanAddress}:${port}/remote/?token=...`);
  else log.info('remote     disabled (loopback only)');

  // Handshake line for the native plugin. stdout is reserved for this.
  process.stdout.write(
    `BIBLE_CONTROL_READY ${JSON.stringify({
      port,
      host: config.host,
      dock: `${base}/dock/`,
      display: `${base}/display/`,
      version: APP_VERSION,
      dataRoot: paths.dataRoot,
    })}\n`,
  );

  // -- shutdown -------------------------------------------------------------
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    log.info(`shutting down (${signal})`);

    // Give in-flight requests a moment, then stop regardless.
    const force = setTimeout(() => process.exit(0), 3000);
    force.unref();

    try {
      ctx.channel.close();
      state.dispose();
      registry.closeAll();
      server.close(() => {
        try {
          db.close();
        } catch {
          /* ignore */
        }
        closeStream();
        process.exit(0);
      });
    } catch (err) {
      log.error('error during shutdown', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  /**
   * When the native plugin owns this process it closes stdin to ask us to stop,
   * which is more reliable than signals on Windows. Only honour that in managed
   * mode - running by hand with stdout piped would otherwise look identical to
   * a shutdown request.
   */
  if (config.managed) {
    process.stdin.on('end', () => shutdown('stdin closed'));
    process.stdin.resume();
  }

  /**
   * Last line of defence. A crash here would take scripture off the screen
   * mid-service, so we log and keep running rather than exiting
   * (spec section 21).
   */
  process.on('uncaughtException', (err) => {
    log.error('uncaught exception - continuing', err);
  });
  process.on('unhandledRejection', (reason) => {
    log.error('unhandled rejection - continuing', reason);
  });
}

/**
 * Bind, retrying on the next port if the configured one is taken. A second OBS
 * instance, or a leftover process, should not stop the service from starting.
 */
function listen(server, config, log, attempt = 0) {
  const MAX_ATTEMPTS = 10;
  return new Promise((resolve, reject) => {
    const port = config.port + attempt;

    const onError = (err) => {
      server.removeListener('listening', onListening);
      if (err.code === 'EADDRINUSE' && attempt < MAX_ATTEMPTS) {
        log.warn(`port ${port} is in use, trying ${port + 1}`);
        return resolve(listen(server, config, log, attempt + 1));
      }
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      if (attempt > 0) log.info(`listening on fallback port ${port}`);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, config.host);
  });
}

function firstLanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '127.0.0.1';
}

main().catch((err) => {
  process.stderr.write(`FATAL  [main] ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
