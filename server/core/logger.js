'use strict';
/**
 * Minimal logger. Writes to stderr (captured by the OBS plugin's process pipe)
 * and rotates a single daily file so a Sunday-morning failure can be diagnosed
 * on Sunday afternoon.
 *
 * Deliberately dependency-free and non-blocking-ish: log writes are appended
 * with a lazily opened stream and never throw into the caller.
 */

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

let currentLevel = LEVELS.info;
let stream = null;
let streamDay = null;
let logDir = null;

function setLevel(name) {
  if (name in LEVELS) currentLevel = LEVELS[name];
}

function setLogDir(dir) {
  logDir = dir;
  closeStream();
}

function closeStream() {
  if (stream) {
    try {
      stream.end();
    } catch {
      /* ignore */
    }
  }
  stream = null;
  streamDay = null;
}

function dayStamp(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fileStream() {
  if (!logDir) return null;
  const day = dayStamp(new Date());
  if (stream && streamDay === day) return stream;
  closeStream();
  try {
    fs.mkdirSync(logDir, { recursive: true });
    pruneOldLogs(day);
    stream = fs.createWriteStream(path.join(logDir, `bible-control-${day}.log`), { flags: 'a' });
    stream.on('error', () => {
      stream = null;
    });
    streamDay = day;
  } catch {
    stream = null;
  }
  return stream;
}

/** Keep two weeks of logs; a media PC should not silently fill up. */
function pruneOldLogs(today) {
  try {
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(logDir)) {
      if (!name.startsWith('bible-control-') || !name.endsWith('.log')) continue;
      if (name.includes(today)) continue;
      const full = path.join(logDir, name);
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
    }
  } catch {
    /* pruning is best-effort */
  }
}

function format(level, scope, args) {
  const time = new Date().toISOString().slice(11, 23);
  const parts = args.map((a) => {
    if (a instanceof Error) return a.stack || `${a.name}: ${a.message}`;
    if (typeof a === 'object' && a !== null) {
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    }
    return String(a);
  });
  return `${time} ${level.toUpperCase().padEnd(5)} [${scope}] ${parts.join(' ')}`;
}

function emit(level, scope, args) {
  if (LEVELS[level] > currentLevel) return;
  const line = format(level, scope, args);
  // stderr keeps stdout clean for machine-readable handshakes with the native plugin.
  process.stderr.write(line + '\n');
  const s = fileStream();
  if (s) s.write(line + '\n');
}

/** Create a scoped logger, e.g. `logger('bible-engine')`. */
function logger(scope) {
  return {
    error: (...a) => emit('error', scope, a),
    warn: (...a) => emit('warn', scope, a),
    info: (...a) => emit('info', scope, a),
    debug: (...a) => emit('debug', scope, a),
  };
}

module.exports = { logger, setLevel, setLogDir, closeStream, LEVELS };
