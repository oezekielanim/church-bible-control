import { el, render, $, shortcutFrom } from '../../shared/dom.js';
import { openModal, closeModal, confirmModal, promptModal } from './modal.js';

/**
 * Settings (spec sections 6, 7, 9, 16, 17).
 *
 * One dialog, tabbed, covering: display style and templates, OBS binding,
 * outputs, keyboard shortcuts, and the remote controller. Everything writes
 * through immediately - there is no Save button, because an operator adjusting
 * font size mid-service wants to see the result on the stream at once.
 */

/** Style fields grouped for the editor, matching the template schema. */
const STYLE_GROUPS = [
  {
    title: 'Layout',
    fields: [
      { key: 'position', label: 'Vertical position', type: 'select', options: ['top', 'center', 'bottom'] },
      { key: 'textAlign', label: 'Text alignment', type: 'select', options: ['left', 'center', 'right'] },
      { key: 'maxWidth', label: 'Maximum width', type: 'text', placeholder: '1500px' },
      { key: 'offsetY', label: 'Distance from edge', type: 'text', placeholder: '90px' },
      { key: 'padding', label: 'Padding', type: 'text', placeholder: '30px 48px' },
      { key: 'maxLines', label: 'Maximum lines (0 = no limit)', type: 'number' },
    ],
  },
  {
    title: 'Scripture text',
    fields: [
      { key: 'fontFamily', label: 'Font family', type: 'text' },
      { key: 'fontSize', label: 'Font size', type: 'text', placeholder: '42px' },
      { key: 'fontWeight', label: 'Font weight', type: 'select', options: ['300', '400', '500', '600', '700', '800'] },
      { key: 'lineHeight', label: 'Line spacing', type: 'text', placeholder: '1.35' },
      { key: 'letterSpacing', label: 'Letter spacing', type: 'text', placeholder: '0em' },
      { key: 'textColor', label: 'Text colour', type: 'color' },
      { key: 'textShadow', label: 'Text shadow', type: 'text' },
      { key: 'autoFit', label: 'Shrink long passages to fit', type: 'bool' },
      { key: 'minFontSize', label: 'Smallest allowed size', type: 'text', placeholder: '22px' },
    ],
  },
  {
    title: 'Reference & translation',
    fields: [
      { key: 'showReference', label: 'Show the reference', type: 'bool' },
      { key: 'referencePosition', label: 'Reference position', type: 'select', options: ['above', 'below', 'inline-end', 'hidden'] },
      { key: 'referenceFontSize', label: 'Reference size', type: 'text', placeholder: '26px' },
      { key: 'referenceColor', label: 'Reference colour', type: 'color' },
      { key: 'referenceTransform', label: 'Reference case', type: 'select', options: ['none', 'uppercase', 'capitalize'] },
      { key: 'showTranslation', label: 'Show the translation name', type: 'bool' },
      { key: 'showVerseNumbers', label: 'Show verse numbers', type: 'bool' },
      { key: 'verseParagraphs', label: 'One verse per line', type: 'bool' },
    ],
  },
  {
    title: 'Background',
    fields: [
      { key: 'backgroundType', label: 'Background', type: 'select', options: ['none', 'color', 'gradient', 'image'] },
      { key: 'backgroundColor', label: 'Background colour', type: 'color-alpha' },
      { key: 'gradientFrom', label: 'Gradient start', type: 'color-alpha' },
      { key: 'gradientTo', label: 'Gradient end', type: 'color-alpha' },
      { key: 'gradientAngle', label: 'Gradient angle', type: 'text', placeholder: '90deg' },
      { key: 'backgroundImage', label: 'Background image', type: 'media' },
      { key: 'backgroundFit', label: 'Image fit', type: 'select', options: ['cover', 'contain', 'stretch', 'tile'] },
      { key: 'backgroundBlur', label: 'Background blur', type: 'text', placeholder: '0px' },
    ],
  },
  {
    title: 'Frame & branding',
    fields: [
      { key: 'accentEdge', label: 'Accent edge', type: 'select', options: ['none', 'left', 'top', 'bottom'] },
      { key: 'accentColor', label: 'Accent colour', type: 'color' },
      { key: 'accentWidth', label: 'Accent width', type: 'text', placeholder: '6px' },
      { key: 'borderWidth', label: 'Border width', type: 'text', placeholder: '0px' },
      { key: 'borderColor', label: 'Border colour', type: 'color-alpha' },
      { key: 'borderRadius', label: 'Corner radius', type: 'text', placeholder: '10px' },
      { key: 'boxShadow', label: 'Panel shadow', type: 'text' },
      { key: 'logoUrl', label: 'Church logo', type: 'media' },
      { key: 'logoPosition', label: 'Logo position', type: 'select', options: ['none', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] },
      { key: 'logoHeight', label: 'Logo height', type: 'text', placeholder: '58px' },
      { key: 'customFontUrl', label: 'Custom font file', type: 'media' },
      { key: 'customFontFamily', label: 'Custom font name', type: 'text', placeholder: 'MyChurchFont' },
    ],
  },
  {
    title: 'Motion',
    fields: [
      { key: 'animationIn', label: 'Entry animation', type: 'select', options: ['none', 'fade', 'fade-up', 'slide-left', 'wipe'] },
      { key: 'animationOut', label: 'Exit animation', type: 'select', options: ['none', 'fade'] },
      { key: 'changeAnimation', label: 'Verse change', type: 'select', options: ['none', 'fade'] },
    ],
  },
];

const SHORTCUT_LABELS = {
  show: 'Show scripture',
  hide: 'Hide scripture',
  nextVerse: 'Next verse',
  prevVerse: 'Previous verse',
  nextChapter: 'Next chapter',
  prevChapter: 'Previous chapter',
  clear: 'Clear',
  focusSearch: 'Jump to the search box',
  toggleBlank: 'Blank / unblank',
  playlistNext: 'Next in sermon list',
  playlistPrev: 'Previous in sermon list',
  fontLarger: 'Larger text on screen',
  fontSmaller: 'Smaller text on screen',
  fontReset: 'Reset text size',
};

export function createSettings(ctx) {
  const { client, notify } = ctx;

  const state = { settings: null, templates: [], base: {}, outputs: [], urls: null, media: [] };

  async function load() {
    const [settingsData, templatesData, outputsData, urlsData] = await Promise.all([
      client.get('/api/settings'),
      client.get('/api/templates'),
      client.get('/api/outputs'),
      client.get('/api/display-urls'),
    ]);
    state.settings = settingsData.settings;
    state.server = settingsData.server;
    state.templates = templatesData.templates;
    state.base = templatesData.base;
    state.outputs = outputsData.outputs;
    state.urls = urlsData;
    ctx.settings = state.settings;
    return state;
  }

  async function patch(partial) {
    const result = await client.put('/api/settings', partial);
    state.settings = result.settings;
    ctx.settings = result.settings;
    return result.settings;
  }

  // ── main dialog ────────────────────────────────────────────────────────

  async function open(initialTab = 'display') {
    try {
      await load();
    } catch (err) {
      notify(err.message, 'error');
      return;
    }

    const panels = {
      display: () => displayPanel(),
      obs: () => obsPanel(),
      outputs: () => outputsPanel(),
      shortcuts: () => shortcutsPanel(),
      remote: () => remotePanel(),
      about: () => aboutPanel(),
    };

    const content = el('div', { style: { minHeight: '340px' } });

    const tabBar = el(
      'nav',
      { class: 'tabs', style: { borderRadius: '5px', marginBottom: '11px', border: '1px solid var(--line-soft)' } },
      Object.keys(panels).map((key) =>
        el('button', {
          class: `tab${key === initialTab ? ' is-active' : ''}`,
          text: { display: 'Display', obs: 'OBS', outputs: 'Outputs', shortcuts: 'Keys', remote: 'Remote', about: 'About' }[key],
          onClick: (event) => {
            [...tabBar.children].forEach((n) => n.classList.remove('is-active'));
            event.currentTarget.classList.add('is-active');
            render(content, panels[key]());
          },
        }),
      ),
    );

    render(content, panels[initialTab]());

    openModal({
      title: 'Bible Control settings',
      width: '660px',
      body: el('div', {}, tabBar, content),
      buttons: [{ label: 'Done', class: 'btn-primary', value: true }],
    });
  }

  // ── display / templates ────────────────────────────────────────────────

  function displayPanel() {
    const s = state.settings;

    const templateSelect = el(
      'select',
      {
        class: 'control',
        onChange: async () => {
          await patch({ activeTemplate: templateSelect.value });
          notify('Template applied.', 'success');
        },
      },
      state.templates.map((t) =>
        el('option', { value: t.id, selected: t.id === s.activeTemplate || null }, `${t.name}${t.builtin ? '' : ' (custom)'}`),
      ),
    );

    const description = state.templates.find((t) => t.id === s.activeTemplate);

    return el(
      'div',
      {},
      el('div', { class: 'form-section' }, 'Template'),
      el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Active template' }), templateSelect),
      description && description.description
        ? el('p', { class: 'hint', text: description.description })
        : null,

      el(
        'div',
        { style: { display: 'flex', gap: '6px', marginTop: '9px', flexWrap: 'wrap' } },
        el('button', { class: 'btn btn-tiny btn-accent', text: 'Edit style…', onClick: () => editTemplate(templateSelect.value) }),
        el('button', {
          class: 'btn btn-tiny',
          text: 'Save as new…',
          onClick: async () => {
            const name = await promptModal({ title: 'Save template as', label: 'Template name', placeholder: 'Sunday Service' });
            if (!name) return;
            const created = await client.post(`/api/templates/${encodeURIComponent(templateSelect.value)}/duplicate`, { name });
            await load();
            await patch({ activeTemplate: created.id });
            notify(`Template "${name}" created.`, 'success');
            editTemplate(created.id);
          },
        }),
        el('button', {
          class: 'btn btn-tiny',
          text: 'Export',
          onClick: async () => {
            const data = await client.get(`/api/templates/${encodeURIComponent(templateSelect.value)}/export`);
            download(JSON.stringify(data, null, 2), `${data.id}.template.json`, 'application/json');
          },
        }),
      ),

      el('div', { class: 'form-section' }, 'Quick toggles'),
      checkbox('Show the scripture reference', s.showReference, (v) => patch({ showReference: v })),
      checkbox('Show the translation name', s.showTranslation, (v) => patch({ showTranslation: v })),
      checkbox('Show verse numbers', s.showVerseNumbers, (v) => patch({ showVerseNumbers: v })),

      el('div', { class: 'form-section' }, 'Behaviour'),
      numberField('Transition (milliseconds)', s.transitionMs, 0, 2000, (v) => patch({ transitionMs: v })),
      numberField('Auto-hide after (seconds, 0 = never)', s.autoHideSeconds, 0, 600, (v) => patch({ autoHideSeconds: v })),
      checkbox('Advance the sermon list when SHOW is pressed', s.advancePlaylistOnShow, (v) =>
        patch({ advancePlaylistOnShow: v }),
      ),
      checkbox('Ask before clearing', s.ui.confirmClear, (v) => patch({ ui: { confirmClear: v } })),
    );
  }

  /** Full style editor for one template. */
  async function editTemplate(templateId) {
    let template;
    try {
      template = await client.get(`/api/templates/${encodeURIComponent(templateId)}`);
    } catch (err) {
      return notify(err.message, 'error');
    }

    if (template.builtin) {
      const proceed = await confirmModal({
        title: 'Built-in template',
        message: `"${template.name}" ships with the plugin and cannot be edited directly. Make an editable copy?`,
        confirmLabel: 'Make a copy',
      });
      if (!proceed) return;
      const name = await promptModal({ title: 'Copy template', label: 'Name', value: `${template.name} (custom)` });
      if (!name) return;
      const created = await client.post(`/api/templates/${encodeURIComponent(templateId)}/duplicate`, { name });
      await load();
      await patch({ activeTemplate: created.id });
      return editTemplate(created.id);
    }

    const working = { ...state.base, ...template.config };
    const inputs = {};

    /** Push the whole config; the display restyles without a reload. */
    const commit = debounceLocal(async () => {
      try {
        await client.post('/api/templates', { id: template.id, name: template.name, config: working });
        // Force a broadcast so every display picks the change up immediately.
        await patch({ activeTemplate: template.id });
      } catch (err) {
        notify(err.message, 'error');
      }
    }, 220);

    const body = el(
      'div',
      {},
      el('p', { class: 'hint', text: 'Changes apply to the live display as you make them.' }),
      STYLE_GROUPS.map((group) =>
        el(
          'div',
          {},
          el('div', { class: 'form-section' }, group.title),
          el(
            'div',
            { class: 'form-grid' },
            group.fields.map((f) => styleField(f, working, inputs, commit)),
          ),
        ),
      ),
    );

    openModal({
      title: `Edit “${template.name}”`,
      width: '680px',
      body,
      buttons: [
        {
          label: 'Delete template',
          class: 'btn-danger-ghost',
          onClick: async () => {
            const ok = await confirmModal({
              title: 'Delete template',
              message: `Delete "${template.name}"? The display falls back to Lower Third.`,
              confirmLabel: 'Delete',
              danger: true,
            });
            if (!ok) return false;
            await client.del(`/api/templates/${encodeURIComponent(template.id)}`);
            await load();
            await patch({ activeTemplate: 'lower-third' });
            return true;
          },
        },
        { label: 'Done', class: 'btn-primary', value: true },
      ],
    });
  }

  function styleField(spec, working, inputs, commit) {
    const set = (value) => {
      working[spec.key] = value;
      commit();
    };
    const current = working[spec.key];

    let input;
    switch (spec.type) {
      case 'bool':
        return el(
          'div',
          { class: 'check-row' },
          (input = el('input', {
            type: 'checkbox',
            id: `st-${spec.key}`,
            checked: current === true || null,
            onChange: () => set(input.checked),
          })),
          el('label', { for: `st-${spec.key}`, text: spec.label }),
        );

      case 'select':
        input = el(
          'select',
          { class: 'control', onChange: () => set(input.value) },
          spec.options.map((o) => el('option', { value: o, selected: String(current) === o || null }, o)),
        );
        break;

      case 'number':
        input = el('input', {
          class: 'control',
          type: 'number',
          value: String(current ?? 0),
          onChange: () => set(Number(input.value)),
        });
        break;

      case 'color':
        input = el('input', {
          class: 'control',
          type: 'color',
          value: toHex(current) || '#ffffff',
          onInput: () => set(input.value),
          style: { padding: '2px', height: '30px' },
        });
        break;

      case 'color-alpha':
        // rgba() needs to stay editable as text; a colour picker cannot express alpha.
        input = el('input', {
          class: 'control',
          type: 'text',
          value: current || '',
          placeholder: 'rgba(0,0,0,0.8)',
          onChange: () => set(input.value),
        });
        break;

      case 'media':
        return mediaField(spec, current, set);

      default:
        input = el('input', {
          class: 'control',
          type: 'text',
          value: current ?? '',
          placeholder: spec.placeholder || '',
          onChange: () => set(input.value),
        });
    }

    return el('label', { class: 'field' }, el('span', { class: 'field-label', text: spec.label }), input);
  }

  /** Upload-or-type field for logos, backgrounds and fonts. */
  function mediaField(spec, current, set) {
    const text = el('input', {
      class: 'control',
      type: 'text',
      value: current || '',
      placeholder: '/media/logo.png',
      onChange: () => set(text.value),
    });

    const file = el('input', {
      type: 'file',
      hidden: true,
      onChange: async () => {
        const chosen = file.files && file.files[0];
        file.value = '';
        if (!chosen) return;
        try {
          const result = await client.upload('/api/media', chosen);
          text.value = result.url;
          set(result.url);
          notify(`${chosen.name} uploaded.`, 'success');
        } catch (err) {
          notify(err.message, 'error');
        }
      },
    });

    return el(
      'label',
      { class: 'field' },
      el('span', { class: 'field-label', text: spec.label }),
      el(
        'div',
        { style: { display: 'flex', gap: '5px' } },
        text,
        el('button', { class: 'btn btn-tiny', text: 'Upload…', onClick: () => file.click() }),
        file,
      ),
    );
  }

  // ── OBS ────────────────────────────────────────────────────────────────

  function obsPanel() {
    const s = state.settings;
    const status = el('p', { class: 'hint', text: 'Checking OBS…' });

    client
      .get('/api/obs/status')
      .then((info) => {
        status.textContent = info.connected
          ? `Connected via ${info.via}. ${info.sceneCount} scene(s) known${info.currentScene ? `, currently "${info.currentScene}"` : ''}.`
          : 'Not connected to OBS. Scene detection is unavailable, but scripture display works normally.';
      })
      .catch(() => {
        status.textContent = 'Not connected to OBS.';
      });

    const sceneSelect = el('select', { class: 'control' }, el('option', { value: '' }, 'Any scene'));
    const sourceSelect = el(
      'select',
      { class: 'control' },
      el('option', { value: s.obs.source || 'Church Bible Display' }, s.obs.source || 'Church Bible Display'),
    );

    client
      .get('/api/obs/scenes')
      .then((data) => {
        render(
          sceneSelect,
          [el('option', { value: '' }, 'Any scene')].concat(
            data.scenes.map((name) => el('option', { value: name, selected: name === s.obs.scene || null }, name)),
          ),
        );
        const sources = [...new Set(data.sources.flatMap((entry) => entry.sources.map((x) => x.name)))];
        render(
          sourceSelect,
          sources.length
            ? sources.map((name) => el('option', { value: name, selected: name === s.obs.source || null }, name))
            : [el('option', { value: s.obs.source || 'Church Bible Display' }, s.obs.source || 'Church Bible Display')],
        );
      })
      .catch(() => {
        /* leave the manual entry in place */
      });

    sceneSelect.addEventListener('change', () => patch({ obs: { scene: sceneSelect.value || null } }));
    sourceSelect.addEventListener('change', () => patch({ obs: { source: sourceSelect.value } }));

    return el(
      'div',
      {},
      el('div', { class: 'form-section' }, 'Browser Source URL'),
      el('p', { class: 'hint', text: 'Add a Browser Source in OBS named “Church Bible Display” and paste this URL.' }),
      urlBox(state.urls.display),

      el('div', { class: 'form-section' }, 'Scene binding'),
      el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'OBS scene' }), sceneSelect),
      el('label', { class: 'field', style: { marginTop: '9px' } }, el('span', { class: 'field-label', text: 'Bible source' }), sourceSelect),
      status,

      el('div', { class: 'form-section' }, 'Recommended Browser Source settings'),
      el(
        'ul',
        { class: 'hint', style: { paddingLeft: '18px', margin: 0 } },
        el('li', {}, 'Width 1920, Height 1080 (match your canvas)'),
        el('li', {}, 'Leave “Shutdown source when not visible” OFF — it forces a reconnect each time'),
        el('li', {}, 'Leave “Refresh browser when scene becomes active” OFF — the socket keeps itself current'),
        el('li', {}, 'Custom CSS can stay empty; the template controls everything'),
      ),
    );
  }

  // ── outputs ────────────────────────────────────────────────────────────

  function outputsPanel() {
    return el(
      'div',
      {},
      el('p', {
        class: 'hint',
        text:
          'Each output is a separate Browser Source with its own template — a lower third on the stream, ' +
          'full-screen text on the hall projector, current-and-next on a confidence monitor.',
      }),
      state.outputs.map((output) => {
        const enabled = el('input', {
          type: 'checkbox',
          checked: output.enabled || null,
          onChange: async () => {
            await client.put(`/api/outputs/${output.id}`, { enabled: enabled.checked });
            await load();
          },
        });

        const templateSelect = el(
          'select',
          {
            class: 'control control-sm',
            onChange: () => client.put(`/api/outputs/${output.id}`, { templateId: templateSelect.value || null }),
          },
          el('option', { value: '' }, 'Follow the main template'),
          state.templates.map((t) =>
            el('option', { value: t.id, selected: t.id === output.templateId || null }, t.name),
          ),
        );

        const url = state.urls.outputs.find((o) => o.id === output.id);

        return el(
          'div',
          { style: { border: '1px solid var(--line-soft)', borderRadius: '5px', padding: '9px', marginTop: '9px' } },
          el(
            'div',
            { class: 'check-row' },
            enabled,
            el('label', { text: `${output.name}${output.mode === 'confidence' ? ' — shows current + next' : ''}`, style: { fontWeight: '650' } }),
          ),
          el('label', { class: 'field', style: { marginTop: '7px' } }, el('span', { class: 'field-label', text: 'Template' }), templateSelect),
          url ? urlBox(url.url) : null,
        );
      }),
    );
  }

  // ── shortcuts ──────────────────────────────────────────────────────────

  function shortcutsPanel() {
    const shortcuts = { ...state.settings.shortcuts };

    return el(
      'div',
      {},
      el('p', { class: 'hint', text: 'Click a shortcut, then press the key combination you want. Shortcuts work whenever the dock has focus.' }),
      Object.entries(SHORTCUT_LABELS).map(([key, label]) => {
        const button = el('button', {
          class: 'btn btn-tiny',
          text: shortcuts[key] || 'Not set',
          style: { minWidth: '150px', fontFamily: 'monospace' },
          onClick: () => {
            button.textContent = 'Press keys…';
            button.classList.add('btn-accent');

            const capture = async (event) => {
              event.preventDefault();
              event.stopPropagation();
              const combo = shortcutFrom(event);
              if (!combo) return; // a bare modifier - keep waiting

              window.removeEventListener('keydown', capture, true);
              shortcuts[key] = combo;
              button.textContent = combo;
              button.classList.remove('btn-accent');
              await patch({ shortcuts });
              ctx.emit('shortcuts-changed', shortcuts);
            };
            window.addEventListener('keydown', capture, true);
          },
        });

        return el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '9px', padding: '3px 0' } },
          el('span', { style: { flex: '1 1 auto' }, text: label }),
          button,
        );
      }),
      el(
        'p',
        { class: 'hint', style: { marginTop: '11px' } },
        'For shortcuts that work while OBS is in the background, use OBS’s own hotkeys ' +
          '(Settings → Hotkeys → Bible Control) with the native plugin installed.',
      ),
    );
  }

  // ── remote ─────────────────────────────────────────────────────────────

  function remotePanel() {
    const s = state.settings;

    return el(
      'div',
      {},
      el('p', {
        class: 'hint',
        text:
          'The remote lets a pastor or a second operator control scripture from a phone or tablet on the same ' +
          'Wi-Fi. It is off by default: the service listens only on this computer until you enable it.',
      }),

      el('div', { class: 'form-section' }, 'Status'),
      el('p', {
        class: 'hint',
        text: state.server.lanAccess
          ? 'LAN access is ON. Devices on this network can reach the remote with the token.'
          : 'LAN access is OFF (loopback only).',
      }),
      state.urls.remote ? urlBox(state.urls.remote) : null,

      el('div', { class: 'form-section' }, 'Enabling the remote'),
      el(
        'ol',
        { class: 'hint', style: { paddingLeft: '18px', margin: 0, lineHeight: '1.8' } },
        el('li', {}, 'Stop the Bible Control service.'),
        el('li', {}, 'Restart it with a token, e.g. ', el('code', {}, 'node server/index.js --lan --token YOUR-SECRET')),
        el('li', {}, 'Or set lanAccess and remoteToken in ', el('code', {}, 'config.json'), ' in the data folder.'),
        el('li', {}, 'Open the remote URL on the phone and enter the same token.'),
      ),
      el('p', {
        class: 'hint',
        style: { marginTop: '9px', color: 'var(--warn)' },
        text:
          'Use a token you would not mind a visitor seeing on a screen, but do not reuse a password. Anyone with ' +
          'the token can put scripture on the stream.',
      }),
    );
  }

  // ── about ──────────────────────────────────────────────────────────────

  function aboutPanel() {
    const info = el('p', { class: 'hint', text: 'Loading…' });
    client
      .get('/api/stats')
      .then((stats) => {
        info.textContent =
          `Cache ${stats.engine.cache.size}/${stats.engine.cache.max} entries, ` +
          `${Math.round(stats.engine.cache.hitRate * 100)}% hit rate · ` +
          `${stats.history} history entries · ` +
          `${stats.memoryMb} MB memory · up ${Math.floor(stats.uptimeSeconds / 60)} min`;
      })
      .catch(() => {
        info.textContent = '';
      });

    return el(
      'div',
      {},
      el('div', { class: 'form-section' }, 'Church Bible Control'),
      el('p', { class: 'hint', text: 'A scripture controller for OBS Studio, built for live church streaming.' }),
      el('div', { class: 'form-section' }, 'URLs'),
      el('p', { class: 'field-label', text: 'Display (Browser Source)' }),
      urlBox(state.urls.display),
      el('p', { class: 'field-label', text: 'Dock (Custom Browser Dock)' }),
      urlBox(state.urls.dock),
      el('div', { class: 'form-section' }, 'Diagnostics'),
      info,
      el('div', { class: 'form-section' }, 'Licensing'),
      el('p', {
        class: 'hint',
        text:
          'Bundled translations are public domain. Copyrighted translations, including the Akuapem Twi Bible, ' +
          'must be supplied by your church as a legally obtained file or a licensed API. See docs/LICENSING.md ' +
          'and docs/AKUAPEM-TWI.md.',
      }),
    );
  }

  // ── small builders ─────────────────────────────────────────────────────

  function checkbox(label, checked, onChange) {
    const id = `chk-${Math.random().toString(36).slice(2, 9)}`;
    const input = el('input', { type: 'checkbox', id, checked: checked || null, onChange: () => onChange(input.checked) });
    return el('div', { class: 'check-row' }, input, el('label', { for: id, text: label }));
  }

  function numberField(label, value, min, max, onChange) {
    const input = el('input', {
      class: 'control',
      type: 'number',
      value: String(value ?? 0),
      min: String(min),
      max: String(max),
      onChange: () => onChange(Number(input.value)),
    });
    return el('label', { class: 'field', style: { marginTop: '7px' } }, el('span', { class: 'field-label', text: label }), input);
  }

  function urlBox(url) {
    return el(
      'div',
      { class: 'url-box' },
      el('code', { text: url }),
      el('button', {
        class: 'btn btn-tiny',
        text: 'Copy',
        onClick: async (event) => {
          try {
            await navigator.clipboard.writeText(url);
            event.currentTarget.textContent = 'Copied';
            setTimeout(() => {
              event.currentTarget.textContent = 'Copy';
            }, 1400);
          } catch {
            notify('Could not copy. Select the URL and copy it manually.', 'warn');
          }
        },
      }),
    );
  }

  return { open, load, patch, get current() { return state.settings; } };
}

// -- helpers ------------------------------------------------------------------

function debounceLocal(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/** Colour inputs need #rrggbb; pass through anything already in that form. */
function toHex(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text;
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    return '#' + text.slice(1).split('').map((c) => c + c).join('');
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text);
  if (rgb) {
    return '#' + [rgb[1], rgb[2], rgb[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
  }
  return null;
}

function download(text, filename, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
