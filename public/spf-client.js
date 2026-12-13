import { handoffContext, renderHandoffContext } from './spf-handoff-context.js';
import { createCallClock } from './call-clock.js';
import { createSpfCallerVoice } from './spf-voice.js';
import { installSpfHandoffView } from './spf-handoff-view.js';
import { createSpfScenarioCaller, createSpfScenarioHandoff } from './spf-scenario-handoff.js';
import { createSpfScenarios, renderScenarioStatus } from './spf-scenarios.js';
import { createSpfScenarioRunner } from './spf-scenario-runner.js';
import { mrtScenario } from './spf-scenario-mrt.js';
import { scenarioScripts } from './spf-scenario-scripts.js';
import { createSpfMap } from './spf-map.js';
import { createSpfTranscript } from './spf-transcript.js';
import { createSpfReplayPlayer } from './spf-replay-player.js';

const scriptsById = { ...scenarioScripts, 'mrt-lost-item': mrtScenario };
const element = (id) => document.getElementById(id);
const sharedCaller = /^\/spf\/caller\/?$/.test(location.pathname);
const sessionKey = 'atlas-spf-session';
const clock = createCallClock();
const handoffSignalEvent = 'spf-handoff-signal';
// Scripted calls use dedicated peers even when the handoff view only displays status.
const listeners = new Map([[handoffSignalEvent, new Set()]]);
const credentialPattern = /^([a-f0-9]{24})\.([a-f0-9]{64})$/;
let credentials;
let currentView = sharedCaller ? 'caller' : 'operator';
let eventStream;
let eventStreamRole;
let localCallerStream;
let scenarioRunner;
let scenarioHandoff;
const handoffSignals = new Map();
let scenarioStatus;
let snapshot;
let roleRevision = 0;
let retainedDashboard;
let retainedCaller;
let localStatus = '';
let sessionChanging = false;
let operatorAnswering = false;
let renderedDetails;
let renderedContext;
const transcript = sharedCaller ? null : createSpfTranscript({
  container: element('messages'), empty: element('empty'), player: element('replay-player'),
  seek: time => replay?.seek(time), inspect: () => replay?.inspectEvidence(),
});
const replay = sharedCaller ? null : createSpfReplayPlayer({
  element, transcript,
  async load(signal) {
    const response = await fetch(sessionUrl('replay'), {
      headers: { Authorization: 'Bearer ' + credentials.operatorToken },
      cache: 'no-store', signal,
    });
    if (!response.ok) throw new Error('Call recording unavailable.');
    return response.blob();
  },
});
const map = sharedCaller ? null : createSpfMap(() => json(sessionUrl('basemap'), {
  headers: { Authorization: 'Bearer ' + credentials.operatorToken },
}), highlightFragments);
const scenarios = sharedCaller ? null : createSpfScenarios({
  launch: launchScenario,
  available: id => Object.hasOwn(scriptsById, id),
  onError: (error) => errorText(error.message),
});

export function getRole() {
  return currentView;
}

async function json(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error ?? 'Atlas could not complete this request.'), { status: response.status });
  return body;
}

function sessionUrl(route, session = credentials) {
  return '/api/spf/sessions/' + session.id + (route ? '/' + route : '');
}

export function request(route, body = {}, options) {
  return requestAs(currentView, route, body, options);
}

function requestAs(role, route, body, { keepalive = false, signal } = {}, session = credentials) {
  if (!session) return Promise.reject(new Error('The demo session has expired.'));
  const secret = role === 'operator' ? session.operatorToken : session.callerToken;
  return json(sessionUrl(route, session), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive,
    signal,
  });
}

export function subscribe(eventName, callback) {
  if (!listeners.has(eventName)) {
    listeners.set(eventName, new Set());
    if (eventStream) attachListener(eventStream, eventStreamRole, eventName);
  }
  listeners.get(eventName).add(callback);
  return () => listeners.get(eventName)?.delete(callback);
}

function attachListener(source, role, eventName) {
  source.addEventListener(eventName, ({ data }) => {
    if (source !== eventStream) return;
    const payload = JSON.parse(data);
    if (eventName === handoffSignalEvent) handoffSignals.get(role)?.(payload);
    if (role === 'operator') scenarioRunner?.observeEvent(eventName, payload);
    if (role === currentView) {
      for (const callback of listeners.get(eventName) ?? []) callback(payload);
    }
  });
}

function errorText(text) {
  element('error').textContent = text;
  element('error').hidden = !text;
}

export const callerVoice = createSpfCallerVoice({
  requestForCall() {
    const session = credentials;
    return (route, body, options) => requestAs('caller', route, body, options, session);
  },
  replayTransport() {
    const id = credentials.id;
    const authorization = 'Bearer ' + credentials.callerToken;
    const url = '/api/spf/sessions/' + id + '/';
    return {
      async speech(speechId, attempt, signal) {
        const response = await fetch(url + 'speech-audio', {
          method: 'POST', signal, cache: 'no-store',
          headers: { Authorization: authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: speechId, attempt }),
        });
        if (!response.ok) throw new Error('Recordable speech unavailable.');
        return response.arrayBuffer();
      },
      async upload(body, attempt, signal) {
        const response = await fetch(url + 'replay', {
          method: 'POST', signal, cache: 'no-store',
          headers: { Authorization: authorization, 'X-SPF-Attempt': attempt },
          body,
        });
        if (!response.ok) throw new Error('Call recording unavailable.');
      },
    };
  },
  remoteAudio: element('voice-audio'),
  disclosureAudio: element('disclosure-audio'),
  onScenarioOutput(item) {
    scenarioRunner?.observeOutput(item);
  },
  onStatus(value = '') {
    localStatus = value;
    renderStatus();
  },
  onError(value) {
    element('voice-error').textContent = value;
    element('voice-error').hidden = !value;
  },
});

function label(value, fallback = 'Awaiting caller evidence') {
  if (!value) return fallback;
  if (typeof value === 'string') return value;
  return value.label ?? value.title ?? value.value ?? fallback;
}

function stateLabel(state, reason) {
  if (state === 'review') {
    if (reason === 'no_response') return 'No response · unresolved';
    if (reason === 'provider_failed') return 'GPT-Live connection failed';
    if (reason === 'startup_timeout') return 'Call connection timed out';
    if (['sideband_lost', 'provider_closed', 'track_ended', 'media_stall', 'audio_unavailable', 'page_closed'].includes(reason)) return 'Call disconnected';
    return 'Call ended';
  }
  return { ready: 'Ready to call', joining: 'Connecting…', active: 'Connected', reset: 'Session reset' }[state] ?? 'Waiting for session…';
}

const conversationLabels = {
  'media-interrupted': 'Caller audio interrupted',
  muted: 'Caller microphone muted',
  'caller-speaking': 'Caller speaking',
  'awaiting-captions': 'Caller spoke · awaiting captions',
  'speech-without-captions': 'Caller spoke · captions unavailable',
  'captions-unavailable': 'Caller captions unavailable',
  'asking-repeat': 'Unclear speech · asking for a repeat',
  'awaiting-repeat': 'Repeat request played · awaiting caller',
  'repeat-unavailable': 'Repeat request did not finish',
  'checking-presence': 'Checking whether the caller is there',
  'presence-check-played': 'Presence check played · awaiting caller',
  'presence-check-unavailable': 'Presence check did not finish',
  'awaiting-caller': 'Opening played · awaiting caller',
};

const recoveryWaiting = new Set(['caller-speaking', 'awaiting-caller']);

function renderStatus() {
  const active = callerVoice.active() || snapshot?.state === 'joining' || snapshot?.state === 'active';
  const scripted = scenarioStatus ?? snapshot?.scenario;
  element('start-voice').hidden = Boolean(scripted) || snapshot?.state !== 'ready' || active;
  element('end-voice').hidden = Boolean(scripted) || !active || !callerVoice.active();
  element('phone-actions').hidden = Boolean(scripted) || snapshot?.state !== 'active' || !callerVoice.active();
  element('mute').setAttribute('aria-pressed', String(Boolean(snapshot?.muted)));
  const handoffStatus = snapshot?.handoff?.status;
  const status = localStatus || (handoffStatus === 'completed' ? 'Call ended after handoff'
    : handoffStatus || stateLabel(snapshot?.state, snapshot?.reason));
  element('call-status').textContent = status;
  const disclosure = element('caller-disclosure');
  disclosure.hidden = active;
  element('status').textContent = currentView === 'caller' ? status : stateLabel(snapshot?.state, snapshot?.reason);
}

function formatTime(offset) {
  const seconds = Math.max(0, Math.floor(offset / 1000));
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

function renderTimer() {
  const offset = snapshot?.startedAt === null || !snapshot?.startedAt
    ? 0
    : Math.max(0, (snapshot.endedAt ?? clock.now() ?? snapshot.startedAt) - snapshot.startedAt);
  const display = formatTime(offset);
  for (const id of ['header-timer', 'caller-timer']) {
    const timer = element(id);
    timer.textContent = display;
    timer.dateTime = `PT${Math.floor(offset / 1000)}S`;
  }
}

function textNode(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderOverview(data) {
  const requested = Boolean(data.handoff?.transferId);
  const urgency = label(data.urgency, 'Assessing');
  const urgencyTone = { urgent: 'red', routine: 'blue', uncertain: 'amber' }[urgency.toLowerCase()];
  const active = ['joining', 'active'].includes(data.state);
  const handoffFailed = ['missed', 'failed', 'disconnected'].includes(data.handoff?.status);
  const connectionProblem = data.state === 'review' && ['provider_failed', 'startup_timeout', 'sideband_lost', 'provider_closed', 'track_ended',
      'media_stall', 'audio_unavailable', 'page_closed', 'no_response'].includes(data.reason);
  const unclearAssistance = data.handoff?.priority === 'ordinary' && data.conversationStatus === 'unclear-after-repeat';
  const conversationLabel = data.state === 'active' && (unclearAssistance && data.handoff.status === 'waiting'
    ? 'Unclear speech · ordinary assistance requested' : !requested && conversationLabels[data.conversationStatus]);
  const callLabel = handoffFailed ? ({
    missed: data.handoff.priority === 'urgent' ? 'Urgent operator did not answer' : 'Ordinary operator did not answer',
    failed: 'Operator connection failed',
    disconnected: 'Handoff disconnected',
  })[data.handoff.status] : conversationLabel || stateLabel(data.state, data.reason);
  const uncertain = conversationLabel && !recoveryWaiting.has(data.conversationStatus);
  const fields = [
    ['Human handoff', !requested ? 'No handoff requested' : ({
      connecting: 'Connecting operator',
      connected: 'Operator connected',
      completed: 'Handoff completed',
      missed: 'No answer',
      failed: 'Connection failed',
      disconnected: 'Disconnected',
    })[data.handoff.status] ?? 'Operator requested',
      requested && (data.handoff.priority === 'urgent' ? 'red' : 'blue')],
    ['Urgency', urgency === 'uncertain' ? 'Uncertain' : urgency, urgencyTone || (active && 'amber')],
    ['Intent', label(data.intent, active ? 'Triaging…' : '—'), data.intent ? 'blue' : active && 'amber'],
    ['Call status', callLabel, handoffFailed || connectionProblem || uncertain ? 'amber' : active && 'blue'],
  ];
  element('overview').replaceChildren(...fields.map(([name, value, tone]) => {
    const card = document.createElement('div');
    card.dataset.tone = tone || 'neutral';
    card.append(textNode('dt', name), textNode('dd', value));
    return card;
  }));
}

function evidenceValue(text, anchors, { prior, corrected, location, source } = {}) {
  const navigable = Boolean(anchors?.length || location);
  const value = textNode(navigable ? 'button' : source ? 'a' : 'span', text, 'spf-detail-value');
  if (corrected) value.classList.add('spf-detail-corrected');
  if (prior) value.classList.add('spf-detail-prior');
  if (navigable) {
    value.type = 'button';
    value.dataset.dashboardFocus = JSON.stringify([Boolean(prior), location?.id,
      anchors?.map(anchor => typeof anchor === 'string' ? anchor : [anchor.eventId, anchor.start, anchor.end])]);
    if (prior) value.setAttribute('aria-label', `Previous value: ${text}`);
    value.addEventListener('click', () => {
      if (anchors?.length) highlightFragments(anchors);
      if (location) map?.focusLocation(location.id);
    });
  } else if (source) {
    value.href = source;
    value.dataset.dashboardFocus = 'instruction:' + value.href;
    value.target = '_blank';
    value.rel = 'noopener noreferrer';
  }
  return value;
}

function transcriptAnchors(record, transcriptIds) {
  return [...(record.evidence ?? []), ...(record.anchors ?? [])]
    .filter(anchor => transcriptIds.has(typeof anchor === 'string' ? anchor : anchor?.eventId));
}

function detailContent(record, transcriptIds) {
  const content = document.createElement('div');
  const values = document.createElement('div');
  values.className = 'spf-values';
  const text = record.displayValue ?? record.value ?? record.text;
  const anchors = transcriptAnchors(record, transcriptIds);
  if (text) values.append(evidenceValue(text, anchors, {
    corrected: record.superseded?.length > 0, location: record.location,
  }));
  for (const prior of record.superseded ?? []) {
    values.append(evidenceValue(prior.value, transcriptAnchors(prior, transcriptIds), { prior: true }));
  }
  content.append(values);
  for (const row of record.rows ?? []) {
    const subrow = document.createElement('div');
    subrow.className = 'spf-detail-subrow';
    subrow.append(textNode('span', row.displayLabel ?? row.label, 'spf-row-label'), detailContent(row, transcriptIds));
    content.append(subrow);
  }
  const gaps = [...(record.gaps ?? [])];
  if (record.uncertain && !gaps.includes('Uncertain')) gaps.unshift('Uncertain');
  if (record.location?.precision === 'area') gaps.push('Approximate area');
  if (gaps.length) {
    const chips = document.createElement('div');
    chips.className = 'spf-chips';
    chips.append(...gaps.map(gap => textNode('span', gap, 'spf-chip')));
    content.append(chips);
  }
  return content;
}

const playbackLabels = {
  pending: 'Guidance pending', playing: 'Guidance playing', played: 'Guidance played', unavailable: 'Guidance unavailable',
};

function showReferenceTooltip(link, name) {
  const tooltip = element('reference-tooltip');
  tooltip.textContent = name;
  tooltip.hidden = false;
  const anchor = link.getBoundingClientRect();
  const { width, height } = tooltip.getBoundingClientRect();
  const left = anchor.left + (anchor.width - width) / 2;
  const above = anchor.top - height - 6;
  tooltip.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
  tooltip.style.top = `${above >= 8 ? above : anchor.bottom + 6}px`;
}

function hideReferenceTooltip() {
  element('reference-tooltip').hidden = true;
}

function stepContent(record, transcriptIds) {
  const content = document.createElement('div');
  const spokenId = record.speechId ?? record.transcriptFlag?.speechId;
  const spoken = transcriptAnchors({ evidence: record.spokenEvidence }, transcriptIds);
  const anchors = spoken.length ? spoken : transcriptIds.has(spokenId) ? [{ eventId: spokenId }] :
    transcriptAnchors(record, transcriptIds);
  const instruction = record.instruction ?? record.text;
  const references = document.createElement('span');
  references.className = 'spf-sources';
  const sources = [record.officialSource, ...(record.sources ?? [])];
  const seen = new Set();
  for (const source of sources) {
    let url;
    try { url = new URL(source?.url); } catch { continue; }
    if (url.protocol !== 'https:' || seen.has(url.href)) continue;
    seen.add(url.href);
    const name = source.label ?? source.title ?? 'Official source';
    const link = textNode('a', String(seen.size), 'spf-source');
    link.setAttribute('aria-label', `Reference ${seen.size}, ${name}`);
    link.href = url.href;
    link.dataset.dashboardFocus = 'reference:' + link.href;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    for (const event of ['pointerenter', 'focus']) link.addEventListener(event, () => showReferenceTooltip(link, name));
    for (const event of ['pointerleave', 'blur']) link.addEventListener(event, hideReferenceTooltip);
    references.append(link);
  }
  if (instruction) content.append(evidenceValue(instruction, anchors, { source: seen.values().next().value }));
  if (seen.size) content.append(references);
  if (record.playbackStatus && playbackLabels[record.playbackStatus]) {
    const chip = textNode('span', playbackLabels[record.playbackStatus], 'spf-chip spf-playback-chip');
    chip.dataset.tone = record.tone ?? (record.playbackStatus === 'unavailable' ? 'amber' : 'blue');
    content.append(chip);
  }
  return content;
}

// A translation can change any label or value while a keyboard user is
// inspecting evidence. Follow the evidence or source, even if rows move.
function replaceDashboardRows(list, rows) {
  const active = document.activeElement;
  const key = active?.dataset?.dashboardFocus;
  const controls = () => [...list.querySelectorAll('[data-dashboard-focus]')]
    .filter(node => node.dataset.dashboardFocus === key);
  const index = key ? controls().indexOf(active) : -1;
  list.replaceChildren(...rows);
  if (index >= 0) controls()[index]?.focus({ preventScroll: true });
}

function renderDetails(data) {
  const details = data.details ?? [];
  const context = handoffContext(data);
  const contextKey = JSON.stringify(context);
  if (contextKey !== renderedContext) {
    renderHandoffContext(context, evidenceValue);
    renderedContext = contextKey;
  }
  element('details-empty').hidden = details.length > 0 || context.length > 0;
  const steps = data.nextSteps ?? [];
  const transcriptIds = new Set(data.transcript?.map(fragment => fragment.eventId));
  const linkedDetails = record => [transcriptAnchors(record, transcriptIds),
    record.superseded?.map(prior => transcriptAnchors(prior, transcriptIds)), record.rows?.map(linkedDetails)];
  const renderKey = JSON.stringify([details, steps, details.map(linkedDetails), steps.map(step => [
    transcriptIds.has(step.speechId ?? step.transcriptFlag?.speechId),
    transcriptAnchors({ evidence: step.spokenEvidence }, transcriptIds), transcriptAnchors(step, transcriptIds),
  ])]);
  if (renderedDetails === renderKey) return;
  renderedDetails = renderKey;
  const renderRow = (label, content) => {
    const row = document.createElement('li');
    row.append(textNode('span', label, 'spf-row-label'), content);
    return row;
  };
  element('details').hidden = details.length === 0;
  replaceDashboardRows(element('details'), details.map(record => renderRow(
    record.displayLabel ?? record.label ?? record.title, detailContent(record, transcriptIds),
  )));
  element('next-steps-section').hidden = steps.length === 0;
  hideReferenceTooltip();
  replaceDashboardRows(element('next-steps'), steps.map(step => renderRow(
    step.title ?? step.label, stepContent(step, transcriptIds),
  )));
  function collectLocations(rows) {
    return rows.flatMap(row => [
      ...(row.location ? [{
        ...row.location, evidence: transcriptAnchors(row, transcriptIds),
        ...(row.label === 'Alighting station' && { label: `${row.location.label} · Alighting station` }),
      }] : []),
      ...collectLocations(row.rows ?? []),
    ]);
  }
  const pins = collectLocations(details);
  // Keep the caller's area as a fallback until the reported building resolves.
  const neighbour = data.scenario?.id === 'neighbour-turns-urgent';
  const exact = pins.some(pin => pin.id === 'incidentLocation' && pin.precision === 'point');
  const visiblePins = neighbour && exact
    ? pins.filter(pin => pin.id !== 'callerLocation' || pin.precision !== 'area') : pins;
  map?.setLocations(visiblePins, {
    initialFocus: neighbour ? visiblePins[0]?.id
      : data.scenario?.id === 'mrt-lost-item' ? 'mrtAlightingStation' : undefined,
  });
}

export function highlightFragments(anchors) {
  transcript?.highlight(anchors);
}

function handoffLocksView() {
  const call = scenarioRunner ? retainedDashboard : snapshot;
  return operatorAnswering || call?.state === 'active' && ['connecting', 'connected'].includes(call?.handoff?.status);
}

function render() {
  const operatorView = currentView === 'operator';
  const hasSession = Boolean(credentials);
  element('setup').hidden = !operatorView || hasSession;
  element('operator').hidden = !operatorView || !hasSession;
  element('caller').hidden = operatorView;
  element('views').hidden = sharedCaller || !hasSession;
  element('header-timer').hidden = !operatorView;
  element('copy').disabled = sessionChanging;
  element('operator-view').disabled = sessionChanging || !operatorView && handoffLocksView();
  element('caller-view').disabled = sessionChanging || operatorView && handoffLocksView();
  scenarios?.render({ disabled: sessionChanging, hasSession });
  renderScenarioStatus(scenarioStatus ?? snapshot?.scenario, {
    operatorView: operatorView && hasSession, disabled: sessionChanging,
  });
  element('copy').hidden = sharedCaller || !hasSession;
  element('operator-view').setAttribute('aria-pressed', String(operatorView));
  element('caller-view').setAttribute('aria-pressed', String(!operatorView));
  if (operatorView && hasSession) map?.show();
  renderStatus();
  renderTimer();
}

function renderSnapshot(data) {
  snapshot = data;
  clock.observe(data.serverTime);
  if (currentView === 'operator') {
    renderOverview(data);
    renderDetails(data);
    transcript.render(data);
    replay.render(data);
  } else if (data.state === 'review') {
    localStatus = '';
  }
  render();
  document.dispatchEvent(new CustomEvent('spf-snapshot', { detail: data }));
}

function receiveSnapshot(role, data) {
  scenarioHandoff?.update(role, data);
  if (role === 'operator') {
    retainedDashboard = data;
    scenarioRunner?.observeSnapshot(data);
  } else {
    retainedCaller = data;
    callerVoice.update(data);
  }
  if (role === currentView) renderSnapshot(data);
}

function clearSession() {
  hideReferenceTooltip();
  scenarioHandoff?.close();
  scenarioHandoff = undefined;
  operatorAnswering = false;
  scenarioRunner?.cancel();
  scenarioRunner = undefined;
  scenarioStatus = undefined;
  roleRevision += 1;
  eventStream?.close();
  eventStream = undefined;
  eventStreamRole = undefined;
  localCallerStream?.close();
  localCallerStream = undefined;
  snapshot = undefined;
  retainedDashboard = undefined;
  retainedCaller = undefined;
  replay?.reset();
  transcript?.reset();
  map?.reset();
  renderedDetails = undefined;
  renderedContext = undefined;
  renderHandoffContext([], evidenceValue);
  for (const id of ['overview', 'details', 'next-steps']) element(id).replaceChildren();
  element('caller-link').value = '';
  localStatus = '';
  credentials = undefined;
  callerVoice.finish();
  if (!sharedCaller) {
    try { sessionStorage.removeItem(sessionKey); } catch { /* Storage can be disabled. */ }
  }
  clock.reset();
  document.dispatchEvent(new Event('spf-reset'));
  render();
}

function receiveReset() {
  const inCaller = currentView === 'caller';
  clearSession();
  if (inCaller) errorText('The dashboard reset this demo session.');
}

async function openSession(initial = null) {
  const revision = ++roleRevision;
  eventStream?.close();
  eventStream = undefined;
  const role = currentView;
  const secret = role === 'operator' ? credentials.operatorToken : credentials.callerToken;
  const url = sessionUrl();
  const headers = { Authorization: 'Bearer ' + secret };
  const state = initial ?? await json(url, { headers });
  if (roleRevision !== revision) return;
  receiveSnapshot(role, state);
  const events = new EventSource(url + '/events?token=' + encodeURIComponent(secret));
  eventStream = events;
  eventStreamRole = role;
  for (const eventName of listeners.keys()) attachListener(events, role, eventName);
  events.addEventListener('snapshot', ({ data }) => {
    if (eventStream === events) receiveSnapshot(role, JSON.parse(data));
  });
  events.addEventListener('reset', () => {
    if (eventStream === events) receiveReset();
  });
  events.addEventListener('error', () => {
    if (eventStream !== events || events.readyState !== EventSource.CLOSED) return;
    clearSession();
    errorText('This demo session has expired.');
  });
}

function watchLocalCaller() {
  const events = new EventSource(sessionUrl('events') + '?token=' + encodeURIComponent(credentials.callerToken));
  localCallerStream = events;
  events.addEventListener(handoffSignalEvent, ({ data }) => {
    if (localCallerStream === events) handoffSignals.get('caller')?.(JSON.parse(data));
  });
  events.addEventListener('snapshot', ({ data }) => {
    if (localCallerStream !== events) return;
    receiveSnapshot('caller', JSON.parse(data));
    if (!scenarioRunner && !callerVoice.active()) {
      events.close();
      localCallerStream = undefined;
    }
  });
  events.addEventListener('reset', () => {
    if (localCallerStream === events) receiveReset();
  });
}

async function setView(view) {
  if (!credentials || currentView === view || handoffLocksView()) return;
  hideReferenceTooltip();
  const previous = currentView;
  currentView = view;
  if (view === 'caller') {
    replay?.reset();
    if (!scenarioRunner && retainedDashboard?.replay) {
      retainedDashboard = { ...retainedDashboard, replay: undefined };
    }
  }
  snapshot = undefined;
  localStatus = '';
  errorText('');
  document.dispatchEvent(new CustomEvent('spf-view', { detail: view }));
  if (scenarioRunner) {
    // Both role streams stay open so switching views cannot drop a handoff offer or answer.
    const retained = view === 'operator' ? retainedDashboard : retainedCaller;
    if (retained) renderSnapshot(retained);
    else render();
    return;
  }
  localCallerStream?.close();
  localCallerStream = undefined;
  if (view === 'operator' && callerVoice.active()) watchLocalCaller();
  try {
    await openSession(view === 'operator' ? retainedDashboard : null);
  } catch (error) {
    if (previous === 'caller') callerVoice.finish();
    clearSession();
    errorText(error.message);
  }
}

element('operator-view').addEventListener('click', () => void setView('operator'));
element('caller-view').addEventListener('click', () => void setView('caller'));
if (!sharedCaller) {
  document.addEventListener('scroll', hideReferenceTooltip, { capture: true, passive: true });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hideReferenceTooltip(); });
  addEventListener('resize', hideReferenceTooltip);
}
async function changeSession(action) {
  if (sessionChanging) return;
  sessionChanging = true;
  errorText('');
  render();
  try {
    await action();
  } finally {
    sessionChanging = false;
    render();
  }
}

async function startSession(scenarioId) {
  const created = await json('/api/spf/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenarioId }),
  });
  credentials = { id: created.id, callerToken: created.callerToken, operatorToken: created.operatorToken };
  try { sessionStorage.setItem(sessionKey, JSON.stringify(credentials)); } catch { /* Storage can be disabled. */ }
  await openSession(created.snapshot);
}

async function launchScenario(scenario) {
  if (sessionChanging) return;
  // The scenario click is the user activation for both voices, even when the
  // previous session first needs to be reset over the network.
  const audioContext = new AudioContext();
  try {
    const unlocked = Promise.race([
      audioContext.resume(),
      new Promise((_, reject) => {
        const signal = AbortSignal.timeout(8000);
        signal.addEventListener('abort', () => reject(new Error('The browser blocked the scenario audio.')), { once: true });
      }),
    ]);
    void unlocked.catch(() => {});
    await changeSession(async () => {
      if (credentials) await resetSession();
      currentView = 'operator';
      await startSession(scenario.id);
      const session = credentials;
      const handoffOptions = {
        callerVoice,
        onPlaybackReady: detail => scenarioRunner?.observeEvent('spf-scenario-handoff-ready', detail),
        request: (role, route, body, options) => requestAs(role, route, body, options, session),
        subscribeSignal: (role, callback) => {
          handoffSignals.set(role, callback);
          return () => handoffSignals.delete(role);
        },
      };
      const handoff = scenario.id === 'neighbour-turns-urgent' ? createSpfScenarioHandoff(handoffOptions)
        : scenario.id === 'unclear-call' ? createSpfScenarioCaller(handoffOptions) : undefined;
      scenarioHandoff = handoff;
      if (handoff) handoff.update('operator', retainedDashboard);
      const runner = createSpfScenarioRunner({
        script: scriptsById[scenario.id],
        voice: callerVoice,
        autoResume: true,
        answer: handoff?.answer && (async options => {
          operatorAnswering = true;
          render();
          try {
            await handoff.answer(options);
          } finally {
            if (scenarioHandoff === handoff) {
              operatorAnswering = false;
              render();
            }
          }
        }),
        speakAfterHandoff: handoff?.speak,
        request: (route, body, role = 'operator') => requestAs(role, route, body, { signal: AbortSignal.timeout(5000) }, session),
        onStatus(next) {
          if (scenarioRunner !== runner) return;
          scenarioStatus = { ...next, id: scenario.id };
          render();
        },
      });
      scenarioRunner = runner;
      scenarioStatus = { id: scenario.id, status: 'playing' };
      runner.observeSnapshot(retainedDashboard);
      watchLocalCaller();
      void unlocked.then(() => {
        if (scenarioRunner !== runner) return audioContext.close();
        return runner.start(audioContext).finally(() => {
          if (!callerVoice.active() && audioContext.state !== 'closed') void audioContext.close().catch(() => {});
        });
      }).catch(error => {
        void audioContext.close().catch(() => {});
        if (scenarioRunner !== runner) return;
        runner.cancel();
        scenarioStatus = { id: scenario.id, status: 'failed', checkpoint: error.message };
        void requestAs('operator', 'scenario/playback', { status: 'failed', checkpoint: error.message, paused: false }, {}, session).catch(() => {});
        render();
      });
    });
  } catch (error) {
    void audioContext.close().catch(() => {});
    throw error;
  }
}

async function resetSession() {
  scenarioRunner?.cancel();
  scenarioHandoff?.close();
  operatorAnswering = false;
  if (scenarioRunner) callerVoice.finish();
  try {
    await requestAs('operator', 'reset');
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  clearSession();
}

element('scenario-reset').addEventListener('click', () => {
  void changeSession(resetSession).catch(error => errorText(error.message));
});
element('copy').addEventListener('click', async () => {
  if (!credentials) return;
  const url = new URL('/spf/caller', location.origin);
  url.hash = credentials.id + '.' + credentials.callerToken;
  try {
    await navigator.clipboard.writeText(url.href);
    element('status').textContent = 'Caller link copied.';
  } catch {
    element('caller-link').value = url.href;
    element('link-dialog').showModal();
    element('caller-link').select();
  }
});
element('close-dialog').addEventListener('click', () => element('link-dialog').close());
element('mute').addEventListener('click', () => callerVoice.setMuted(!snapshot?.muted));
element('start-voice').addEventListener('click', () => void callerVoice.start());
element('end-voice').addEventListener('click', () => callerVoice.hangup());
addEventListener('pagehide', () => {
  callerVoice.hangup(true);
  scenarioHandoff?.close();
});
setInterval(renderTimer, 250);

for (const role of ['operator', 'caller']) {
  installSpfHandoffView({
    role, getRole, request, subscribe, callerVoice, highlightFragments,
    hasScenarioCaller: () => Boolean(scenarioHandoff),
    onAnswering(value) {
      operatorAnswering = value;
      render();
    },
  });
}

async function openCallerLink() {
  const match = location.hash.slice(1).match(credentialPattern);
  if (match && credentials?.id === match[1] && credentials.callerToken === match[2]) return;
  callerVoice.hangup(true);
  clearSession();
  if (!match) {
    errorText('Open the caller link from the dashboard.');
    return;
  }
  errorText('');
  const next = { id: match[1], callerToken: match[2] };
  credentials = next;
  try {
    await openSession();
  } catch (error) {
    if (credentials !== next) return;
    clearSession();
    errorText(error.message);
  }
}

if (sharedCaller) {
  addEventListener('hashchange', () => void openCallerLink());
  void openCallerLink();
} else {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey));
    if (saved && credentialPattern.test(saved.id + '.' + saved.operatorToken) &&
        credentialPattern.test(saved.id + '.' + saved.callerToken)) credentials = saved;
  } catch { /* Storage can be disabled. */ }
  render();
  if (credentials) {
    void openSession().catch((error) => {
      clearSession();
      errorText(error.message);
    });
  }
}
