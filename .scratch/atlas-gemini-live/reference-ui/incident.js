const labels = {
  incident: 'Incident',
  location: 'Location',
  unit: 'Unit or landmark',
  callerLocation: 'Caller location',
  threat: 'Ongoing threat',
  injuries: 'Injuries',
  callbackSafety: 'Callback safety',
};

const statusLabels = {
  'caller-reported': 'Caller reported',
  'caller-confirmed': 'Caller confirmed',
  'operator-confirmed': 'Operator confirmed',
};

const options = {
  threat: ['Threat ongoing', 'Threat ended'],
  injuries: ['Injuries reported', 'No injuries reported'],
  callbackSafety: ['Callback unsafe', 'Callback safe'],
};

function byId(id) {
  return document.getElementById(id);
}

function findTurn(id) {
  return id ? byId('turn-' + id) : null;
}

export function createIncidentCard({ save, tell }) {
  const card = byId('incident-card');
  const panel = card.closest('.session-panel');
  const overview = byId('incident-review');
  const editor = byId('incident-editor');
  const field = byId('incident-field');
  const input = byId('incident-value');
  const choice = byId('incident-choice');
  const editButton = byId('edit-incident');
  const submit = byId('save-incident');
  const error = byId('edit-incident-error');
  const rows = new Map();
  let snapshot;
  let lastState;
  let pending;

  for (const [key, label] of Object.entries(labels)) {
    const row = document.createElement('div');
    row.className = 'incident-row';
    const name = document.createElement('dt');
    name.textContent = label;
    const detail = document.createElement('dd');
    const value = document.createElement('span');
    value.className = 'incident-value';
    const proposal = document.createElement('span');
    proposal.className = 'incident-proposal';
    detail.append(value, proposal);
    const status = document.createElement('dd');
    status.className = 'incident-source';
    const statusText = document.createElement('span');
    const source = document.createElement('button');
    source.type = 'button';
    source.className = 'incident-evidence';
    const proposedSource = document.createElement('button');
    proposedSource.type = 'button';
    proposedSource.className = 'incident-evidence';
    status.append(statusText, source, proposedSource);
    row.append(name, detail, status);
    byId('incident-rows').append(row);
    rows.set(key, { row, value, proposal, statusText, source, proposedSource });
    for (const link of [source, proposedSource]) {
      link.addEventListener('click', () => {
        const turn = findTurn(link.dataset.messageId);
        if (!turn) return;
        turn.scrollIntoView({ block: 'nearest' });
        turn.focus({ preventScroll: true });
      });
    }
    field.append(new Option(label, key));
  }

  function evidence(button, record, noun, before = '') {
    const turn = findTurn(record?.source?.messageId);
    button.hidden = !turn;
    if (!turn) return;
    const timestamp = turn.querySelector('time')?.textContent ?? '';
    button.dataset.messageId = record.source.messageId;
    button.textContent = before + timestamp;
    button.title = record.evidence ?? '';
    button.setAttribute('aria-label', 'Show ' + noun + ' source turn at ' + timestamp);
  }

  function update(value, active, caller, unavailable) {
    const show = active && !caller;
    card.hidden = !show;
    byId('incident-review').hidden = true;
    const callbackFlag = byId('callback-flag');
    callbackFlag.hidden = true;
    panel.classList.toggle('incident-panel', show);
    panel.setAttribute('aria-labelledby', show ? 'incident-title' : 'status-title');
    for (const id of ['status-title', 'status-description', 'session-note']) byId(id).hidden = show;
    editButton.disabled = unavailable;
    snapshot = value;
    if (!show) {
      lastState = undefined;
      if (editor.open) editor.close();
      return;
    }

    const fields = value?.fields ?? {};
    const proposals = value?.proposals ?? {};
    const review = value?.review === 'immediate-threat';
    const locationUnclear = value?.locationNeedsReview;
    const discussed = value?.clarification?.deliveredSequence != null;
    callbackFlag.hidden = fields.callbackSafety?.kind !== 'unsafe' && proposals.callbackSafety?.kind !== 'unsafe';
    overview.hidden = !review && !locationUnclear;
    const noticeTitle = review ? 'Immediate threat reported' : 'Location needs confirmation';
    byId('incident-review-title').textContent = noticeTitle;
    byId('incident-review-text').textContent = locationUnclear
      ? discussed
        ? 'Location remains unresolved. Verify the details in the conversation.'
        : 'Location remains unresolved. Review what the caller has shared.'
      : 'Review the conversation and decide how to respond.';
    const state = [review, Boolean(locationUnclear)].join(':');
    if (lastState !== undefined && lastState !== state && !overview.hidden) tell(noticeTitle);
    lastState = state;

    for (const [key, nodes] of rows) {
      const fact = fields[key];
      const proposal = proposals[key];
      const incidentAddress = fields.location?.value.toLowerCase();
      const incidentUnit = fields.unit?.value.toLowerCase();
      const callerAddress = fact?.value.toLowerCase();
      const separateLocation = key === 'callerLocation' && fact && callerAddress !== incidentAddress
        && callerAddress !== incidentAddress + ', unit ' + incidentUnit;
      if (key === 'callerLocation') nodes.row.hidden = !separateLocation && !proposal;
      nodes.value.textContent = fact?.value ?? 'Unknown';
      nodes.value.classList.toggle('unknown', !fact);
      nodes.statusText.textContent = statusLabels[fact?.status] ?? '';
      nodes.proposal.hidden = !proposal;
      nodes.proposal.textContent = proposal ? 'Proposed correction · ' + proposal.value : '';
      evidence(nodes.source, fact, labels[key]);
      evidence(nodes.proposedSource, proposal, 'proposed ' + labels[key].toLowerCase(), 'Proposal ');
    }
  }

  function configureEditor() {
    const key = field.value;
    const values = options[key];
    const current = snapshot?.fields?.[key]?.value;
    input.hidden = Boolean(values);
    input.disabled = Boolean(values);
    choice.hidden = !values;
    choice.disabled = !values;
    byId('incident-value-label').htmlFor = values ? choice.id : input.id;
    if (values) {
      const selection = values.includes(current) ? current : '';
      choice.replaceChildren(new Option('Choose a value', ''), ...values.map((value) => new Option(value, value)));
      choice.value = selection;
    } else {
      input.value = current ?? '';
    }
    const proposal = snapshot?.proposals?.[key];
    const cue = byId('incident-editor-proposal');
    cue.hidden = !proposal;
    cue.textContent = proposal ? 'Proposed correction · ' + proposal.value : '';
    error.hidden = true;
    pending = undefined;
  }

  editButton.addEventListener('click', () => {
    configureEditor();
    editor.showModal();
    field.focus();
  });
  field.addEventListener('change', configureEditor);
  byId('cancel-incident').addEventListener('click', () => editor.close());
  editor.addEventListener('close', () => {
    if (!editButton.hidden && !card.hidden && !editButton.disabled) editButton.focus();
  });
  byId('incident-editor-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const value = (choice.hidden ? input.value : choice.value).trim();
    if (!value) {
      error.textContent = 'Enter a value to confirm.';
      error.hidden = false;
      return;
    }
    if (pending?.field !== field.value || pending?.value !== value) {
      pending = { id: crypto.randomUUID(), field: field.value, value };
    }
    submit.disabled = true;
    error.hidden = true;
    try {
      await save(pending);
      editor.close();
      tell('Incident detail saved.');
    } catch (failure) {
      error.textContent = failure.status ? failure.message : 'The edit could not be confirmed. Try again.';
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  return { update };
}
