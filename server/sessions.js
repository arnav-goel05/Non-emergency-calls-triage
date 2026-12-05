import crypto from 'node:crypto';
import { applyAcousticCue, applyToolCall } from './extraction.js';
import {
  DEFAULT_ARRIVAL_DELAY_MS,
  DEFAULT_EN_ROUTE_DELAY_MS,
  VALID_DISPATCH_MODES,
  advanceDispatchStatus,
  buildCallerDispatchBanner,
  buildDispatchSubmission,
  buildOperatorVoiceUpdate,
  buildRoutineGuidanceRecord,
  computeDispatchEvidenceKey,
  evaluateDispatchGuard,
  evaluatePostDispatchConflict,
  evaluateRoutineGuidanceGuard,
  getLatestActiveDispatch,
  isPhysicalDispatchAction,
  isRoutineGuidanceAction,
} from './dispatch.js';
import { selectPriorityAlert } from './priority-alert.js';
import { incidentMapKey } from './sg-geocoder.js';

const VALID_MESSAGE_ROLES = new Set(['caller', 'assistant', 'operator', 'session']);
const VALID_CHANNELS = new Set(['text', 'voice', 'system']);
export const VALID_SCENARIO_IDS = Object.freeze(
  new Set(['active-threat-toa-payoh', 'witness-breakin-bugis', 'scam-fraud-guidance']),
);

function normalizeScenarioId(value) {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return { ok: false, status: 400, error: 'scenarioId must be a valid SPF scenario ID or null.' };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!VALID_SCENARIO_IDS.has(trimmed)) {
    return {
      ok: false,
      status: 400,
      error: `Unknown scenarioId "${trimmed}". Expected one of: ${[...VALID_SCENARIO_IDS].join(', ')}.`,
    };
  }
  return { ok: true, value: trimmed };
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeSafeInt(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function safeParseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function createDefaultIncidentState() {
  return {
    fields: {},
    descriptions: {
      caller: {},
      other: {},
    },
    changes: [],
    proposedAction: null,
    revision: {
      messageSequence: 0,
      editSequence: 0,
    },
    review: null,
    locationNeedsReview: false,
  };
}

export function createDefaultMapState() {
  return {
    region: 'Singapore',
    caption: 'Singapore · approximate',
    precision: 'initial',
    statusText: 'Awaiting incident location from caller.',
    initialArea: null,
    clarifiedPin: null,
    callerLocation: null,
    stations: [],
  };
}

export function createDefaultDistressState() {
  return {
    stated: null,
    observation: null,
  };
}

export function createSessionService({ db, observability, sse, dispatchProgressMs = null }) {
  const enRouteAfterMs =
    Number.isFinite(dispatchProgressMs?.enRouteAfterMs ?? dispatchProgressMs?.enRouteMs) &&
    (dispatchProgressMs?.enRouteAfterMs ?? dispatchProgressMs?.enRouteMs) >= 0
      ? Math.floor(dispatchProgressMs?.enRouteAfterMs ?? dispatchProgressMs?.enRouteMs)
      : DEFAULT_EN_ROUTE_DELAY_MS;
  const arrivesAfterMs =
    Number.isFinite(dispatchProgressMs?.arrivesAfterMs ?? dispatchProgressMs?.arrivesMs ?? dispatchProgressMs?.arrivalMs) &&
    (dispatchProgressMs?.arrivesAfterMs ?? dispatchProgressMs?.arrivesMs ?? dispatchProgressMs?.arrivalMs) > enRouteAfterMs
      ? Math.floor(dispatchProgressMs?.arrivesAfterMs ?? dispatchProgressMs?.arrivesMs ?? dispatchProgressMs?.arrivalMs)
      : Math.max(DEFAULT_ARRIVAL_DELAY_MS, enRouteAfterMs + 1_000);
  const progressTiming = { enRouteAfterMs, arrivesAfterMs };
  const progressTimers = new Map();

  function clearAllProgressTimers() {
    for (const timer of progressTimers.values()) {
      clearTimeout(timer);
    }
    progressTimers.clear();
  }

  function clearSessionProgressTimers(sessionId) {
    const prefix = `${sessionId}:`;
    for (const [key, timer] of progressTimers.entries()) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        progressTimers.delete(key);
      }
    }
  }

  function scheduleDispatchProgressTimers(sessionId, action) {
    if (!action || !isPhysicalDispatchAction(action)) return;
    // Cancel any timers for superseded dispatches in this session first.
    clearSessionProgressTimers(sessionId);
    const now = Date.now();
    const transitions = [
      { stage: 'en-route', targetAt: action.enRouteAt },
      { stage: 'arrived', targetAt: action.arrivesAt },
    ];

    for (const { stage, targetAt } of transitions) {
      if (!Number.isFinite(targetAt)) continue;
      const delayMs = Math.max(5, targetAt - now + 10);
      const timerKey = `${sessionId}:${action.id}:${stage}`;
      if (progressTimers.has(timerKey)) {
        clearTimeout(progressTimers.get(timerKey));
      }
      const timer = setTimeout(() => {
        progressTimers.delete(timerKey);
        const currentRow = db.getSessionRow(sessionId);
        if (!currentRow || currentRow.incident_closed) return;

        const currentActions = db
          .listDispatchActions(sessionId)
          .map((entry) => formatDispatchRow(entry, Date.now()));
        const latestActive = getLatestActiveDispatch(currentActions);
        if (!latestActive || latestActive.id !== action.id) return;

        observability.emit({
          sessionId,
          category: 'dispatch',
          event: 'dispatch.progress',
          payload: {
            actionId: action.id,
            progress: stage,
            stationId: action.station?.id ?? null,
            stationName: action.station?.name ?? null,
          },
        });

        sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(currentRow, subscriberRole));
      }, delayMs);
      progressTimers.set(timerKey, timer);
    }
  }

  function formatMessageRow(row) {
    return {
      id: row.id,
      seq: row.seq,
      role: row.role,
      channel: row.channel,
      text: row.text,
      occurredAt: row.occurred_at,
      createdAt: row.created_at,
      meta: safeParseJson(row.meta_json, null),
    };
  }

  function formatDispatchRow(row, now = Date.now()) {
    const raw = {
      id: row.id,
      kind: row.kind,
      status: row.status,
      progress: row.progress,
      station: safeParseJson(row.station_json, null),
      incidentSnapshot: safeParseJson(row.incident_snapshot_json, null),
      submittedMessage: row.submitted_message,
      guidance: safeParseJson(row.guidance_json, null),
      requestedAt: row.requested_at,
      arrivesAt: row.arrives_at,
      updatedAt: row.updated_at,
    };
    return advanceDispatchStatus(raw, now, progressTiming);
  }

  function buildSnapshot(row, role) {
    const now = Date.now();
    const incident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const dispatchActions = db.listDispatchActions(row.id).map((entry) => formatDispatchRow(entry, now));
    const locationConflict = evaluatePostDispatchConflict(incident, dispatchActions);
    const dispatchStatus = buildCallerDispatchBanner(dispatchActions, locationConflict, now);

    if (role === 'caller') {
      return {
        id: row.id,
        role: 'caller',
        scenarioId: row.scenario_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        serverTime: now,
        voiceStartedAt: row.voice_started_at,
        voiceEndedAt: row.voice_ended_at,
        voiceHungUp: Boolean(row.voice_hung_up),
        voiceEpoch: row.voice_epoch,
        voiceLeaseOpen: Boolean(row.voice_lease_open),
        voiceRelayId: row.voice_relay_id,
        incidentClosed: Boolean(row.incident_closed),
        dispatchStatus,
      };
    }

    const messages = db.listMessages(row.id).map(formatMessageRow);
    const guidanceActions = dispatchActions.filter(isRoutineGuidanceAction);
    const routineGuidance = guidanceActions.at(-1) ?? null;
    const priorityAlert = selectPriorityAlert({
      incident,
      dispatchActions,
      locationConflict,
      now,
    });

    return {
      id: row.id,
      caseNumber: 'Incident ' + row.id.slice(0, 6).toUpperCase(),
      role: 'operator',
      title: row.title,
      scenarioId: row.scenario_id,
      parentSessionId: row.parent_session_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      serverTime: now,
      voiceStartedAt: row.voice_started_at,
      voiceEndedAt: row.voice_ended_at,
      voiceHungUp: Boolean(row.voice_hung_up),
      voiceEpoch: row.voice_epoch,
      voiceLeaseOpen: Boolean(row.voice_lease_open),
      voiceRelayId: row.voice_relay_id,
      incidentClosed: Boolean(row.incident_closed),
      incident,
      incidentMapKey: incidentMapKey(incident),
      dispatchEvidenceKey: computeDispatchEvidenceKey(incident),
      priorityAlert,
      distress: safeParseJson(row.distress_json, createDefaultDistressState()),
      map: safeParseJson(row.map_state_json, createDefaultMapState()),
      messages,
      dispatchActions,
      guidanceActions,
      routineGuidance,
      locationConflict,
      dispatchStatus,
      callerToken: row.caller_token,
    };
  }

  function authenticate(sessionId, token) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (!token) {
      return { ok: false, status: 401, error: 'Session authorization required.' };
    }
    if (safeEqual(token, row.operator_token)) {
      return { ok: true, role: 'operator', row };
    }
    if (safeEqual(token, row.caller_token)) {
      return { ok: true, role: 'caller', row };
    }
    return { ok: false, status: 403, error: 'Invalid session credentials.' };
  }

  function createSession({ title = 'Active incident', scenarioId = null, parentSessionId = null } = {}) {
    const parsedScenario = normalizeScenarioId(scenarioId);
    if (!parsedScenario.ok) {
      throw Object.assign(new Error(parsedScenario.error), { status: parsedScenario.status });
    }
    const now = Date.now();
    const id = randomHex(12); // 24 hex characters, matching Atlas case/link format
    const operatorToken = randomHex(32); // 64 hex characters
    const callerToken = randomHex(32); // 64 hex characters

    const row = db.insertSession({
      id,
      operator_token: operatorToken,
      caller_token: callerToken,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 140) : 'Active incident',
      scenario_id: parsedScenario.value,
      parent_session_id: parentSessionId ?? null,
      created_at: now,
      updated_at: now,
      voice_started_at: null,
      voice_ended_at: null,
      voice_hung_up: 0,
      voice_epoch: 0,
      voice_lease_open: 0,
      voice_relay_id: null,
      incident_closed: 0,
      incident_state_json: JSON.stringify(createDefaultIncidentState()),
      priority_alert_json: null,
      distress_json: JSON.stringify(createDefaultDistressState()),
      map_state_json: JSON.stringify(createDefaultMapState()),
    });

    observability.emit({
      sessionId: id,
      category: 'session',
      event: parentSessionId ? 'session.fresh_created' : 'session.created',
      payload: {
        parentSessionId: parentSessionId ?? null,
        scenarioId: row.scenario_id,
      },
    });

    const snapshot = buildSnapshot(row, 'operator');
    return {
      ...snapshot,
      operatorToken,
      callerToken,
    };
  }

  function createFreshSession(previousSessionId, options = {}) {
    const previous = db.getSessionRow(previousSessionId);
    if (!previous) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    const parsedScenario = normalizeScenarioId(options.scenarioId ?? null);
    if (!parsedScenario.ok) {
      return parsedScenario;
    }

    const created = createSession({
      title: options.title || 'Active incident',
      scenarioId: parsedScenario.value,
      parentSessionId: previousSessionId,
    });

    observability.emit({
      sessionId: previousSessionId,
      category: 'session',
      event: 'session.fresh_branched',
      payload: {
        nextSessionId: created.id,
      },
    });

    return { ok: true, session: created };
  }

  function getSnapshot(sessionId, role) {
    const row = db.getSessionRow(sessionId);
    if (!row) return null;
    return buildSnapshot(row, role);
  }

  function listHistory({ limit = 50 } = {}) {
    const parsedLimit = limit === null || limit === undefined || limit === '' ? NaN : Number(limit);
    const clamped =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.max(1, Math.min(100, Math.trunc(parsedLimit)))
        : 50;
    const rows = db.listSessionRows(clamped);
    return rows.map((row) => ({
      id: row.id,
      caseNumber: 'Incident ' + row.id.slice(0, 6).toUpperCase(),
      title: row.title,
      scenarioId: row.scenario_id,
      parentSessionId: row.parent_session_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      incidentClosed: Boolean(row.incident_closed),
      messageCount: Number(row.message_count) || 0,
      dispatchCount: Number(row.dispatch_count) || 0,
    }));
  }

  function addMessage(sessionId, authRole, input = {}, options = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if ((row.incident_closed || row.voice_hung_up) && options?.allowFinalFlush !== true) {
      return { ok: false, status: 409, error: 'Session is closed or voice call has ended.' };
    }

    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text) {
      return { ok: false, status: 400, error: 'Message text is required.' };
    }
    if (text.length > 4000) {
      return { ok: false, status: 400, error: 'Message text exceeds 4000 characters.' };
    }

    const requestedRole = input.role ?? (authRole === 'caller' ? 'caller' : 'operator');
    if (!VALID_MESSAGE_ROLES.has(requestedRole)) {
      return { ok: false, status: 400, error: 'Invalid message role.' };
    }
    if (authRole === 'caller' && requestedRole !== 'caller') {
      return { ok: false, status: 403, error: 'Caller credentials can only submit caller turns.' };
    }

    const channel = VALID_CHANNELS.has(input.channel) ? input.channel : 'text';
    const now = Date.now();
    const occurredAt = Number.isSafeInteger(input.occurredAt) ? input.occurredAt : null;
    const messageId = 'msg_' + randomHex(8);

    const inserted = db.insertMessage({
      id: messageId,
      session_id: sessionId,
      role: requestedRole,
      channel,
      text,
      occurred_at: occurredAt,
      created_at: now,
      meta_json: input.meta ? JSON.stringify(input.meta) : null,
    });

    const incident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    incident.revision = {
      messageSequence: inserted.seq,
      editSequence: incident.revision?.editSequence ?? 0,
    };

    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      voice_started_at: row.voice_started_at ?? (channel === 'voice' ? now : row.voice_started_at),
      incident_state_json: JSON.stringify(incident),
    });

    const message = formatMessageRow(inserted);

    observability.emit({
      sessionId,
      category: 'db',
      event: 'message.persisted',
      payload: {
        messageId: message.id,
        seq: message.seq,
        role: message.role,
        channel: message.channel,
        textLength: message.text.length,
      },
    });

    sse.broadcast(sessionId, 'message', (subscriberRole) =>
      subscriberRole === 'operator' ? { sessionId, message } : null,
    );
    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      message,
      snapshot: buildSnapshot(updatedRow, authRole),
    };
  }

  function updateIncident(sessionId, patch = {}) {
    if (!isPlainObject(patch)) {
      return { ok: false, status: 400, error: 'Incident update payload must be a JSON object.' };
    }

    if (patch.title !== undefined && (typeof patch.title !== 'string' || !patch.title.trim())) {
      return { ok: false, status: 400, error: 'title must be a non-empty string.' };
    }
    if (patch.scenarioId !== undefined) {
      const parsedScenario = normalizeScenarioId(patch.scenarioId);
      if (!parsedScenario.ok) {
        return parsedScenario;
      }
    }
    if (patch.fields !== undefined && !isPlainObject(patch.fields)) {
      return { ok: false, status: 400, error: 'fields must be an object.' };
    }
    if (patch.descriptions !== undefined) {
      if (!isPlainObject(patch.descriptions)) {
        return { ok: false, status: 400, error: 'descriptions must be an object.' };
      }
      if (patch.descriptions.caller !== undefined && !isPlainObject(patch.descriptions.caller)) {
        return { ok: false, status: 400, error: 'descriptions.caller must be an object.' };
      }
      if (patch.descriptions.other !== undefined && !isPlainObject(patch.descriptions.other)) {
        return { ok: false, status: 400, error: 'descriptions.other must be an object.' };
      }
    }
    if (patch.distress !== undefined && !isPlainObject(patch.distress)) {
      return { ok: false, status: 400, error: 'distress must be an object.' };
    }
    if (patch.map !== undefined && !isPlainObject(patch.map)) {
      return { ok: false, status: 400, error: 'map must be an object.' };
    }
    if (patch.priorityAlert !== undefined && patch.priorityAlert !== null && !isPlainObject(patch.priorityAlert)) {
      return { ok: false, status: 400, error: 'priorityAlert must be an object or null.' };
    }
    if (patch.review !== undefined && patch.review !== null && typeof patch.review !== 'string') {
      return { ok: false, status: 400, error: 'review must be a string or null.' };
    }
    if (patch.locationNeedsReview !== undefined && typeof patch.locationNeedsReview !== 'boolean') {
      return { ok: false, status: 400, error: 'locationNeedsReview must be a boolean.' };
    }
    if (patch.incidentClosed !== undefined && typeof patch.incidentClosed !== 'boolean') {
      return { ok: false, status: 400, error: 'incidentClosed must be a boolean.' };
    }
    if (patch.voiceHungUp !== undefined && typeof patch.voiceHungUp !== 'boolean') {
      return { ok: false, status: 400, error: 'voiceHungUp must be a boolean.' };
    }
    if (patch.voiceStartedAt !== undefined && patch.voiceStartedAt !== null && !isNonNegativeSafeInt(patch.voiceStartedAt)) {
      return { ok: false, status: 400, error: 'voiceStartedAt must be a non-negative integer timestamp or null.' };
    }
    if (patch.voiceEndedAt !== undefined && patch.voiceEndedAt !== null && !isNonNegativeSafeInt(patch.voiceEndedAt)) {
      return { ok: false, status: 400, error: 'voiceEndedAt must be a non-negative integer timestamp or null.' };
    }

    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (row.incident_closed) {
      return { ok: false, status: 409, error: 'Cannot update a closed incident.' };
    }

    const now = Date.now();
    const currentIncident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const currentDistress = safeParseJson(row.distress_json, createDefaultDistressState());
    const currentMap = safeParseJson(row.map_state_json, createDefaultMapState());

    const nextIncident = {
      ...currentIncident,
      fields: patch.fields ? { ...currentIncident.fields, ...patch.fields } : currentIncident.fields,
      descriptions: patch.descriptions
        ? {
            caller: { ...currentIncident.descriptions?.caller, ...(patch.descriptions.caller ?? {}) },
            other: { ...currentIncident.descriptions?.other, ...(patch.descriptions.other ?? {}) },
          }
        : currentIncident.descriptions,
      review: patch.review !== undefined ? patch.review : currentIncident.review,
      locationNeedsReview:
        patch.locationNeedsReview !== undefined
          ? patch.locationNeedsReview
          : currentIncident.locationNeedsReview,
      revision: {
        messageSequence: currentIncident.revision?.messageSequence ?? 0,
        editSequence: (currentIncident.revision?.editSequence ?? 0) + 1,
      },
    };

    const nextDistress = patch.distress ? { ...currentDistress, ...patch.distress } : currentDistress;
    const nextMap = patch.map ? { ...currentMap, ...patch.map } : currentMap;
    const existingActions = db.listDispatchActions(sessionId).map((entry) => formatDispatchRow(entry, now));
    const prevConflict = evaluatePostDispatchConflict(currentIncident, existingActions);
    const nextConflict = evaluatePostDispatchConflict(nextIncident, existingActions);

    const nextTitle =
      patch.title !== undefined ? patch.title.trim().slice(0, 140) : row.title;
    const nextScenarioId =
      patch.scenarioId !== undefined
        ? (patch.scenarioId === null ? null : patch.scenarioId.trim().slice(0, 64) || null)
        : row.scenario_id;

    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      title: nextTitle,
      scenario_id: nextScenarioId,
      updated_at: now,
      incident_closed: patch.incidentClosed !== undefined ? (patch.incidentClosed ? 1 : 0) : row.incident_closed,
      voice_started_at: patch.voiceStartedAt !== undefined ? patch.voiceStartedAt : row.voice_started_at,
      voice_ended_at: patch.voiceEndedAt !== undefined ? patch.voiceEndedAt : row.voice_ended_at,
      voice_hung_up: patch.voiceHungUp !== undefined ? (patch.voiceHungUp ? 1 : 0) : row.voice_hung_up,
      incident_state_json: JSON.stringify(nextIncident),
      priority_alert_json: null,
      distress_json: JSON.stringify(nextDistress),
      map_state_json: JSON.stringify(nextMap),
    });

    if (patch.incidentClosed === true) {
      clearSessionProgressTimers(sessionId);
    }

    if (
      nextConflict &&
      (!prevConflict ||
        prevConflict.currentLocation !== nextConflict.currentLocation ||
        prevConflict.dispatchId !== nextConflict.dispatchId)
    ) {
      observability.emit({
        sessionId,
        category: 'dispatch',
        event: 'dispatch.location_conflict',
        level: 'warn',
        payload: {
          dispatchId: nextConflict.dispatchId,
          stationId: nextConflict.stationId,
          stationName: nextConflict.stationName,
          originalLocation: nextConflict.originalLocation,
          currentLocation: nextConflict.currentLocation,
          sourceTurnId: nextConflict.source?.messageId ?? null,
        },
      });
    }

    observability.emit({
      sessionId,
      category: 'db',
      event: 'incident.updated',
      payload: {
        editSequence: nextIncident.revision.editSequence,
        keys: Object.keys(patch),
      },
    });

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));
    if (patch.incidentClosed === true) {
      sse.evictSession?.(sessionId);
    }

    return {
      ok: true,
      snapshot: buildSnapshot(updatedRow, 'operator'),
    };
  }

  function markVoiceStarted(sessionId, { relayId = null, startedAt = Date.now() } = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (row.incident_closed || row.voice_hung_up) {
      return { ok: false, status: 409, error: 'Cannot start voice on a closed or hung-up session.' };
    }
    const now = Date.now();
    const effectiveStartedAt = row.voice_started_at ?? (Number.isSafeInteger(startedAt) ? startedAt : now);
    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      voice_started_at: effectiveStartedAt,
      voice_ended_at: null,
      voice_hung_up: 0,
      voice_epoch: (row.voice_epoch ?? 0) + 1,
      voice_lease_open: 1,
      voice_relay_id: relayId ?? row.voice_relay_id ?? null,
    });

    observability.emit({
      sessionId,
      category: 'voice',
      event: 'voice.started',
      payload: {
        relayId: relayId ?? null,
        voiceStartedAt: effectiveStartedAt,
        voiceEpoch: updatedRow.voice_epoch,
      },
    });

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      snapshot: buildSnapshot(updatedRow, 'caller'),
    };
  }

  function markVoiceEnded(sessionId, { endedAt = Date.now(), hungUp = true, reason = 'caller_hangup' } = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    const now = Date.now();
    const effectiveEndedAt = row.voice_ended_at ?? (Number.isSafeInteger(endedAt) ? endedAt : now);
    const effectiveStartedAt = row.voice_started_at ?? effectiveEndedAt;
    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      voice_started_at: effectiveStartedAt,
      voice_ended_at: effectiveEndedAt,
      voice_hung_up: hungUp ? 1 : row.voice_hung_up,
      voice_lease_open: 0,
      voice_relay_id: null,
    });

    observability.emit({
      sessionId,
      category: 'voice',
      event: 'voice.ended',
      payload: {
        reason,
        hungUp: Boolean(updatedRow.voice_hung_up),
        voiceStartedAt: effectiveStartedAt,
        voiceEndedAt: effectiveEndedAt,
      },
    });

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      snapshot: buildSnapshot(updatedRow, 'caller'),
    };
  }

  function releaseVoiceLease(sessionId, { relayId = null } = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) return null;
    if (relayId && row.voice_relay_id && row.voice_relay_id !== relayId) {
      return null;
    }
    if (!row.voice_lease_open && !row.voice_relay_id) {
      return null;
    }
    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: Date.now(),
      voice_lease_open: 0,
      voice_relay_id: null,
    });

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));
    return updatedRow;
  }

  function getLatestCallerTurn(sessionId) {
    const rows = db.listMessages(sessionId);
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].role === 'caller') {
        return formatMessageRow(rows[i]);
      }
    }
    return null;
  }

  function findCallerTurn(sessionId, messageId) {
    if (typeof messageId === 'string' && messageId.trim()) {
      const target = messageId.trim();
      const rows = db.listMessages(sessionId);
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].id === target && rows[i].role === 'caller') {
          return formatMessageRow(rows[i]);
        }
      }
    }
    return getLatestCallerTurn(sessionId);
  }

  function applyExtractedIncident(sessionId, { toolName, args, callId = null, sourceTurn = null } = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return {
        ok: false,
        status: 404,
        error: 'Session not found.',
        toolResponse: { ok: false, error: 'Session not found.' },
      };
    }
    if (row.incident_closed) {
      return {
        ok: false,
        status: 409,
        error: 'Cannot extract incident facts on a closed incident.',
        toolResponse: { ok: false, error: 'Incident is closed.' },
      };
    }

    const currentIncident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const currentDistress = safeParseJson(row.distress_json, createDefaultDistressState());
    const resolvedSourceTurn = sourceTurn ?? getLatestCallerTurn(sessionId);

    const result = applyToolCall(
      { ...currentIncident, distress: currentDistress },
      toolName,
      args,
      resolvedSourceTurn,
    );

    if (!result.ok) {
      observability.emit({
        sessionId,
        category: 'gemini',
        event: 'tool.call',
        level: 'warn',
        payload: {
          callId,
          toolName: typeof toolName === 'string' ? toolName : null,
          ok: false,
          error: result.error,
          sourceTurnId: resolvedSourceTurn?.id ?? null,
        },
      });
      return {
        ok: false,
        status: 400,
        error: result.error,
        toolResponse: { ok: false, error: result.error },
      };
    }

    const { distress: nextDistress, ...nextIncident } = result.incident;
    nextIncident.revision = {
      messageSequence: Math.max(
        currentIncident.revision?.messageSequence ?? 0,
        resolvedSourceTurn?.seq ?? 0,
      ),
      editSequence: nextIncident.revision?.editSequence ?? (currentIncident.revision?.editSequence ?? 0) + 1,
    };

    const now = Date.now();
    const existingActions = db.listDispatchActions(sessionId).map((entry) => formatDispatchRow(entry, now));
    const prevConflict = evaluatePostDispatchConflict(currentIncident, existingActions);
    const nextConflict = evaluatePostDispatchConflict(nextIncident, existingActions);

    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      incident_state_json: JSON.stringify(nextIncident),
      priority_alert_json: null,
      distress_json: JSON.stringify(nextDistress ?? currentDistress),
    });

    observability.emit({
      sessionId,
      category: 'gemini',
      event: 'tool.call',
      level: 'info',
      payload: {
        callId,
        toolName: result.toolName,
        ok: true,
        sourceTurnId: resolvedSourceTurn?.id ?? null,
        delta: result.delta,
      },
    });

    if (
      nextConflict &&
      (!prevConflict ||
        prevConflict.currentLocation !== nextConflict.currentLocation ||
        prevConflict.dispatchId !== nextConflict.dispatchId)
    ) {
      observability.emit({
        sessionId,
        category: 'dispatch',
        event: 'dispatch.location_conflict',
        level: 'warn',
        payload: {
          dispatchId: nextConflict.dispatchId,
          stationId: nextConflict.stationId,
          stationName: nextConflict.stationName,
          originalLocation: nextConflict.originalLocation,
          currentLocation: nextConflict.currentLocation,
          sourceTurnId: nextConflict.source?.messageId ?? resolvedSourceTurn?.id ?? null,
        },
      });
    }

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    const baseToolResponse = result.toolResponse ?? { ok: true };
    const toolResponse = nextConflict
      ? {
          ...baseToolResponse,
          locationChangedAfterDispatch: true,
          updatedDispatchApproved: false,
          message:
            'Location correction logged for human operator review. Do NOT tell the caller officers have been redirected yet — wait for [OPERATOR SYSTEM UPDATE].',
        }
      : baseToolResponse;

    return {
      ok: true,
      toolName: result.toolName,
      sourceTurnId: resolvedSourceTurn?.id ?? null,
      delta: result.delta,
      toolResponse,
      snapshot: buildSnapshot(updatedRow, 'operator'),
    };
  }

  function recordVoiceCue(sessionId, { voiceCue, voiceLevelDropDb, dropDb, messageId = null } = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (row.incident_closed || row.voice_hung_up) {
      return { ok: false, status: 409, error: 'Voice session is closed or has ended.' };
    }

    const currentIncident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const currentDistress = safeParseJson(row.distress_json, createDefaultDistressState());
    const sourceTurn = findCallerTurn(sessionId, messageId);

    const result = applyAcousticCue(
      { ...currentIncident, distress: currentDistress },
      {
        voiceCue,
        voiceLevelDropDb: voiceLevelDropDb ?? dropDb,
        sourceTurn,
      },
    );

    if (!result.ok) {
      observability.emit({
        sessionId,
        category: 'voice',
        event: 'voice.cue',
        level: 'warn',
        payload: {
          ok: false,
          error: result.error,
          sourceTurnId: sourceTurn?.id ?? null,
        },
      });
      return { ok: false, status: 400, error: result.error };
    }

    const { distress: nextDistress, ...nextIncident } = result.incident;
    nextIncident.revision = {
      messageSequence: currentIncident.revision?.messageSequence ?? 0,
      editSequence: nextIncident.revision?.editSequence ?? (currentIncident.revision?.editSequence ?? 0) + 1,
    };

    const now = Date.now();
    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      incident_state_json: JSON.stringify(nextIncident),
      distress_json: JSON.stringify(nextDistress),
    });

    observability.emit({
      sessionId,
      category: 'voice',
      event: 'voice.cue',
      level: 'info',
      payload: {
        ok: true,
        voiceCue: result.observation.voiceCue,
        voiceLevelDropDb: result.observation.voiceLevelDropDb,
        sourceTurnId: result.observation.turnId ?? null,
      },
    });

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      observation: result.observation,
      sourceTurnId: result.observation.turnId ?? null,
      snapshot: buildSnapshot(updatedRow, 'operator'),
    };
  }

  async function approveDispatch(sessionId, input = {}, { resolveStation, deliverVoiceUpdate } = {}) {
    if (!isPlainObject(input)) {
      return { ok: false, status: 400, error: 'Dispatch request body must be a JSON object.' };
    }

    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (row.incident_closed) {
      return { ok: false, status: 409, error: 'Cannot approve dispatch on a closed incident.' };
    }

    const stationId = typeof input.stationId === 'string' ? input.stationId.trim() : '';
    if (!stationId) {
      return { ok: false, status: 400, error: 'stationId is required.' };
    }

    let requestedMode;
    if (input.mode !== undefined && input.mode !== null && input.mode !== '') {
      if (typeof input.mode !== 'string' || !VALID_DISPATCH_MODES.includes(input.mode.trim().toLowerCase())) {
        return {
          ok: false,
          status: 400,
          error: `mode must be one of: ${VALID_DISPATCH_MODES.join(', ')}.`,
        };
      }
      requestedMode = input.mode.trim().toLowerCase();
    }

    const decisionId =
      typeof input.id === 'string' && input.id.trim()
        ? input.id.trim().slice(0, 64)
        : typeof input.decisionId === 'string' && input.decisionId.trim()
          ? input.decisionId.trim().slice(0, 64)
          : null;

    const now = Date.now();
    const incident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const currentEvidenceKey = computeDispatchEvidenceKey(incident);
    const initialMapKey = incidentMapKey(incident);
    const dispatchActions = db.listDispatchActions(sessionId).map((entry) => formatDispatchRow(entry, now));

    // 1. Idempotent replay by explicit decision ID (rejecting cross-kind collisions)
    if (decisionId) {
      const existingById = dispatchActions.find((action) => action.id === decisionId);
      if (existingById) {
        if (!isPhysicalDispatchAction(existingById)) {
          return {
            ok: false,
            status: 409,
            code: 'action_id_conflict',
            error: 'Action ID already belongs to a routine guidance record.',
          };
        }
        return {
          ok: true,
          status: 200,
          idempotent: true,
          duplicateIgnored: true,
          action: existingById,
          voiceUpdateDelivered: false,
          snapshot: buildSnapshot(row, 'operator'),
        };
      }
    }

    // 2. Stale evidenceKey check (incident facts changed since Operator clicked)
    const suppliedEvidenceKey =
      typeof input.evidenceKey === 'string' && input.evidenceKey.trim() ? input.evidenceKey.trim() : null;
    if (suppliedEvidenceKey && suppliedEvidenceKey !== currentEvidenceKey) {
      observability.emit({
        sessionId,
        category: 'dispatch',
        event: 'dispatch.rejected',
        level: 'warn',
        payload: {
          reason: 'stale_evidence',
          stationId,
          suppliedEvidenceKey,
          currentEvidenceKey,
        },
      });
      return {
        ok: false,
        status: 409,
        code: 'stale_evidence',
        error: 'Incident facts changed — review latest report before dispatching.',
      };
    }

    // 3. Duplicate / update guard
    const guard = evaluateDispatchGuard({
      incident,
      dispatchActions,
      decisionId,
    });

    if (!guard.ok) {
      const existingAction = guard.existingAction;
      // Only treat as idempotent double-click when targeting the SAME station AND exact SAME evidenceKey.
      if (
        guard.code === 'duplicate_dispatch' &&
        existingAction &&
        existingAction.station?.id === stationId &&
        existingAction.incidentSnapshot?.evidenceKey === currentEvidenceKey
      ) {
        observability.emit({
          sessionId,
          category: 'dispatch',
          event: 'dispatch.duplicate_ignored',
          level: 'info',
          payload: {
            existingActionId: existingAction.id,
            stationId,
            evidenceKey: currentEvidenceKey,
          },
        });
        return {
          ok: true,
          status: 200,
          idempotent: true,
          duplicateIgnored: true,
          action: existingAction,
          voiceUpdateDelivered: false,
          snapshot: buildSnapshot(row, 'operator'),
        };
      }
      return {
        ok: false,
        status: guard.status ?? 409,
        code: guard.code ?? 'duplicate_dispatch',
        error: guard.error,
      };
    }

    // 4. Verify SPF station eligibility for the current clarified incident location
    if (typeof resolveStation !== 'function') {
      return { ok: false, status: 500, error: 'Station eligibility resolver is not configured.' };
    }
    const stationCheck = await resolveStation(incident, stationId);
    if (!stationCheck?.ok || !stationCheck.station) {
      const isLocationIssue = stationCheck?.reason === 'location_unclarified';
      const errorMsg = isLocationIssue
        ? 'Clarified Singapore incident location is required before approving dispatch.'
        : 'Selected SPF station is not eligible for the current incident location.';
      observability.emit({
        sessionId,
        category: 'dispatch',
        event: 'dispatch.rejected',
        level: 'warn',
        payload: {
          reason: stationCheck?.reason ?? 'station_not_eligible',
          stationId,
        },
      });
      return {
        ok: false,
        status: isLocationIssue ? 409 : 400,
        code: stationCheck?.reason ?? 'station_not_eligible',
        error: errorMsg,
      };
    }

    // Re-read row after async station lookup to prevent races with concurrent clicks or close
    const freshRow = db.getSessionRow(sessionId);
    if (!freshRow) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (freshRow.incident_closed) {
      return { ok: false, status: 409, error: 'Cannot approve dispatch on a closed incident.' };
    }

    const freshNow = Date.now();
    const freshIncident = safeParseJson(freshRow.incident_state_json, createDefaultIncidentState());
    const freshEvidenceKey = computeDispatchEvidenceKey(freshIncident);
    const freshMapKey = incidentMapKey(freshIncident);
    const freshLocField = freshIncident.fields?.location ?? null;
    const freshLocationNeedsReview = Boolean(
      freshIncident.locationNeedsReview ||
        freshLocField?.uncertain ||
        freshLocField?.needsClarification ||
        freshLocField?.status === 'needs-clarification',
    );
    if (
      (suppliedEvidenceKey && suppliedEvidenceKey !== freshEvidenceKey) ||
      freshEvidenceKey !== currentEvidenceKey ||
      freshMapKey !== initialMapKey ||
      freshLocationNeedsReview
    ) {
      observability.emit({
        sessionId,
        category: 'dispatch',
        event: 'dispatch.rejected',
        level: 'warn',
        payload: {
          reason: 'stale_evidence',
          stationId,
          suppliedEvidenceKey,
          initialEvidenceKey: currentEvidenceKey,
          freshEvidenceKey,
          initialMapKey,
          freshMapKey,
          freshLocationNeedsReview,
        },
      });
      return {
        ok: false,
        status: 409,
        code: 'stale_evidence',
        error: 'Incident facts changed — review latest report before dispatching.',
      };
    }

    const freshActions = db.listDispatchActions(sessionId).map((entry) => formatDispatchRow(entry, freshNow));
    const freshGuard = evaluateDispatchGuard({
      incident: freshIncident,
      dispatchActions: freshActions,
      decisionId,
    });
    if (freshGuard.idempotent && freshGuard.existingAction) {
      return {
        ok: true,
        status: 200,
        idempotent: true,
        duplicateIgnored: true,
        action: freshGuard.existingAction,
        voiceUpdateDelivered: false,
        snapshot: buildSnapshot(freshRow, 'operator'),
      };
    }
    if (!freshGuard.ok) {
      if (
        freshGuard.code === 'duplicate_dispatch' &&
        freshGuard.existingAction &&
        freshGuard.existingAction.station?.id === stationId &&
        freshGuard.existingAction.incidentSnapshot?.evidenceKey === freshEvidenceKey
      ) {
        return {
          ok: true,
          status: 200,
          idempotent: true,
          duplicateIgnored: true,
          action: freshGuard.existingAction,
          voiceUpdateDelivered: false,
          snapshot: buildSnapshot(freshRow, 'operator'),
        };
      }
      return {
        ok: false,
        status: freshGuard.status ?? 409,
        code: freshGuard.code ?? 'duplicate_dispatch',
        error: freshGuard.error,
      };
    }

    const resolvedReported = stationCheck.map?.reported ?? null;
    const submission = buildDispatchSubmission({
      incident: freshIncident,
      station: stationCheck.station,
      mode: requestedMode,
      now: freshNow,
      dispatchId: decisionId,
      enRouteDelayMs: enRouteAfterMs,
      arrivalDelayMs: arrivesAfterMs,
      isUpdate: freshGuard.isUpdate,
      supersedesDispatchId: freshGuard.supersedesDispatchId ?? null,
      previousLocation: freshGuard.previousLocation ?? null,
      locationRevision: freshMapKey,
      resolvedLocation: resolvedReported?.text ?? stationCheck.map?.incident?.label ?? null,
      resolvedUnit: resolvedReported ? resolvedReported.unit ?? null : undefined,
    });

    db.insertDispatchAction({
      id: submission.id,
      session_id: sessionId,
      kind: 'dispatch',
      status: submission.status,
      progress: submission.progress,
      station_json: JSON.stringify(submission.station),
      incident_snapshot_json: JSON.stringify(submission.incidentSnapshot),
      submitted_message: submission.submittedMessage,
      guidance_json: null,
      requested_at: submission.requestedAt,
      arrives_at: submission.arrivesAt,
      updated_at: submission.updatedAt,
    });

    const updatedRow = db.updateSessionRow(sessionId, {
      ...freshRow,
      updated_at: freshNow,
      priority_alert_json: null,
    });

    let voiceUpdateDelivered = false;
    if (typeof deliverVoiceUpdate === 'function') {
      const voiceText = buildOperatorVoiceUpdate(submission);
      const voiceRes = deliverVoiceUpdate(voiceText, {
        actionType: submission.isUpdate ? 'dispatch_updated' : 'dispatch',
        action: submission,
      });
      voiceUpdateDelivered = Boolean(voiceRes?.deliveredLive);
    }

    observability.emit({
      sessionId,
      category: 'dispatch',
      event: submission.isUpdate ? 'dispatch.updated' : 'dispatch.approved',
      level: 'info',
      payload: {
        actionId: submission.id,
        stationId: submission.station.id,
        stationName: submission.station.name,
        mode: submission.mode,
        isUpdate: submission.isUpdate,
        supersedesDispatchId: submission.supersedesDispatchId,
        pinnedLocation: submission.incidentSnapshot.location,
        previousLocation: submission.incidentSnapshot.previousLocation,
        etaMinutes: submission.etaMinutes,
        evidenceKey: submission.incidentSnapshot.evidenceKey,
        voiceUpdateDelivered,
      },
    });

    scheduleDispatchProgressTimers(sessionId, submission);
    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      status: 201,
      idempotent: false,
      duplicateIgnored: false,
      action: submission,
      voiceUpdateDelivered,
      snapshot: buildSnapshot(updatedRow, 'operator'),
    };
  }

  function approveGuidance(sessionId, input = {}, { deliverVoiceUpdate } = {}) {
    if (!isPlainObject(input)) {
      return { ok: false, status: 400, error: 'Guidance request body must be a JSON object.' };
    }

    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (row.incident_closed) {
      return { ok: false, status: 409, error: 'Cannot approve routine guidance on a closed incident.' };
    }

    const actionId =
      typeof input.id === 'string' && input.id.trim()
        ? input.id.trim().slice(0, 64)
        : typeof input.decisionId === 'string' && input.decisionId.trim()
          ? input.decisionId.trim().slice(0, 64)
          : null;

    const now = Date.now();
    const incident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const currentEvidenceKey = computeDispatchEvidenceKey(incident);
    const dispatchActions = db.listDispatchActions(sessionId).map((entry) => formatDispatchRow(entry, now));
    const suppliedEvidenceKey =
      typeof input.evidenceKey === 'string' && input.evidenceKey.trim() ? input.evidenceKey.trim() : null;

    // 1. Explicit actionId replay check (rejecting cross-kind collisions and stale mismatched evidenceKeys)
    if (actionId) {
      const existingById = dispatchActions.find((action) => action.id === actionId);
      if (existingById) {
        if (!isRoutineGuidanceAction(existingById)) {
          return {
            ok: false,
            status: 409,
            code: 'action_id_conflict',
            error: 'Action ID already belongs to an emergency dispatch record.',
          };
        }
        if (suppliedEvidenceKey && existingById.incidentSnapshot?.evidenceKey !== suppliedEvidenceKey) {
          return {
            ok: false,
            status: 409,
            code: 'stale_evidence',
            error: 'Incident facts changed — review latest report before approving routine SPF guidance.',
          };
        }
        return {
          ok: true,
          status: 200,
          idempotent: true,
          duplicateIgnored: true,
          action: existingById,
          voiceUpdateDelivered: false,
          snapshot: buildSnapshot(row, 'operator'),
        };
      }
    }

    // 2. Stale evidenceKey check BEFORE generic prior-guidance idempotency
    if (suppliedEvidenceKey && suppliedEvidenceKey !== currentEvidenceKey) {
      observability.emit({
        sessionId,
        category: 'dispatch',
        event: 'guidance.rejected',
        level: 'warn',
        payload: {
          reason: 'stale_evidence',
          suppliedEvidenceKey,
          currentEvidenceKey,
        },
      });
      return {
        ok: false,
        status: 409,
        code: 'stale_evidence',
        error: 'Incident facts changed — review latest report before approving routine SPF guidance.',
      };
    }

    // 3. Routine guidance guard (blocks if active dispatch exists; idempotent if prior guidance covers current evidence)
    const guard = evaluateRoutineGuidanceGuard({ dispatchActions, actionId });
    if (!guard.ok) {
      return {
        ok: false,
        status: guard.status ?? 409,
        code: guard.code ?? 'dispatch_already_active',
        error: guard.error,
      };
    }
    if (guard.idempotent && guard.existingAction) {
      return {
        ok: true,
        status: 200,
        idempotent: true,
        duplicateIgnored: true,
        action: guard.existingAction,
        voiceUpdateDelivered: false,
        snapshot: buildSnapshot(row, 'operator'),
      };
    }

    const record = buildRoutineGuidanceRecord({
      incident,
      guidanceType: typeof input.guidanceType === 'string' ? input.guidanceType : 'scam-fraud-routine',
      notes: typeof input.notes === 'string' ? input.notes : null,
      now,
      actionId,
    });

    db.insertDispatchAction({
      id: record.id,
      session_id: sessionId,
      kind: 'guidance',
      status: record.status,
      progress: null,
      station_json: null,
      incident_snapshot_json: JSON.stringify(record.incidentSnapshot),
      submitted_message: record.submittedMessage,
      guidance_json: JSON.stringify(record.guidance),
      requested_at: record.requestedAt,
      arrives_at: null,
      updated_at: record.updatedAt,
    });

    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      priority_alert_json: null,
    });

    let voiceUpdateDelivered = false;
    if (typeof deliverVoiceUpdate === 'function') {
      const voiceText = buildOperatorVoiceUpdate(record);
      const voiceRes = deliverVoiceUpdate(voiceText, {
        actionType: 'routine_guidance',
        action: record,
      });
      voiceUpdateDelivered = Boolean(voiceRes?.deliveredLive);
    }

    observability.emit({
      sessionId,
      category: 'dispatch',
      event: 'guidance.approved',
      level: 'info',
      payload: {
        actionId: record.id,
        guidanceType: record.guidanceType,
        dispatched: false,
        unitCount: 0,
        stepCount: record.guidance.steps.length,
        voiceUpdateDelivered,
      },
    });

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      status: 201,
      idempotent: false,
      duplicateIgnored: false,
      action: record,
      voiceUpdateDelivered,
      snapshot: buildSnapshot(updatedRow, 'operator'),
    };
  }

  function getDiagnostics(sessionId, { limit = 200, voiceStats = null } = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) return null;
    const diag = observability.getSessionDiagnostics(sessionId, {
      limit,
      sseStats: sse.getStats(sessionId),
    });
    if (voiceStats) {
      diag.summary.voice = voiceStats;
    }
    return diag;
  }

  return {
    authenticate,
    createSession,
    createFreshSession,
    getSnapshot,
    listHistory,
    addMessage,
    updateIncident,
    getLatestCallerTurn,
    applyExtractedIncident,
    applyExtractedToolCall: applyExtractedIncident,
    recordVoiceCue,
    markVoiceStarted,
    markVoiceEnded,
    releaseVoiceLease,
    approveDispatch,
    approveGuidance,
    getDiagnostics,
    close: clearAllProgressTimers,
  };
}
