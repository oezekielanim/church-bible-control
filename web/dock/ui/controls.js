import { el, render, clear, $, debounce } from '../../shared/dom.js';

/**
 * The control surface: version picker, search with autocomplete, book/chapter/
 * verse dropdowns, previous/next, the preview, and SHOW/HIDE/BLANK/CLEAR.
 *
 * The design target from the spec is "Pastor just said John 3:16" to on-screen
 * in 2-3 seconds. That budget shapes three decisions here:
 *
 *   - Enter in the search box searches AND loads the preview in one step.
 *   - Ctrl+Enter searches and shows, skipping the preview entirely, for when
 *     the operator already trusts the reference.
 *   - The dropdowns are populated lazily and never block typing.
 */

export function createControls(ctx) {
  const { client, notify } = ctx;

  const ui = {
    versionSelect: $('#version-select'),
    swapVersion: $('#btn-swap-version'),
    searchInput: $('#search-input'),
    searchWrap: $('.search-wrap'),
    clearSearch: $('#btn-clear-search'),
    searchBtn: $('#btn-search'),
    suggestList: $('#suggest-list'),

    bookSelect: $('#book-select'),
    chapterSelect: $('#chapter-select'),
    verseSelect: $('#verse-select'),
    verseEndSelect: $('#verse-end-select'),

    prevVerse: $('#btn-prev-verse'),
    nextVerse: $('#btn-next-verse'),
    prevChapter: $('#btn-prev-chapter'),
    nextChapter: $('#btn-next-chapter'),

    previewEmpty: $('#preview-empty'),
    previewBody: $('#preview-body'),
    previewReference: $('#preview-reference'),
    previewVersion: $('#preview-version'),
    previewText: $('#preview-text'),

    favorite: $('#btn-favorite'),
    addPlaylist: $('#btn-add-playlist'),

    fontSmaller: $('#btn-font-smaller'),
    fontLarger: $('#btn-font-larger'),
    fontScale: $('#font-scale'),

    show: $('#btn-show'),
    hide: $('#btn-hide'),
    blank: $('#btn-blank'),
    clear: $('#btn-clear'),
    liveNote: $('#live-note'),

    livePill: $('#live-pill'),
    displayPill: $('#display-pill'),
    displayCount: $('#display-count'),
  };

  /** Local view state. `books` is cached per version. */
  const view = {
    versions: [],
    versionId: null,
    books: [],
    bookIndex: new Map(),
    suggestions: [],
    activeSuggestion: -1,
    /** True while a dropdown change is being applied, to avoid feedback loops. */
    syncing: false,
    lastPassage: null,
    /** Live text-size multiplier for the on-screen display. */
    fontScale: 1,
  };

  // ── versions ───────────────────────────────────────────────────────────

  async function loadVersions() {
    const data = await client.get('/api/versions');
    view.versions = data.versions;
    view.versionId = data.current;

    render(
      ui.versionSelect,
      data.versions.map((v) =>
        el(
          'option',
          { value: v.id, selected: v.id === data.current || null },
          v.languageName && v.language !== 'en' ? `${v.name} — ${v.languageName}` : v.name,
        ),
      ),
    );

    if (!data.versions.length) {
      render(ui.versionSelect, el('option', { value: '' }, 'No Bible installed'));
      notify('No Bible translation is installed. Open the Library tab to import one.', 'warn');
    }

    await loadBooks();
  }

  ui.versionSelect.addEventListener('change', async () => {
    const versionId = ui.versionSelect.value;
    try {
      const result = await client.command('switchVersion', { versionId });
      view.versionId = versionId;
      await loadBooks();
      if (result.error) notify(result.error.message, 'warn');
      if (result.passage) applyPassage(result.passage);
    } catch (err) {
      notify(err.message, 'error');
    }
  });

  /** Cycle to the next installed translation, keeping the passage. */
  ui.swapVersion.addEventListener('click', async () => {
    if (view.versions.length < 2) {
      notify('Only one translation is installed. Add another in the Library tab.', 'info');
      return;
    }
    const index = view.versions.findIndex((v) => v.id === view.versionId);
    const next = view.versions[(index + 1) % view.versions.length];
    ui.versionSelect.value = next.id;
    ui.versionSelect.dispatchEvent(new Event('change'));
  });

  // ── book / chapter / verse ─────────────────────────────────────────────

  async function loadBooks() {
    if (!view.versionId) return;
    try {
      const data = await client.get(`/api/books?version=${encodeURIComponent(view.versionId)}`);
      view.books = data.books;
      view.bookIndex = new Map(data.books.map((b) => [b.id, b]));

      render(
        ui.bookSelect,
        data.books.map((b) =>
          el('option', { value: b.id }, b.localName !== b.englishName ? `${b.localName} (${b.englishName})` : b.name),
        ),
      );
      if (view.lastPassage) syncPickers(view.lastPassage);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function fillRange(select, count, selected, { allowBlank = false, blankLabel = '—' } = {}) {
    const options = [];
    if (allowBlank) options.push(el('option', { value: '' }, blankLabel));
    for (let i = 1; i <= count; i++) {
      options.push(el('option', { value: String(i), selected: i === selected || null }, String(i)));
    }
    render(select, options);
    select.value = selected ? String(selected) : allowBlank ? '' : '1';
  }

  /** Point the dropdowns at a passage without triggering another lookup. */
  async function syncPickers(passage) {
    view.syncing = true;
    try {
      ui.bookSelect.value = passage.bookId;

      const structure = await client.get(
        `/api/structure?version=${encodeURIComponent(passage.versionId)}&book=${encodeURIComponent(passage.bookId)}&chapter=${passage.passage.start.chapter}`,
      );

      fillRange(ui.chapterSelect, structure.chapters || 1, passage.passage.start.chapter);

      const verseCount = structure.verses || 1;
      const startVerse = passage.passage.start.verse;
      const endVerse = passage.passage.end.verse;

      fillRange(ui.verseSelect, verseCount, startVerse || null, { allowBlank: true, blankLabel: 'All' });
      fillRange(ui.verseEndSelect, verseCount, endVerse && endVerse !== startVerse ? endVerse : null, {
        allowBlank: true,
      });
    } catch {
      /* structure is a convenience; a failure must not break the preview */
    } finally {
      view.syncing = false;
    }
  }

  async function gotoFromPickers() {
    if (view.syncing) return;
    const bookId = ui.bookSelect.value;
    const chapter = Number(ui.chapterSelect.value) || 1;
    const verse = ui.verseSelect.value ? Number(ui.verseSelect.value) : null;
    const endVerse = ui.verseEndSelect.value ? Number(ui.verseEndSelect.value) : null;

    try {
      const result = await client.command('goto', {
        bookId,
        chapter,
        verse,
        endVerse: endVerse && verse && endVerse > verse ? endVerse : null,
        versionId: view.versionId,
      });
      applyPassage(result.passage, { syncPickers: false });
      ui.searchInput.value = '';
      updateSearchWrap();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  ui.bookSelect.addEventListener('change', async () => {
    if (view.syncing) return;
    // A new book resets the chapter, so refresh bounds before looking up.
    view.syncing = true;
    try {
      const structure = await client.get(
        `/api/structure?version=${encodeURIComponent(view.versionId)}&book=${encodeURIComponent(ui.bookSelect.value)}&chapter=1`,
      );
      fillRange(ui.chapterSelect, structure.chapters || 1, 1);
      fillRange(ui.verseSelect, structure.verses || 1, null, { allowBlank: true, blankLabel: 'All' });
      fillRange(ui.verseEndSelect, structure.verses || 1, null, { allowBlank: true });
    } finally {
      view.syncing = false;
    }
    gotoFromPickers();
  });

  ui.chapterSelect.addEventListener('change', async () => {
    if (view.syncing) return;
    view.syncing = true;
    try {
      const structure = await client.get(
        `/api/structure?version=${encodeURIComponent(view.versionId)}&book=${encodeURIComponent(ui.bookSelect.value)}&chapter=${ui.chapterSelect.value}`,
      );
      fillRange(ui.verseSelect, structure.verses || 1, null, { allowBlank: true, blankLabel: 'All' });
      fillRange(ui.verseEndSelect, structure.verses || 1, null, { allowBlank: true });
    } finally {
      view.syncing = false;
    }
    gotoFromPickers();
  });

  ui.verseSelect.addEventListener('change', gotoFromPickers);
  ui.verseEndSelect.addEventListener('change', gotoFromPickers);

  // ── search + autocomplete ──────────────────────────────────────────────

  function updateSearchWrap() {
    ui.searchWrap.classList.toggle('has-value', ui.searchInput.value.length > 0);
  }

  const fetchSuggestions = debounce(async (text) => {
    if (!text.trim()) return hideSuggestions();

    // A reference-shaped query gets book suggestions; free text gets verses.
    const looksLikeReference = /^[\p{L}\s.']{1,24}$/u.test(text.trim());

    try {
      if (looksLikeReference) {
        const data = await client.command('suggest', { fragment: text, versionId: view.versionId, limit: 8 });
        showSuggestions(
          data.suggestions.map((s) => ({
            kind: 'book',
            id: s.id,
            label: s.name,
            local: s.localName !== s.name ? s.localName : null,
            meta: `${s.chapters} ch`,
            insert: `${s.localName || s.name} `,
          })),
        );
      } else if (text.trim().length >= 3) {
        const data = await client.command('keywordSearch', { query: text, versionId: view.versionId, limit: 8 });
        showSuggestions(
          data.results.map((r) => ({
            kind: 'verse',
            label: r.reference,
            snippet: r.text,
            insert: r.reference,
            run: true,
          })),
        );
      } else {
        hideSuggestions();
      }
    } catch {
      hideSuggestions();
    }
  }, 130);

  function showSuggestions(items) {
    view.suggestions = items;
    view.activeSuggestion = -1;

    if (!items.length) return hideSuggestions();

    render(
      ui.suggestList,
      items.map((item, index) =>
        el(
          'li',
          {
            class: `suggest-item${item.kind === 'verse' ? ' suggest-verse' : ''}`,
            role: 'option',
            dataset: { index: String(index) },
            onMousedown: (e) => {
              // mousedown, not click: the input's blur would close the list first.
              e.preventDefault();
              chooseSuggestion(index);
            },
          },
          el('span', { class: 'suggest-name', text: item.label }),
          item.local ? el('span', { class: 'suggest-local', text: item.local }) : null,
          item.snippet ? el('span', { class: 'suggest-snippet', text: item.snippet }) : null,
          item.meta ? el('span', { class: 'suggest-meta', text: item.meta }) : null,
        ),
      ),
    );
    ui.suggestList.hidden = false;
  }

  function hideSuggestions() {
    ui.suggestList.hidden = true;
    clear(ui.suggestList);
    view.suggestions = [];
    view.activeSuggestion = -1;
  }

  function highlightSuggestion(index) {
    const items = [...ui.suggestList.children];
    items.forEach((node, i) => node.classList.toggle('is-active', i === index));
    view.activeSuggestion = index;
    if (items[index]) items[index].scrollIntoView({ block: 'nearest' });
  }

  function chooseSuggestion(index) {
    const item = view.suggestions[index];
    if (!item) return;
    ui.searchInput.value = item.insert;
    updateSearchWrap();
    hideSuggestions();

    if (item.run) runSearch();
    else {
      ui.searchInput.focus();
      // Caret at the end, ready for "3:16".
      ui.searchInput.setSelectionRange(item.insert.length, item.insert.length);
    }
  }

  async function runSearch({ show = false } = {}) {
    const query = ui.searchInput.value.trim();
    if (!query) return;
    hideSuggestions();
    setBusy(true);

    try {
      const result = await client.command('search', { query, versionId: view.versionId });

      if (result.kind === 'search') {
        // Not a reference - offer the keyword hits.
        showSuggestions(
          result.results.slice(0, 12).map((r) => ({
            kind: 'verse',
            label: r.reference,
            snippet: r.text,
            insert: r.reference,
            run: true,
          })),
        );
        setNote(`${result.results.length} verse${result.results.length === 1 ? '' : 's'} matched "${query}".`);
        return;
      }

      applyPassage(result.passage);
      setNote('');
      if (show) await doShow();
    } catch (err) {
      setNote(err.message, true);
      if (err.code !== 'INVALID_REFERENCE' && err.code !== 'SCRIPTURE_NOT_FOUND') {
        notify(err.message, 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  ui.searchInput.addEventListener('input', () => {
    updateSearchWrap();
    fetchSuggestions(ui.searchInput.value);
  });

  ui.searchInput.addEventListener('keydown', (event) => {
    const count = view.suggestions.length;

    if (event.key === 'ArrowDown' && count) {
      event.preventDefault();
      highlightSuggestion((view.activeSuggestion + 1) % count);
      return;
    }
    if (event.key === 'ArrowUp' && count) {
      event.preventDefault();
      highlightSuggestion((view.activeSuggestion - 1 + count) % count);
      return;
    }
    if (event.key === 'Escape' && !ui.suggestList.hidden) {
      event.preventDefault();
      event.stopPropagation(); // do not let Escape also hide the stream
      hideSuggestions();
      return;
    }
    if (event.key === 'Tab' && view.activeSuggestion >= 0) {
      event.preventDefault();
      chooseSuggestion(view.activeSuggestion);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (view.activeSuggestion >= 0) {
        chooseSuggestion(view.activeSuggestion);
        return;
      }
      // Ctrl+Enter: straight to air.
      runSearch({ show: event.ctrlKey || event.metaKey });
    }
  });

  ui.searchInput.addEventListener('blur', () => setTimeout(hideSuggestions, 120));
  ui.searchBtn.addEventListener('click', () => runSearch());
  ui.clearSearch.addEventListener('click', () => {
    ui.searchInput.value = '';
    updateSearchWrap();
    hideSuggestions();
    ui.searchInput.focus();
  });

  // ── navigation ─────────────────────────────────────────────────────────

  async function navigate(direction, unit) {
    try {
      const result = await client.command('navigate', { direction, unit, versionId: view.versionId });
      if (result.atBoundary) {
        setNote(direction === 'next' ? 'End of the Bible.' : 'Start of the Bible.');
        return;
      }
      applyPassage(result.passage);
      setNote('');
    } catch (err) {
      setNote(err.message, true);
    }
  }

  ui.prevVerse.addEventListener('click', () => navigate('prev', 'verse'));
  ui.nextVerse.addEventListener('click', () => navigate('next', 'verse'));
  ui.prevChapter.addEventListener('click', () => navigate('prev', 'chapter'));
  ui.nextChapter.addEventListener('click', () => navigate('next', 'chapter'));

  // ── live controls ──────────────────────────────────────────────────────

  async function doShow() {
    try {
      await client.command('show', {});
      setNote('');
    } catch (err) {
      setNote(err.message, true);
    }
  }

  async function doHide() {
    try {
      await client.command('hide', {});
    } catch (err) {
      setNote(err.message, true);
    }
  }

  ui.show.addEventListener('click', doShow);
  ui.hide.addEventListener('click', doHide);
  ui.blank.addEventListener('click', () => client.command('blank', {}).catch((e) => setNote(e.message, true)));

  ui.clear.addEventListener('click', async () => {
    const confirmFirst = ctx.settings && ctx.settings.ui && ctx.settings.ui.confirmClear;
    if (confirmFirst) {
      const { confirmModal } = await import('./modal.js');
      const ok = await confirmModal({
        title: 'Clear scripture',
        message: 'Remove the scripture from the screen and unload it?',
        confirmLabel: 'Clear',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await client.command('clear', {});
      ui.searchInput.value = '';
      updateSearchWrap();
      setNote('');
    } catch (err) {
      setNote(err.message, true);
    }
  });

  ui.favorite.addEventListener('click', async () => {
    try {
      const result = await client.command('toggleFavorite', {});
      ui.favorite.textContent = result.favorite ? '★' : '☆';
      ui.favorite.classList.toggle('is-on', result.favorite);
      ctx.emit('favorites-changed');
    } catch (err) {
      notify(err.message, 'error');
    }
  });

  ui.addPlaylist.addEventListener('click', () => {
    if (!view.lastPassage) return notify('Load a scripture first.', 'info');
    ctx.emit('add-to-playlist', view.lastPassage);
  });

  // ── text size (spec section 6: font size) ──────────────────────────────

  /**
   * Adjust the on-screen text size.
   *
   * This is a multiplier stored in settings, not an edit to the template, for
   * two reasons: it works on the built-in templates without forcing the
   * operator through a "duplicate this template" step, and it survives
   * switching template mid-service.
   *
   * Steps are 10% and the result applies to every connected display at once.
   */
  const FONT_MIN = 0.5;
  const FONT_MAX = 3;

  async function setFontScale(next) {
    const clamped = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(next * 100) / 100));
    view.fontScale = clamped;
    renderFontScale();
    try {
      await client.put('/api/settings', { fontScale: clamped });
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function renderFontScale() {
    const percent = Math.round(view.fontScale * 100);
    ui.fontScale.textContent = `${percent}%`;
    ui.fontScale.classList.toggle('is-modified', Math.abs(view.fontScale - 1) > 0.001);
    ui.fontSmaller.disabled = view.fontScale <= FONT_MIN + 0.001;
    ui.fontLarger.disabled = view.fontScale >= FONT_MAX - 0.001;
  }

  ui.fontLarger.addEventListener('click', () => setFontScale(view.fontScale + 0.1));
  ui.fontSmaller.addEventListener('click', () => setFontScale(view.fontScale - 0.1));
  ui.fontScale.addEventListener('click', () => setFontScale(1));

  async function loadFontScale() {
    try {
      const data = await client.get('/api/settings');
      view.fontScale = Number(data.settings.fontScale) || 1;
      renderFontScale();
    } catch {
      renderFontScale();
    }
  }

  // ── rendering ──────────────────────────────────────────────────────────

  /**
   * Render a passage into the preview.
   * Text is written via textContent only - scripture is never parsed as HTML.
   */
  function applyPassage(passage, { syncPickers: doSync = true } = {}) {
    view.lastPassage = passage;
    if (!passage) {
      ui.previewBody.hidden = true;
      ui.previewEmpty.hidden = false;
      return;
    }

    ui.previewEmpty.hidden = true;
    ui.previewBody.hidden = false;
    ui.previewReference.textContent = passage.reference;
    ui.previewVersion.textContent = passage.versionAbbrev || passage.versionName || '';

    const showNumbers = passage.verses.length > 1;
    render(
      ui.previewText,
      passage.verses.map((v) =>
        el(
          'span',
          { class: 'preview-verse' },
          showNumbers ? el('span', { class: 'verse-num', text: String(v.verse) }) : null,
          v.text,
          ' ',
        ),
      ),
    );

    ui.favorite.textContent = passage.isFavorite ? '★' : '☆';
    ui.favorite.classList.toggle('is-on', Boolean(passage.isFavorite));

    if (doSync) syncPickers(passage);
  }

  function setNote(message, isError = false) {
    ui.liveNote.textContent = message || '';
    ui.liveNote.classList.toggle('is-error', Boolean(isError) && Boolean(message));
  }

  function setBusy(busy) {
    ui.searchBtn.disabled = busy;
    ui.searchBtn.textContent = busy ? '…' : 'SEARCH';
  }

  // ── external state ─────────────────────────────────────────────────────

  /** Reflect server state (which may have been changed by a remote). */
  function applyState(state) {
    const live = state.visible && !state.blanked;
    document.body.classList.toggle('is-live', live);

    ui.livePill.dataset.state = state.blanked ? 'blank' : live ? 'live' : 'off';
    ui.livePill.textContent = state.blanked ? 'BLANKED' : live ? 'ON AIR' : 'OFF AIR';

    if (state.versionId && state.versionId !== view.versionId) {
      view.versionId = state.versionId;
      if (ui.versionSelect.value !== state.versionId) {
        ui.versionSelect.value = state.versionId;
        loadBooks();
      }
    }

    // Only re-render when the passage actually changed, so the operator's
    // scroll position in a long chapter is preserved.
    const incoming = state.preview || state.live;
    if (incoming && (!view.lastPassage || view.lastPassage.refKey !== incoming.refKey || view.lastPassage.versionId !== incoming.versionId)) {
      applyPassage(incoming);
    } else if (!incoming && view.lastPassage) {
      applyPassage(null);
    }

    if (state.connections) applyConnections(state.connections);
  }

  function applyConnections(connections) {
    const n = connections.displays || 0;
    ui.displayCount.textContent = String(n);
    ui.displayPill.classList.toggle('is-warn', n === 0);
    ui.displayPill.title =
      n === 0
        ? 'No Church Bible Display source is connected. Add a Browser Source pointing at the display URL.'
        : `${n} display source${n === 1 ? '' : 's'} connected`;
  }

  return {
    ui,
    view,
    loadVersions,
    loadBooks,
    loadFontScale,
    setFontScale,
    adjustFontScale: (delta) => setFontScale(view.fontScale + delta),
    applyState,
    applyPassage,
    setNote,
    navigate,
    doShow,
    doHide,
    runSearch,
    focusSearch: () => {
      ui.searchInput.focus();
      ui.searchInput.select();
    },
    get currentPassage() {
      return view.lastPassage;
    },
  };
}
