import { createCallClock } from './call-clock.js';
import { createCallerSpeech } from './caller-speech.js';
import { createDispatchPanel } from './dispatch.js';
import { createDistressCard } from './distress.js';
import { createIncidentReportCard } from './incident.js';
import { createIncidentMap } from './incident-map.js';
import { createPersonDescriptionCard } from './person-description.js';
import { createCallerCueCard, createScenarioLauncher, createSetupScenarioCards } from './scenarios.js';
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

const callClock = createCallClock();
const incidentMap = sharedCallerPage
  ? null
  : createIncidentMap({
      lookup: (credentials) =>
        request('/api/sessions/' + credentials.id + '/map', {
          method: 'POST',
          body: {},
          credentials,
          timeout: 6_000,
        }),
    });
const shownMessages = new Map();
const incidentCard = sharedCallerPage
  ? null
  : createIncidentReportCard({
      focusSourceTurn,
      hasTurn: (turnId) => shownMessages.has(turnId),
    });
const personCard = sharedCallerPage
  ? null
  : createPersonDescriptionCard({
      focusSourceTurn,
      hasTurn: (turnId) => shownMessages.has(turnId),
    });
const feelingCard = sharedCallerPage ? null : createDistressCard(focusSourceTurn);
const dispatchPanel = createDispatchPanel({
  map: incidentMap,
  read: () => ({
    snapshot,
    available: Boolean(access && !sessionUnavailable && !sharedCallerPage),
  }),
  approveDispatch: (attempt) =>
    request('/api/sessions/' + access.id + '/dispatch', {
      method: 'POST',
      credentials: access,
      body: {
        id: attempt.id,
        stationId: attempt.stationId,
        mode: attempt.mode,
        evidenceKey: attempt.evidenceKey,
        locationRevision: attempt.locationRevision,
      },
      timeout: 8_000,
    }),
  approveGuidance: (attempt) =>
    request('/api/sessions/' + access.id + '/guidance', {
      method: 'POST',
      credentials: access,
      body: {
        id: attempt.id,
        guidanceType: attempt.guidanceType,
        evidenceKey: attempt.evidenceKey,
      },
      timeout: 8_000,
    }),
  refresh: async (nextSnapshot) => {
    if (nextSnapshot && nextSnapshot.role === expectedRole) {
      applySnapshot(nextSnapshot);
      return;
    }
    if (!access) return;
    const latest = await request('/api/sessions/' + access.id, { credentials: access });
    applySnapshot(latest);
  },
});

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
let activeCallerSpeechAbort = null;

const callerSpeech = createCallerSpeech();

function cancelCallerSpeech() {
  if (activeCallerSpeechAbort) {
    activeCallerSpeechAbort.abort();
    activeCallerSpeechAbort = null;
  }
  callerSpeech.cancel();
  voiceClient.setExternalSpeechMuted(false, { tailMs: 0 });
}

const scenarioLauncherHost = element('scenario-launcher');
const scenarioLauncher = sharedCallerPage
  ? null
  : createScenarioLauncher({
      container: scenarioLauncherHost,
      getActiveScenarioId: () => snapshot?.scenarioId ?? null,
      onSelectScenario: handleSelectScenario,
    });
const setupScenarioCards = sharedCallerPage
  ? null
  : createSetupScenarioCards({
      container: element('setup-scenario-grid'),
      onSelectScenario: handleSelectScenario,
    });
const callerCueCard = createCallerCueCard({
  container: element('caller-cue-card'),
  getScenarioId: () => snapshot?.scenarioId ?? null,
  callerAudioSupported: callerSpeech.isSupported(),
  onCallerAudioToggle(enabled) {
    if (!enabled && callerSpeech.isSpeaking()) {
      callerSpeech.cancel();
    }
  },
  canSendLine: () => {
    const creds = sharedCallerPage ? access : callerAccess;
    return Boolean(snapshot && !sessionUnavailable && !snapshot.incidentClosed && !snapshot.voiceHungUp && creds?.id && creds?.token);
  },
  onSendLine: sendCueLine,
});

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
  onVoiceCue(cue) {
    const creds = sharedCallerPage ? access : callerAccess;
    if (!creds?.id || !creds?.token || !cue) return;
    void request(`/api/sessions/${creds.id}/voice-cue`, {
      method: 'POST',
      credentials: creds,
      body: {
        voiceCue: cue.voiceCue,
        voiceLevelDropDb: cue.voiceLevelDropDb,
        messageId: cue.messageId ?? null,
      },
      timeout: 4_000,
    }).catch(() => {
      // Non-fatal acoustic cue telemetry failure; never interrupt voice call.
    });
  },
  onEnded() {
    cancelCallerSpeech();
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

function createRequestSignal(timeout, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeout);
  if (!externalSignal) {
    return { signal: timeoutSignal, cleanup() {} };
  }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([timeoutSignal, externalSignal]), cleanup() {} };
  }
  const controller = new AbortController();
  const abortFrom = (source) => {
    if (!controller.signal.aborted) {
      controller.abort(source?.reason);
    }
  };
  if (externalSignal.aborted) {
    abortFrom(externalSignal);
    return { signal: controller.signal, cleanup() {} };
  }
  if (timeoutSignal.aborted) {
    abortFrom(timeoutSignal);
    return { signal: controller.signal, cleanup() {} };
  }
  const onExternalAbort = () => abortFrom(externalSignal);
  const onTimeoutAbort = () => abortFrom(timeoutSignal);
  externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup() {
      externalSignal.removeEventListener('abort', onExternalAbort);
      timeoutSignal.removeEventListener('abort', onTimeoutAbort);
    },
  };
}

async function request(path, { method = 'GET', body, credentials = access, timeout = 8_000, headers = {}, signal = null } = {}) {
  const nextHeaders = { ...headers };
  if (credentials?.token) nextHeaders.Authorization = 'Bearer ' + credentials.token;
  if (body !== undefined) nextHeaders['Content-Type'] = 'application/json';
  const { signal: fetchSignal, cleanup } = createRequestSignal(timeout, signal);
  try {
    const response = await fetch(path, {
      method,
      headers: nextHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      signal: fetchSignal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(data.error || 'The session request failed.'), {
        status: response.status,
      });
    }
    return data;
  } finally {
    cleanup();
  }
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

function updateFacts() {
  incidentCard?.update(snapshot?.incident ?? null);
  personCard?.update(snapshot?.incident?.descriptions ?? null);
}

function updateFeelingCard() {
  feelingCard?.update(snapshot?.distress ?? null);
}

function updatePriorityAlert() {
  const current = snapshot?.priorityAlert ?? null;
  const alert = element('case-alert');
  const source = current?.source;
  alert.hidden = !current;
  alert.dataset.severity = current?.severity ?? '';
  alert.dataset.code = current?.code ?? '';
  alert.dataset.sourceTurn = source?.messageId ?? '';

  const title = element('alert-title');
  const detail = element('alert-detail');
  const announcement = element('priority-announcement');
  const sourceButton = element('alert-source');

  const linkLabel = source?.messageId
    ? 'Show in transcript'
    : source?.stationId
      ? 'Open incident map'
      : source?.actionId
        ? 'View dispatch details'
        : source?.editId
          ? 'View incident report'
          : '';

  title.textContent = current?.title ?? '';
  detail.textContent = current?.detail ?? '';
  detail.hidden = !current?.detail;
  sourceButton.textContent = linkLabel;
  sourceButton.hidden = !linkLabel;
  if (linkLabel && current?.title) {
    sourceButton.setAttribute('aria-label', `${current.title}: ${linkLabel}`);
  }
  const announcementText = !current || callerViewOpen ? '' : `${current.title}. ${current.detail}`;
  if (announcement.textContent !== announcementText) announcement.textContent = announcementText;
}

function updateDispatchPanel() {
  dispatchPanel.update();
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
  if (scenarioLauncherHost) {
    scenarioLauncherHost.hidden = sharedCallerPage;
  }
  scenarioLauncher?.setBusy(starting);
  scenarioLauncher?.update();
  setupScenarioCards?.setBusy(starting);
  callerCueCard.update({
    scenarioId: snapshot?.scenarioId ?? null,
    sessionKey: snapshot?.id ?? null,
    isCallActive: connected,
    isCallEnded: Boolean(snapshot?.incidentClosed || ended),
  });
  element('setup').hidden = callerViewOpen || Boolean(access);
  element('operator').hidden = callerViewOpen || !active;
  element('caller').hidden = !callerViewOpen;

  incidentMap?.update(callerViewOpen ? null : snapshot, access);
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
  cancelCallerSpeech();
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
  incidentCard?.reset();
  personCard?.reset();
  feelingCard?.reset();
  incidentMap?.update(null, null);
  callerCueCard.setScenario(null, { resetProgress: true });
  scenarioLauncher?.update();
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
    cancelCallerSpeech();
    voiceClient.disconnect();
  } else if (next.voiceHungUp || next.incidentClosed) {
    cancelCallerSpeech();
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
  cancelCallerSpeech();
  starting = true;
  startButton.disabled = true;
  render();
  try {
    const { scenario = null, body = {}, ...requestOptions } = options;
    const next = await request(path, { ...requestOptions, method: 'POST', body });
    openIncident({ id: next.id, token: next.operatorToken }, next);
    showError(errorBox);
    statusBox.textContent = scenario
      ? `Scenario ${scenario.number} started: ${scenario.shortTitle}. Open Caller view or share the caller link for Presenter Cue Cards.`
      : 'Incident started. The caller link is ready.';
    element('case-heading').focus();
  } catch (failure) {
    showError(errorBox, failure.status ? failure.message : 'The incident could not be created. Try again.');
    throw failure;
  } finally {
    starting = false;
    startButton.disabled = false;
    render();
  }
}

async function handleSelectScenario(scenario) {
  if (sharedCallerPage || starting) return;
  cancelCallerSpeech();
  if (!scenario) {
    if (!access || !snapshot || snapshot.incidentClosed) return;
    const updated = await request('/api/sessions/' + access.id + '/incident', {
      method: 'PATCH',
      credentials: access,
      body: { scenarioId: null },
    });
    if (updated?.snapshot) {
      applySnapshot(updated.snapshot);
    }
    statusBox.textContent = 'Scenario cue card cleared.';
    return;
  }

  const body = { scenarioId: scenario.id };
  if (access && !sessionUnavailable) {
    await createIncident('/api/sessions/' + access.id + '/fresh', { body, scenario });
  } else {
    await createIncident('/api/sessions', { credentials: null, body, scenario });
  }
}

async function sendCueLine(text, { scenarioId = null, speakAloud = false, setPhase = null } = {}) {
  const creds = sharedCallerPage ? access : callerAccess;
  if (!creds?.id || !creds?.token) {
    throw new Error('Caller credentials are missing for this session.');
  }
  if (snapshot?.incidentClosed || snapshot?.voiceHungUp) {
    throw new Error('This call has already ended.');
  }
  showError(voiceError);

  const shouldSpeak = Boolean(speakAloud && callerSpeech.isSupported());

  if (activeCallerSpeechAbort) {
    activeCallerSpeechAbort.abort();
    activeCallerSpeechAbort = null;
  }
  const speechAbort = new AbortController();
  activeCallerSpeechAbort = speechAbort;

  const isActiveSession = () => (sharedCallerPage ? access?.id : callerAccess?.id) === creds.id;
  const isCancelled = () =>
    speechAbort.signal.aborted ||
    !isActiveSession() ||
    Boolean(snapshot?.incidentClosed || snapshot?.voiceHungUp);

  let externalMutePendingRelease = false;
  let releaseTailMs = 0;

  try {
    if (voiceStatus === 'idle') {
      localVoiceStartedAt = callClock.now() ?? Date.now();
      muteButton.setAttribute('aria-pressed', 'false');
      if (shouldSpeak) {
        setPhase?.('connecting');
      }
      void voiceClient.start({ sessionId: creds.id, callerToken: creds.token });
      if (shouldSpeak) {
        voiceClient.setExternalSpeechMuted(true);
        externalMutePendingRelease = true;
        await voiceClient.waitUntilReady(2500, { signal: speechAbort.signal });
      }
    } else if (shouldSpeak && voiceStatus === 'connecting') {
      setPhase?.('connecting');
      voiceClient.setExternalSpeechMuted(true);
      externalMutePendingRelease = true;
      await voiceClient.waitUntilReady(2500, { signal: speechAbort.signal });
    }

    if (isCancelled()) {
      return { cancelled: true };
    }

    if (shouldSpeak) {
      voiceClient.flushPlayback({ notifyServer: true });
      voiceClient.setExternalSpeechMuted(true);
      externalMutePendingRelease = true;
      setPhase?.('speaking');

      await callerSpeech.speak(text, {
        scenarioId: scenarioId ?? snapshot?.scenarioId ?? null,
        signal: speechAbort.signal,
      });

      if (isCancelled()) {
        return { cancelled: true };
      }

      // Immediately resume incoming Gemini audio while keeping outgoing mic suppressed for a 300ms echo tail.
      voiceClient.setExternalSpeechMuted(false, { tailMs: 300 });
      externalMutePendingRelease = false;
      releaseTailMs = 300;
    }

    if (isCancelled()) {
      return { cancelled: true };
    }

    setPhase?.('sending');

    let result;
    try {
      result = await request(`/api/sessions/${creds.id}/voice-text`, {
        method: 'POST',
        credentials: creds,
        body: { text, channel: 'voice' },
        timeout: 10_000,
        signal: speechAbort.signal,
      });
    } catch (error) {
      if (isCancelled()) {
        return { cancelled: true };
      }
      throw error;
    }

    if (isCancelled()) {
      return { cancelled: true };
    }

    if (result?.snapshot && result.snapshot.role === expectedRole && result.snapshot.id === creds.id) {
      applySnapshot(result.snapshot);
    }
    return result;
  } finally {
    if (activeCallerSpeechAbort === speechAbort) {
      activeCallerSpeechAbort = null;
    }
    if (externalMutePendingRelease) {
      voiceClient.setExternalSpeechMuted(false, { tailMs: releaseTailMs });
    }
  }
}

element('operator-setup').addEventListener('submit', (event) => {
  event.preventDefault();
  if (access || sharedCallerPage || starting) return;
  void createIncident('/api/sessions', { credentials: null }).catch(() => {});
});

freshIncident.addEventListener('click', () => {
  if (sessionUnavailable || !access || starting) return;
  void createIncident('/api/sessions/' + access.id + '/fresh').catch(() => {});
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
  cancelCallerSpeech();
  voiceClient.end();
  muteButton.setAttribute('aria-pressed', 'false');
  render();
  (startVoice.hidden ? element('call-title') : startVoice).focus();
});

window.addEventListener('beforeunload', cancelCallerSpeech);

window.addEventListener('pagehide', () => {
  cancelCallerSpeech();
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
