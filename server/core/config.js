'use strict';
/**
 * Startup configuration.
 *
 * Precedence: CLI flags > environment > config.json in the data root > defaults.
 * Runtime-editable operator preferences (fonts, templates, default version) live
 * in the settings table instead - this file only covers things that must be
 * known before the server can bind a socket.
 */

const fs = require('node:fs');
const { paths } = require('./paths');

const DEFAULTS = {
  /** Loopback only. Section 23: never bind 0.0.0.0 unless explicitly configured. */
  host: '127.0.0.1',
  port: 4316,
  /**
   * When true the server also binds the LAN address so a phone/tablet remote can
   * reach it. Requires `remoteToken` and is off by default.
   */
  lanAccess: false,
  /** Shared secret required by /remote and LAN websocket clients. */
  remoteToken: null,
  logLevel: 'info',
  /** Optional obs-websocket connection for scene/source discovery. */
  obs: {
    enabled: false,
    url: 'ws://127.0.0.1:4455',
    password: null,
  },
  /** Verse text cache size (section 22). */
  cacheSize: 500,

  /**
   * True when the native OBS plugin launched us as a child process. In managed
   * mode, closing stdin is the shutdown signal.
   */
  managed: false,
};

function deepMerge(base, override) {
  if (!override || typeof override !== 'object') return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' && out[k] !== null) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function fromFile() {
  try {
    if (!fs.existsSync(paths.configFile)) return {};
    return JSON.parse(fs.readFileSync(paths.configFile, 'utf8'));
  } catch (err) {
    process.stderr.write(`WARN  [config] ${paths.configFile} is not valid JSON, ignoring it: ${err.message}\n`);
    return {};
  }
}

function fromEnv() {
  const out = {};
  if (process.env.BIBLE_CONTROL_PORT) out.port = Number(process.env.BIBLE_CONTROL_PORT);
  if (process.env.BIBLE_CONTROL_HOST) out.host = process.env.BIBLE_CONTROL_HOST;
  if (process.env.BIBLE_CONTROL_TOKEN) out.remoteToken = process.env.BIBLE_CONTROL_TOKEN;
  if (process.env.BIBLE_CONTROL_LOG) out.logLevel = process.env.BIBLE_CONTROL_LOG;
  if (process.env.OBS_WEBSOCKET_PASSWORD) out.obs = { password: process.env.OBS_WEBSOCKET_PASSWORD };
  return out;
}

function fromArgv(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case '--port':
        out.port = Number(next());
        break;
      case '--host':
        out.host = next();
        break;
      case '--lan':
        out.lanAccess = true;
        break;
      case '--token':
        out.remoteToken = next();
        break;
      case '--managed':
        out.managed = true;
        break;
      case '--verbose':
        out.logLevel = 'debug';
        break;
      case '--quiet':
        out.logLevel = 'warn';
        break;
      case '--obs-ws':
        out.obs = { ...(out.obs || {}), enabled: true, url: next() };
        break;
      default:
        if (arg.startsWith('--port=')) out.port = Number(arg.slice(7));
        else if (arg.startsWith('--host=')) out.host = arg.slice(7);
        else if (arg.startsWith('--token=')) out.remoteToken = arg.slice(8);
        break;
    }
  }
  return out;
}

function load(argv) {
  let cfg = DEFAULTS;
  cfg = deepMerge(cfg, fromFile());
  cfg = deepMerge(cfg, fromEnv());
  cfg = deepMerge(cfg, fromArgv(argv));

  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) cfg.port = DEFAULTS.port;

  // LAN access is meaningless (and unsafe) without a token; refuse to widen the
  // bind address silently.
  if (cfg.lanAccess && !cfg.remoteToken) {
    process.stderr.write(
      'WARN  [config] lanAccess requested without a remoteToken - staying on loopback. ' +
        'Set a token in Settings > Remote to enable LAN access.\n',
    );
    cfg.lanAccess = false;
  }
  if (cfg.lanAccess) cfg.host = '0.0.0.0';

  return cfg;
}

function save(partial) {
  const existing = fromFile();
  const merged = deepMerge(existing, partial);
  fs.writeFileSync(paths.configFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return merged;
}

module.exports = { load, save, DEFAULTS };
