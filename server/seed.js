'use strict';
/**
 * First-run seeding.
 *
 * Installs the bundled public-domain Bible so a fresh install can display
 * scripture immediately - a church should not have to source a Bible file
 * before the plugin does anything.
 *
 * Only public-domain texts are ever seeded. Copyrighted translations, including
 * the Akuapem Twi Bible, are added by the administrator through Bible Library
 * (see docs/LICENSING.md and docs/AKUAPEM-TWI.md).
 */

const fs = require('node:fs');
const path = require('node:path');
const importer = require('./importer');
const { logger } = require('./core/logger');

const log = logger('seed');

/**
 * Bundled datasets, in preference order. `id` is forced so the seeded version
 * gets a short, predictable identifier ("kjv") rather than one derived from its
 * title.
 */
const BUNDLED = [
  {
    file: 'kjv.json',
    identity: {
      id: 'kjv',
      name: 'King James Version',
      abbrev: 'KJV',
      language: 'en',
      languageName: 'English',
      licence: 'public-domain',
      attribution: 'King James Version (1769). Public domain.',
    },
  },
  {
    file: 'web.json',
    identity: {
      id: 'web',
      name: 'World English Bible',
      abbrev: 'WEB',
      language: 'en',
      languageName: 'English',
      licence: 'public-domain',
      attribution: 'World English Bible. Public domain.',
    },
  },
  {
    file: 'asv.json',
    identity: {
      id: 'asv',
      name: 'American Standard Version',
      abbrev: 'ASV',
      language: 'en',
      languageName: 'English',
      licence: 'public-domain',
      attribution: 'American Standard Version (1901). Public domain.',
    },
  },
];

/**
 * @param {object} ctx {registry, engine, settings, paths}
 * @returns {{installed: string[], skipped: string[]}}
 */
function seedIfEmpty(ctx) {
  const { registry, engine, settings, paths } = ctx;
  const installed = [];
  const skipped = [];

  const existing = registry.list({ includeDisabled: true });

  for (const entry of BUNDLED) {
    const source = path.join(paths.bundledBibles, entry.file);
    if (!fs.existsSync(source)) {
      skipped.push(`${entry.file} (not bundled)`);
      continue;
    }
    if (existing.some((v) => v.id === entry.identity.id)) {
      skipped.push(`${entry.identity.id} (already installed)`);
      continue;
    }

    try {
      const started = Date.now();
      const result = importer.install({ registry, biblesDir: paths.bibles, engine }, source, entry.identity);
      installed.push(result.id);
      log.info(
        `seeded ${result.id}: ${result.verse_count.toLocaleString()} verses in ${Date.now() - started}ms`,
      );
    } catch (err) {
      // A failed seed must not stop the service from starting.
      log.error(`could not seed ${entry.file}:`, err.message);
      skipped.push(`${entry.file} (${err.message})`);
    }
  }

  // Make sure the operator's selected version actually exists.
  const available = registry.list();
  const current = settings.get('defaultVersion');
  if (available.length && !available.some((v) => v.id === current)) {
    settings.set('defaultVersion', available[0].id);
    log.info(`default version set to ${available[0].id}`);
  }

  return { installed, skipped };
}

module.exports = { seedIfEmpty, BUNDLED };
