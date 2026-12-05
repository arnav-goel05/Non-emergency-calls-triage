import { createCallClock } from './call-clock.js';
import { createVoiceClient } from './voice.js';

const element = (id) => document.getElementById(id);
const sharedCallerPage = location.pathname === '/caller' || location.pathname === '/caller/';
const expectedRole = sharedCallerPage ? 'caller' : 'operator';
const storageKey = 'atlas-operator-session';
const historyKey = 'atlas-operator-incidents';
const secretPattern = /^[0-9a-f]{24}\.[0-9a-f]{64}$/;

const errorBox = element('error');
const statusBox = element('status');
const messagesList = element('messages');
const startButton = element('start');
const freshIncident = element('fresh-incident');
const incidentHistory = element('incident-history');
const incidentHistoryControl = element('incident-history-control');
const startVoice = element('start-voice');
const endVoice = element('end-voice');
const muteButton = element('mute');
const copyButton = element('copy');
const operatorView = element('operator-view');
const callerView = element('caller-view');
const voiceError = element('voice-error');
const timers = [element('caller-timer'), element('case-timer')];
const tabs = [...element('report-tabs').querySelectorAll('button')];

const portraitByFeeling = {
  calm: 'calm',
  relieved: 'calm',
  confused: 'unsure',
  unsure: 'unsure',
  overwhelmed: 'overwhelmed',
  panicked: 'overwhelmed',
  terrified: 'overwhelmed',
};

const factNames = {
  incident: 'Caller account',
  location: 'Location',
  unit: 'Unit or landmark',
  callerLocation: 'Caller location',
};

const outfitColors = {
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
  white: '#fff',
  yellow: '#b7963f',
};

const dispatchLabels = {
  sent: 'Sent',
  'en-route': 'En route',
  arrived: 'Arrived',
};
const dispatchStages = Object.keys(dispatchLabels);
const callerDispatchLabels = {
  sent: 'Simulated dispatch sent.',
  'en-route': 'Simulated help is en route.',
  arrived: 'Simulated help has arrived.',
};

const callClock = createCallClock();
const shownMessages = new Map();
const renderedReports = new WeakMap();
const renderedDescriptions = new WeakMap();

let access;
let savedIncidents = [];
let callerAccess;
let callerViewOpen = sharedCallerPage;
let snapshot;
let eventSource;
let starting = false;
let focusReview = false;
let sessionUnavailable = false;
let voiceStatus = 'idle';
let localVoiceStartedAt = null;
let currentStatedTurnId;
let currentCueTurnId;

const voiceClient = createVoiceClient({
  onStatusChange(nextStatus) {
    voiceStatus = nextStatus;
    if (nextStatus === 'listening' && localVoiceStartedAt == null) {
      localVoiceStartedAt = callClock.now() ?? Date.now();
    } else if (nextStatus === 'idle') {
      localVoiceStartedAt = null;
    }
    render();
  },
  onError(message) {
    showError(voiceError, message);
  },
  onEnded() {
    voiceStatus = 'idle';
    localVoiceStartedAt = null;
    muteButton.setAttribute('aria-pressed', 'false');
    render();
  },
});

function parseAccess(value) {
  if (typeof value !== 'string' || !secretPattern.test(value)) return null;
  const [id, token] = value.split('.');
  return { id, token };
}

function encodeAccess({ id, token }) {
  return id + '.' + token;
}

function readHistoryStorage() {
  for (const store of [localStorage, sessionStorage]) {
    try {
      const raw = store.getItem(historyKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(parseAccess).filter(Boolean);
      }
    } catch {
      // Try next storage tier.
    }
  }
  return [];
}

function loadSavedCredentials() {
  if (sharedCallerPage) return parseAccess(location.hash.slice(1));
  try {
    const current = parseAccess(sessionStorage.getItem(storageKey));
    savedIncidents = readHistoryStorage();
    if (current && !savedIncidents.some(({ id }) => id === current.id)) {
      savedIncidents.unshift(current);
    }
    return current;
  } catch {
    showError(errorBox, 'This browser could not restore the session.');
    return null;
  }
}

function rememberIncidents(current) {
  if (sharedCallerPage) return;
  try {
    if (current) sessionStorage.setItem(storageKey, encodeAccess(current));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
  const encodedList = JSON.stringify(savedIncidents.map(encodeAccess));
  try {
    localStorage.setItem(historyKey, encodedList);
  } catch {
    try {
      sessionStorage.setItem(historyKey, encodedList);
    } catch {
      // Ignore storage quota / privacy restrictions.
    }
  }
}

function mergeSavedIncident(cred, meta = {}) {
  if (!cred?.id || !cred?.token) return;
  const existing = savedIncidents.find((item) => item.id === cred.id);
  if (existing) {
    existing.token = cred.token;
    if (meta.title) existing.title = meta.title;
    if (meta.caseNumber) existing.caseNumber = meta.caseNumber;
  } else {
    savedIncidents.push({
      id: cred.id,
      token: cred.token,
      title: meta.title,
      caseNumber: meta.caseNumber,
    });
  }
}

function updateHistorySelect() {
  const options = savedIncidents.map(({ id, caseNumber, title }) => {
    const labelBase = caseNumber || 'Incident ' + id.slice(0, 6).toUpperCase();
    const label = title && title !== 'Active incident' ? `${labelBase} · ${title}` : labelBase;
    return new Option(label, id);
  });
  incidentHistory.replaceChildren(...options);
  incidentHistory.value = access?.id ?? '';
}

async function syncHistoryFromServer() {
  if (sharedCallerPage || !access) return;
  try {
    const data = await request('/api/sessions', { credentials: access });
    if (!Array.isArray(data.sessions)) return;
    const byId = new Map(data.sessions.map((item) => [item.id, item]));
    savedIncidents = savedIncidents
      .filter((item) => byId.has(item.id) || item.id === access?.id)
      .map((item) => {
        const remote = byId.get(item.id);
        return remote
          ? { ...item, title: remote.title, caseNumber: remote.caseNumber }
          : item;
      });
    rememberIncidents(access);
    updateHistorySelect();
    render();
  } catch {
    // History sync is non-fatal; browser-stored credentials still work.
  }
}

async function request(path, { method = 'GET', body, credentials = access, timeout = 8_000, headers = {} } = {}) {
  const nextHeaders = { ...headers };
  if (credentials?.token) nextHeaders.Authorization = 'Bearer ' + credentials.token;
  if (body !== undefined) nextHeaders['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method,
    headers: nextHeaders,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || 'The session request failed.'), {
      status: response.status,
    });
  }
  return data;
}

function showError(box, message = '') {
  box.textContent = message;
  box.hidden = !message;
}

function formatTime(elapsed, padded = true) {
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  return String(Math.floor(seconds / 60)).padStart(padded ? 2 : 1, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

function updateTimer() {
  const startedAt = snapshot?.voiceStartedAt ?? localVoiceStartedAt;
  const endedAt = snapshot?.voiceEndedAt;
  const liveTime = callClock.now() ?? Date.now();
  const endpoint = endedAt ?? liveTime;
  const elapsed = startedAt == null ? 0 : Math.max(0, endpoint - startedAt);
  const label = formatTime(elapsed);
  for (const timer of timers) {
    if (timer.textContent === label) continue;
    timer.textContent = label;
    timer.dateTime = 'PT' + Math.floor(elapsed / 1000) + 'S';
  }
}

function focusSourceTurn(turnId) {
  const row = shownMessages.get(turnId)?.closest('.turn');
  if (!row) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
}

function updateMessages() {
  if (!snapshot) return;
  const opening = shownMessages.size === 0;
  const anchored = !opening && messagesList.scrollHeight - messagesList.scrollTop - messagesList.clientHeight < 36;
  let cursor = messagesList.firstElementChild;
  const startedAt = snapshot.voiceStartedAt ?? snapshot.createdAt;
  const endedAt = snapshot.voiceEndedAt;

  for (const message of snapshot.messages ?? []) {
    if (message.role === 'session') continue;
    let time = shownMessages.get(message.id);
    const estimatedVoice = message.channel === 'voice' && message.occurredAt == null;
    const displayedAt = estimatedVoice
      ? Math.min(message.createdAt, endedAt ?? Infinity)
      : (message.occurredAt ?? message.createdAt);
    const offset = displayedAt - startedAt;
    const labelTime = offset <= -1_000 ? '−' + formatTime(-offset, false) : formatTime(offset, false);

    if (!time) {
      const row = document.createElement('li');
      row.className = 'turn';
      row.dataset.turnId = message.id;
      row.tabIndex = -1;
      const speaker = document.createElement('strong');
      const label = { caller: 'Caller', assistant: 'AI assistant', operator: 'Operator' }[message.role] ?? 'System';
      speaker.textContent = label + ':';
      const text = document.createElement('p');
      text.append(speaker, ' ' + message.text);
      time = document.createElement('time');
      time.dateTime = new Date(message.createdAt).toISOString();
      time.textContent = labelTime;
      shownMessages.set(message.id, time);
      row.append(time, text);
      messagesList.insertBefore(row, cursor);
      continue;
    }

    if (time.textContent !== labelTime) time.textContent = labelTime;
    const row = time.parentElement;
    if (row === cursor) cursor = cursor.nextElementSibling;
    else messagesList.insertBefore(row, cursor);
  }

  const hasMessages = shownMessages.size > 0;
  messagesList.hidden = !hasMessages;
  element('empty').hidden = hasMessages;

  if (opening) messagesList.scrollTop = 0;
  else if (anchored) messagesList.scrollTop = messagesList.scrollHeight;
}

function renderDescription(id, description = {}) {
  const panel = element(id);
  const entries = Object.entries(description ?? {});
  const marker = JSON.stringify(entries);
  if (renderedDescriptions.get(panel) === marker) return;
  renderedDescriptions.set(panel, marker);

  panel.querySelector('.description-copy p').textContent = entries.length
    ? 'Reported by caller'
    : 'No clothing reported yet.';
  const list = panel.querySelector('.clothing-list');
  list.hidden = entries.length === 0;
  list.replaceChildren(
    ...entries.map(([, item]) => {
      const row = document.createElement('li');
      if (outfitColors[item?.color]) row.style.setProperty('--outfit-color', outfitColors[item.color]);
      const label = [item?.color, item?.garment].filter(Boolean).join(' ');
      row.textContent = label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
      return row;
    }),
  );

  for (const shape of panel.querySelectorAll('[data-outfit]')) {
    const slots = shape.dataset.outfit.split(' ');
    const piece = slots.map((slot) => description?.[slot]).find(Boolean);
    const color = outfitColors[piece?.color];
    if (color) shape.setAttribute('fill', color);
    else shape.removeAttribute('fill');
    if (['headwear', 'footwear'].includes(slots[0])) {
      if (piece) shape.removeAttribute('display');
      else shape.setAttribute('display', 'none');
    }
  }
}

function renderReport(id, rows, criticalFacts = []) {
  const list = element(id);
  const data = rows.filter(Boolean).map((row) => ({
    ...row,
    linked: Boolean(row.turnId && shownMessages.has(row.turnId)),
  }));
  const marker = JSON.stringify([data, criticalFacts]);
  if (renderedReports.get(list) === marker) return;
  renderedReports.set(list, marker);

  list.replaceChildren(
    ...data.map(({ key, label, value, turnId, linked }) => {
      const name = document.createElement('dt');
      name.textContent = label;
      const detail = document.createElement('dd');
      if (linked) {
        const source = document.createElement('button');
        source.type = 'button';
        source.className = 'report-source';
        source.textContent = value;
        source.title = 'View source turn';
        source.setAttribute('aria-label', value + '. View source turn');
        source.addEventListener('click', () => focusSourceTurn(turnId));
        detail.append(source);
      } else {
        detail.textContent = value;
      }
      if (['threat', 'injuries'].includes(key)) detail.classList.add('report-headline');
      if (criticalFacts.includes(key)) detail.classList.add('critical');
      const row = document.createElement('div');
      row.append(name, detail);
      return row;
    }),
  );
}

function updateFacts() {
  const incident = snapshot?.incident;
  const fields = incident?.fields ?? {};
  const threatReview = incident?.review === 'immediate-threat';

  const fact = (key, label = factNames[key], fallback) => {
    const field = fields[key];
    if (!field && !fallback) return null;
    return { key, label, value: field?.value ?? fallback, turnId: field?.source?.messageId };
  };

  const shared = [fact('location'), fact('unit'), fact('callerLocation')];
  const threatStatus =
    { active: 'Threat ongoing', ended: 'Threat ended', denied: 'Threat denied by caller' }[fields.threat?.kind] ??
    'Unknown';
  const injuryStatus =
    { none: 'No injuries reported', reported: 'Injuries reported' }[fields.injuries?.kind] ?? 'Unknown';

  const status = fact('threat', 'Status', threatStatus);
  if (status && status.value === fields.incident?.value) status.value = threatStatus;
  const criticalFacts = [threatReview && 'threat'].filter(Boolean);

  renderReport('threat-facts', [status, ...shared, fact('incident')], criticalFacts);

  const injury = fact('injuries', 'Status', injuryStatus);
  const injuryAccount = fields.injuries?.evidence
    ? { ...injury, key: 'injuryAccount', label: 'Caller account', value: fields.injuries.evidence }
    : null;
  renderReport('injuries-facts', [{ ...injury, value: injuryStatus }, ...shared, injuryAccount]);

  renderDescription('caller-description', incident?.descriptions?.caller);
  renderDescription('other-description', incident?.descriptions?.other);
}

function updateFeelingCard() {
  const distress = snapshot?.distress;
  const card = element('feeling-card');
  const statedEl = element('stated-feeling');
  const quoteEl = element('stated-quote');
  const portraitEl = element('feeling-portrait');
  const observationEl = element('voice-observation');
  const statedSource = element('stated-source');
  const cueSource = element('cue-source');

  const next = distress?.stated ?? null;
  const cue = distress?.observation ?? null;
  const nextStatedKey = next ? `${next.turnId ?? ''}:${next.feeling}:${next.quote ?? ''}` : null;
  const nextCueKey = cue ? `${cue.turnId ?? ''}:${cue.dropDb}` : null;

  if (currentStatedTurnId !== nextStatedKey) {
    currentStatedTurnId = nextStatedKey;
    statedEl.textContent = next?.feeling
      ? next.feeling.charAt(0).toUpperCase() + next.feeling.slice(1)
      : 'Unknown';
    quoteEl.hidden = !next?.quote;
    quoteEl.textContent = next?.quote ? '“' + next.quote + '”' : '';
    portraitEl.hidden = !next?.feeling;
    if (next?.feeling) {
      const image = portraitByFeeling[next.feeling.toLowerCase()] ?? 'worried';
      card.dataset.portrait = image;
      portraitEl.src = '/assets/feeling-' + image + '.jpg';
    } else {
      delete card.dataset.portrait;
      portraitEl.removeAttribute('src');
    }
    statedSource.hidden = !next?.turnId;
    statedSource.dataset.turnId = next?.turnId ?? '';
  }

  if (currentCueTurnId !== nextCueKey) {
    currentCueTurnId = nextCueKey;
    observationEl.textContent = cue
      ? `Speech level dropped about ${cue.dropDb} dB from the previous comparable caller turn. The cause is uncertain.`
      : 'No clear voice cue.';
    cueSource.hidden = !cue?.turnId;
    cueSource.dataset.turnId = cue?.turnId ?? '';
  }
}

function updatePriorityAlert() {
  const current = snapshot?.priorityAlert ?? null;
  const alert = element('case-alert');
  const source = current?.source;
  alert.hidden = !current;
  alert.dataset.severity = current?.severity ?? '';
  alert.dataset.sourceTurn = source?.messageId ?? '';

  const title = element('alert-title');
  const detail = element('alert-detail');
  const announcement = element('priority-announcement');
  const sourceButton = element('alert-source');

  const target = source?.messageId
    ? 'View source turn'
    : source?.stationId
      ? 'Open incident map'
      : source?.actionId
        ? 'View dispatch details'
        : source?.editId
          ? 'View incident report'
          : '';

  title.textContent = current?.title ?? '';
  detail.textContent = current?.detail ?? '';
  sourceButton.textContent = current?.detail ?? '';
  detail.hidden = Boolean(target);
  sourceButton.hidden = !target;
  if (target && current?.detail) {
    sourceButton.setAttribute(
      'aria-label',
      current.detail + (/[.!?]$/.test(current.detail) ? ' ' : '. ') + target,
    );
  }
  const announcementText = !current || callerViewOpen ? '' : `${current.title}. ${current.detail}`;
  if (announcement.textContent !== announcementText) announcement.textContent = announcementText;
}

function updateDispatchPanel() {
  const empty = element('dispatch-empty');
  const progress = element('dispatch-progress');
  const stationName = element('dispatch-station');
  const eta = element('dispatch-eta');
  const message = element('dispatch-message');
  const steps = [...element('dispatch-steps').children];
  const callerStatus = element('caller-dispatch');

  const latest = snapshot?.dispatchActions?.at(-1) ?? null;
  const status = snapshot?.dispatchStatus ?? null;
  const stage = status?.progress ?? latest?.progress ?? null;

  callerStatus.hidden = !stage;
  callerStatus.textContent = callerDispatchLabels[stage] ?? '';

  if (stage && latest) {
    progress.hidden = false;
    empty.hidden = true;
    stationName.textContent = latest.station?.name ?? 'SPF Patrol';
    const remaining = status?.arrivesAt
      ? Math.max(0, Math.ceil((status.arrivesAt - (snapshot?.serverTime ?? Date.now())) / 1000))
      : 0;
    const etaText = stage !== 'arrived' && remaining > 0 ? `Simulated ETA ${remaining} s` : '';
    eta.textContent = etaText;
    eta.hidden = !etaText;
    message.textContent = latest.submittedMessage ?? '';
    for (const step of steps) {
      const isCurrent = step.dataset.progress === stage;
      step.setAttribute('aria-current', isCurrent ? 'step' : 'false');
      step.classList.toggle('reached', dispatchStages.indexOf(step.dataset.progress) <= dispatchStages.indexOf(stage));
    }
  } else {
    progress.hidden = true;
    empty.hidden = false;
    empty.textContent = 'No units have been dispatched yet.';
  }
}

function updateMapPlaceholder() {
  const map = snapshot?.map;
  const caption = element('map-caption');
  const detail = element('map-placeholder-detail');
  const clarified = element('map-clarified');
  const initial = element('map-initial');

  caption.textContent = map?.caption || 'Singapore · approximate';
  detail.textContent = map?.statusText || 'Awaiting incident location from caller.';
  const hasClarified = Boolean(map?.clarifiedPin);
  clarified.disabled = !hasClarified;
  initial.setAttribute('aria-pressed', hasClarified && map?.precision === 'clarified' ? 'false' : 'true');
  clarified.setAttribute('aria-pressed', hasClarified && map?.precision === 'clarified' ? 'true' : 'false');
}

function render() {
  const active = Boolean(snapshot);
  const connected = ['listening', 'speaking'].includes(voiceStatus);
  const connecting = voiceStatus === 'connecting';
  const ended = Boolean(snapshot?.voiceHungUp);

  element('views').hidden = sharedCallerPage || !active;
  operatorView.disabled = !callerViewOpen;
  callerView.disabled = callerViewOpen;
  operatorView.setAttribute('aria-current', callerViewOpen ? 'false' : 'page');
  callerView.setAttribute('aria-current', callerViewOpen ? 'page' : 'false');

  copyButton.hidden = callerViewOpen || !active;
  element('setup').hidden = callerViewOpen || Boolean(access);
  element('operator').hidden = callerViewOpen || !active;
  element('caller').hidden = !callerViewOpen;

  updatePriorityAlert();
  updateDispatchPanel();

  if (callerViewOpen) {
    const label = !active
      ? (access ? 'Opening call…' : 'Call unavailable')
      : snapshot.incidentClosed && !ended
        ? 'Incident closed'
        : connecting
          ? 'Connecting call…'
          : connected
            ? 'Simulated call'
            : ended
              ? 'Call ended'
              : 'Ready to call';
    const callStatus = element('call-status');
    if (callStatus.textContent !== label) {
      callStatus.textContent = label;
      statusBox.textContent = label;
    }
    startVoice.hidden = !active || snapshot.incidentClosed || connected || connecting || ended;
    startVoice.disabled = sessionUnavailable;
    startVoice.textContent = 'Start call';
    element('phone-actions').hidden = !connected;
    endVoice.hidden = !connected && !connecting;
  } else if (active) {
    updateMessages();
    updateFacts();
    updateFeelingCard();
    updateMapPlaceholder();

    element('case-heading').textContent = ended
      ? 'Call ended'
      : snapshot.incidentClosed
        ? 'Incident closed'
        : snapshot.title || 'Active incident';
    element('case-number').textContent = snapshot.caseNumber || 'Incident ' + snapshot.id.slice(0, 6).toUpperCase();

    freshIncident.hidden = snapshot.incidentClosed || connected || connecting;
    freshIncident.disabled = starting || sessionUnavailable;
    incidentHistoryControl.hidden = savedIncidents.length < 2;
    incidentHistory.disabled = starting || connected || connecting;
    element('case-actions').hidden = freshIncident.hidden && incidentHistoryControl.hidden;
  }

  updateTimer();
}

function callerUrl() {
  const url = new URL('/caller', location.origin);
  url.hash = snapshot.id + '.' + snapshot.callerToken;
  return url;
}

function closeEventStream() {
  if (eventSource) {
    eventSource.close();
    eventSource = undefined;
  }
}

function clearSession() {
  voiceClient.disconnect();
  closeEventStream();
  access = undefined;
  callerAccess = undefined;
  callerViewOpen = sharedCallerPage;
  snapshot = undefined;
  sessionUnavailable = false;
  focusReview = false;
  voiceStatus = 'idle';
  localVoiceStartedAt = null;
  currentStatedTurnId = undefined;
  currentCueTurnId = undefined;
  shownMessages.clear();
  messagesList.replaceChildren();
  messagesList.hidden = true;
  element('empty').hidden = false;
  element('case-heading').textContent = 'Active incident';
  element('case-number').textContent = '';
  const dialog = element('link-dialog');
  if (dialog.open) dialog.close();
  element('caller-link').value = '';
  copyButton.textContent = 'Copy caller link';
  statusBox.textContent = '';
  muteButton.setAttribute('aria-pressed', 'false');
  showError(voiceError);
  callClock.reset();
  updatePriorityAlert();
  updateDispatchPanel();
  updateFacts();
  updateFeelingCard();
  updateMapPlaceholder();
  selectTab(tabs[0]);
  const people = element('person-picker').querySelectorAll('button');
  selectPerson(people, people[0]);
}

function applySnapshot(next) {
  if (!next) return;
  if (next.role !== expectedRole) {
    clearSession();
    showError(errorBox, 'This link has the wrong role.');
    render();
    return;
  }
  callClock.observe(next.serverTime);
  snapshot = next;
  sessionUnavailable = false;
  showError(errorBox);
  if (!sharedCallerPage && next.callerToken) {
    callerAccess = { id: next.id, token: next.callerToken };
  }
  if (!sharedCallerPage && access) {
    mergeSavedIncident(access, { title: next.title, caseNumber: next.caseNumber });
    updateHistorySelect();
  }
  if (next.voiceHungUp && voiceStatus !== 'idle') {
    voiceClient.disconnect();
  }
  render();
  if (focusReview && snapshot?.role === 'operator') {
    focusReview = false;
    element('case-heading').focus();
  }
}

function connectEventStream(credentials) {
  closeEventStream();
  const streamUrl = `/api/sessions/${credentials.id}/events?token=${encodeURIComponent(credentials.token)}`;
  const source = new EventSource(streamUrl);
  eventSource = source;

  source.addEventListener('snapshot', (event) => {
    if (eventSource !== source) return;
    try {
      const next = JSON.parse(event.data);
      applySnapshot(next);
    } catch {
      // Ignore malformed frame.
    }
  });

  source.addEventListener('open', () => {
    if (eventSource !== source) return;
    sessionUnavailable = false;
    showError(errorBox);
    render();
  });

  source.addEventListener('error', () => {
    if (eventSource !== source) return;
    if (source.readyState === EventSource.CLOSED) {
      closeEventStream();
      sessionUnavailable = true;
      void hydrateAndSubscribe(credentials);
      return;
    }
    sessionUnavailable = true;
    showError(errorBox, 'Connection interrupted. Reconnecting to live session…');
    render();
  });
}

async function hydrateAndSubscribe(credentials) {
  const reading = credentials;
  try {
    const next = await request('/api/sessions/' + reading.id, { credentials: reading });
    if (access !== reading) return;
    applySnapshot(next);
    connectEventStream(reading);
    void syncHistoryFromServer();
  } catch (failure) {
    if (access !== reading) return;
    if ([401, 403, 404].includes(failure.status)) {
      clearSession();
      if (!sharedCallerPage) {
        savedIncidents = savedIncidents.filter(({ id }) => id !== reading.id);
        rememberIncidents();
        const [previous] = savedIncidents;
        if (previous) {
          openIncident(previous);
          return;
        }
      }
      showError(errorBox, failure.message);
      render();
    } else {
      sessionUnavailable = true;
      showError(errorBox, 'Connection interrupted. Reconnecting to live session…');
      connectEventStream(reading);
      render();
    }
  }
}

function openIncident(credentials, created) {
  clearSession();
  access = credentials;
  if (created) {
    applySnapshot({ ...created, role: 'operator' });
  }
  if (!sharedCallerPage) {
    mergeSavedIncident(credentials, created ? { title: created.title, caseNumber: created.caseNumber } : {});
    savedIncidents = [
      savedIncidents.find((item) => item.id === credentials.id),
      ...savedIncidents.filter((item) => item.id !== credentials.id),
    ].filter(Boolean);
    rememberIncidents(credentials);
    updateHistorySelect();
  }
  render();
  void hydrateAndSubscribe(credentials);
}

async function createIncident(path, options = {}) {
  if (starting || sharedCallerPage) return;
  starting = true;
  startButton.disabled = true;
  render();
  try {
    const next = await request(path, { ...options, method: 'POST', body: {} });
    openIncident({ id: next.id, token: next.operatorToken }, next);
    showError(errorBox);
    statusBox.textContent = 'Incident started. The caller link is ready.';
    element('case-heading').focus();
  } catch (failure) {
    showError(errorBox, failure.status ? failure.message : 'The incident could not be created. Try again.');
  } finally {
    starting = false;
    startButton.disabled = false;
    render();
  }
}

element('operator-setup').addEventListener('submit', (event) => {
  event.preventDefault();
  if (access || sharedCallerPage || starting) return;
  void createIncident('/api/sessions', { credentials: null });
});

freshIncident.addEventListener('click', () => {
  if (sessionUnavailable || !access || starting) return;
  void createIncident('/api/sessions/' + access.id + '/fresh');
});

incidentHistory.addEventListener('change', () => {
  if (incidentHistory.disabled) return;
  const credentials = savedIncidents.find(({ id }) => id === incidentHistory.value);
  if (!credentials || credentials.id === access?.id) return;
  focusReview = true;
  statusBox.textContent = 'Opening incident…';
  openIncident(credentials);
});

function switchView(showCaller) {
  if (sharedCallerPage || !snapshot || !callerAccess) return;
  callerViewOpen = showCaller;
  render();
  element(showCaller ? 'call-title' : 'case-heading').focus();
}

callerView.addEventListener('click', () => switchView(true));
operatorView.addEventListener('click', () => switchView(false));

copyButton.addEventListener('click', async () => {
  if (!snapshot?.callerToken) return;
  const copying = access;
  const url = callerUrl();
  try {
    await navigator.clipboard.writeText(url.href);
    if (access !== copying) return;
    copyButton.textContent = 'Link copied';
    statusBox.textContent = 'Caller link copied.';
    setTimeout(() => {
      if (access === copying) copyButton.textContent = 'Copy caller link';
    }, 1800);
  } catch {
    if (access !== copying) return;
    const input = element('caller-link');
    input.value = url.href;
    element('link-dialog').showModal();
    input.select();
  }
});

element('close-dialog').addEventListener('click', () => element('link-dialog').close());

element('alert-source').addEventListener('click', () => {
  const source = snapshot?.priorityAlert?.source;
  const turn = shownMessages.get(source?.messageId)?.closest('.turn');
  const target =
    turn ??
    (source?.stationId
      ? element('map-canvas')
      : source?.actionId
        ? element('dispatch-heading')
        : element('report-heading'));
  target.focus({ preventScroll: Boolean(turn) });
  if (turn) turn.scrollIntoView({ block: 'nearest' });
});

for (const sourceBtn of [element('stated-source'), element('cue-source')]) {
  sourceBtn.addEventListener('click', () => focusSourceTurn(sourceBtn.dataset.turnId));
}

function selectTab(active) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    element(tab.getAttribute('aria-controls')).inert = !selected;
  }
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const next = {
      Home: tabs[0],
      End: tabs[1],
      ArrowLeft: tabs.find((item) => item !== tab),
      ArrowRight: tabs.find((item) => item !== tab),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTab(next);
    next.focus();
  });
}

function selectPerson(buttons, active) {
  for (const button of buttons) {
    const selected = button === active;
    button.setAttribute('aria-pressed', String(selected));
    element(button.getAttribute('aria-controls')).inert = !selected;
  }
}

element('person-picker').addEventListener('click', (event) => {
  if (event.target instanceof HTMLButtonElement) {
    selectPerson(event.currentTarget.querySelectorAll('button'), event.target);
  }
});

startVoice.addEventListener('click', () => {
  if (!callerViewOpen || startVoice.hidden || startVoice.disabled) return;
  const creds = sharedCallerPage ? access : callerAccess;
  if (!creds?.id || !creds?.token) {
    showError(voiceError, 'Caller credentials are missing for this session.');
    return;
  }
  localVoiceStartedAt = callClock.now() ?? Date.now();
  muteButton.setAttribute('aria-pressed', 'false');
  showError(voiceError);
  void voiceClient.start({ sessionId: creds.id, callerToken: creds.token });
  endVoice.focus();
});

muteButton.addEventListener('click', () => {
  const muted = muteButton.getAttribute('aria-pressed') !== 'true';
  muteButton.setAttribute('aria-pressed', String(muted));
  voiceClient.setMuted(muted);
});

endVoice.addEventListener('click', () => {
  voiceClient.end();
  muteButton.setAttribute('aria-pressed', 'false');
  render();
  (startVoice.hidden ? element('call-title') : startVoice).focus();
});

window.addEventListener('pagehide', () => {
  voiceClient.disconnect();
  closeEventStream();
});

if (sharedCallerPage) {
  window.addEventListener('hashchange', () => {
    closeEventStream();
    location.reload();
  });
}

access = loadSavedCredentials();
if (sharedCallerPage && access) callerAccess = access;
if (!sharedCallerPage) updateHistorySelect();
render();

if (sharedCallerPage && !access) {
  showError(errorBox, 'Open the full caller link shared by the operator.');
} else if (access) {
  void hydrateAndSubscribe(access);
}

setInterval(updateTimer, 250);
