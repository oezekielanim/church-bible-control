import { el, render, $ } from '../../shared/dom.js';
import { openModal, closeModal, confirmModal, promptModal } from './modal.js';

/**
 * Presentation Mode (spec section 11).
 *
 * The operator prepares the sermon's scriptures before the service, then walks
 * the list while the preacher moves. Items can carry their own translation, so
 * a bilingual service is prepared exactly as it will be delivered.
 */

export function createSermon(ctx) {
  const { client, notify } = ctx;

  const ui = {
    select: $('#playlist-select'),
    newBtn: $('#btn-new-playlist'),
    menuBtn: $('#btn-playlist-menu'),
    addInput: $('#playlist-add-input'),
    addBtn: $('#btn-playlist-add'),
    list: $('#playlist-items'),
    hint: $('#playlist-hint'),
  };

  const state = { playlists: [], activeId: null, items: [], currentItemId: null };

  // ── loading ────────────────────────────────────────────────────────────

  async function loadPlaylists() {
    try {
      const data = await client.get('/api/playlists');
      state.playlists = data.playlists;

      render(
        ui.select,
        data.playlists.length
          ? data.playlists.map((p) =>
              el('option', { value: String(p.id), selected: p.id === state.activeId || null }, `${p.name} (${p.itemCount})`),
            )
          : [el('option', { value: '' }, 'No sermon list yet')],
      );

      if (!state.activeId && data.playlists.length) {
        state.activeId = data.playlists[0].id;
        ui.select.value = String(state.activeId);
      }
      await loadItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function loadItems() {
    if (!state.activeId) {
      state.items = [];
      renderItems();
      return;
    }
    try {
      const playlist = await client.get(`/api/playlists/${state.activeId}`);
      state.items = playlist.items;
      renderItems();
      // Bind server-side so SHOW can tick items off automatically.
      await client.command('setPlaylist', { playlistId: state.activeId });
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  // ── rendering ──────────────────────────────────────────────────────────

  function renderItems() {
    if (!state.activeId) {
      render(
        ui.list,
        el('li', { class: 'empty-note', text: 'Create a sermon list to prepare this service’s scriptures.' }),
      );
      ui.hint.hidden = true;
      return;
    }
    if (!state.items.length) {
      render(
        ui.list,
        el('li', { class: 'empty-note', text: 'Add the scriptures the preacher will reach, in order.' }),
      );
      ui.hint.hidden = true;
      return;
    }

    ui.hint.hidden = false;
    render(
      ui.list,
      state.items.map((item, index) => itemRow(item, index)),
    );
  }

  function itemRow(item, index) {
    const node = el(
      'li',
      {
        class: `item${item.done ? ' is-done' : ''}${item.id === state.currentItemId ? ' is-current' : ''}`,
        title: `${item.reference}${item.note ? ` — ${item.note}` : ''}`,
        onClick: (event) => {
          if (event.detail > 1) return;
          load(item, { show: false });
        },
        onDblclick: () => load(item, { show: true }),
      },
      el('span', { class: 'item-drag', text: '⠿', title: 'Drag to reorder' }),
      el(
        'div',
        { class: 'item-main' },
        el('div', { class: 'item-ref', text: item.reference }),
        item.note ? el('div', { class: 'item-sub', text: item.note }) : null,
      ),
      item.versionId ? el('span', { class: 'item-badge', text: item.versionId.toUpperCase() }) : null,
      el(
        'div',
        { class: 'item-actions' },
        el('button', {
          class: 'icon-btn',
          text: '✎',
          title: 'Add a note',
          onClick: async (event) => {
            event.stopPropagation();
            const note = await promptModal({
              title: item.reference,
              label: 'Note (shown to the operator only)',
              value: item.note || '',
              placeholder: 'e.g. read after the offering',
            });
            if (note === null) return;
            await client.put(`/api/playlist-items/${item.id}`, { note });
            loadItems();
          },
        }),
        el('button', {
          class: 'icon-btn',
          text: '✕',
          title: 'Remove from the list',
          onClick: async (event) => {
            event.stopPropagation();
            await client.del(`/api/playlist-items/${item.id}`);
            loadItems();
          },
        }),
      ),
    );

    attachDrag(node, index);
    return node;
  }

  function attachDrag(node, index) {
    node.draggable = true;

    node.addEventListener('dragstart', (event) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
      node.classList.add('is-dragging');
    });
    node.addEventListener('dragend', () => {
      node.classList.remove('is-dragging');
      [...ui.list.children].forEach((n) => n.classList.remove('is-drop-target'));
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
      if (Number.isNaN(from) || from === index) return;

      const ids = state.items.map((i) => i.id);
      const [moved] = ids.splice(from, 1);
      ids.splice(index, 0, moved);
      await client.put(`/api/playlists/${state.activeId}/order`, { ids });
      loadItems();
    });
  }

  // ── actions ────────────────────────────────────────────────────────────

  async function load(item, { show = false }) {
    try {
      const result = await client.command('playlistItem', { itemId: item.id, show });
      state.currentItemId = item.id;
      if (result.passage) ctx.controls.applyPassage(result.passage);
      renderItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  /** Step through the list from a keyboard shortcut. */
  async function step(direction) {
    if (!state.activeId || !state.items.length) return;
    try {
      const result = await client.command('playlistStep', { direction });
      if (result.passage) {
        ctx.controls.applyPassage(result.passage);
        const match = state.items.find((i) => i.refKey === result.passage.refKey);
        if (match) state.currentItemId = match.id;
        renderItems();
      }
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function addReference(text, versionId = null) {
    const reference = String(text || '').trim();
    if (!reference) return;
    try {
      if (!state.activeId) {
        const created = await client.post('/api/playlists', { name: defaultListName() });
        state.activeId = created.id;
        await loadPlaylists();
      }
      await client.post(`/api/playlists/${state.activeId}/items`, { reference, versionId });
      ui.addInput.value = '';
      await loadItems();
      await loadPlaylists();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function defaultListName() {
    const now = new Date();
    return `Service — ${now.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }

  // ── wiring ─────────────────────────────────────────────────────────────

  ui.select.addEventListener('change', async () => {
    state.activeId = ui.select.value ? Number(ui.select.value) : null;
    state.currentItemId = null;
    await loadItems();
  });

  ui.newBtn.addEventListener('click', async () => {
    const name = await promptModal({
      title: 'New sermon list',
      label: 'Name',
      value: defaultListName(),
      confirmLabel: 'Create',
    });
    if (!name) return;
    const created = await client.post('/api/playlists', { name });
    state.activeId = created.id;
    await loadPlaylists();
  });

  ui.addBtn.addEventListener('click', () => addReference(ui.addInput.value));
  ui.addInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addReference(ui.addInput.value);
    }
  });

  ui.menuBtn.addEventListener('click', () => openListMenu());

  /** Add whatever is loaded in the preview, from the ＋ button. */
  ctx.on('add-to-playlist', async (passage) => {
    if (!passage) return;
    if (!state.activeId) {
      const created = await client.post('/api/playlists', { name: defaultListName() });
      state.activeId = created.id;
      await loadPlaylists();
    }
    await client.post(`/api/playlists/${state.activeId}/items`, {
      passage: passage.passage,
      reference: passage.reference,
      refKey: passage.refKey,
      versionId: passage.versionId,
    });
    await loadItems();
    await loadPlaylists();
    notify(`${passage.reference} added to the sermon list.`, 'success');
    ctx.emit('focus-tab', 'sermon');
  });

  // ── list management modal ──────────────────────────────────────────────

  function openListMenu() {
    const body = el(
      'div',
      {},
      el('p', { class: 'hint', text: 'Import, export, reset or delete this sermon list.' }),
      el(
        'div',
        { class: 'form-section' },
        'Import',
      ),
      el('p', {
        class: 'hint',
        text: 'Paste one reference per line. A trailing translation is honoured, e.g. "Romans 8:28 - KJV".',
      }),
      el('textarea', {
        class: 'control',
        id: 'import-text',
        rows: '7',
        placeholder: 'John 3:16\nRomans 8:28\nPsalm 23:1\nPhilippians 4:13 - twi-akuapem',
        style: { fontFamily: 'monospace', fontSize: '12px', resize: 'vertical' },
      }),
    );

    openModal({
      title: 'Sermon list',
      body,
      buttons: [
        {
          label: 'Export',
          onClick: async () => {
            if (!state.activeId) return false;
            const data = await client.get(`/api/playlists/${state.activeId}/export`);
            downloadJson(data, `${slug(data.name)}.sermon.json`);
            return false; // keep the dialog open
          },
        },
        {
          label: 'Reset progress',
          onClick: async () => {
            if (!state.activeId) return false;
            await client.post(`/api/playlists/${state.activeId}/reset`, {});
            state.currentItemId = null;
            await loadItems();
            notify('Progress reset.', 'success');
            return false;
          },
        },
        {
          label: 'Rename',
          onClick: async () => {
            if (!state.activeId) return false;
            const current = state.playlists.find((p) => p.id === state.activeId);
            const name = await promptModal({
              title: 'Rename list',
              label: 'Name',
              value: current ? current.name : '',
            });
            if (!name) return false;
            await client.put(`/api/playlists/${state.activeId}`, { name });
            await loadPlaylists();
            return false;
          },
        },
        {
          label: 'Delete',
          class: 'btn-danger-ghost',
          onClick: async () => {
            if (!state.activeId) return false;
            const ok = await confirmModal({
              title: 'Delete sermon list',
              message: 'This removes the list and all its scriptures. Favourites and history are not affected.',
              confirmLabel: 'Delete',
              danger: true,
            });
            if (!ok) return false;
            await client.del(`/api/playlists/${state.activeId}`);
            state.activeId = null;
            await loadPlaylists();
            return true;
          },
        },
        {
          label: 'Import',
          class: 'btn-primary',
          onClick: async () => {
            const text = document.getElementById('import-text').value.trim();
            if (!text) return false;
            const result = await client.post('/api/playlists/import', { data: text });
            state.activeId = result.playlist.id;
            await loadPlaylists();
            if (result.skipped.length) {
              notify(`Imported. ${result.skipped.length} line(s) were not recognised: ${result.skipped.slice(0, 3).join(', ')}`, 'warn');
            } else {
              notify(`Imported ${result.playlist.items.length} scripture(s).`, 'success');
            }
            return true;
          },
        },
      ],
    });
  }

  return { loadPlaylists, loadItems, step, addReference };
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sermon';
}

/**
 * Trigger a file download from data held in memory.
 * Object URLs are revoked on the next tick so the browser keeps no handle.
 */
function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
