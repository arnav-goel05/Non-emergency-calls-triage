export const PORTRAIT_BY_FEELING = Object.freeze({
  calm: 'calm',
  relieved: 'calm',
  okay: 'calm',
  fine: 'calm',
  unsure: 'unsure',
  uncertain: 'unsure',
  confused: 'unsure',
  worried: 'worried',
  scared: 'worried',
  afraid: 'worried',
  frightened: 'worried',
  anxious: 'worried',
  nervous: 'worried',
  shaken: 'worried',
  overwhelmed: 'overwhelmed',
  panicked: 'overwhelmed',
  panicking: 'overwhelmed',
  terrified: 'overwhelmed',
});

function formatFeelingLabel(stated) {
  if (!stated || typeof stated !== 'object') return 'Unknown';
  const raw = typeof stated.feeling === 'string' && stated.feeling.trim()
    ? stated.feeling.trim()
    : '';
  if (!raw) return 'Unknown';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function resolvePortrait(stated) {
  if (!stated || typeof stated !== 'object') return null;
  const candidate = (stated.portrait || stated.feeling || '').trim().toLowerCase();
  if (!candidate) return null;
  return PORTRAIT_BY_FEELING[candidate] ?? 'worried';
}

function resolveTurnId(record) {
  if (!record || typeof record !== 'object') return '';
  return record.turnId || record.messageId || record.source?.messageId || '';
}

export function createDistressCard(focusOrOptions) {
  const focusSourceTurn =
    typeof focusOrOptions === 'function'
      ? focusOrOptions
      : typeof focusOrOptions?.focusSourceTurn === 'function'
        ? focusOrOptions.focusSourceTurn
        : () => {};

  const card = document.getElementById('feeling-card');
  const statedEl = document.getElementById('stated-feeling');
  const quoteEl = document.getElementById('stated-quote');
  const portraitEl = document.getElementById('feeling-portrait');
  const observationEl = document.getElementById('voice-observation');
  const statedSource = document.getElementById('stated-source');
  const cueSource = document.getElementById('cue-source');

  let currentStatedKey;
  let currentCueKey;

  for (const button of [statedSource, cueSource]) {
    if (!button) continue;
    button.addEventListener('click', () => {
      const turnId = button.dataset.turnId;
      if (turnId) focusSourceTurn(turnId);
    });
  }

  function showSource(button, turnId) {
    if (!button) return;
    button.hidden = !turnId;
    button.dataset.turnId = turnId || '';
  }

  function update(distress) {
    const next = distress?.stated ?? null;
    const cue = distress?.observation ?? null;

    const statedTurnId = resolveTurnId(next);
    const nextStatedKey = next
      ? JSON.stringify([statedTurnId, next.feeling ?? '', next.portrait ?? '', next.quote ?? ''])
      : null;

    if (currentStatedKey !== nextStatedKey) {
      currentStatedKey = nextStatedKey;

      if (statedEl) {
        statedEl.textContent = formatFeelingLabel(next);
      }

      if (quoteEl) {
        const quoteText = typeof next?.quote === 'string' ? next.quote.trim() : '';
        quoteEl.hidden = !quoteText;
        quoteEl.textContent = quoteText ? `“${quoteText}”` : '';
      }

      const image = resolvePortrait(next);
      if (portraitEl) {
        portraitEl.hidden = !image;
        if (image) {
          if (card) card.dataset.portrait = image;
          portraitEl.src = `/assets/feeling-${image}.jpg`;
        } else {
          if (card) delete card.dataset.portrait;
          portraitEl.removeAttribute('src');
        }
      }

      showSource(statedSource, statedTurnId);
    }

    const cueTurnId = resolveTurnId(cue);
    const rawDrop = cue?.dropDb ?? cue?.voiceLevelDropDb;
    const dropDb = typeof rawDrop === 'number' && Number.isFinite(rawDrop) ? Math.round(rawDrop) : null;
    const nextCueKey = cue
      ? JSON.stringify([cueTurnId, cue.voiceCue ?? 'quieter', dropDb])
      : null;

    if (currentCueKey !== nextCueKey) {
      currentCueKey = nextCueKey;

      if (observationEl) {
        if (cue && dropDb !== null) {
          observationEl.textContent =
            `Voice became quieter — speech level dropped about ${dropDb} dB from the previous comparable caller turn. The cause is uncertain.`;
        } else if (cue) {
          observationEl.textContent = 'Voice became quieter. The cause is uncertain.';
        } else {
          observationEl.textContent = 'No clear voice cue.';
        }
      }

      showSource(cueSource, cueTurnId);
    }
  }

  function reset() {
    currentStatedKey = undefined;
    currentCueKey = undefined;
    update(null);
  }

  return { update, reset };
}
