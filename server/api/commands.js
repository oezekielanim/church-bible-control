'use strict';
/**
 * Live control commands.
 *
 * One dispatcher shared by every controller - the OBS dock, the phone remote,
 * OBS hotkeys via the native plugin, and the REST endpoint. Because they all
 * land here, a hotkey press and a dock click are literally the same operation
 * and can never drift apart.
 *
 * Contract: every handler returns a plain object, and throws AppError for
 * anything the operator needs to know about. Nothing here writes to the socket;
 * broadcasting is the caller's job.
 */

const refLib = require('../bible/reference');
const { Errors, AppError } = require('../core/errors');
const { logger } = require('../core/logger');

const log = logger('commands');

/**
 * Build the dispatcher.
 * @param {object} ctx - application services
 */
function createCommands(ctx) {
  const { engine, state, settings, history, favorites, playlists, registry } = ctx;

  /** Version the operator is currently working in. */
  const currentVersion = (override) => override || settings.get('defaultVersion');

  /**
   * Where "3:16" and "16" are interpreted from. Preview wins over live because
   * the operator is navigating the preview.
   */
  const navContext = () => {
    const base = state.preview || state.live;
    if (!base || !base.passage) return {};
    return { bookId: base.passage.bookId, chapter: base.passage.start.chapter };
  };

  /** Attach the operator-facing flags the dock needs on every payload. */
  const decorate = (payload) => {
    if (!payload) return payload;
    return {
      ...payload,
      isFavorite: favorites.isFavorite(payload.refKey, payload.versionId),
      alternatives: registry.alternatives(payload.versionId).map((v) => ({
        id: v.id,
        abbrev: v.abbrev,
        name: v.name,
        languageName: v.languageName,
      })),
    };
  };

  const handlers = {
    // -- lookup -----------------------------------------------------------

    /**
     * Resolve whatever the operator typed. Returns either a passage (loaded
     * into the preview) or a list of keyword hits for them to choose from.
     */
    async search({ query, versionId, autoPreview = true }) {
      if (!query || !String(query).trim()) throw Errors.badRequest('Type a reference or a keyword to search.');
      const version = currentVersion(versionId);
      const result = await engine.resolve(version, String(query), navContext());

      if (result.kind === 'passage') {
        const payload = decorate(result.passage);
        if (autoPreview) state.setPreview(payload);
        return { kind: 'passage', passage: payload };
      }
      return result;
    },

    /** Load an explicit reference or a stored passage object. */
    async load({ reference, passage, versionId, autoPreview = true }) {
      const version = currentVersion(versionId);
      const parsed = passage || refLib.parse(reference, navContext());
      const payload = decorate(await engine.lookup(version, parsed));
      if (autoPreview) state.setPreview(payload);
      return { passage: payload };
    },

    /** Book/chapter/verse dropdown navigation. */
    async goto({ bookId, chapter, verse, endVerse, versionId, autoPreview = true }) {
      const version = currentVersion(versionId);
      const parsed = refLib.make(bookId, chapter, verse ?? null, endVerse ?? null);
      const payload = decorate(await engine.lookup(version, parsed));
      if (autoPreview) state.setPreview(payload);
      return { passage: payload };
    },

    /** Autocomplete for the search box. */
    suggest({ fragment, versionId, limit = 8 }) {
      return { suggestions: engine.suggest(fragment, { versionId: currentVersion(versionId), limit }) };
    },

    /** Keyword search results without touching the preview. */
    async keywordSearch({ query, versionId, limit = 40, bookId = null }) {
      const results = await engine.search(currentVersion(versionId), query, { limit, bookId });
      return { results, query };
    },

    // -- live control -----------------------------------------------------

    /** Put the preview on screen. The single most important command here. */
    show({ passage = null, origin = 'dock' } = {}) {
      if (!passage && !state.preview) {
        throw Errors.badRequest('Nothing is loaded. Search for a scripture first.');
      }
      const snapshot = state.show(passage, { origin });

      // Presentation Mode: mark the item done and queue the following one.
      if (settings.get('advancePlaylistOnShow') && ctx.session.playlistId) {
        try {
          markPlaylistProgress(ctx, snapshot.live);
        } catch (err) {
          log.debug('playlist progress update skipped:', err.message);
        }
      }
      return snapshot;
    },

    hide({ origin = 'dock' } = {}) {
      return state.hide({ origin });
    },

    clear({ origin = 'dock' } = {}) {
      return state.clear({ origin });
    },

    blank() {
      return state.toggleBlank();
    },

    /** Load into preview without showing - used by history/favourite clicks. */
    async preview({ reference, passage, versionId }) {
      const { passage: payload } = await handlers.load({ reference, passage, versionId, autoPreview: true });
      return { passage: payload };
    },

    // -- navigation -------------------------------------------------------

    /**
     * @param {'next'|'prev'} direction
     * @param {'verse'|'chapter'} unit
     */
    async navigate({ direction = 'next', unit = 'verse', versionId, origin = 'dock' }) {
      const base = state.preview || state.live;
      if (!base) throw Errors.badRequest('Nothing is loaded. Search for a scripture first.');

      const version = currentVersion(versionId) || base.versionId;
      const result =
        unit === 'chapter'
          ? await engine.navigateChapter(version, base.passage, direction)
          : await engine.navigate(version, base.passage, direction);

      if (!result) {
        // Hitting the start or end of the Bible is not an error worth a dialog.
        return { passage: decorate(base), atBoundary: true, ...state.snapshot() };
      }

      const payload = decorate(result);
      // If scripture is already live, move the audience with the operator.
      const snapshot = state.update(payload, { origin });
      return { passage: payload, atBoundary: false, ...snapshot };
    },

    // -- translations -----------------------------------------------------

    /**
     * Same passage, different translation (spec section 12). Applies live if
     * scripture is already on screen, so a mid-sermon switch to Twi is one click.
     */
    async switchVersion({ versionId, origin = 'dock', persist = true }) {
      if (!versionId) throw Errors.badRequest('Choose a Bible version.');
      const base = state.preview || state.live;

      if (persist) settings.set('defaultVersion', versionId);
      if (!base) return { passage: null, ...state.snapshot() };

      let payload;
      try {
        payload = decorate(await engine.switchVersion(versionId, base.passage));
      } catch (err) {
        // A translation missing this passage must not lose what is on screen.
        if (err instanceof AppError && err.code === 'SCRIPTURE_NOT_FOUND') {
          return { passage: decorate(base), error: err.toJSON().error, ...state.snapshot() };
        }
        throw err;
      }

      const snapshot = state.update(payload, { origin });
      return { passage: payload, ...snapshot };
    },

    versions() {
      return { versions: engine.versions(), current: settings.get('defaultVersion') };
    },

    books({ versionId }) {
      return { books: engine.books(currentVersion(versionId)) };
    },

    structure({ versionId, bookId, chapter }) {
      const version = currentVersion(versionId);
      return {
        chapters: engine.chapterCount(version, bookId),
        verses: chapter ? engine.verseCount(version, bookId, chapter) : null,
      };
    },

    // -- favourites -------------------------------------------------------

    toggleFavorite({ passage = null }) {
      const target = passage || state.preview || state.live;
      if (!target) throw Errors.badRequest('Nothing is loaded to add to favourites.');
      const result = favorites.toggle(target);
      if (state.preview && state.preview.refKey === target.refKey) {
        state.setPreview({ ...state.preview, isFavorite: result.favorite });
      }
      return result;
    },

    // -- presentation mode ------------------------------------------------

    /** Bind a playlist to this session so SHOW can advance it. */
    setPlaylist({ playlistId }) {
      ctx.session.playlistId = playlistId || null;
      ctx.session.playlistIndex = 0;
      if (!playlistId) return { playlist: null };
      const playlist = playlists.get(playlistId);
      if (!playlist) throw Errors.notFound(`Playlist ${playlistId}`);
      return { playlist };
    },

    /** Load a specific item from the active list into the preview. */
    async playlistItem({ itemId, show = false, origin = 'dock' }) {
      const item = findPlaylistItem(playlists, ctx.session.playlistId, itemId);
      if (!item) throw Errors.notFound('That scripture is no longer in the list.');

      const version = item.versionId || currentVersion();
      const payload = decorate(await engine.lookup(version, item.passage));
      ctx.session.playlistIndex = item.position;

      // Route through the show handler rather than calling state.show directly,
      // so clicking an item and pressing SHOW behave identically - including
      // ticking the item off the list.
      if (show) return { passage: payload, ...handlers.show({ passage: payload, origin }) };

      state.setPreview(payload);
      // Queue the following item so a confidence monitor can show what is next.
      await queueNext(ctx, item);
      return { passage: payload, ...state.snapshot() };
    },

    /** Step through the active list (spec section 11). */
    async playlistStep({ direction = 'next', show = false, origin = 'dock' }) {
      const playlistId = ctx.session.playlistId;
      if (!playlistId) throw Errors.badRequest('No sermon list is open.');
      const items = playlists.items(playlistId);
      if (!items.length) throw Errors.badRequest('That sermon list is empty.');

      const currentIndex = items.findIndex((i) => i.position === ctx.session.playlistIndex);
      const nextIndex =
        direction === 'next'
          ? Math.min(items.length - 1, currentIndex + 1)
          : Math.max(0, currentIndex - 1);

      const item = items[nextIndex === -1 ? 0 : nextIndex];
      return handlers.playlistItem({ itemId: item.id, show, origin });
    },

    // -- state ------------------------------------------------------------

    getState() {
      return {
        ...state.snapshot(),
        versionId: settings.get('defaultVersion'),
        playlistId: ctx.session.playlistId || null,
      };
    },

    /** Diagnostics for the settings screen. */
    stats() {
      return {
        engine: engine.stats(),
        history: history.count(),
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      };
    },
  };

  return handlers;
}

// -- helpers ----------------------------------------------------------------

function findPlaylistItem(playlists, playlistId, itemId) {
  if (!playlistId) return null;
  return playlists.items(playlistId).find((i) => i.id === itemId) || null;
}

/** Mark the shown item done, if it is the one the operator was on. */
function markPlaylistProgress(ctx, live) {
  const { playlists, session } = ctx;
  if (!session.playlistId || !live) return;
  const items = playlists.items(session.playlistId);
  const match = items.find((i) => i.refKey === live.refKey);
  if (match && !match.done) playlists.updateItem(match.id, { done: true });
}

/** Preload the item after `item` into state.next for confidence monitors. */
async function queueNext(ctx, item) {
  const { playlists, engine, state, settings, session } = ctx;
  if (!session.playlistId) return;
  const items = playlists.items(session.playlistId);
  const idx = items.findIndex((i) => i.id === item.id);
  const following = idx >= 0 ? items[idx + 1] : null;
  if (!following) {
    state.setNext(null);
    return;
  }
  try {
    const version = following.versionId || settings.get('defaultVersion');
    state.setNext(await engine.lookup(version, following.passage));
  } catch {
    state.setNext(null); // a bad entry in the list must not break navigation
  }
}

module.exports = { createCommands };
