#!/usr/bin/env node
'use strict';
/**
 * Pre-service check: `npm run doctor`
 *
 * Run this on Saturday, not five minutes before the stream. It verifies every
 * part of the chain an operator depends on and says plainly what to fix.
 */

const fs = require('node:fs');
const path = require('node:path');
const { paths, ensureDataDirs } = require('../server/core/paths');

const GREEN = '\x1b[32m', RED = '\x1b[31m', YELLOW = '\x1b[33m', DIM = '\x1b[2m', RESET = '\x1b[0m';

let failures = 0;
let warnings = 0;

const pass = (label, detail = '') => console.log(`${GREEN}  ok  ${RESET}${label}${detail ? `  ${DIM}${detail}${RESET}` : ''}`);
const warn = (label, detail = '') => { warnings++; console.log(`${YELLOW} warn ${RESET}${label}${detail ? `  ${DIM}${detail}${RESET}` : ''}`); };
const fail = (label, detail = '') => { failures++; console.log(`${RED} FAIL ${RESET}${label}${detail ? `  ${DIM}${detail}${RESET}` : ''}`); };
const section = (title) => console.log(`\n${title}`);

async function main() {
  console.log('Church Bible Control - system check\n' + '='.repeat(38));

  // -- runtime -------------------------------------------------------------
  section('Runtime');

  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major > 22 || (major === 22 && minor >= 5)) {
    pass(`Node.js ${process.versions.node}`);
  } else {
    fail(`Node.js ${process.versions.node} is too old`, 'needs 22.5 or newer - install from nodejs.org');
  }

  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE VIRTUAL TABLE t USING fts5(a)");
    db.close();
    pass('SQLite with full-text search');
  } catch (err) {
    fail('SQLite is unavailable', err.message);
  }

  if (typeof fetch === 'function') pass('HTTP client available');
  else fail('global fetch is missing', 'API-based translations will not work');

  // -- files ---------------------------------------------------------------
  section('Installation');

  for (const rel of ['server/index.js', 'web/dock/index.html', 'web/display/index.html', 'web/remote/index.html']) {
    const full = path.join(paths.appRoot, rel);
    if (fs.existsSync(full)) pass(rel);
    else fail(`${rel} is missing`, 'the installation is incomplete');
  }

  // -- data ----------------------------------------------------------------
  section('Data directory');
  try {
    ensureDataDirs();
    pass(paths.dataRoot);
    const probe = path.join(paths.dataRoot, '.write-test');
    fs.writeFileSync(probe, 'x');
    fs.rmSync(probe);
    pass('writable');
  } catch (err) {
    fail('cannot write to the data directory', err.message);
  }

  // -- bibles --------------------------------------------------------------
  section('Bible translations');

  const bundled = fs.existsSync(paths.bundledBibles)
    ? fs.readdirSync(paths.bundledBibles).filter((n) => n.endsWith('.json'))
    : [];
  if (bundled.length) pass(`${bundled.length} bundled dataset(s)`, bundled.join(', '));
  else warn('no bundled Bible data', 'run: npm run build-kjv');

  let installed = [];
  try {
    const dbLib = require('../server/storage/db');
    if (fs.existsSync(paths.controlDb)) {
      const db = dbLib.openControlDb(paths.controlDb);
      installed = db.prepare('SELECT id, abbrev, provider, enabled FROM library').all();
      db.close();
    }
  } catch (err) {
    warn('could not read the library', err.message);
  }

  if (installed.length) {
    const offline = installed.filter((v) => v.provider === 'local' && v.enabled);
    pass(`${installed.length} translation(s) installed`, installed.map((v) => v.abbrev).join(', '));
    if (offline.length) {
      pass(`${offline.length} work offline`);
    } else {
      warn('every translation needs the internet', 'install one offline Bible as a fallback');
    }
    for (const version of installed.filter((v) => v.provider === 'local')) {
      const file = path.join(paths.bibles, `${version.id}.db`);
      if (!fs.existsSync(file)) fail(`${version.abbrev}: database file is missing`, file);
    }
  } else if (bundled.length) {
    warn('nothing installed yet', 'the bundled Bible is seeded on first start');
  } else {
    fail('no Bible translations', 'run: npm run build-kjv, then start the service');
  }

  // -- service -------------------------------------------------------------
  section('Service');

  const port = Number(process.env.BIBLE_CONTROL_PORT) || 4316;
  let reached = null;
  for (const candidate of [port, port + 1, port + 2]) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1200);
      const res = await fetch(`http://127.0.0.1:${candidate}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        reached = { port: candidate, health: await res.json() };
        break;
      }
    } catch {
      /* try the next port */
    }
  }

  if (reached) {
    pass(`running on port ${reached.port}`, `up ${reached.health.uptimeSeconds}s`);
    console.log(`${DIM}       dock     http://127.0.0.1:${reached.port}/dock/${RESET}`);
    console.log(`${DIM}       display  http://127.0.0.1:${reached.port}/display/${RESET}`);

    if (reached.health.displaysConnected > 0) {
      pass(`${reached.health.displaysConnected} display source connected`);
    } else {
      warn('no display source connected', 'add the Browser Source in OBS and make its scene active');
    }
  } else {
    warn('the service is not running', 'start it with: npm start');
  }

  // -- summary -------------------------------------------------------------
  console.log('\n' + '='.repeat(38));
  if (failures) {
    console.log(`${RED}${failures} problem(s) must be fixed${RESET}${warnings ? `, ${warnings} warning(s)` : ''}`);
    process.exitCode = 1;
  } else if (warnings) {
    console.log(`${YELLOW}Ready, with ${warnings} warning(s).${RESET}`);
  } else {
    console.log(`${GREEN}Everything checks out.${RESET}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
