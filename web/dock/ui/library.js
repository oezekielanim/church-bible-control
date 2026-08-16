import { el, render, $ } from '../../shared/dom.js';
import { openModal, closeModal, confirmModal } from './modal.js';

/**
 * Bible Library (spec section 15).
 *
 * Two ways to add a translation:
 *   Import a file  the church owns a legally obtained Bible module. This is the
 *                  path for the Akuapem Twi Bible and other Ghanaian languages.
 *   Add an API     the church holds a licence/API key for NIV, NKJV, ESV etc.
 *
 * Import is always a two-step: upload and validate first, show the report, then
 * install. An administrator sees the verse count, the detected language and any
 * warnings, and must state the licence, before anything joins the library.
 */

/** Preset API translations, so an administrator does not hunt for identifiers. */
const API_PRESETS = [
  {
    id: 'niv',
    name: 'New International Version',
    abbrev: 'NIV',
    apiProvider: 'api.bible',
    note: 'Requires an API.Bible key with NIV access granted by the rights holder.',
  },
  {
    id: 'nkjv',
    name: 'New King James Version',
    abbrev: 'NKJV',
    apiProvider: 'api.bible',
    note: 'Requires an API.Bible key with NKJV access granted by the rights holder.',
  },
  {
    id: 'esv',
    name: 'English Standard Version',
    abbrev: 'ESV',
    apiProvider: 'esv',
    note: 'Requires a Crossway ESV API key. Free for many non-commercial church uses.',
  },
  {
    id: 'twi-api',
    name: 'Akuapem Twi (API)',
    abbrev: 'TWI',
    apiProvider: 'api.bible',
    language: 'tw',
    languageName: 'Akuapem Twi',
    note: 'If your API.Bible account carries an Akuapem Twi Bible, enter its Bible id here.',
  },
];

export function createLibrary(ctx) {
  const { client, notify } = ctx;

  const ui = {
    list: $('#library-list'),
    importBtn: $('#btn-import-bible'),
    apiBtn: $('#btn-add-api'),
    fileInput: $('#bible-file-input'),
  };

  const state = { versions: [], apiKeys: [], biblesDir: '' };

  // ── loading ────────────────────────────────────────────────────────────

  async function load() {
    try {
      const data = await client.get('/api/library');
      state.versions = data.versions;
      state.apiKeys = data.apiKeys;
      state.biblesDir = data.biblesDir;
      renderList();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function renderList() {
    if (!state.versions.length) {
      render(
        ui.list,
        el('li', { class: 'empty-note', text: 'No Bible translations are installed.' }),
      );
      return;
    }

    render(
      ui.list,
      state.versions.map((version) => {
        const statusClass = !version.enabled
          ? 'is-off'
          : !version.usable
            ? 'is-error'
            : version.provider === 'api'
              ? 'is-remote'
              : '';

        const detail = [
          version.provider === 'api' ? `API · ${version.apiProvider}` : 'Offline',
          version.verseCount ? `${version.verseCount.toLocaleString()} verses` : null,
          version.languageName || null,
          licenceLabel(version.licence),
        ]
          .filter(Boolean)
          .join(' · ');

        const problem = !version.enabled
          ? 'Disabled'
          : !version.usable
            ? version.provider === 'api'
              ? 'No API key configured'
              : 'Database file is missing'
            : null;

        return el(
          'li',
          { class: 'item' },
          el('span', { class: `lib-status ${statusClass}` }),
          el(
            'div',
            { class: 'item-main' },
            el('div', { class: 'item-ref', text: `${version.name} (${version.abbrev})` }),
            el('div', { class: 'item-sub', text: detail }),
            problem ? el('div', { class: 'item-sub', style: { color: 'var(--warn)' }, text: problem }) : null,
          ),
          el(
            'div',
            { class: 'item-actions', style: { opacity: '1' } },
            el('button', {
              class: 'icon-btn',
              text: version.enabled ? '◉' : '○',
              title: version.enabled ? 'Disable this translation' : 'Enable this translation',
              onClick: async () => {
                await client.post(`/api/library/${version.id}/enabled`, { enabled: !version.enabled });
                await load();
                ctx.emit('versions-changed');
              },
            }),
            el('button', {
              class: 'icon-btn',
              text: 'ⓘ',
              title: 'Translation information',
              onClick: () => showInfo(version),
            }),
            el('button', {
              class: 'icon-btn',
              text: '✕',
              title: 'Remove this translation',
              onClick: () => removeVersion(version),
            }),
          ),
        );
      }),
    );
  }

  function licenceLabel(licence) {
    switch (licence) {
      case 'public-domain':
        return 'Public domain';
      case 'licensed':
        return 'Licensed';
      case 'owned':
        return 'Church-owned copy';
      default:
        return 'Licence not stated';
    }
  }

  // ── info / removal ─────────────────────────────────────────────────────

  async function showInfo(version) {
    let detail = null;
    try {
      detail = await client.get(`/api/library/${version.id}`);
    } catch {
      /* fall back to what the list already knows */
    }

    const rows = [
      ['Identifier', version.id],
      ['Name', version.name],
      ['Abbreviation', version.abbrev],
      ['Language', version.languageName ? `${version.languageName} (${version.language})` : version.language],
      ['Source', version.provider === 'api' ? `Online API — ${version.apiProvider}` : 'Local database (offline)'],
      ['Licence', licenceLabel(version.licence)],
      ['Copyright', version.copyright || '—'],
      ['Attribution', version.attribution || '—'],
      ['Books', String(version.bookCount || (detail && detail.stats && detail.stats.books) || '—')],
      ['Verses', version.verseCount ? version.verseCount.toLocaleString() : '—'],
      ['Installed', version.installedAt ? new Date(version.installedAt).toLocaleString() : '—'],
    ];

    const body = el(
      'div',
      {},
      el(
        'table',
        { style: { width: '100%', borderCollapse: 'collapse' } },
        el(
          'tbody',
          {},
          rows.map(([label, value]) =>
            el(
              'tr',
              {},
              el('td', {
                text: label,
                style: { padding: '4px 10px 4px 0', color: 'var(--text-faint)', whiteSpace: 'nowrap', verticalAlign: 'top' },
              }),
              el('td', { text: String(value), style: { padding: '4px 0', wordBreak: 'break-word' } }),
            ),
          ),
        ),
      ),
    );

    const buttons = [{ label: 'Close', value: null }];
    if (version.provider === 'api') {
      buttons.unshift({
        label: 'Test connection',
        onClick: async () => {
          try {
            const result = await client.post(`/api/library/${version.id}/test`, {});
            notify(
              result.available
                ? `${version.abbrev} is reachable.`
                : `${version.abbrev} could not be reached. Check the internet connection and the API key.`,
              result.available ? 'success' : 'warn',
            );
          } catch (err) {
            notify(err.message, 'error');
          }
          return false;
        },
      });
    }

    openModal({ title: version.name, body, buttons });
  }

  async function removeVersion(version) {
    const ok = await confirmModal({
      title: `Remove ${version.abbrev}`,
      message:
        version.provider === 'local'
          ? `This deletes the ${version.name} database from this computer. You can import the file again later.`
          : `This removes ${version.name} from the library. The API key is kept.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;

    try {
      await client.del(`/api/library/${version.id}`);
      await load();
      ctx.emit('versions-changed');
      notify(`${version.abbrev} removed.`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  // ── import ─────────────────────────────────────────────────────────────

  ui.importBtn.addEventListener('click', () => ui.fileInput.click());

  ui.fileInput.addEventListener('change', async () => {
    const file = ui.fileInput.files && ui.fileInput.files[0];
    ui.fileInput.value = ''; // allow re-picking the same file
    if (!file) return;
    await importFile(file);
  });

  async function importFile(file) {
    const progress = openModal({
      title: 'Reading Bible file',
      body: el('p', { text: `Uploading and checking ${file.name}…`, style: { margin: 0 } }),
      buttons: [],
    });

    let uploaded;
    let report;
    try {
      uploaded = await client.upload('/api/library/upload', file);
      report = await client.post('/api/library/inspect', { path: uploaded.path });
    } catch (err) {
      closeModal(null);
      notify(err.message, 'error');
      return;
    }
    closeModal(null);
    await progress;

    showImportReport(file, uploaded, report);
  }

  function showImportReport(file, uploaded, report) {
    const stats = report.stats || {};
    const suggested = report.suggested || {};

    const fields = {};
    const field = (key, label, value, attrs = {}) => {
      const input = el('input', { class: 'control', type: 'text', value: value || '', ...attrs });
      fields[key] = input;
      return el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), input);
    };

    const licenceSelect = el(
      'select',
      { class: 'control' },
      el('option', { value: 'owned' }, 'Our church owns a legal copy'),
      el('option', { value: 'public-domain' }, 'Public domain'),
      el('option', { value: 'licensed' }, 'Licensed to our church'),
      el('option', { value: 'unknown', selected: true }, 'Not stated'),
    );
    fields.licence = licenceSelect;

    const body = el(
      'div',
      {},

      // -- validation report ------------------------------------------------
      el('div', { class: 'form-section' }, 'File check'),
      el(
        'div',
        { class: 'report-stats' },
        statBox(stats.verses ? stats.verses.toLocaleString() : '0', 'Verses'),
        statBox(String(stats.books || 0), 'Books'),
        statBox(String(stats.chapters || 0), 'Chapters'),
        statBox(report.format ? report.format.toUpperCase() : '—', 'Format'),
      ),

      stats.twiCharacters
        ? el('div', { class: 'report-line' }, '✓ ', 'Twi characters (ɛ, ɔ) detected and will be indexed for ASCII search.')
        : null,

      ...(report.errors || []).map((e) => el('div', { class: 'report-line is-error' }, '✕ ', e)),
      ...(report.warnings || []).map((w) => el('div', { class: 'report-line is-warn' }, '! ', w)),
      report.ok && !(report.warnings || []).length
        ? el('div', { class: 'report-line' }, '✓ ', 'No problems found.')
        : null,

      // -- identity ---------------------------------------------------------
      el('div', { class: 'form-section' }, 'Translation details'),
      el(
        'div',
        { class: 'form-grid' },
        field('name', 'Name', suggested.name, { placeholder: 'Akuapem Twi Bible' }),
        field('abbrev', 'Abbreviation', suggested.abbrev, { placeholder: 'TWI', maxlength: '12' }),
        field('id', 'Identifier', suggested.id, { placeholder: 'twi-akuapem' }),
        field('language', 'Language code', suggested.language, { placeholder: 'tw', maxlength: '8' }),
        field('languageName', 'Language name', suggested.languageName, { placeholder: 'Akuapem Twi' }),
        el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Licence' }), licenceSelect),
        el(
          'div',
          { class: 'field field-full' },
          field('copyright', 'Copyright / attribution notice', suggested.copyright, {
            placeholder: 'e.g. © Bible Society of Ghana. Used by permission.',
          }),
        ),
      ),

      el('p', {
        class: 'hint',
        style: { marginTop: '10px' },
        text:
          'Only install translations your church is legally entitled to use. This plugin does not grant any rights ' +
          'to copyrighted Bible text.',
      }),
    );

    openModal({
      title: `Import ${file.name}`,
      width: '620px',
      body,
      buttons: [
        { label: 'Cancel', value: null },
        {
          label: 'Install',
          class: 'btn-primary',
          onClick: async () => {
            if (!report.ok) {
              notify('This file cannot be installed: ' + (report.errors || []).join(' '), 'error');
              return false;
            }
            const identity = {
              id: fields.id.value.trim(),
              name: fields.name.value.trim(),
              abbrev: fields.abbrev.value.trim(),
              language: fields.language.value.trim() || 'en',
              languageName: fields.languageName.value.trim() || null,
              licence: fields.licence.value,
              copyright: fields.copyright.value.trim() || null,
              replace: true,
            };
            if (!identity.name || !identity.id) {
              notify('A name and an identifier are required.', 'warn');
              return false;
            }

            try {
              const result = await client.post('/api/library/install', { path: uploaded.path, identity });
              await load();
              ctx.emit('versions-changed');
              notify(
                `${result.name} installed — ${Number(result.verse_count).toLocaleString()} verses, offline ready.`,
                'success',
              );
              return true;
            } catch (err) {
              notify(err.message, 'error');
              return false;
            }
          },
        },
      ],
    });
  }

  function statBox(value, label) {
    return el(
      'div',
      { class: 'stat-box' },
      el('div', { class: 'stat-value', text: value }),
      el('div', { class: 'stat-label', text: label }),
    );
  }

  // ── API versions ───────────────────────────────────────────────────────

  ui.apiBtn.addEventListener('click', () => showApiDialog());

  function showApiDialog() {
    const fields = {};

    const presetSelect = el(
      'select',
      {
        class: 'control',
        onChange: () => {
          const preset = API_PRESETS.find((p) => p.id === presetSelect.value);
          if (!preset) return;
          fields.id.value = preset.id;
          fields.name.value = preset.name;
          fields.abbrev.value = preset.abbrev;
          fields.language.value = preset.language || 'en';
          fields.languageName.value = preset.languageName || '';
          providerSelect.value = preset.apiProvider;
          noteLine.textContent = preset.note;
          providerSelect.dispatchEvent(new Event('change'));
        },
      },
      el('option', { value: '' }, 'Choose a translation…'),
      API_PRESETS.map((p) => el('option', { value: p.id }, `${p.name} (${p.abbrev})`)),
      el('option', { value: 'custom' }, 'Other / custom'),
    );

    const providerSelect = el(
      'select',
      { class: 'control', onChange: () => updateKeyHint() },
      el('option', { value: 'api.bible' }, 'API.Bible (scripture.api.bible)'),
      el('option', { value: 'esv' }, 'Crossway ESV API'),
      el('option', { value: 'custom' }, 'Custom HTTP endpoint'),
    );

    const field = (key, label, placeholder = '') => {
      const input = el('input', { class: 'control', type: 'text', placeholder });
      fields[key] = input;
      return el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), input);
    };

    const keyInput = el('input', {
      class: 'control',
      type: 'password',
      placeholder: 'Paste the API key',
      autocomplete: 'off',
    });
    const keyHint = el('p', { class: 'hint' });
    const noteLine = el('p', { class: 'hint', style: { color: 'var(--warn)' } });

    function updateKeyHint() {
      const provider = providerSelect.value;
      const existing = state.apiKeys.find((k) => k.provider === provider);
      keyHint.textContent = existing
        ? `A key is already stored for this provider (ending ${existing.hint}). Leave blank to keep it.`
        : 'The key is encrypted on this computer and never sent to the browser display.';
    }
    updateKeyHint();

    // ── catalogue lookup ─────────────────────────────────────────────────
    // Nobody can be expected to know that the NKJV is "de4e12af7f28f599-02".
    // Ask the provider what this key can actually reach, and let the operator
    // pick from that list.
    let catalog = [];

    const catalogSelect = el(
      'select',
      {
        class: 'control',
        disabled: true,
        onChange: () => {
          const chosen = catalog.find((b) => b.id === catalogSelect.value);
          if (!chosen) return;
          fields.apiVersionId.value = chosen.id;
          fields.name.value = chosen.name;
          fields.abbrev.value = chosen.abbrev || '';
          fields.language.value = chosen.language || 'en';
          fields.languageName.value = chosen.languageName || '';
          if (!fields.id.value || fields.id.value === 'niv' || fields.id.value === 'nkjv') {
            fields.id.value = (chosen.abbrev || chosen.id).toLowerCase().replace(/[^a-z0-9]+/g, '-');
          }
          catalogNote.textContent = chosen.copyright
            ? chosen.copyright.slice(0, 220)
            : `Bible id ${chosen.id}`;
        },
      },
      el('option', { value: '' }, 'Fetch the list first…'),
    );

    const catalogNote = el('p', { class: 'hint' });

    const fetchButton = el('button', {
      class: 'btn btn-tiny btn-accent',
      text: 'Fetch available Bibles',
      onClick: async () => {
        const provider = providerSelect.value;
        const typedKey = keyInput.value.trim();
        fetchButton.disabled = true;
        fetchButton.textContent = 'Fetching…';
        catalogNote.textContent = '';

        try {
          const result = await client.post('/api/library/api-catalog', {
            provider,
            key: typedKey || undefined,
          });
          catalog = result.bibles;

          render(
            catalogSelect,
            [el('option', { value: '' }, `${catalog.length} Bible(s) available — choose one`)].concat(
              catalog.map((b) =>
                el(
                  'option',
                  { value: b.id },
                  `${b.abbrev ? b.abbrev + ' — ' : ''}${b.name}${b.languageName ? ` (${b.languageName})` : ''}`,
                ),
              ),
            ),
          );
          catalogSelect.disabled = false;
          catalogNote.textContent = `Your key can reach ${catalog.length} Bible(s). Anything not listed has not been granted to this key.`;
        } catch (err) {
          catalogNote.textContent = err.message;
          catalogNote.style.color = 'var(--warn)';
        } finally {
          fetchButton.disabled = false;
          fetchButton.textContent = 'Fetch available Bibles';
        }
      },
    });

    const body = el(
      'div',
      {},
      el('div', { class: 'form-section' }, 'Translation'),
      el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Preset' }), presetSelect),
      noteLine,
      el(
        'div',
        { class: 'form-grid', style: { marginTop: '9px' } },
        field('name', 'Name', 'New International Version'),
        field('abbrev', 'Abbreviation', 'NIV'),
        field('id', 'Identifier', 'niv'),
        field('apiVersionId', 'Bible id at the provider', 'e.g. 06125adad2d5898a-01'),
        field('language', 'Language code', 'en'),
        field('languageName', 'Language name', 'English'),
      ),

      el('div', { class: 'form-section' }, 'Provider'),
      el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'API provider' }), providerSelect),
      el(
        'label',
        { class: 'field', style: { marginTop: '9px' } },
        el('span', { class: 'field-label', text: 'API key' }),
        keyInput,
      ),
      keyHint,

      el('div', { class: 'form-section' }, 'Available Bibles'),
      el('p', {
        class: 'hint',
        text: 'Ask the provider which Bibles this key has been granted, then pick one to fill in the details.',
      }),
      el('div', { style: { display: 'flex', gap: '6px', margin: '7px 0' } }, fetchButton),
      catalogSelect,
      catalogNote,

      el('p', {
        class: 'hint',
        style: { marginTop: '11px' },
        text:
          'API translations need an internet connection. Keep at least one offline translation installed so a ' +
          'dropped connection never leaves the service without scripture.',
      }),
    );

    openModal({
      title: 'Add an API Bible version',
      width: '600px',
      body,
      buttons: [
        { label: 'Cancel', value: null },
        {
          label: 'Add',
          class: 'btn-primary',
          onClick: async () => {
            const id = fields.id.value.trim();
            const name = fields.name.value.trim();
            if (!id || !name) {
              notify('A name and an identifier are required.', 'warn');
              return false;
            }

            try {
              if (keyInput.value.trim()) {
                await client.post('/api/apikeys', { provider: providerSelect.value, key: keyInput.value.trim() });
              }
              await client.post('/api/library/api-version', {
                id,
                name,
                abbrev: fields.abbrev.value.trim() || id.toUpperCase(),
                language: fields.language.value.trim() || 'en',
                languageName: fields.languageName.value.trim() || null,
                apiProvider: providerSelect.value,
                apiVersionId: fields.apiVersionId.value.trim() || null,
              });
              await load();
              ctx.emit('versions-changed');
              notify(`${name} added. Use “Test connection” to confirm the key works.`, 'success');
              return true;
            } catch (err) {
              notify(err.message, 'error');
              return false;
            }
          },
        },
      ],
    });
  }

  return { load };
}
