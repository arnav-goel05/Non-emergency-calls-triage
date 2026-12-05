export const OUTFIT_COLORS = Object.freeze({
  beige: '#c7ac83',
  black: '#34353b',
  blue: '#4776ad',
  brown: '#795848',
  burgundy: '#774250',
  charcoal: '#50565e',
  gray: '#79828c',
  grey: '#79828c',
  green: '#527b59',
  khaki: '#a0926e',
  maroon: '#793942',
  navy: '#375475',
  olive: '#778358',
  orange: '#ba6b3f',
  pink: '#bf7d97',
  purple: '#876397',
  red: '#9e4148',
  tan: '#b99663',
  teal: '#407e83',
  white: '#ffffff',
  yellow: '#b7963f',
});

const SLOT_ORDER = Object.freeze(['headwear', 'outerwear', 'top', 'bottom', 'footwear']);
const SAFE_HEX_RE = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;

function resolveColorHex(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.color === 'string') {
    const key = item.color.trim().toLowerCase();
    if (OUTFIT_COLORS[key]) return OUTFIT_COLORS[key];
  }
  if (typeof item.colorHex === 'string' && SAFE_HEX_RE.test(item.colorHex.trim())) {
    return item.colorHex.trim();
  }
  return null;
}

function defaultHasTurn(turnId) {
  if (!turnId) return false;
  return Boolean(
    document.querySelector(`[data-turn-id="${CSS.escape(String(turnId))}"]`) ||
      document.getElementById('turn-' + turnId),
  );
}

function formatClothingLabel(item) {
  if (!item || typeof item !== 'object') return '';
  const base =
    typeof item.label === 'string' && item.label.trim()
      ? item.label.trim()
      : [item.color, item.garment].filter(Boolean).join(' ').trim();
  if (!base) return '';
  const titled = base.charAt(0).toUpperCase() + base.slice(1);
  if (typeof item.detail === 'string' && item.detail.trim()) {
    return `${titled} (${item.detail.trim()})`;
  }
  return titled;
}

export function createPersonDescriptionCard({
  focusSourceTurn = () => {},
  hasTurn = defaultHasTurn,
  manageTabs = true,
} = {}) {
  const picker = document.getElementById('person-picker');
  const buttons = picker ? [...picker.querySelectorAll('button')] : [];
  const otherPanel = document.getElementById('other-description');
  const callerPanel = document.getElementById('caller-description');
  const renderedCache = new WeakMap();

  function selectButton(active) {
    if (!active || !buttons.length) return;
    for (const button of buttons) {
      const selected = button === active;
      button.setAttribute('aria-pressed', String(selected));
      const targetId = button.getAttribute('aria-controls');
      const target = targetId ? document.getElementById(targetId) : null;
      if (target) target.inert = !selected;
    }
  }

  function select(subject) {
    const targetId = subject === 'caller' ? 'caller-description' : 'other-description';
    const button = buttons.find((item) => item.getAttribute('aria-controls') === targetId);
    if (button) selectButton(button);
  }

  if (manageTabs && picker && buttons.length) {
    picker.addEventListener('click', (event) => {
      if (event.target instanceof HTMLButtonElement) {
        selectButton(event.target);
      }
    });
  }

  function renderPanel(panel, description = {}) {
    if (!panel) return;
    const safeDesc = description && typeof description === 'object' ? description : {};

    const orderedEntries = [];
    for (const slot of SLOT_ORDER) {
      if (safeDesc[slot]) orderedEntries.push([slot, safeDesc[slot]]);
    }
    for (const [slot, item] of Object.entries(safeDesc)) {
      if (!SLOT_ORDER.includes(slot) && item) {
        orderedEntries.push([slot, item]);
      }
    }

    const prepared = orderedEntries.map(([slot, item]) => {
      const turnId = item?.source?.messageId ?? null;
      return {
        slot,
        label: formatClothingLabel(item),
        hex: resolveColorHex(item),
        turnId,
        linked: Boolean(turnId && hasTurn(turnId)),
        quote: item?.source?.quote ?? null,
      };
    });

    const marker = JSON.stringify(prepared);
    if (renderedCache.get(panel) === marker) return;
    renderedCache.set(panel, marker);

    const copyHeading = panel.querySelector('.description-copy p');
    if (copyHeading) {
      copyHeading.textContent = prepared.length ? 'Reported by caller' : 'No clothing reported yet.';
    }

    const list = panel.querySelector('.clothing-list');
    if (list) {
      list.hidden = prepared.length === 0;
      list.replaceChildren(
        ...prepared.map(({ slot, label, hex, turnId, linked, quote }) => {
          const row = document.createElement('li');
          row.dataset.slot = slot;
          if (hex) row.style.setProperty('--outfit-color', hex);

          if (linked) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'report-source clothing-source';
            button.dataset.sourceTurn = turnId;
            button.textContent = label;
            button.title = quote ? `Source: “${quote}”` : 'Show in transcript';
            button.setAttribute('aria-label', `${label}. Show in transcript`);
            button.addEventListener('click', () => focusSourceTurn(turnId));
            row.append(button);
          } else {
            row.textContent = label;
          }
          return row;
        }),
      );
    }

    for (const shape of panel.querySelectorAll('[data-outfit]')) {
      const slots = (shape.dataset.outfit || '').split(/\s+/).filter(Boolean);
      const piece = slots.map((slot) => safeDesc[slot]).find(Boolean) ?? null;
      const hex = resolveColorHex(piece);

      if (hex) shape.setAttribute('fill', hex);
      else shape.removeAttribute('fill');

      if (piece) shape.dataset.reported = 'true';
      else delete shape.dataset.reported;

      if (slots.includes('headwear') || slots.includes('footwear')) {
        if (piece) shape.removeAttribute('display');
        else shape.setAttribute('display', 'none');
      }
    }
  }

  function update(descriptions) {
    renderPanel(otherPanel, descriptions?.other);
    renderPanel(callerPanel, descriptions?.caller);
  }

  function reset() {
    if (otherPanel) renderedCache.delete(otherPanel);
    if (callerPanel) renderedCache.delete(callerPanel);
    if (buttons[0]) selectButton(buttons[0]);
    update({ other: {}, caller: {} });
  }

  return {
    update,
    reset,
    select,
  };
}
