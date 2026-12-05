import { createIncidentMap } from './incident-map.js';
import { createDispatchPanel } from './dispatch.js';
import { createDistressCard } from './distress.js';
import { createCallClock } from './call-clock.js';
import { createVoiceController } from './voice.js';
import { createOperatorPlayer, createOperatorRelay } from './operator-relay.js';

const element = (id) => document.getElementById(id);
const sharedCallerPage = location.pathname === '/caller';
const expectedRole = sharedCallerPage ? 'caller' : 'operator';
const storageKey = 'police-intake-operator';
const historyKey = 'atlas-operator-incidents';
const secretPattern = /^[0-9a-f]{24}\.[0-9a-f]{64}$/;
const diagnostics = new URLSearchParams(location.search).get('voiceDiagnostics') === '1';
const errorBox = element('error');
const statusBox = element('status');
const messages = element('messages');
const start = element('start');
const operatorCode = element('operator-code');
const freshIncident = element('fresh-incident');
const incidentHistory = element('incident-history');
const incidentHistoryControl = element('incident-history-control');
const startVoice = element('start-voice');
const endVoice = element('end-voice');
const mute = element('mute');
const copy = element('copy');
const operatorView = element('operator-view');
const callerView = element('caller-view');
const voiceError = element('voice-error');
const operatorAudio = element('operator-audio');
const timers = [element('caller-timer'), element('case-timer')];
const shownMessages = new Map();
const feelingCard = createDistressCard((turnId) => {
  const row = shownMessages.get(turnId)?.closest('.turn');
  if (!row) return;
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
});
const shownFacts = new Set();
const displayTrace = [];

let access;
let savedIncidents = [];
let callerAccess;
let callerViewOpen = sharedCallerPage;
let snapshot;
let refreshBusy = false;
let starting = false;
let focusReview = false;
let sessionUnavailable = false;
let voiceStatus = 'idle';
let releaseStatus = 'settled';
let hangup;
let playback;

const incidentMap = sharedCallerPage ? null : createIncidentMap({
  lookup: (credentials) => request('/api/sessions/' + credentials.id + '/map', { method: 'POST', credentials }),
});
const dispatch = createDispatchPanel({
  map: incidentMap,
  read: () => ({ snapshot, available: Boolean(access && !callerViewOpen && !sessionUnavailable) }),
  approve: (body) => request('/api/sessions/' + access.id + '/dispatch', { method: 'POST', body }),
  settle: (id) => request('/api/sessions/' + access.id + '/dispatch-settle', { method: 'POST', body: { id } }),
  refresh,
});
const callClock = createCallClock();
const player = createOperatorPlayer(operatorAudio);
const operatorRelay = createOperatorRelay({
  speak: (message) => player.play(playback.access, playback.token, message.id, playback.acquireOutput),
  cancel: player.cancel,
  unavailable: () => showError(voiceError, 'Operator audio could not play.'),
});
const voice = createVoiceController({
  audio: element('voice-audio'),
  operatorAudio,
  callClock,
  diagnostics,
  onStatus: showVoiceStatus,
  onTurn: sendVoiceTurn,
  onQuietRequested: (credentials) => {
    if (callerAccess === credentials) voice.switchToText('disconnected', 'Audio is off. Start the call again when you’re ready to speak.');
  },
  onFailure: (message) => showError(voiceError, message),
  onConnected: (credentials, token, relayId, acquireOutput) => {
    playback = { access: credentials, token, relayId, acquireOutput };
    void refresh();
  },
  onAssistantOutput: player.setVoicePriority,
  onStop: () => { playback = undefined; operatorRelay.stop(); },
  onHangup: (intent) => { hangup = intent; updateTimer(); },
  onRelease: (stage) => {
    const previous = releaseStatus;
    releaseStatus = stage;
    if (stage === 'failed') showError(voiceError, 'Audio is off. Retrying the session update…');
    if (stage === 'settled') {
      if (previous === 'failed') showError(voiceError);
      void refresh();
    }
    render();
  },
});
if (diagnostics) {
  window.readVoiceDiagnostics = voice.readDiagnostics;
  if (!sharedCallerPage) window.readAtlasDisplayDiagnostics = () => displayTrace.map((entry) => ({ ...entry }));
}

function traceDisplay(event, detail) {
  if (!diagnostics) return;
  displayTrace.push({ event, ms: Math.round(performance.now()), at: Date.now(), ...detail });
  if (displayTrace.length > 800) displayTrace.shift();
}

function parseAccess(value) {
  if (typeof value !== 'string' || !secretPattern.test(value)) return;
  const [id, token] = value.split('.');
  return { id, token };
}

function initialAccess() {
  if (sharedCallerPage) return parseAccess(location.hash.slice(1));
  try {
    const current = parseAccess(sessionStorage.getItem(storageKey));
    const saved = JSON.parse(sessionStorage.getItem(historyKey) ?? '[]');
    savedIncidents = Array.isArray(saved) ? saved.map(parseAccess).filter(Boolean) : [];
    if (current && !savedIncidents.some(({ id }) => id === current.id)) savedIncidents.unshift(current);
    return current;
  } catch {
    showError(errorBox, 'This browser could not restore the session.');
  }
}

function rememberIncidents(current) {
  const encode = ({ id, token }) => id + '.' + token;
  try {
    if (current) sessionStorage.setItem(storageKey, encode(current));
    else sessionStorage.removeItem(storageKey);
    sessionStorage.setItem(historyKey, JSON.stringify(savedIncidents.map(encode)));
  } catch {
    // The current tab can still review incidents without browser storage.
  }
}

function updateHistory() {
  const options = savedIncidents.map(({ id }) => new Option('Incident ' + id.slice(0, 6).toUpperCase(), id));
  incidentHistory.replaceChildren(...options);
  incidentHistory.value = access?.id ?? '';
}

async function request(path, { method = 'GET', body, credentials = access, timeout = 8_000, headers = {} } = {}) {
  if (credentials) headers.Authorization = 'Bearer ' + credentials.token;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method, headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'The session request failed.'), {
    status: response.status, dispatchFailureRecorded: data.dispatchFailureRecorded,
  });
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

function stoppedAt() {
  return snapshot?.voiceHungUp ? snapshot.voiceEndedAt : hangup?.cutoff ?? snapshot?.voiceEndedAt;
}

function updateTimer() {
  const { voiceStartedAt, voiceExpiresAt } = snapshot ?? {};
  const liveTime = callClock.now();
  const endpoint = stoppedAt() ?? Math.min(liveTime ?? voiceStartedAt, voiceExpiresAt ?? Infinity);
  const elapsed = voiceStartedAt == null ? 0 : Math.max(0, endpoint - voiceStartedAt);
  const label = formatTime(elapsed);
  for (const timer of timers) {
    if (timer.textContent === label) continue;
    timer.textContent = label;
    timer.dateTime = 'PT' + Math.floor(elapsed / 1000) + 'S';
  }
}

function showVoiceStatus(next, message = '') {
  const previous = voiceStatus;
  if (next === 'text') next = 'disconnected';
  if (next === previous && !message) return;
  const focus = document.activeElement;
  if (next === 'connecting') mute.setAttribute('aria-pressed', 'false');
  voiceStatus = next;
  showError(voiceError, message);
  render();
  updateOperatorAudio();
  if (focus === startVoice && startVoice.hidden) endVoice.focus();
  if (focus === endVoice && endVoice.hidden) (startVoice.hidden ? element('call-title') : startVoice).focus();
}

async function sendVoiceTurn(credentials, body) {
  const path = '/api/sessions/' + credentials.id + '/voice-turns';
  const result = await request(path, { method: 'POST', body, credentials, timeout: 2_500 });
  if (callerAccess === credentials) void refresh();
  return result;
}

function updateOperatorAudio() {
  if (!playback || playback.relayId !== snapshot?.voiceRelayId) {
    operatorRelay.stop();
    return;
  }
  operatorRelay.allow(playback.relayId);
  operatorRelay.deliver(snapshot.messages);
}

function updateMessages() {
  const opening = shownMessages.size === 0;
  const anchored = !opening && messages.scrollHeight - messages.scrollTop - messages.clientHeight < 36;
  let cursor = messages.firstElementChild;
  const startedAt = snapshot.voiceStartedAt ?? snapshot.createdAt;
  const endedAt = stoppedAt();
  for (const message of snapshot.messages) {
    if (message.role === 'session') continue;
    let time = shownMessages.get(message.id);
    const estimatedVoice = message.channel === 'voice' && message.occurredAt == null;
    const displayedAt = estimatedVoice ? Math.min(message.createdAt, endedAt ?? Infinity) : message.createdAt;
    const offset = displayedAt - startedAt;
    const labelTime = offset <= -1_000 ? '−' + formatTime(-offset, false) : formatTime(offset, false);
    if (!time) {
      const row = document.createElement('li');
      row.className = 'turn';
      if (diagnostics) {
        row.dataset.atlasTurnId = message.id;
        row.dataset.atlasIncidentId = snapshot.id;
      }
      row.tabIndex = -1;
      const speaker = document.createElement('strong');
      const label = { caller: 'Caller', assistant: 'AI assistant', operator: 'Operator' }[message.role];
      speaker.textContent = label + ':';
      const text = document.createElement('p');
      text.append(speaker, ' ' + message.text);
      time = document.createElement('time');
      time.dateTime = new Date(message.createdAt).toISOString();
      shownMessages.set(message.id, time);
      row.append(time, text);
      time.textContent = labelTime;
      messages.insertBefore(row, cursor);
      traceDisplay('turn.visible', { turnId: message.id, role: message.role });
      continue;
    }
    if (time.textContent !== labelTime) time.textContent = labelTime;
    const row = time.parentElement;
    if (row === cursor) cursor = cursor.nextElementSibling;
    else messages.insertBefore(row, cursor);
  }
  if (shownMessages.size) {
    messages.hidden = false;
    element('empty').hidden = true;
  }
  if (opening) messages.scrollTop = 0;
  else if (anchored) messages.scrollTop = messages.scrollHeight;
}

function focusSourceTurn(turnId) {
  const row = shownMessages.get(turnId)?.closest('.turn');
  if (!row) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
}

function traceVisibleFact(key, turnId) {
  if (!turnId) return;
  const traceId = key + ':' + turnId;
  if (shownFacts.has(traceId)) return;
  shownFacts.add(traceId);
  traceDisplay('fact.visible', { key, turnId });
}

const renderedReports = new WeakMap();
const renderedDescriptions = new WeakMap();

const factNames = {
  incident: 'Caller account', location: 'Location', unit: 'Unit or landmark', callerLocation: 'Caller location',
  fire: 'Fire response', fireSource: 'Fire source', fireOccupancy: 'Occupancy', confinement: 'Confinement',
};

const outfitColors = {
  beige: '#c7ac83', black: '#34353b', blue: '#4776ad', brown: '#795848', burgundy: '#774250',
  charcoal: '#50565e', gray: '#79828c', grey: '#79828c', green: '#527b59', khaki: '#a0926e',
  maroon: '#793942', navy: '#375475', olive: '#778358', orange: '#ba6b3f', pink: '#bf7d97',
  purple: '#876397', red: '#9e4148', tan: '#b99663', teal: '#407e83', white: '#fff', yellow: '#b7963f',
};

function renderDescription(id, description = {}) {
  const panel = element(id);
  const entries = Object.entries(description);
  const marker = JSON.stringify(entries);
  if (renderedDescriptions.get(panel) === marker) return;
  renderedDescriptions.set(panel, marker);
  panel.querySelector('.description-copy p').textContent = entries.length ? 'Reported by caller' : 'No clothing reported yet.';
  const list = panel.querySelector('.clothing-list');
  list.hidden = entries.length === 0;
  list.replaceChildren(...entries.map(([, { garment, color }]) => {
    const row = document.createElement('li');
    if (outfitColors[color]) row.style.setProperty('--outfit-color', outfitColors[color]);
    const label = [color, garment].filter(Boolean).join(' ');
    row.textContent = label.charAt(0).toUpperCase() + label.slice(1);
    return row;
  }));
  for (const shape of panel.querySelectorAll('[data-outfit]')) {
    const slots = shape.dataset.outfit.split(' ');
    const piece = slots.map((slot) => description[slot]).find(Boolean);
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
  const visible = !list.closest('[role="tabpanel"]').inert;
  const data = rows.filter(Boolean);
  if (visible) for (const { key, turnId } of data) traceVisibleFact(key, turnId);
  const marker = JSON.stringify([data, criticalFacts]);
  if (renderedReports.get(list) === marker) return;
  renderedReports.set(list, marker);
  list.replaceChildren(...data.map(({ key, label, value, turnId }) => {
    const name = document.createElement('dt');
    name.textContent = label;
    const detail = document.createElement('dd');
    if (turnId && shownMessages.has(turnId)) {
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
    if (['threat', 'injuries', 'fire'].includes(key)) detail.classList.add('report-headline');
    if (criticalFacts.includes(key)) detail.classList.add('critical');
    const row = document.createElement('div');
    row.append(name, detail);
    return row;
  }));
}

function updateFacts() {
  const incident = snapshot?.incident;
  const fields = incident?.fields ?? {};
  const threatReview = incident?.review === 'immediate-threat';
  const fireReview = incident?.review === 'fire-handoff';

  const fact = (key, label = factNames[key], fallback) => {
    const field = fields[key];
    if (!field && !fallback) return null;
    return { key, label, value: field?.value ?? fallback, turnId: field?.source?.messageId };
  };
  const shared = [fact('location'), fact('unit'), fact('callerLocation')];
  const threatStatus = { active: 'Threat ongoing', ended: 'Threat ended', denied: 'Threat denied by caller' }[fields.threat?.kind] ?? 'Unknown';
  const injuryStatus = { none: 'No injuries reported', reported: 'Injuries reported' }[fields.injuries?.kind] ?? 'Unknown';
  const fire = fact('fire');
  const useFireStatus = fireReview && !fields.threat;
  const status = useFireStatus ? { ...fire, label: 'Status' } : fact('threat', 'Status', threatStatus);
  if (status.value === fields.incident?.value) status.value = threatStatus;
  const criticalFacts = [threatReview && 'threat', fields.fire?.kind === 'reported' && 'fire'].filter(Boolean);
  renderReport('threat-facts', [status, ...shared, fact('incident'), useFireStatus ? null : fire,
    fact('fireSource'), fact('fireOccupancy'), fact('confinement')], criticalFacts);
  const injury = fact('injuries', 'Status', injuryStatus);
  const injuryAccount = fields.injuries?.evidence && {
    ...injury, key: 'injuryAccount', label: 'Caller account', value: fields.injuries.evidence,
  };
  renderReport('injuries-facts', [{ ...injury, value: injuryStatus }, ...shared, injuryAccount]);
  renderDescription('caller-description', incident?.descriptions?.caller);
  renderDescription('other-description', incident?.descriptions?.other);
}

function updatePriorityAlert() {
  const current = snapshot?.priorityAlert;
  const alert = element('case-alert');
  const source = current?.source;
  alert.hidden = !current;
  alert.dataset.severity = current?.severity ?? '';
  alert.dataset.sourceTurn = source?.messageId ?? '';
  alert.dataset.dispatchAction = source?.actionId ?? '';
  alert.dataset.incidentUpdate = source?.correctionId ?? '';
  const title = element('alert-title');
  const detail = element('alert-detail');
  const announcement = element('priority-announcement');
  const sourceButton = element('alert-source');
  const target = source?.messageId ? 'View source turn'
    : source?.stationId ? 'Open incident map'
    : source?.actionId ? 'View dispatch details'
    : source?.editId ? 'View incident report' : '';
  for (const [node, value] of [
    [title, current?.title ?? ''], [detail, current?.detail ?? ''], [sourceButton, current?.detail ?? ''],
  ]) {
    if (node.textContent !== value) node.textContent = value;
  }
  detail.hidden = Boolean(target);
  sourceButton.hidden = !target;
  if (target) sourceButton.setAttribute('aria-label', current.detail + (/[.!?]$/.test(current.detail) ? ' ' : '. ') + target);
  const text = !current || callerViewOpen ? '' : current.title + '. ' + current.detail;
  if (announcement.textContent !== text) announcement.textContent = text;
}

element('alert-source').addEventListener('click', () => {
  const source = snapshot?.priorityAlert?.source;
  const turn = shownMessages.get(source?.messageId)?.closest('.turn');
  const target = turn ?? (source?.stationId ? element('map-canvas')
    : source?.actionId ? element('dispatch-heading') : element('report-heading'));
  target.focus({ preventScroll: Boolean(turn) });
  if (turn) turn.scrollIntoView({ block: 'nearest' });
});

function render() {
  const active = Boolean(snapshot);
  const connected = ['listening', 'speaking'].includes(voiceStatus);
  const connecting = voiceStatus === 'connecting';
  const ended = snapshot?.voiceHungUp;
  const releasing = releaseStatus !== 'settled';
  const occupied = snapshot?.voiceLeaseOpen && !connected && !connecting && !releasing;
  const recoverable = voiceStatus === 'disconnected' || snapshot?.voiceEndedAt != null;
  element('views').hidden = sharedCallerPage || !active;
  operatorView.disabled = !callerViewOpen;
  callerView.disabled = callerViewOpen;
  operatorView.setAttribute('aria-current', callerViewOpen ? 'false' : 'page');
  callerView.setAttribute('aria-current', callerViewOpen ? 'page' : 'false');
  copy.hidden = callerViewOpen || !active;
  element('setup').hidden = callerViewOpen || Boolean(access);
  element('operator').hidden = callerViewOpen || !active;
  element('caller').hidden = !callerViewOpen;
  incidentMap?.update(callerViewOpen ? null : snapshot, access);
  dispatch.update();
  updatePriorityAlert();
  if (callerViewOpen) {
    const label = !active ? (access ? 'Opening call…' : 'Call unavailable')
      : snapshot.incidentClosed && !ended ? 'Incident closed'
      : connecting ? 'Connecting call…'
      : connected ? 'Simulated call'
      : ended ? 'Call ended'
      : releasing ? (voiceStatus === 'ended' ? 'Ending call…' : 'Closing previous connection…')
      : occupied ? 'Call open in another tab. You can reconnect when it closes or expires.'
      : recoverable ? 'Call disconnected' : 'Ready to call';
    const callStatus = element('call-status');
    if (callStatus.textContent !== label) {
      callStatus.textContent = label;
      statusBox.textContent = label;
    }
    startVoice.hidden = !active || snapshot.incidentClosed || connected || connecting || ended || releasing || occupied;
    startVoice.disabled = sessionUnavailable;
    startVoice.textContent = recoverable ? 'Try again' : 'Start call';
    element('phone-actions').hidden = !connected;
    endVoice.hidden = !connected && !connecting;
  } else if (active) {
    feelingCard.update(snapshot.distress);
    element('case-heading').textContent = ended ? 'Call ended'
      : snapshot.voiceEndedAt != null ? 'Call disconnected'
      : snapshot.incidentClosed ? 'Incident closed' : 'Active incident';
    const caseNumber = element('case-number');
    caseNumber.textContent = 'Incident ' + snapshot.id.slice(0, 6).toUpperCase();
    if (diagnostics) caseNumber.dataset.atlasIncidentId = snapshot.id;
    freshIncident.hidden = !canStartIncident();
    freshIncident.disabled = starting || sessionUnavailable;
    incidentHistoryControl.hidden = savedIncidents.length < 2;
    incidentHistory.disabled = starting || connected || connecting || releasing;
    element('case-actions').hidden = freshIncident.hidden && incidentHistoryControl.hidden;
  }
  updateTimer();
}

function callerUrl() {
  const url = new URL('/caller', location.origin);
  url.hash = snapshot.id + '.' + snapshot.callerToken;
  return url;
}

function canStartIncident() {
  return snapshot && !snapshot.incidentClosed && !snapshot.voiceLeaseOpen && releaseStatus === 'settled'
    && !['connecting', 'listening', 'speaking'].includes(voiceStatus);
}

function setCallerAccess(credentials) {
  callerAccess = credentials;
  voice.restoreHangup(credentials);
}

function clearSession() {
  access = undefined;
  callerAccess = undefined;
  callerViewOpen = sharedCallerPage;
  snapshot = undefined;
  hangup = undefined;
  sessionUnavailable = false;
  focusReview = false;
  releaseStatus = 'settled';
  shownMessages.clear();
  shownFacts.clear();
  displayTrace.length = 0;
  messages.replaceChildren();
  messages.hidden = true;
  element('empty').hidden = false;
  element('case-heading').textContent = 'Active incident';
  element('case-number').textContent = '';
  delete element('case-number').dataset.atlasIncidentId;
  updatePriorityAlert();
  updateFacts();
  selectTab(tabs[0]);
  const people = element('person-picker').querySelectorAll('button');
  selectPerson(people, people[0]);
  const dialog = element('link-dialog');
  if (dialog.open) dialog.close();
  element('caller-link').value = '';
  copy.textContent = 'Copy caller link';
  statusBox.textContent = '';
  mute.setAttribute('aria-pressed', 'false');
  showError(voiceError);
  voice.reset();
}

async function refresh() {
  if (!access || refreshBusy) return;
  const reading = access;
  const observedRelay = playback?.relayId;
  const settledHangup = releaseStatus === 'settled' ? hangup : undefined;
  refreshBusy = true;
  try {
    const next = await request('/api/sessions/' + reading.id, { credentials: reading });
    if (access !== reading) return;
    if (next.role !== expectedRole) throw Object.assign(new Error('This link has the wrong role.'), { status: 403 });
    if (next.voiceEpoch < (snapshot?.voiceEpoch ?? 0)) return;
    callClock.observe(next.serverTime);
    snapshot = next;
    if (hangup && (next.voiceHungUp || next.voiceEpoch > hangup.epoch ||
      (hangup.relayId && next.voiceRelayId && next.voiceRelayId !== hangup.relayId) ||
      settledHangup === hangup)) {
      hangup = undefined;
    }
    sessionUnavailable = false;
    showError(errorBox);
    voice.syncLease(next.voiceEpoch, observedRelay, next.voiceRelayId);
    if (!sharedCallerPage && callerAccess?.token !== next.callerToken) {
      setCallerAccess({ id: next.id, token: next.callerToken });
    }
    if (!callerViewOpen) {
      updateMessages();
      updateFacts();
    }
    updateOperatorAudio();
    if (releaseStatus === 'failed') void voice.retryRelease();
  } catch (failure) {
    if (access !== reading) return;
    if ([401, 403, 404].includes(failure.status)) {
      clearSession();
      if (!sharedCallerPage) {
        savedIncidents = savedIncidents.filter(({ id }) => id !== reading.id);
        rememberIncidents();
        const [previous] = savedIncidents;
        if (previous) openIncident(previous);
      }
      showError(errorBox, failure.message);
    } else {
      sessionUnavailable = true;
      showError(errorBox, 'Connection interrupted. Reconnecting to this session…');
    }
  } finally {
    refreshBusy = false;
    render();
    if (focusReview && snapshot?.role === 'operator') {
      focusReview = false;
      element('case-heading').focus();
    }
  }
}

function openIncident(credentials, created) {
  clearSession();
  access = credentials;
  if (created) {
    snapshot = { ...created, role: 'operator', voiceEpoch: 0, messages: [] };
    setCallerAccess({ id: created.id, token: created.callerToken });
    updateFacts();
  }
  if (!savedIncidents.some(({ id }) => id === credentials.id)) savedIncidents.unshift(credentials);
  rememberIncidents(credentials);
  updateHistory();
  render();
  void refresh();
}

async function createIncident(path, options) {
  if (starting || sharedCallerPage) return;
  starting = true;
  start.disabled = true;
  render();
  try {
    const next = await request(path, { ...options, method: 'POST' });
    openIncident({ id: next.id, token: next.operatorToken }, next);
    showError(errorBox);
    statusBox.textContent = 'Incident started. The caller link is ready.';
    element('case-heading').focus();
  } catch (failure) {
    showError(errorBox, failure.status ? failure.message : 'The incident could not be created. Try again.');
  } finally {
    starting = false;
    start.disabled = false;
    render();
  }
}

element('operator-setup').addEventListener('submit', (event) => {
  event.preventDefault();
  if (access || sharedCallerPage || starting) return;
  const code = operatorCode.value.trim();
  operatorCode.value = '';
  void createIncident('/api/sessions', {
    credentials: null,
    headers: { 'X-Operator-Access-Code': code },
  });
});
freshIncident.addEventListener('click', () => {
  if (!canStartIncident() || sessionUnavailable || !access) return;
  void createIncident('/api/sessions/' + access.id + '/fresh');
});
incidentHistory.addEventListener('change', () => {
  if (incidentHistory.disabled) return;
  const credentials = savedIncidents.find(({ id }) => id === incidentHistory.value);
  if (!credentials || credentials.id === access?.id) return;
  openIncident(credentials);
  focusReview = true;
  statusBox.textContent = 'Opening incident…';
});
function switchView(showCaller) {
  if (sharedCallerPage || !snapshot || !callerAccess) return;
  callerViewOpen = showCaller;
  render();
  if (!showCaller) {
    updateMessages();
    updateFacts();
  }
  element(showCaller ? 'call-title' : 'case-heading').focus();
}
callerView.addEventListener('click', () => switchView(true));
operatorView.addEventListener('click', () => switchView(false));
copy.addEventListener('click', async () => {
  if (!snapshot?.callerToken) return;
  const copying = access;
  const url = callerUrl();
  try {
    await navigator.clipboard.writeText(url.href);
    if (access !== copying) return;
    copy.textContent = 'Link copied';
    statusBox.textContent = 'Caller link copied.';
    setTimeout(() => {
      if (access === copying) copy.textContent = 'Copy caller link';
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

const tabs = [...element('report-tabs').querySelectorAll('button')];
function selectTab(active) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    element(tab.getAttribute('aria-controls')).inert = !selected;
  }
  if (snapshot && !sharedCallerPage) updateFacts();
}
for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const active = { Home: tabs[0], End: tabs[1], ArrowLeft: tabs.find((item) => item !== tab), ArrowRight: tabs.find((item) => item !== tab) }[event.key];
    if (!active) return;
    event.preventDefault();
    selectTab(active);
    active.focus();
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
  if (event.target instanceof HTMLButtonElement) selectPerson(event.currentTarget.querySelectorAll('button'), event.target);
});

startVoice.addEventListener('click', () => {
  if (callerViewOpen && !startVoice.hidden && !startVoice.disabled && callerAccess) {
    void voice.start(callerAccess, snapshot.voiceEpoch);
  }
});
mute.addEventListener('click', () => {
  const muted = mute.getAttribute('aria-pressed') !== 'true';
  if (voice.setMuted(muted)) mute.setAttribute('aria-pressed', String(muted));
});
endVoice.addEventListener('click', () => {
  voice.stop(voiceStatus === 'connecting' ? 'idle' : 'ended');
});
window.addEventListener('pagehide', () => voice.stop('idle', '', true));
if (sharedCallerPage) {
  window.addEventListener('hashchange', () => {
    voice.stop('idle', '', true);
    location.reload();
  });
}
access = initialAccess();
if (sharedCallerPage && access) setCallerAccess(access);
if (!sharedCallerPage) updateHistory();
render();
if (sharedCallerPage && !access) showError(errorBox, 'Open the full caller link shared by the operator.');
void refresh();
setInterval(refresh, 700);
setInterval(updateTimer, 250);
