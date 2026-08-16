'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Static checks on the web UI.
 *
 * There is no browser in the test environment, so these catch the class of
 * mistake that would otherwise only show up as a silently dead button in a
 * church's OBS dock on a Sunday morning: an element id referenced from
 * JavaScript that does not exist in the markup.
 */

const WEB = path.join(__dirname, '..', 'web');

const read = (...parts) => fs.readFileSync(path.join(WEB, ...parts), 'utf8');

/** Element ids declared in an HTML file. */
function idsInHtml(html) {
  const ids = new Set();
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) ids.add(match[1]);
  return ids;
}

/** Element ids looked up from JS via $('#id') or getElementById('id'). */
function idsUsedInJs(source) {
  const ids = new Set();
  for (const match of source.matchAll(/\$\(\s*['"]#([A-Za-z0-9_-]+)['"]/g)) ids.add(match[1]);
  for (const match of source.matchAll(/getElementById\(\s*['"]([A-Za-z0-9_-]+)['"]/g)) ids.add(match[1]);
  return ids;
}

function jsFilesUnder(dir) {
  const out = [];
  const walk = (current) => {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.js')) out.push(full);
    }
  };
  walk(dir);
  return out;
}

const PAGES = [
  { name: 'dock', html: 'dock/index.html', roots: ['dock', 'shared'] },
  { name: 'display', html: 'display/index.html', roots: ['display', 'shared'] },
  { name: 'remote', html: 'remote/index.html', roots: ['remote', 'shared'] },
];

for (const page of PAGES) {
  test(`${page.name}: every element id used in JS exists in the markup`, () => {
    const declared = idsInHtml(read(page.html));

    // Ids the page creates at runtime rather than declaring in markup.
    const runtime = new Set(['import-text']);

    const missing = [];
    for (const root of page.roots) {
      for (const file of jsFilesUnder(path.join(WEB, root))) {
        const source = fs.readFileSync(file, 'utf8');
        for (const id of idsUsedInJs(source)) {
          if (!declared.has(id) && !runtime.has(id)) {
            missing.push(`${path.relative(WEB, file)} -> #${id}`);
          }
        }
      }
    }

    assert.deepEqual(missing, [], `ids referenced but not declared in ${page.html}`);
  });
}

test('dock tab buttons match their panels', () => {
  const html = read('dock/index.html');
  const tabs = [...html.matchAll(/class="tab[^"]*"[^>]*data-tab="([^"]+)"/g)].map((m) => m[1]);
  const panels = [...html.matchAll(/data-panel="([^"]+)"/g)].map((m) => m[1]);

  assert.ok(tabs.length >= 4, 'the dock has its tabs');
  assert.deepEqual(tabs.sort(), panels.sort(), 'every tab has a panel and vice versa');
});

test('no page uses innerHTML for scripture', () => {
  // Scripture must only ever reach the DOM through textContent (spec 23).
  for (const root of ['dock', 'display', 'remote', 'shared']) {
    for (const file of jsFilesUnder(path.join(WEB, root))) {
      const source = fs.readFileSync(file, 'utf8');
      const relative = path.relative(WEB, file);
      assert.ok(!/\.innerHTML\s*=/.test(source), `${relative} assigns innerHTML`);
      assert.ok(!/\.outerHTML\s*=/.test(source), `${relative} assigns outerHTML`);
      assert.ok(!/insertAdjacentHTML/.test(source), `${relative} uses insertAdjacentHTML`);
      assert.ok(!/document\.write/.test(source), `${relative} uses document.write`);
    }
  }
});

/**
 * Regression guard.
 *
 * `[hidden]` is only `display: none` at user-agent priority, so ANY author
 * `display` declaration on the same element defeats it. Several elements on
 * every page start hidden and are flex containers - a modal backdrop that
 * ignores `hidden` covers the entire dock and makes the plugin unusable.
 */
test('every stylesheet forces the hidden attribute to win', () => {
  for (const sheet of ['dock/dock.css', 'display/display.css', 'remote/remote.css']) {
    const css = read(sheet);
    assert.match(
      css,
      /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/,
      `${sheet} must contain [hidden] { display: none !important }`,
    );
  }
});

test('elements that start hidden are not left visible by a display rule', () => {
  const pages = [
    { html: 'dock/index.html', css: 'dock/dock.css' },
    { html: 'display/index.html', css: 'display/display.css' },
    { html: 'remote/index.html', css: 'remote/remote.css' },
  ];

  for (const page of pages) {
    const html = read(page.html);
    const css = read(page.css);

    const guarded = /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/.test(css);

    // Classes on elements carrying the `hidden` attribute.
    const hiddenClasses = new Set();
    for (const tag of html.matchAll(/<[^>]*\bhidden\b[^>]*>/g)) {
      const classes = /class="([^"]+)"/.exec(tag[0]);
      if (classes) for (const name of classes[1].split(/\s+/)) hiddenClasses.add(name);
    }

    for (const className of hiddenClasses) {
      const rule = new RegExp(`\\.${className}\\s*\\{([^}]*)\\}`).exec(css);
      if (rule && /display\s*:/.test(rule[1])) {
        assert.ok(
          guarded,
          `${page.html}: .${className} starts hidden but ${page.css} sets display on it ` +
            `without a [hidden] override`,
        );
      }
    }
  }
});

test('the display page declares a transparent background', () => {
  const css = read('display/display.css');
  // An opaque body would black out the stream behind the overlay.
  assert.match(css, /background:\s*transparent/, 'display.css keeps the page transparent');
});

test('every CSS custom property the display sets is defined with a default', () => {
  const js = read('display/display.js');
  const css = read('display/display.css');

  const defined = new Set([...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)].map((m) => m[1]));
  const used = new Set([...js.matchAll(/setProperty\(\s*'(--[a-z0-9-]+)'/g)].map((m) => m[1]));

  const undefinedVars = [...used].filter((name) => !defined.has(name));
  assert.deepEqual(undefinedVars, [], 'display.js sets a variable that display.css never defines');
});

test('template style keys the settings editor exposes all exist in the schema', () => {
  const { BASE } = require('../server/storage/templates');
  const source = read('dock/ui/settings.js');

  // Pull the `key: '...'` entries out of STYLE_GROUPS.
  const keys = [...source.matchAll(/\{\s*key:\s*'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length > 20, 'the editor exposes a meaningful number of style fields');

  const unknown = keys.filter((key) => !(key in BASE));
  assert.deepEqual(unknown, [], 'the settings editor offers a style key the template schema does not have');
});

test('built-in templates only use known style keys', () => {
  const { BASE, BUILTINS } = require('../server/storage/templates');
  for (const template of BUILTINS) {
    const unknown = Object.keys(template.config).filter((key) => !(key in BASE));
    assert.deepEqual(unknown, [], `template "${template.id}" sets an unknown style key`);
  }
});

test('the shared client never sends a token in a place it could be logged', () => {
  const source = read('shared/client.js');
  // The token belongs in a header or a query string we control - never in a
  // body we might echo back into an error message.
  assert.ok(!/body[^\n]*token/i.test(source));
});
