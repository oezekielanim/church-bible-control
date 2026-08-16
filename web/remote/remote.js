import { BibleControlClient } from '../shared/client.js';
import { el, render, $, timeAgo } from '../shared/dom.js';

/**
 * Bible Remote (spec section 25).
 *
 * A phone or tablet on the church Wi-Fi, driving the same command dispatcher
 * the dock uses. Nothing here is privileged: the remote can only do what an
 * operator at the desk could do, and everything it sends is broadcast back to
 * the dock so the desk always sees what the remote did.
 *
 * The token is held in sessionStorage rather than localStorage - a borrowed or
 * shared tablet should not stay authorised after the browser closes.
 */

const TOKEN_KEY = 'bibleControl.remoteToken';

const ui = {
  gate: $('#gate'),
  gateError: $('#gate-error'),
  tokenInput: $('#token-input'),
  tokenSubmit: $('#token-submit'),
  app: $('#app'),
  livePill: $('#live-pill'),
  versionSelect: $('#version-select'),
  searchInput: $('#search-input'),
  searchBtn: $('#search-btn'),
  previewRef: $('#preview-ref'),
  previewText: $('#preview-text'),
  prev: $('#prev-btn'),
  next: $('#next-btn'),
  show: $('#show-btn'),
  hide: $('#hide-btn'),
  tabs: [...document.querySelectorAll('.rtab')],
  list: $('#list'),
  status: $('#status'),
};

let client = null;
let currentTab = 'recent';
let versions = [];

// ── token gate ──────────────────────────────────────────────────────────────

function storedToken() {
  const fromUrl = new URLSearchParams(location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    // Strip the token from the address bar so it is not left on screen or in
    // a screenshot of the tablet.
    history.replaceState(null, '', location.pathname);
    return fromUrl;
  }
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

async function attempt(token) {
  const candidate = new BibleControlClient({ role: 'remote', token, name: 'Remote' });
  // Prove the token before committing to it, so a wrong one fails clearly
  // rather than as a silent reconnect loop.
  await candidate.get('/api/health');
  return candidate;
}

async function unlock(token) {
  ui.gateError.hidden = true;
  ui.tokenSubmit.disabled = true;
  ui.tokenSubmit.textContent = 'Connecting…';

  try {
    client = await attempt(token);
    sessionStorage.setItem(TOKEN_KEY, token || '');
    ui.gate.hidden = true;
    ui.app.hidden = false;
    await start();
  } catch (err) {
    ui.gateError.textContent =
      err.code === 'FORBIDDEN' || err.status === 403
        ? 'That token was not accepted.'
        : `Could not reach Bible Control: ${err.message}`;
    ui.gateError.hidden = false;
  } finally {
    ui.tokenSubmit.disabled = false;
    ui.tokenSubmit.textContent = 'Connect';
  }
}

ui.tokenSubmit.addEventListener('click', () => unlock(ui.tokenInput.value.trim()));
ui.tokenInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') unlock(ui.tokenInput.value.trim());
});

// ── main ────────────────────────────────────────────────────────────────────

async function start() {
  client.connect();

  client.on('state', (state) => applyState(state));
  client.on('connection', ({ connected }) => {
    setStatus(connected ? '' : 'Reconnecting…', !connected);
  });

  try {
    const data = await client.get('/api/versions');
    versions = data.versions;
    render(
      ui.versionSelect,
      versions.map((v) => el('option', { value: v.id, selected: v.id === data.current || null }, v.abbrev)),
    );
  } catch (err) {
    setStatus(err.message, true);
  }

  loadList();
}

function applyState(state) {
  const live = state.visible && !state.blanked;
  document.body.classList.toggle('is-live', live);
  ui.livePill.dataset.state = state.blanked ? 'blank' : live ? 'live' : 'off';
  ui.livePill.textContent = state.blanked ? 'BLANKED' : live ? 'ON AIR' : 'OFF AIR';

  if (state.versionId) ui.versionSelect.value = state.versionId;

  const passage = state.preview || state.live;
  if (passage) {
    ui.previewRef.textContent = `${passage.reference}  ·  ${passage.versionAbbrev}`;
    ui.previewText.textContent = passage.verses.map((v) => v.text).join(' ');
  } else {
    ui.previewRef.textContent = '—';
    ui.previewText.textContent = 'Search for a scripture to begin.';
  }
}

function setStatus(message, isError = false) {
  ui.status.textContent = message || '';
  ui.status.classList.toggle('is-error', Boolean(isError && message));
}

async function run(action, params = {}) {
  try {
    setStatus('');
    return await client.command(action, params);
  } catch (err) {
    setStatus(err.message, true);
    return null;
  }
}

// ── controls ────────────────────────────────────────────────────────────────

ui.searchBtn.addEventListener('click', doSearch);
ui.searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    ui.searchInput.blur(); // dismiss the on-screen keyboard
    doSearch();
  }
});

async function doSearch() {
  const query = ui.searchInput.value.trim();
  if (!query) return;
  const result = await run('search', { query, versionId: ui.versionSelect.value });
  if (result && result.kind === 'search') {
    currentTab = null;
    ui.tabs.forEach((t) => t.classList.remove('is-active'));
    renderList(
      result.results.map((r) => ({
        reference: r.reference,
        sub: r.text.slice(0, 70),
        versionId: r.versionId,
        onLoad: () => run('load', { passage: undefined, reference: r.reference, versionId: r.versionId }),
      })),
    );
  }
}

ui.versionSelect.addEventListener('change', () => run('switchVersion', { versionId: ui.versionSelect.value }));

ui.prev.addEventListener('click', () => run('navigate', { direction: 'prev' }));
ui.next.addEventListener('click', () => run('navigate', { direction: 'next' }));
ui.show.addEventListener('click', () => run('show', {}));
ui.hide.addEventListener('click', () => run('hide', {}));

// ── lists ───────────────────────────────────────────────────────────────────

ui.tabs.forEach((tab) =>
  tab.addEventListener('click', () => {
    ui.tabs.forEach((t) => t.classList.toggle('is-active', t === tab));
    currentTab = tab.dataset.tab;
    loadList();
  }),
);

async function loadList() {
  try {
    if (currentTab === 'recent') {
      const data = await client.get('/api/history?limit=50');
      renderList(
        data.history.map((entry) => ({
          reference: entry.reference,
          sub: timeAgo(entry.shownAt),
          versionId: entry.versionId,
          onLoad: () => run('preview', { passage: entry.passage, versionId: entry.versionId }),
          onShow: async () => {
            await run('preview', { passage: entry.passage, versionId: entry.versionId });
            await run('show', {});
          },
        })),
      );
      return;
    }

    if (currentTab === 'favorites') {
      const data = await client.get('/api/favorites');
      renderList(
        data.favorites.map((entry) => ({
          reference: entry.reference,
          sub: entry.label || '',
          versionId: entry.versionId,
          onLoad: () => run('preview', { passage: entry.passage, versionId: entry.versionId }),
          onShow: async () => {
            await run('preview', { passage: entry.passage, versionId: entry.versionId });
            await run('show', {});
          },
        })),
      );
      return;
    }

    if (currentTab === 'sermon') {
      const lists = await client.get('/api/playlists');
      if (!lists.playlists.length) return renderList([]);
      const playlist = await client.get(`/api/playlists/${lists.playlists[0].id}`);
      await run('setPlaylist', { playlistId: playlist.id });
      renderList(
        playlist.items.map((item) => ({
          reference: item.reference,
          sub: item.note || (item.done ? 'shown' : ''),
          versionId: item.versionId || '',
          onLoad: () => run('playlistItem', { itemId: item.id, show: false }),
          onShow: () => run('playlistItem', { itemId: item.id, show: true }),
        })),
      );
    }
  } catch (err) {
    setStatus(err.message, true);
  }
}

function renderList(items) {
  if (!items.length) {
    render(ui.list, el('li', { class: 'rempty', text: 'Nothing here yet.' }));
    return;
  }

  render(
    ui.list,
    items.map((item) =>
      el(
        'li',
        { class: 'ritem', onClick: () => item.onLoad && item.onLoad() },
        el(
          'div',
          { class: 'ritem-main' },
          el('div', { class: 'ritem-ref', text: item.reference }),
          item.sub ? el('div', { class: 'ritem-sub', text: item.sub }) : null,
        ),
        item.versionId ? el('span', { class: 'ritem-badge', text: String(item.versionId).toUpperCase() }) : null,
        item.onShow
          ? el('button', {
              class: 'ritem-show',
              text: 'SHOW',
              onClick: (event) => {
                event.stopPropagation();
                item.onShow();
              },
            })
          : null,
      ),
    ),
  );
}

// ── boot ────────────────────────────────────────────────────────────────────

const existing = storedToken();
if (existing !== null) {
  unlock(existing);
} else {
  ui.gate.hidden = false;
  ui.tokenInput.focus();
}
