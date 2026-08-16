import { BibleControlClient } from '../shared/client.js';
import { el, render, $ } from '../shared/dom.js';

/**
 * Display Engine (spec sections 6, 7, 19).
 *
 * Takes a `display:state` message - a passage plus a fully resolved style
 * object - and renders it. Three properties matter more than anything else
 * here, because this page is composited into a live broadcast:
 *
 *   Never flash.    Style changes are applied to the existing DOM. The panel is
 *                   only re-animated when the passage itself changes.
 *   Never overflow. Long passages auto-fit by shrinking type, never by
 *                   spilling outside the safe area.
 *   Never execute.  Scripture text is written with textContent only. No
 *                   innerHTML anywhere on this page, at any point.
 */

const params = new URLSearchParams(location.search);
const outputId = params.get('output') || 'stream';
const token = params.get('token');

const client = new BibleControlClient({ role: 'display', token, name: outputId });

const ui = {
  stage: $('#stage'),
  scripture: $('#scripture'),
  reference: $('#reference'),
  translation: $('#translation'),
  referenceLine: $('#reference-line'),
  referenceBelowLine: $('#reference-line-below'),
  referenceBelow: $('#reference-below'),
  translationBelow: $('#translation-below'),
  text: $('#text'),
  logo: $('#logo'),
  confidence: $('#confidence'),
  confLive: $('#conf-live'),
  confNext: $('#conf-next'),
  confNextText: $('#conf-next-text'),
  offline: $('#offline'),
  offlineMessage: $('#offline-message'),
};

/** What is currently rendered, so we can tell a restyle from a new passage. */
let rendered = { refKey: null, versionId: null, styleHash: null };
let customFontFace = null;

// ── style application ───────────────────────────────────────────────────────

/** Template key -> CSS custom property. */
const CSS_VARS = {
  fontFamily: '--font-family',
  fontSize: '--font-size',
  fontWeight: '--font-weight',
  fontStyle: '--font-style',
  lineHeight: '--line-height',
  letterSpacing: '--letter-spacing',
  textColor: '--text-color',
  textTransform: '--text-transform',
  textShadow: '--text-shadow',

  referenceFontSize: '--reference-size',
  referenceFontWeight: '--reference-weight',
  referenceColor: '--reference-color',
  referenceTransform: '--reference-transform',
  referenceLetterSpacing: '--reference-spacing',
  referenceMargin: '--reference-margin',

  translationFontSize: '--translation-size',
  translationColor: '--translation-color',
  translationTransform: '--translation-transform',

  verseNumberSize: '--verse-number-size',
  verseNumberColor: '--verse-number-color',
  verseNumberWeight: '--verse-number-weight',

  padding: '--panel-padding',
  borderRadius: '--panel-radius',
  boxShadow: '--panel-shadow',
  maxWidth: '--panel-max-width',
  width: '--panel-width',
  safeArea: '--safe-area',
  offsetY: '--offset-y',
  accentWidth: '--accent-width',
  accentColor: '--accent-color',
  logoHeight: '--logo-height',
  textAlign: '--text-align',
};

function applyStyle(style) {
  const root = document.documentElement.style;

  for (const [key, cssVar] of Object.entries(CSS_VARS)) {
    if (style[key] !== undefined && style[key] !== null && style[key] !== '') {
      root.setProperty(cssVar, String(style[key]));
    }
  }

  root.setProperty('--animation-ms', `${Number(style.animationMs) || 0}ms`);
  root.setProperty('--panel-background', backgroundValue(style));
  root.setProperty('--panel-backdrop', style.backgroundBlur && style.backgroundBlur !== '0px' ? `blur(${style.backgroundBlur})` : 'none');
  root.setProperty(
    '--panel-border',
    style.borderWidth && style.borderWidth !== '0px'
      ? `${style.borderWidth} ${style.borderStyle || 'solid'} ${style.borderColor || 'transparent'}`
      : '0px solid transparent',
  );
  root.setProperty('--logo-opacity', String(style.logoOpacity ?? 0.9));

  ui.stage.dataset.position = style.position || 'bottom';
  ui.stage.dataset.align = alignToFlex(style.textAlign);

  ui.scripture.dataset.anim = style.animationIn || 'fade';
  ui.scripture.dataset.accent = style.accentEdge || 'none';
  ui.scripture.dataset.textAlign = style.textAlign || 'left';
  ui.scripture.dataset.logo = style.logoUrl && style.logoPosition !== 'none' ? style.logoPosition || 'top-right' : 'none';

  // Background image lives on a separate property so the gradient/colour
  // variable stays a single value.
  if (style.backgroundType === 'image' && style.backgroundImage) {
    ui.scripture.style.backgroundImage = `url("${encodeURI(style.backgroundImage)}")`;
    ui.scripture.style.backgroundSize = fitToBackgroundSize(style.backgroundFit);
    ui.scripture.style.backgroundRepeat = style.backgroundFit === 'tile' ? 'repeat' : 'no-repeat';
    ui.scripture.style.backgroundPosition = 'center';
  } else {
    ui.scripture.style.backgroundImage = '';
  }

  // Logo.
  if (style.logoUrl && style.logoPosition !== 'none') {
    if (ui.logo.getAttribute('src') !== style.logoUrl) ui.logo.src = style.logoUrl;
    ui.logo.hidden = false;
  } else {
    ui.logo.hidden = true;
  }

  applyCustomFont(style);

  // Line clamping.
  const maxLines = Number(style.maxLines) || 0;
  if (maxLines > 0) {
    ui.text.dataset.clamp = 'true';
    root.setProperty('--max-lines', String(maxLines));
  } else {
    delete ui.text.dataset.clamp;
  }

  ui.text.dataset.paragraphs = String(Boolean(style.verseParagraphs));
}

function backgroundValue(style) {
  switch (style.backgroundType) {
    case 'none':
      return 'transparent';
    case 'gradient':
      return `linear-gradient(${style.gradientAngle || '180deg'}, ${style.gradientFrom || 'rgba(0,0,0,0.9)'}, ${style.gradientTo || 'rgba(0,0,0,0.4)'})`;
    case 'image':
      // The colour sits under the image as a fallback while it loads.
      return style.backgroundColor || 'transparent';
    case 'color':
    default:
      return style.backgroundColor || 'transparent';
  }
}

function fitToBackgroundSize(fit) {
  if (fit === 'contain') return 'contain';
  if (fit === 'stretch') return '100% 100%';
  if (fit === 'tile') return 'auto';
  return 'cover';
}

function alignToFlex(align) {
  if (align === 'center') return 'center';
  if (align === 'right') return 'right';
  return 'left';
}

/**
 * Load a church's custom font. Uses the Font Loading API so we know when it is
 * ready and can re-fit the text; a late-arriving font would otherwise reflow
 * the panel on air.
 */
async function applyCustomFont(style) {
  const url = style.customFontUrl;
  const family = style.customFontFamily;
  if (!url || !family) return;
  if (customFontFace && customFontFace.family === family && customFontFace.__url === url) return;

  try {
    const face = new FontFace(family, `url("${encodeURI(url)}")`);
    face.__url = url;
    await face.load();
    document.fonts.add(face);
    customFontFace = face;
    autoFit();
  } catch {
    /* a missing font falls back to the stack; nothing to report on stream */
  }
}

// ── passage rendering ───────────────────────────────────────────────────────

function renderPassage(passage, style) {
  if (!passage) {
    render(ui.text);
    ui.reference.textContent = '';
    ui.translation.textContent = '';
    return;
  }

  const showReference = style.showReference !== false && style.referencePosition !== 'hidden';
  const below = style.referencePosition === 'below';

  ui.referenceLine.hidden = !showReference || below;
  ui.referenceBelowLine.hidden = !showReference || !below;

  // Clear BOTH slots before writing. Switching a template from "reference
  // above" to "reference below" otherwise leaves the old reference sitting in
  // the inactive slot - invisible only for as long as nothing else exposes it,
  // and wrong the moment it is.
  ui.reference.textContent = '';
  ui.translation.textContent = '';
  ui.referenceBelow.textContent = '';
  ui.translationBelow.textContent = '';

  if (showReference) {
    const refTarget = below ? ui.referenceBelow : ui.reference;
    const transTarget = below ? ui.translationBelow : ui.translation;

    refTarget.textContent = passage.reference || '';
    transTarget.textContent =
      style.showTranslation !== false
        ? passage.languageName && passage.language !== 'en'
          ? `${passage.versionAbbrev} · ${passage.languageName}`
          : passage.versionAbbrev || passage.versionName || ''
        : '';
  }

  // Verse numbers only help when there is more than one verse on screen.
  const showNumbers = style.showVerseNumbers !== false && passage.verses.length > 1;

  render(
    ui.text,
    passage.verses.map((verse) =>
      el(
        'span',
        { class: 'verse' },
        showNumbers ? el('span', { class: 'verse-number', text: String(verse.verse) }) : null,
        // textContent path - scripture is never parsed as markup.
        verse.text,
      ),
    ),
  );

  ui.scripture.dir = passage.direction === 'rtl' ? 'rtl' : 'ltr';
  ui.scripture.lang = passage.language || 'en';
}

/**
 * Shrink the type until the panel fits inside the safe area.
 *
 * A binary search would converge faster, but a linear walk down in 2px steps
 * is more predictable: two passages of similar length settle on the same size,
 * so the text does not visibly jump between consecutive verses.
 */
let fitFrame = null;
function autoFit(style = currentStyle) {
  cancelAnimationFrame(fitFrame);
  if (!style || style.autoFit === false) {
    ui.text.style.fontSize = '';
    return;
  }

  fitFrame = requestAnimationFrame(() => {
    ui.text.style.fontSize = '';

    const base = parseFloat(getComputedStyle(ui.text).fontSize);
    const min = parseFloat(style.minFontSize) || 22;
    if (!base || base <= min) return;

    const available = availableHeight();
    if (available <= 0) return;

    let size = base;
    // 40 iterations at 2px covers an 80px reduction, far beyond any real case.
    for (let i = 0; i < 40 && size > min; i++) {
      if (ui.scripture.scrollHeight <= available && ui.text.scrollHeight <= ui.text.clientHeight + 1) break;
      size -= 2;
      ui.text.style.fontSize = `${size}px`;
    }
  });
}

/** Height the panel may occupy before it breaks the safe area. */
function availableHeight() {
  const stageStyle = getComputedStyle(ui.stage);
  const padTop = parseFloat(stageStyle.paddingTop) || 0;
  const padBottom = parseFloat(stageStyle.paddingBottom) || 0;
  const confidence = ui.confidence.hidden ? 0 : ui.confidence.offsetHeight;
  return window.innerHeight - padTop - padBottom - confidence;
}

// ── confidence monitor ──────────────────────────────────────────────────────

function renderConfidence(state) {
  const isConfidence = state.output && state.output.mode === 'confidence';
  ui.confidence.hidden = !isConfidence;
  if (!isConfidence) return;

  ui.confLive.textContent = state.passage && state.visible ? state.passage.reference : '—';

  const next = state.next;
  ui.confNext.textContent = next ? next.reference : '—';
  ui.confNextText.textContent = next ? next.verses.map((v) => v.text).join(' ') : '';
}

// ── state handling ──────────────────────────────────────────────────────────

let currentStyle = null;

function applyState(state) {
  ui.offline.hidden = true;

  currentStyle = state.style || {};
  applyStyle(currentStyle);

  const passage = state.passage;
  const key = passage ? `${passage.versionId}|${passage.refKey}` : null;
  const changed = key !== rendered.refKey;

  if (changed) {
    if (state.visible && rendered.refKey && passage) {
      // Already on air and the passage changed: cross-fade rather than
      // hide-then-show, so there is no gap where the overlay disappears.
      crossFade(() => {
        renderPassage(passage, currentStyle);
        autoFit();
      });
    } else {
      renderPassage(passage, currentStyle);
      autoFit();
    }
    rendered.refKey = key;
  } else {
    // Same passage, new styling - repaint without re-animating.
    renderPassage(passage, currentStyle);
    autoFit();
  }

  ui.scripture.dataset.visible = String(Boolean(state.visible && passage));
  renderConfidence(state);
}

/** Brief fade-out/in used when the verse changes while already visible. */
function crossFade(swap) {
  const duration = Math.min(160, (Number(currentStyle.animationMs) || 320) / 2);
  if (currentStyle.changeAnimation === 'none' || duration < 40) {
    swap();
    return;
  }
  ui.scripture.style.transition = `opacity ${duration}ms linear`;
  ui.scripture.style.opacity = '0';
  setTimeout(() => {
    swap();
    ui.scripture.style.opacity = '1';
    setTimeout(() => {
      ui.scripture.style.transition = '';
      ui.scripture.style.opacity = '';
    }, duration);
  }, duration);
}

// ── connection ──────────────────────────────────────────────────────────────

client.on('state', (state) => {
  if (state.type !== 'display:state') return;
  applyState(state);
});

client.on('connection', ({ connected }) => {
  if (connected) {
    ui.offline.hidden = true;
    return;
  }
  // Keep whatever is on screen. Blanking the overlay because a socket blipped
  // would be far worse on air than showing a slightly stale verse.
  ui.offlineMessage.textContent = 'Reconnecting to Bible Control…';
  ui.offline.hidden = ui.scripture.dataset.visible === 'true';
});

// Re-fit when OBS resizes the source.
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => autoFit(), 120);
});

// Announce which output this is, in case the query string was stripped.
client.on('welcome', () => {
  if (client.socket && client.socket.readyState === WebSocket.OPEN) {
    client.socket.send(JSON.stringify({ type: 'hello', output: outputId }));
  }
});

ui.offline.hidden = false;
client.connect();

// Never let a rendering error leave a broken overlay on stream.
window.addEventListener('error', (event) => {
  console.error('[bible-display]', event.message);
});
