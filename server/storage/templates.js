'use strict';
/**
 * Display templates (spec sections 6 and 7).
 *
 * A template is a plain JSON style object. The display source turns it into CSS
 * custom properties, so adding a knob here needs no display-engine change, and
 * a church can hand-edit an exported template file.
 *
 * Four built-ins ship read-only. "Save as..." copies one into a user template
 * that can then be edited freely.
 */

const { Errors } = require('../core/errors');

/**
 * Every style key the display understands, with safe defaults.
 * Anything absent from a template falls back to this.
 */
const BASE = {
  /** Geometry -------------------------------------------------------- */
  layout: 'lower-third', // lower-third | fullscreen | minimal | custom
  width: '100%',
  height: 'auto',
  maxWidth: '1600px',
  position: 'bottom', // top | center | bottom
  offsetX: '0px',
  offsetY: '80px',
  padding: '32px 56px',
  /** Keeps text off the edge on 4:3 projectors and phone previews. */
  safeArea: '4%',

  /** Typography ------------------------------------------------------ */
  fontFamily: "'Inter', 'Segoe UI', 'Noto Sans', system-ui, sans-serif",
  fontSize: '44px',
  fontWeight: '500',
  fontStyle: 'normal',
  lineHeight: '1.35',
  letterSpacing: '0em',
  textAlign: 'left',
  textColor: '#ffffff',
  textTransform: 'none',
  /** Shrink long passages to fit instead of overflowing the safe area. */
  autoFit: true,
  minFontSize: '22px',
  maxLines: 0, // 0 = unlimited

  /** Reference line -------------------------------------------------- */
  showReference: true,
  referencePosition: 'above', // above | below | inline-end | hidden
  referenceFontSize: '26px',
  referenceFontWeight: '700',
  referenceColor: '#ffd166',
  referenceTransform: 'uppercase',
  referenceLetterSpacing: '0.06em',
  referenceMargin: '0 0 14px 0',

  /** Translation label ----------------------------------------------- */
  showTranslation: true,
  translationPosition: 'with-reference', // with-reference | below | hidden
  translationFontSize: '18px',
  translationColor: 'rgba(255,255,255,0.62)',
  translationTransform: 'none',

  /** Verse numbers --------------------------------------------------- */
  showVerseNumbers: true,
  verseNumberSize: '0.58em',
  verseNumberColor: 'rgba(255,209,102,0.9)',
  verseNumberWeight: '700',
  /** Put each verse on its own line rather than running them together. */
  verseParagraphs: false,

  /** Background ------------------------------------------------------ */
  backgroundType: 'color', // none | color | gradient | image
  backgroundColor: 'rgba(6, 10, 20, 0.82)',
  backgroundOpacity: 1,
  gradientFrom: 'rgba(6,10,20,0.95)',
  gradientTo: 'rgba(6,10,20,0.35)',
  gradientAngle: '180deg',
  backgroundImage: '', // media:// URL or absolute https URL
  backgroundFit: 'cover', // cover | contain | stretch | tile
  backgroundBlur: '0px',

  /** Frame ----------------------------------------------------------- */
  borderWidth: '0px',
  borderColor: 'rgba(255,255,255,0.18)',
  borderStyle: 'solid',
  borderRadius: '10px',
  /** A single strong accent edge reads well on a lower third. */
  accentEdge: 'left', // none | left | top | bottom
  accentWidth: '6px',
  accentColor: '#ffd166',

  /** Depth ----------------------------------------------------------- */
  boxShadow: '0 18px 48px rgba(0,0,0,0.45)',
  textShadow: '0 2px 10px rgba(0,0,0,0.55)',

  /** Branding (Template 4) ------------------------------------------- */
  logoUrl: '',
  logoPosition: 'top-right', // top-left | top-right | bottom-left | bottom-right | none
  logoHeight: '64px',
  logoOpacity: 0.9,
  customFontUrl: '',
  customFontFamily: '',

  /** Motion ---------------------------------------------------------- */
  animationIn: 'fade-up', // none | fade | fade-up | slide-left | wipe
  animationOut: 'fade',
  animationMs: 320,
  /** Cross-fade when the verse changes while already visible. */
  changeAnimation: 'fade',
};

/**
 * Built-in templates. Each is a sparse override of BASE.
 * `id`s are stable - settings reference them.
 */
const BUILTINS = [
  {
    id: 'lower-third',
    name: 'Lower Third',
    description: 'Scripture across the lower part of the screen. The default for a livestream overlay.',
    config: {
      layout: 'lower-third',
      position: 'bottom',
      offsetY: '90px',
      maxWidth: '1500px',
      padding: '30px 48px',
      fontSize: '42px',
      textAlign: 'left',
      maxLines: 4,
      backgroundType: 'gradient',
      gradientAngle: '90deg',
      gradientFrom: 'rgba(6,10,20,0.92)',
      gradientTo: 'rgba(6,10,20,0.55)',
      accentEdge: 'left',
      animationIn: 'fade-up',
    },
  },
  {
    id: 'fullscreen',
    name: 'Full Screen',
    description: 'Large centred scripture filling the frame. Best for congregational reading and projectors.',
    config: {
      layout: 'fullscreen',
      position: 'center',
      offsetY: '0px',
      width: '100%',
      height: '100%',
      maxWidth: '1750px',
      padding: '80px 110px',
      fontSize: '62px',
      lineHeight: '1.32',
      textAlign: 'center',
      referencePosition: 'below',
      referenceFontSize: '32px',
      referenceMargin: '38px 0 0 0',
      backgroundType: 'color',
      backgroundColor: 'rgba(4, 7, 15, 0.9)',
      accentEdge: 'none',
      borderRadius: '0px',
      boxShadow: 'none',
      animationIn: 'fade',
      verseParagraphs: false,
    },
  },
  {
    id: 'minimal',
    name: 'Minimal',
    description: 'Text and reference only, no background. Sits directly over the camera feed.',
    config: {
      layout: 'minimal',
      position: 'bottom',
      offsetY: '110px',
      padding: '0 70px',
      fontSize: '46px',
      fontWeight: '600',
      textAlign: 'center',
      backgroundType: 'none',
      accentEdge: 'none',
      borderWidth: '0px',
      boxShadow: 'none',
      /** Without a panel behind it, the text needs a heavier shadow to stay legible. */
      textShadow: '0 3px 16px rgba(0,0,0,0.9), 0 1px 3px rgba(0,0,0,0.9)',
      showTranslation: true,
      translationPosition: 'with-reference',
      animationIn: 'fade',
    },
  },
  {
    id: 'branded',
    name: 'Church Branded',
    description: 'Logo, brand colours and custom fonts. Set your church assets in Settings > Branding.',
    config: {
      layout: 'lower-third',
      position: 'bottom',
      offsetY: '70px',
      padding: '34px 56px',
      fontSize: '42px',
      textAlign: 'left',
      backgroundType: 'gradient',
      gradientAngle: '90deg',
      gradientFrom: 'rgba(10,26,58,0.95)',
      gradientTo: 'rgba(10,26,58,0.62)',
      accentEdge: 'left',
      accentWidth: '8px',
      accentColor: '#c8a04a',
      referenceColor: '#c8a04a',
      logoPosition: 'top-right',
      logoHeight: '58px',
      borderRadius: '4px',
      animationIn: 'slide-left',
    },
  },
];

class TemplateStore {
  constructor(db) {
    this.db = db;
    this._seed();
  }

  /** Built-ins are rewritten on every start so upgrades ship style fixes. */
  _seed() {
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT INTO templates(id, name, builtin, config_json, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         config_json = excluded.config_json,
         updated_at = excluded.updated_at
       WHERE templates.builtin = 1`,
    );
    for (const t of BUILTINS) {
      stmt.run(t.id, t.name, JSON.stringify({ ...t.config, __description: t.description }), now, now);
    }
  }

  list() {
    return this.db
      .prepare('SELECT id, name, builtin, config_json, updated_at FROM templates ORDER BY builtin DESC, name')
      .all()
      .map((r) => {
        const config = parse(r.config_json);
        return {
          id: r.id,
          name: r.name,
          builtin: Boolean(r.builtin),
          description: config.__description || '',
          updatedAt: r.updated_at,
        };
      });
  }

  /** Full, resolved style object - BASE merged with the template's overrides. */
  resolve(id) {
    const row = this.db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    if (!row) {
      // Never leave the display unstyled because a template was deleted.
      const fallback = BUILTINS[0];
      return { id: fallback.id, name: fallback.name, builtin: true, config: { ...BASE, ...fallback.config } };
    }
    const config = parse(row.config_json);
    delete config.__description;
    return {
      id: row.id,
      name: row.name,
      builtin: Boolean(row.builtin),
      description: parse(row.config_json).__description || '',
      config: { ...BASE, ...config },
    };
  }

  /** Only the overrides, for the editor. */
  raw(id) {
    const row = this.db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    if (!row) throw Errors.notFound(`Template "${id}"`);
    const config = parse(row.config_json);
    const description = config.__description || '';
    delete config.__description;
    return { id: row.id, name: row.name, builtin: Boolean(row.builtin), description, config };
  }

  /** Create or update a user template. Built-ins are protected. */
  save(id, { name, config, description = '' }) {
    const slug = slugify(id || name);
    if (!slug) throw Errors.badRequest('A template name is required.');

    const existing = this.db.prepare('SELECT builtin FROM templates WHERE id = ?').get(slug);
    if (existing && existing.builtin) {
      throw Errors.badRequest(
        `"${slug}" is a built-in template and cannot be overwritten. Use Save as... to make your own copy.`,
      );
    }

    const now = Date.now();
    const payload = { ...(config || {}), __description: description };
    this.db
      .prepare(
        `INSERT INTO templates(id, name, builtin, config_json, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, config_json = excluded.config_json, updated_at = excluded.updated_at`,
      )
      .run(slug, name || slug, JSON.stringify(payload), now, now);

    return this.raw(slug);
  }

  /** Copy any template (including a built-in) to a new editable one. */
  duplicate(sourceId, newName) {
    const source = this.raw(sourceId);
    return this.save(slugify(newName), {
      name: newName,
      config: source.config,
      description: `Based on ${source.name}`,
    });
  }

  remove(id) {
    const row = this.db.prepare('SELECT builtin FROM templates WHERE id = ?').get(id);
    if (!row) throw Errors.notFound(`Template "${id}"`);
    if (row.builtin) throw Errors.badRequest('Built-in templates cannot be deleted.');
    this.db.prepare('DELETE FROM templates WHERE id = ?').run(id);
    return { removed: id };
  }

  /** Portable single-file template, for sharing between churches. */
  export(id) {
    const t = this.raw(id);
    return {
      format: 'church-bible-control/template',
      version: 1,
      id: t.id,
      name: t.name,
      description: t.description,
      config: t.config,
    };
  }

  import(data) {
    if (!data || data.format !== 'church-bible-control/template' || !data.config) {
      throw Errors.badRequest('That file is not a Bible Control template.');
    }
    let id = slugify(data.id || data.name);
    // Never clobber a built-in on import.
    const clash = this.db.prepare('SELECT builtin FROM templates WHERE id = ?').get(id);
    if (clash && clash.builtin) id = `${id}-imported`;
    return this.save(id, { name: data.name || id, config: data.config, description: data.description || '' });
  }

  static get base() {
    return { ...BASE };
  }
}

function parse(json) {
  try {
    return JSON.parse(json) || {};
  } catch {
    return {};
  }
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

module.exports = { TemplateStore, BASE, BUILTINS };
