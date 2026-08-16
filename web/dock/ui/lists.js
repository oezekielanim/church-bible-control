import { el, render, $, debounce, timeAgo } from '../../shared/dom.js';
import { confirmModal, promptModal } from './modal.js';

/**
 * Recent history and favourites (spec section 10).
 *
 * Interaction rule, consistent across every list in the dock:
 *   single click  -> load into the preview
 *   double click  -> load and put straight on screen
 * A single click never changes what the congregation sees.
 */

export function createLists(ctx) {
  const { client, notify } = ctx;

  const ui = {
    historyList: $('#history-list'),
    historyFilter: $('#history-filter'),
    clearHistory: $('#btn-clear-history'),
    favoritesList: $('#favorites-list'),
  };

  const state = { history: [], favorites: [], filter: '' };

  // ── loading ────────────────────────────────────────────────────────────

  async function loadHistory() {
    try {
      const query = state.filter ? `&q=${encodeURIComponent(state.filter)}` : '';
      const data = await client.get(`/api/history?limit=80${query}`);
      state.history = data.history;
      renderHistory();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function loadFavorites() {
    try {
      const data = await client.get('/api/favorites');
      state.favorites = data.favorites;
      renderFavorites();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  // ── shared row behaviour ───────────────────────────────────────────────

  /**
   * Load a stored entry. The saved passage object is replayed rather than the
   * reference text, so an entry keeps working even if book naming changes when
   * a different translation is installed.
   */
  async function loadEntry(entry, { show = false } = {}) {
    try {
      await client.command('preview', { passage: entry.passage, versionId: entry.versionId });
      if (show) await client.command('show', {});
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function versionBadge(versionId) {
    const version = (ctx.controls.view.versions || []).find((v) => v.id === versionId);
    const label = version ? version.abbrev : versionId;
    const isTwi = version && version.language === 'tw';
    return el('span', { class: `item-badge${isTwi ? ' is-twi' : ''}`, text: label });
  }

  /** One row, shared shape between history and favourites. */
  function row(entry, { sub, actions = [], current = false }) {
    return el(
      'li',
      {
        class: `item${current ? ' is-current' : ''}`,
        title: `${entry.reference} — click to preview, double-click to show`,
        onClick: (event) => {
          if (event.detail > 1) return; // let dblclick handle it
          loadEntry(entry);
        },
        onDblclick: () => loadEntry(entry, { show: true }),
      },
      el(
        'div',
        { class: 'item-main' },
        el('div', { class: 'item-ref', text: entry.reference }),
        sub ? el('div', { class: 'item-sub', text: sub }) : null,
      ),
      versionBadge(entry.versionId),
      actions.length ? el('div', { class: 'item-actions' }, actions) : null,
    );
  }

  function iconAction(glyph, title, handler) {
    return el('button', {
      class: 'icon-btn',
      title,
      text: glyph,
      onClick: (event) => {
        event.stopPropagation();
        handler();
      },
    });
  }

  // ── history ────────────────────────────────────────────────────────────

  function renderHistory() {
    if (!state.history.length) {
      render(
        ui.historyList,
        el('li', {
          class: 'empty-note',
          text: state.filter
            ? 'No history matches that filter.'
            : 'Scriptures you show will be listed here.',
        }),
      );
      return;
    }

    const currentKey = ctx.controls.currentPassage && ctx.controls.currentPassage.refKey;

    render(
      ui.historyList,
      state.history.map((entry) =>
        row(entry, {
          sub: `${timeAgo(entry.shownAt)}${entry.preview ? ` · ${entry.preview.slice(0, 60)}` : ''}`,
          current: entry.refKey === currentKey,
          actions: [
            iconAction('☆', 'Pin to favourites', async () => {
              await client.post('/api/favorites', { ...entry, label: null });
              loadFavorites();
              notify(`${entry.reference} pinned to favourites.`, 'success');
            }),
            iconAction('✕', 'Remove from history', async () => {
              await client.del(`/api/history/${entry.id}`);
              loadHistory();
            }),
          ],
        }),
      ),
    );
  }

  ui.historyFilter.addEventListener(
    'input',
    debounce(() => {
      state.filter = ui.historyFilter.value.trim();
      loadHistory();
    }, 180),
  );

  ui.clearHistory.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: 'Clear history',
      message: 'Remove every entry from the recent scriptures list? Favourites are not affected.',
      confirmLabel: 'Clear history',
      danger: true,
    });
    if (!ok) return;
    await client.del('/api/history');
    loadHistory();
  });

  // ── favourites ─────────────────────────────────────────────────────────

  function renderFavorites() {
    if (!state.favorites.length) {
      render(
        ui.favoritesList,
        el('li', {
          class: 'empty-note',
          text: 'Pin the scriptures your church uses most — the star button above the preview.',
        }),
      );
      return;
    }

    render(
      ui.favoritesList,
      state.favorites.map((entry, index) =>
        makeDraggable(
          row(entry, {
            sub: entry.label || null,
            actions: [
              iconAction('✎', 'Rename', async () => {
                const label = await promptModal({
                  title: 'Label this favourite',
                  label: 'Label (optional)',
                  value: entry.label || '',
                  placeholder: 'e.g. Offering verse',
                });
                if (label === null) return;
                await client.put(`/api/favorites/${entry.id}`, { label });
                loadFavorites();
              }),
              iconAction('✕', 'Remove from favourites', async () => {
                await client.del(`/api/favorites/${entry.id}`);
                loadFavorites();
              }),
            ],
          }),
          index,
        ),
      ),
    );
  }

  /** Drag-to-reorder for the favourites list. */
  function makeDraggable(node, index) {
    node.draggable = true;
    node.dataset.index = String(index);

    node.addEventListener('dragstart', (event) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
      node.classList.add('is-dragging');
    });
    node.addEventListener('dragend', () => {
      node.classList.remove('is-dragging');
      [...ui.favoritesList.children].forEach((n) => n.classList.remove('is-drop-target'));
    });
    node.addEventListener('dragover', (event) => {
      event.preventDefault();
      node.classList.add('is-drop-target');
    });
    node.addEventListener('dragleave', () => node.classList.remove('is-drop-target'));
    node.addEventListener('drop', async (event) => {
      event.preventDefault();
      node.classList.remove('is-drop-target');
      const from = Number(event.dataTransfer.getData('text/plain'));
      const to = index;
      if (Number.isNaN(from) || from === to) return;

      const ids = state.favorites.map((f) => f.id);
      const [moved] = ids.splice(from, 1);
      ids.splice(to, 0, moved);
      await client.put('/api/favorites/order', { ids });
      loadFavorites();
    });

    return node;
  }

  // ── refresh triggers ───────────────────────────────────────────────────

  ctx.on('favorites-changed', loadFavorites);
  ctx.on('shown', () => loadHistory());

  return {
    loadHistory,
    loadFavorites,
    refresh: () => {
      loadHistory();
      loadFavorites();
    },
  };
}
