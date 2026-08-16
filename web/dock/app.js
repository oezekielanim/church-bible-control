import { BibleControlClient } from '../shared/client.js';
import { $, $$, shortcutFrom } from '../shared/dom.js';
import { initModal } from './ui/modal.js';
import { createControls } from './ui/controls.js';
import { createLists } from './ui/lists.js';
import { createSermon } from './ui/sermon.js';
import { createLibrary } from './ui/library.js';
import { createSettings } from './ui/settings.js';
import { connectObs } from './ui/obsclient.js';

/**
 * Dock bootstrap.
 *
 * Runs inside OBS as a Custom Browser Dock (or in any browser during setup).
 * Responsibilities: build the modules, route events between them, own the
 * keyboard shortcuts, and keep the banner honest about connection state.
 */

const client = new BibleControlClient({ role: 'control', name: 'OBS dock' });

/** Simple event bus so modules can talk without importing each other. */
const bus = new EventTarget();

const ctx = {
  client,
  settings: null,
  emit: (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail })),
  on: (name, handler) => bus.addEventListener(name, (e) => handler(e.detail)),
  notify,
};

// ── banner ────────────────────────────────────────────────────────────────

let bannerTimer = null;

/**
 * Show a message. Errors stay until dismissed; everything else clears itself,
 * because a stale success banner steals space in a small dock.
 */
function notify(message, kind = 'error') {
  const banner = $('#banner');
  $('#banner-text').textContent = message;
  banner.dataset.kind = kind;
  banner.hidden = false;

  clearTimeout(bannerTimer);
  if (kind !== 'error') {
    bannerTimer = setTimeout(() => {
      banner.hidden = true;
    }, kind === 'warn' ? 8000 : 4000);
  }
}

function hideBanner() {
  clearTimeout(bannerTimer);
  $('#banner').hidden = true;
}

$('#banner-close').addEventListener('click', hideBanner);

// ── modules ───────────────────────────────────────────────────────────────

initModal();

const controls = createControls(ctx);
ctx.controls = controls;

const lists = createLists(ctx);
const sermon = createSermon(ctx);
const library = createLibrary(ctx);
const settings = createSettings(ctx);

$('#btn-settings').addEventListener('click', () => settings.open('display'));

// ── tabs ──────────────────────────────────────────────────────────────────

function selectTab(name) {
  $$('.tab').forEach((tab) => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  $$('.tab-panel').forEach((panel) => panel.classList.toggle('is-active', panel.dataset.panel === name));

  // Load lazily so opening the dock does not fetch four lists at once.
  if (name === 'favorites') lists.loadFavorites();
  if (name === 'sermon') sermon.loadPlaylists();
  if (name === 'library') library.load();
}

$$('.tab').forEach((tab) => tab.addEventListener('click', () => selectTab(tab.dataset.tab)));
ctx.on('focus-tab', (name) => selectTab(name));

// ── connection state ──────────────────────────────────────────────────────

client.on('connection', ({ connected }) => {
  if (connected) {
    hideBanner();
    refreshAll();
  } else {
    notify('Lost contact with the Bible Control service. Reconnecting…', 'warn');
  }
});

client.on('state', (state) => {
  controls.applyState(state);
  if (state.reason === 'show') ctx.emit('shown', state);
});

client.on('event:connections', (data) => {
  if (data && typeof data.displays === 'number') {
    $('#display-count').textContent = String(data.displays);
    $('#display-pill').classList.toggle('is-warn', data.displays === 0);
  }
});

client.on('event:library', () => {
  controls.loadVersions();
  library.load();
});

ctx.on('versions-changed', () => controls.loadVersions());

// ── keyboard shortcuts (spec section 9) ───────────────────────────────────

let shortcuts = {};

/**
 * Global key handling.
 *
 * Typing in a field must not fire a shortcut, with two deliberate exceptions:
 * Escape (HIDE) and Ctrl+Enter (SHOW) work from anywhere, because those are the
 * two an operator reaches for without looking away from the search box.
 */
function handleKey(event) {
  const combo = shortcutFrom(event);
  if (!combo) return;

  const target = event.target;
  const typing =
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

  const alwaysAllowed = combo === shortcuts.show || combo === shortcuts.hide;
  if (typing && !alwaysAllowed) return;

  const action = Object.keys(shortcuts).find((key) => shortcuts[key] === combo);
  if (!action) return;

  event.preventDefault();

  switch (action) {
    case 'show':
      controls.doShow();
      break;
    case 'hide':
      controls.doHide();
      break;
    case 'nextVerse':
      controls.navigate('next', 'verse');
      break;
    case 'prevVerse':
      controls.navigate('prev', 'verse');
      break;
    case 'nextChapter':
      controls.navigate('next', 'chapter');
      break;
    case 'prevChapter':
      controls.navigate('prev', 'chapter');
      break;
    case 'clear':
      $('#btn-clear').click();
      break;
    case 'focusSearch':
      controls.focusSearch();
      break;
    case 'toggleBlank':
      client.command('blank', {}).catch((err) => notify(err.message));
      break;
    case 'playlistNext':
      sermon.step('next');
      break;
    case 'playlistPrev':
      sermon.step('prev');
      break;
    case 'fontLarger':
      controls.adjustFontScale(0.1);
      break;
    case 'fontSmaller':
      controls.adjustFontScale(-0.1);
      break;
    case 'fontReset':
      controls.setFontScale(1);
      break;
    default:
      break;
  }
}

window.addEventListener('keydown', handleKey);
ctx.on('shortcuts-changed', (next) => {
  shortcuts = next;
});

// ── startup ───────────────────────────────────────────────────────────────

async function refreshAll() {
  try {
    const data = await client.get('/api/settings');
    ctx.settings = data.settings;
    shortcuts = data.settings.shortcuts || {};
  } catch (err) {
    notify(err.message);
  }

  await controls.loadVersions();
  await controls.loadFontScale();
  lists.refresh();
}

async function start() {
  client.connect();
  await refreshAll();

  // Scene/source discovery is best-effort and must never block the dock.
  connectObs(ctx).catch(() => {});

  // A display that never connects is the single most common setup mistake,
  // so say so plainly rather than leaving the operator guessing.
  setTimeout(async () => {
    try {
      const health = await client.get('/api/health');
      if (health.displaysConnected === 0) {
        notify(
          'No Church Bible Display is connected. In OBS add a Browser Source with the display URL — Settings → OBS has it ready to copy.',
          'info',
        );
      }
    } catch {
      /* health is advisory */
    }
  }, 2500);
}

start();

// Surface anything that escapes, rather than failing silently in a dock with
// no visible devtools.
window.addEventListener('error', (event) => {
  notify(`Dock error: ${event.message}`, 'error');
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  notify(`Dock error: ${(reason && reason.message) || reason}`, 'error');
});
