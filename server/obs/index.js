'use strict';
/**
 * OBS Integration Layer (spec sections 5, 16, 19).
 *
 * Bible Control learns about OBS scenes and sources from whichever of its two
 * front ends is running:
 *
 *   native plugin   reads them straight from the OBS frontend API
 *                   (obs_frontend_get_scenes) and POSTs them here
 *   browser dock    connects to obs-websocket v5 from the dock page itself and
 *                   POSTs what it finds
 *
 * Either way the results land in this one place, so the phone remote and the
 * settings screen see the same scene list regardless of how OBS was reached.
 * Neither path is required: scripture display works with no OBS connection at
 * all, because the Browser Source pulls from this server rather than the other
 * way round.
 */

const { logger } = require('../core/logger');
const { Errors } = require('../core/errors');

const log = logger('obs');

/** Treat data older than this as stale - OBS scenes change between services. */
const FRESH_MS = 60_000;

class ObsBridge {
  constructor({ settings }) {
    this.settings = settings;
    this.connected = false;
    this.via = null; // 'native' | 'obs-websocket' | null
    this.obsVersion = null;
    this.currentScene = null;
    this.scenes = []; // [{name, sources: [{name, kind}]}]
    this.updatedAt = 0;
    this.lastError = null;
  }

  /**
   * Called by the native plugin or the dock once it has read OBS's state.
   */
  report({ scenes = [], currentScene = null, obsVersion = null, via = 'unknown' }) {
    this.scenes = Array.isArray(scenes)
      ? scenes.map((s) => ({
          name: String(s.name || ''),
          sources: Array.isArray(s.sources)
            ? s.sources.map((src) => ({ name: String(src.name || ''), kind: src.kind || null }))
            : [],
        }))
      : [];
    this.currentScene = currentScene;
    this.obsVersion = obsVersion;
    this.via = via;
    this.connected = true;
    this.updatedAt = Date.now();
    this.lastError = null;
    log.info(`OBS reported ${this.scenes.length} scene(s) via ${via}`);
    return this.status();
  }

  connect(opts = {}) {
    // Connection itself happens in the front end; this records intent so the
    // dock reconnects automatically next time OBS starts.
    this.settings.update({
      obs: {
        ...this.settings.get('obs'),
        websocketUrl: opts.url || this.settings.get('obs').websocketUrl || 'ws://127.0.0.1:4455',
        autoConnect: opts.autoConnect !== false,
      },
    });
    return this.status();
  }

  disconnect() {
    this.connected = false;
    this.via = null;
    this.scenes = [];
    this.currentScene = null;
    return this.status();
  }

  fail(message) {
    this.connected = false;
    this.lastError = message;
    log.warn('OBS connection problem:', message);
    return this.status();
  }

  status() {
    return {
      connected: this.connected,
      stale: this.connected && Date.now() - this.updatedAt > FRESH_MS,
      via: this.via,
      obsVersion: this.obsVersion,
      currentScene: this.currentScene,
      sceneCount: this.scenes.length,
      updatedAt: this.updatedAt,
      lastError: this.lastError,
      binding: this.settings.get('obs'),
    };
  }

  /** Scene and source lists for the settings dropdowns. */
  sceneList() {
    if (!this.connected) throw Errors.obsDisconnected();
    return {
      scenes: this.scenes.map((s) => s.name),
      currentScene: this.currentScene,
      sources: this.scenes.map((s) => ({ scene: s.name, sources: s.sources })),
      /** Sources that look like a Bible display, to pre-select the right one. */
      likelyDisplays: this.findDisplaySources(),
    };
  }

  scenes_() {
    return this.sceneList();
  }

  /**
   * Guess which Browser Source is the Church Bible Display, by name and by
   * whether its URL points at this server.
   */
  findDisplaySources() {
    const hits = [];
    for (const scene of this.scenes) {
      for (const source of scene.sources) {
        const name = source.name || '';
        if (/bible|scripture|verse/i.test(name) || (source.kind || '').includes('browser')) {
          hits.push({ scene: scene.name, source: name, kind: source.kind });
        }
      }
    }
    return hits;
  }

  /** Verify the configured source still exists (spec section 21). */
  validateBinding() {
    const binding = this.settings.get('obs');
    if (!this.connected || !binding.source) return { ok: true, checked: false };
    const found = this.scenes.some((s) => s.sources.some((src) => src.name === binding.source));
    if (!found) {
      return {
        ok: false,
        checked: true,
        error: Errors.obsSourceUnavailable(binding.source).toJSON().error,
      };
    }
    return { ok: true, checked: true };
  }
}

/** Thin wrapper matching the shape routes.js expects. */
function createObsBridge(deps) {
  const bridge = new ObsBridge(deps);
  return {
    report: (data) => bridge.report(data),
    status: () => bridge.status(),
    scenes: () => bridge.sceneList(),
    connect: (opts) => bridge.connect(opts),
    disconnect: () => bridge.disconnect(),
    fail: (msg) => bridge.fail(msg),
    validateBinding: () => bridge.validateBinding(),
    _bridge: bridge,
  };
}

module.exports = { ObsBridge, createObsBridge };
