'use strict';
/**
 * Filesystem layout for Church Bible Control.
 *
 * Everything mutable lives under one data root so a church can back up or move
 * an installation by copying a single folder. The root is resolved once at
 * startup and is overridable for portable (USB-stick) installs.
 *
 *   <root>/
 *     bibles/          installed translation databases (one .db per version)
 *     media/           uploaded logos, backgrounds, custom fonts
 *     templates/       exported display templates
 *     control.db       settings, history, favorites, playlists, library index
 *     secrets.key      local encryption key for API credentials
 *     logs/
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const APP_DIR_NAME = 'ChurchBibleControl';

function defaultRoot() {
  // BIBLE_CONTROL_HOME wins - used by the native OBS plugin and portable installs.
  if (process.env.BIBLE_CONTROL_HOME) {
    return path.resolve(process.env.BIBLE_CONTROL_HOME);
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, APP_DIR_NAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_DIR_NAME);
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'church-bible-control');
}

const root = defaultRoot();

const paths = {
  /** Installation source tree (read-only at runtime). */
  appRoot: path.resolve(__dirname, '..', '..'),
  get webRoot() {
    return path.join(paths.appRoot, 'web');
  },
  get bundledBibles() {
    return path.join(paths.appRoot, 'bibles');
  },

  /** Mutable per-user data. */
  dataRoot: root,
  bibles: path.join(root, 'bibles'),
  media: path.join(root, 'media'),
  templates: path.join(root, 'templates'),
  logs: path.join(root, 'logs'),
  controlDb: path.join(root, 'control.db'),
  secretsKey: path.join(root, 'secrets.key'),
  configFile: path.join(root, 'config.json'),
};

/** Create the data tree. Safe to call repeatedly. */
function ensureDataDirs() {
  for (const dir of [paths.dataRoot, paths.bibles, paths.media, paths.templates, paths.logs]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return paths;
}

/**
 * Guard against path traversal when resolving user-supplied names (media files,
 * bible ids). Returns an absolute path known to sit inside `baseDir`.
 */
function safeJoin(baseDir, ...segments) {
  const target = path.resolve(baseDir, ...segments);
  const base = path.resolve(baseDir);
  if (target !== base && !target.startsWith(base + path.sep)) {
    const err = new Error('Refusing to resolve a path outside its base directory');
    err.code = 'EPATHESCAPE';
    throw err;
  }
  return target;
}

module.exports = { paths, ensureDataDirs, safeJoin, APP_DIR_NAME };
