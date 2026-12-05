import crypto from 'node:crypto';
import { applyAcousticCue, applyToolCall } from './extraction.js';
import { incidentMapKey } from './sg-geocoder.js';

const VALID_MESSAGE_ROLES = new Set(['caller', 'assistant', 'operator', 'session']);
const VALID_CHANNELS = new Set(['text', 'voice', 'system']);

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

export function createSessionService({ db, observability, sse }) {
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

  function formatDispatchRow(row) {
    return {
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
  }

  function buildSnapshot(row, role) {
    const dispatchActions = db.listDispatchActions(row.id).map(formatDispatchRow);
    const latestDispatch = dispatchActions.at(-1) ?? null;
    const dispatchStatus = latestDispatch
      ? {
          id: latestDispatch.id,
          kind: latestDispatch.kind,
          status: latestDispatch.status,
          progress: latestDispatch.progress,
          arrivesAt: latestDispatch.arrivesAt,
        }
      : null;

    if (role === 'caller') {
      return {
        id: row.id,
        role: 'caller',
        scenarioId: row.scenario_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        serverTime: Date.now(),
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
    const incident = safeParseJson(row.incident_state_json, createDefaultIncidentState());

    return {
      id: row.id,
      caseNumber: 'Incident ' + row.id.slice(0, 6).toUpperCase(),
      role: 'operator',
      title: row.title,
      scenarioId: row.scenario_id,
      parentSessionId: row.parent_session_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      serverTime: Date.now(),
      voiceStartedAt: row.voice_started_at,
      voiceEndedAt: row.voice_ended_at,
      voiceHungUp: Boolean(row.voice_hung_up),
      voiceEpoch: row.voice_epoch,
      voiceLeaseOpen: Boolean(row.voice_lease_open),
      voiceRelayId: row.voice_relay_id,
      incidentClosed: Boolean(row.incident_closed),
      incident,
      incidentMapKey: incidentMapKey(incident),
      priorityAlert: safeParseJson(row.priority_alert_json, null),
      distress: safeParseJson(row.distress_json, createDefaultDistressState()),
      map: safeParseJson(row.map_state_json, createDefaultMapState()),
      messages,
      dispatchActions,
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
    const now = Date.now();
    const id = randomHex(12); // 24 hex characters, matching Atlas case/link format
    const operatorToken = randomHex(32); // 64 hex characters
    const callerToken = randomHex(32); // 64 hex characters

    const row = db.insertSession({
      id,
      operator_token: operatorToken,
      caller_token: callerToken,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 140) : 'Active incident',
      scenario_id: typeof scenarioId === 'string' && scenarioId.trim() ? scenarioId.trim().slice(0, 64) : null,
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

    const created = createSession({
      title: options.title || 'Active incident',
      scenarioId: options.scenarioId ?? null,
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
    const clamped = Math.max(1, Math.min(100, Number(limit) || 50));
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

  function addMessage(sessionId, authRole, input = {}) {
    const row = db.getSessionRow(sessionId);
    if (!row) {
      return { ok: false, status: 404, error: 'Session not found.' };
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
    if (patch.scenarioId !== undefined && patch.scenarioId !== null && typeof patch.scenarioId !== 'string') {
      return { ok: false, status: 400, error: 'scenarioId must be a string or null.' };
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

    const now = Date.now();
    const currentIncident = safeParseJson(row.incident_state_json, createDefaultIncidentState());
    const currentDistress = safeParseJson(row.distress_json, createDefaultDistressState());
    const currentMap = safeParseJson(row.map_state_json, createDefaultMapState());
    let nextPriorityAlert = safeParseJson(row.priority_alert_json, null);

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
    if (patch.priorityAlert !== undefined) {
      nextPriorityAlert = patch.priorityAlert;
    }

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
      priority_alert_json: nextPriorityAlert ? JSON.stringify(nextPriorityAlert) : null,
      distress_json: JSON.stringify(nextDistress),
      map_state_json: JSON.stringify(nextMap),
    });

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
    const updatedRow = db.updateSessionRow(sessionId, {
      ...row,
      updated_at: now,
      incident_state_json: JSON.stringify(nextIncident),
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

    sse.broadcast(sessionId, 'snapshot', (subscriberRole) => buildSnapshot(updatedRow, subscriberRole));

    return {
      ok: true,
      toolName: result.toolName,
      sourceTurnId: resolvedSourceTurn?.id ?? null,
      delta: result.delta,
      toolResponse: result.toolResponse,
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
    getDiagnostics,
  };
}
