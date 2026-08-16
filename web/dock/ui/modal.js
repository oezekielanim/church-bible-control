import { el, render, $ } from '../../shared/dom.js';

/**
 * Single reusable modal.
 *
 * There is exactly one modal element in the document and it is re-populated
 * per use - a dock is small, and stacking dialogs in it would be unusable.
 * Every open() returns a promise that resolves with whatever the footer button
 * passes to `close(value)`, or null if dismissed.
 */

let resolveCurrent = null;
let keyHandler = null;

const backdrop = () => $('#modal-backdrop');

export function openModal({ title, body, buttons = [], width = null, onOpen = null }) {
  closeModal(null); // never stack

  const back = backdrop();
  $('#modal-title').textContent = title;

  const bodyNode = $('#modal-body');
  render(bodyNode, body);

  const foot = $('#modal-foot');
  render(
    foot,
    buttons.map((spec) =>
      el(
        'button',
        {
          class: `btn ${spec.class || ''}`.trim(),
          onClick: async () => {
            if (spec.onClick) {
              // A handler may veto closing by returning false.
              const result = await spec.onClick();
              if (result === false) return;
              closeModal(result === undefined ? spec.value ?? true : result);
              return;
            }
            closeModal(spec.value ?? null);
          },
        },
        spec.label,
      ),
    ),
  );

  if (width) $('#modal').style.width = width;
  back.hidden = false;

  keyHandler = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeModal(null);
    }
  };
  document.addEventListener('keydown', keyHandler, true);

  // Focus the first field so a keyboard operator can start typing at once.
  const first = bodyNode.querySelector('input, select, textarea, button');
  if (first) first.focus();
  if (onOpen) onOpen(bodyNode);

  return new Promise((resolve) => {
    resolveCurrent = resolve;
  });
}

export function closeModal(value = null) {
  const back = backdrop();
  if (!back || back.hidden) return;
  back.hidden = true;
  $('#modal').style.width = '';

  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }
  if (resolveCurrent) {
    const resolve = resolveCurrent;
    resolveCurrent = null;
    resolve(value);
  }
}

/** Yes/no confirmation. Returns true when confirmed. */
export function confirmModal({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return openModal({
    title,
    body: el('p', { text: message, style: { margin: '0' } }),
    buttons: [
      { label: 'Cancel', value: false },
      { label: confirmLabel, value: true, class: danger ? 'btn-danger-ghost' : 'btn-primary' },
    ],
  });
}

/** Single-line text prompt. Returns the string, or null if cancelled. */
export function promptModal({ title, label, value = '', placeholder = '', confirmLabel = 'Save' }) {
  let input;
  const body = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field-label', text: label }),
    (input = el('input', {
      class: 'control',
      type: 'text',
      value,
      placeholder,
      onKeydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          closeModal(input.value.trim() || null);
        }
      },
    })),
  );

  return openModal({
    title,
    body,
    buttons: [
      { label: 'Cancel', value: null },
      { label: confirmLabel, class: 'btn-primary', onClick: () => input.value.trim() || null },
    ],
  });
}

/** Wire the modal's own close affordances once at start-up. */
export function initModal() {
  $('#modal-close').addEventListener('click', () => closeModal(null));
  backdrop().addEventListener('mousedown', (event) => {
    if (event.target === backdrop()) closeModal(null);
  });
}
