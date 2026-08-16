'use strict';
/**
 * Live display state - the single source of truth for what is on screen.
 *
 * Everything that can change the stream goes through here: the dock, the
 * remote, OBS hotkeys, Presentation Mode. Every change emits one event that the
 * communication layer broadcasts to every connected display and controller, so
 * two operators on two devices always see the same thing (spec section 5).
 *
 * The distinction that matters during a service:
 *   preview - what the operator is looking at, invisible to the congregation
 *   live    - what is actually on screen
 * They are separate fields, and only SHOW copies preview into live.
 */

const EventEmitter = require('node:events');
const { logger } = require('../core/logger');

const log = logger('display');

class DisplayState extends EventEmitter {
  constructor({ settings, history, templates, outputs }) {
    super();
    this.settings = settings;
    this.history = history;
    this.templates = templates;
    this.outputs = outputs;

    /** @type {object|null} the passage payload currently on screen */
    this.live = null;
    /** @type {object|null} the passage loaded in the dock preview */
    this.preview = null;
    /** @type {object|null} queued next item, shown on a confidence monitor */
    this.next = null;

    this.visible = false;
    /** Blank is a temporary black-out that remembers what was showing. */
    this.blanked = false;

    /** Monotonic revision so a display can tell a stale message from a new one. */
    this.revision = 0;
    this.lastChangeAt = Date.now();

    this._autoHideTimer = null;
  }

  // -- mutations ----------------------------------------------------------

  /** Load a passage into the preview without touching the stream. */
  setPreview(payload) {
    this.preview = payload || null;
    this._bump('preview');
    return this.snapshot();
  }

  /** Queue the next passage (Presentation Mode / confidence monitor). */
  setNext(payload) {
    this.next = payload || null;
    this._bump('next');
    return this.snapshot();
  }

  /**
   * Put the preview (or an explicit payload) on screen.
   * This is the hot path: SHOW must reach the display in one broadcast.
   */
  show(payload = null, { origin = 'dock', record = true } = {}) {
    const target = payload || this.preview;
    if (!target) return this.snapshot();

    this.live = target;
    this.preview = target;
    this.visible = true;
    this.blanked = false;

    if (record && this.history) {
      try {
        this.history.record(target, { origin });
      } catch (err) {
        // A history write must never stop scripture reaching the screen.
        log.warn('could not record history:', err.message);
      }
    }

    this._armAutoHide();
    this._bump('show');
    log.info(`SHOW ${target.reference} (${target.versionAbbrev}) via ${origin}`);
    return this.snapshot();
  }

  /** Take scripture off screen, keeping it loaded in the preview. */
  hide({ origin = 'dock' } = {}) {
    if (!this.visible && !this.blanked) return this.snapshot();
    this.visible = false;
    this.blanked = false;
    this._disarmAutoHide();
    this._bump('hide');
    log.info(`HIDE via ${origin}`);
    return this.snapshot();
  }

  /**
   * Clear everything - screen empty, nothing loaded. Distinct from HIDE, which
   * an operator uses between verses of the same passage.
   */
  clear({ origin = 'dock' } = {}) {
    this.live = null;
    this.preview = null;
    this.next = null;
    this.visible = false;
    this.blanked = false;
    this._disarmAutoHide();
    this._bump('clear');
    log.info(`CLEAR via ${origin}`);
    return this.snapshot();
  }

  /** Instant black-out that keeps the passage loaded. */
  toggleBlank() {
    this.blanked = !this.blanked;
    this._bump('blank');
    return this.snapshot();
  }

  /**
   * Replace what is on screen without a hide/show flicker. Used by next/prev
   * and by the translation switcher while live.
   */
  update(payload, { origin = 'dock', record = true } = {}) {
    this.preview = payload;
    if (this.visible) return this.show(payload, { origin, record });
    this._bump('preview');
    return this.snapshot();
  }

  // -- auto-hide ----------------------------------------------------------

  _armAutoHide() {
    this._disarmAutoHide();
    const seconds = Number(this.settings.get('autoHideSeconds')) || 0;
    if (seconds > 0) {
      this._autoHideTimer = setTimeout(() => {
        this._autoHideTimer = null;
        this.hide({ origin: 'auto' });
      }, seconds * 1000);
      // Do not hold the process open for a pending auto-hide.
      if (this._autoHideTimer.unref) this._autoHideTimer.unref();
    }
  }

  _disarmAutoHide() {
    if (this._autoHideTimer) {
      clearTimeout(this._autoHideTimer);
      this._autoHideTimer = null;
    }
  }

  // -- snapshots ----------------------------------------------------------

  _bump(reason) {
    this.revision++;
    this.lastChangeAt = Date.now();
    this.emit('change', { reason, state: this.snapshot() });
  }

  /** Full state for a controller (dock / remote). */
  snapshot() {
    return {
      revision: this.revision,
      visible: this.visible,
      blanked: this.blanked,
      live: this.live,
      preview: this.preview,
      next: this.next,
      lastChangeAt: this.lastChangeAt,
    };
  }

  /**
   * State for one display client, with the template already resolved for its
   * output. Sending resolved styles rather than a template id means the display
   * needs no lookup and cannot render an out-of-date style.
   */
  displayState(outputId = 'stream') {
    const output = this.outputs.resolve(outputId);
    const templateId = output.templateId || this.settings.get('activeTemplate');
    const template = this.templates.resolve(templateId);

    const s = this.settings.all();
    // Global toggles override the template, because they are what the operator
    // reaches for mid-service.
    const style = {
      ...template.config,
      showReference: template.config.showReference && s.showReference,
      showTranslation: template.config.showTranslation && s.showTranslation,
      showVerseNumbers: template.config.showVerseNumbers && s.showVerseNumbers,
      animationMs: s.transitionMs,
    };

    // Apply the live text-size multiplier. Reference and translation scale with
    // the body text so the design keeps its proportions, and the auto-fit floor
    // moves too - otherwise scaling up just hits the shrink logic and does
    // nothing visible.
    const scale = clampScale(s.fontScale);
    if (scale !== 1) {
      style.fontSize = scaleLength(style.fontSize, scale);
      style.minFontSize = scaleLength(style.minFontSize, scale);
      style.referenceFontSize = scaleLength(style.referenceFontSize, scale);
      style.translationFontSize = scaleLength(style.translationFontSize, scale);
      style.fontScale = scale;
    }

    return {
      type: 'display:state',
      revision: this.revision,
      output: { id: output.id, name: output.name, mode: output.mode },
      visible: this.visible && !this.blanked && Boolean(this.live),
      passage: this.live,
      /** Confidence monitors also get what is coming next. */
      next: output.mode === 'confidence' ? this.next || this.preview : null,
      preview: output.mode === 'confidence' ? this.preview : null,
      template: { id: template.id, name: template.name },
      style,
    };
  }

  dispose() {
    this._disarmAutoHide();
    this.removeAllListeners();
  }
}

/**
 * Keep the multiplier inside a range that stays legible and on screen. Below
 * half the template size text is unreadable at the back of a hall; above 3x a
 * single verse no longer fits the frame.
 */
const MIN_SCALE = 0.5;
const MAX_SCALE = 3;

function clampScale(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, n));
}

/**
 * Multiply a CSS length, preserving its unit so a template written in vw, em or
 * pt scales as intended rather than being coerced to pixels.
 */
function scaleLength(value, factor) {
  if (value === undefined || value === null || value === '') return value;
  const match = /^\s*(-?[\d.]+)\s*([a-z%]*)\s*$/i.exec(String(value));
  if (!match) return value; // calc(), clamp() and similar are left alone
  const n = parseFloat(match[1]);
  if (!Number.isFinite(n)) return value;
  return `${Math.round(n * factor * 100) / 100}${match[2] || 'px'}`;
}

module.exports = { DisplayState, clampScale, scaleLength, MIN_SCALE, MAX_SCALE };
