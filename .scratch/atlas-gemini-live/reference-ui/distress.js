const portraitByFeeling = {
  calm: 'calm', relieved: 'calm',
  confused: 'unsure', unsure: 'unsure',
  overwhelmed: 'overwhelmed', panicked: 'overwhelmed', terrified: 'overwhelmed',
};

export function createDistressCard(focusSourceTurn) {
  const card = document.getElementById('feeling-card');
  const stated = document.getElementById('stated-feeling');
  const quote = document.getElementById('stated-quote');
  const portrait = document.getElementById('feeling-portrait');
  const observation = document.getElementById('voice-observation');
  const statedSource = document.getElementById('stated-source');
  const cueSource = document.getElementById('cue-source');
  let currentStated;
  let currentCue;

  for (const button of [statedSource, cueSource]) {
    button.addEventListener('click', () => focusSourceTurn(button.dataset.turnId));
  }

  function showSource(button, turnId) {
    button.hidden = !turnId;
    button.dataset.turnId = turnId ?? '';
  }

  function update(distress) {
    const next = distress?.stated;
    const cue = distress?.observation;
    if (currentStated !== next?.turnId) {
      currentStated = next?.turnId;
      stated.textContent = next ? next.feeling[0].toUpperCase() + next.feeling.slice(1) : 'Unknown';
      quote.hidden = !next;
      quote.textContent = next ? '“' + next.quote + '”' : '';
      portrait.hidden = !next;
      if (next) {
        const image = portraitByFeeling[next.feeling] ?? 'worried';
        card.dataset.portrait = image;
        portrait.src = '/assets/feeling-' + image + '.jpg';
      } else {
        delete card.dataset.portrait;
        portrait.removeAttribute('src');
      }
      showSource(statedSource, currentStated);
    }
    if (currentCue !== cue?.turnId) {
      currentCue = cue?.turnId;
      observation.textContent = cue
        ? 'Speech level dropped about ' + cue.dropDb + ' dB from the previous comparable caller turn. The cause is uncertain.'
        : 'No clear voice cue.';
      showSource(cueSource, currentCue);
    }
  }

  return { update };
}
