import crypto from 'node:crypto';
import { extractPromotableAddressFromUnit, isPurePlanningAreaText } from './sg-geocoder.js';

export const DEFAULT_DISPATCH_ETA_MINUTES = 5;
export const DEFAULT_EN_ROUTE_DELAY_MS = 8_000;
export const DEFAULT_ARRIVAL_DELAY_MS = 60_000;

export const VALID_DISPATCH_MODES = Object.freeze(['urgent-dispatch', 'priority-patrol']);

export const DISPATCH_MODE_LABELS = Object.freeze({
  'urgent-dispatch': 'Urgent dispatch',
  'priority-patrol': 'Priority patrol',
});

export const DISPATCH_PROGRESS_LABELS = Object.freeze({
  sent: 'Sent',
  'en-route': 'En route',
  arrived: 'Arrived',
});

const ACTIVE_DISPATCH_STATUSES = new Set(['pending', 'confirmed', 'sent', 'en-route', 'arrived']);

function cloneValue(value) {
  if (value === null || value === undefined) return value;
  return structuredClone(value);
}

function readFieldText(field) {
  if (!field) return null;
  if (typeof field === 'string') {
    const trimmed = field.trim();
    return trimmed || null;
  }
  if (typeof field === 'object') {
    const raw = field.value ?? field.text ?? '';
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed || null;
  }
  return null;
}

function readFieldKind(field) {
  if (!field || typeof field !== 'object') return null;
  return typeof field.kind === 'string' && field.kind.trim() ? field.kind.trim().toLowerCase() : null;
}

function getFields(incident) {
  if (!incident || typeof incident !== 'object') return {};
  return incident.fields && typeof incident.fields === 'object' ? incident.fields : incident;
}

function normalizeWhitespace(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Normalizes a Singapore address/location string so trivial phrasing differences
 * (e.g. "Block 183, Toa Payoh Central" vs "Blk 183 Toa Payoh Central") match,
 * while genuine block/street corrections (e.g. "Blk 183" vs "Blk 185") differ.
 */
export function normalizeLocationComparable(value) {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}#\s-]/gu, ' ')
    .replace(/\bblock\b/g, 'blk')
    .replace(/\broad\b/g, 'rd')
    .replace(/\bstreet\b/g, 'st')
    .replace(/\bavenue\b/g, 'ave')
    .replace(/\blorong\b/g, 'lor')
    .replace(/\bdrive\b/g, 'dr')
    .replace(/\bcrescent\b/g, 'cres')
    .replace(/\bsingapore\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPhysicalDispatchAction(action) {
  if (!action || typeof action !== 'object') return false;
  if (action.kind === 'guidance' || action.kind === 'routine-guidance') return false;
  if (action.dispatched === false) return false;
  return action.kind === 'dispatch' || action.kind === 'urgent-dispatch' || action.kind === 'priority-patrol' || Boolean(action.station);
}

export function isRoutineGuidanceAction(action) {
  if (!action || typeof action !== 'object') return false;
  return action.kind === 'guidance' || action.kind === 'routine-guidance' || action.dispatched === false;
}

export function isActiveDispatchAction(action) {
  if (!isPhysicalDispatchAction(action)) return false;
  return ACTIVE_DISPATCH_STATUSES.has(action.status);
}

export function getLatestActiveDispatch(dispatchActions) {
  if (!Array.isArray(dispatchActions) || dispatchActions.length === 0) return null;
  for (let i = dispatchActions.length - 1; i >= 0; i -= 1) {
    const action = dispatchActions[i];
    if (isActiveDispatchAction(action)) return action;
  }
  return null;
}

export function getLatestRoutineGuidance(dispatchActions) {
  if (!Array.isArray(dispatchActions) || dispatchActions.length === 0) return null;
  for (let i = dispatchActions.length - 1; i >= 0; i -= 1) {
    const action = dispatchActions[i];
    if (isRoutineGuidanceAction(action) && action.status !== 'failed' && action.status !== 'cancelled') {
      return action;
    }
  }
  return null;
}

export function extractPinnedLocation(action) {
  if (!action || typeof action !== 'object') return null;
  const snap = action.incidentSnapshot;
  if (!snap || typeof snap !== 'object') return null;
  const direct = readFieldText(snap.location);
  if (direct) return direct;
  const fieldLoc = readFieldText(snap.fields?.location);
  if (fieldLoc) return fieldLoc;
  const pinnedLabel = readFieldText(snap.pinnedLocation?.label ?? snap.pinnedLocation?.matchedAddress);
  return pinnedLabel ?? null;
}

export function extractPinnedUnit(action) {
  if (!action || typeof action !== 'object') return null;
  const snap = action.incidentSnapshot;
  if (!snap || typeof snap !== 'object') return null;
  return readFieldText(snap.unit) ?? readFieldText(snap.fields?.unit) ?? null;
}

/**
 * Canonical SHA-256 fingerprint of incident location, unit, summary, ongoing threat,
 * and injuries so post-dispatch location or fact drift is detected deterministically.
 */
export function computeDispatchEvidenceKey(incident) {
  const fields = getFields(incident);
  const location = readFieldText(fields.location);
  const unit = readFieldText(fields.unit);
  const callerLocation = readFieldText(fields.callerLocation);
  const summary = readFieldText(fields.incident ?? fields.summary);
  const threatKind = readFieldKind(fields.threat) ?? (typeof fields.ongoingThreat === 'string' ? fields.ongoingThreat.trim().toLowerCase() : null);
  const threatText = readFieldText(fields.threat);
  const threatEvidence = typeof fields.threat?.evidence === 'string' ? normalizeWhitespace(fields.threat.evidence).toLowerCase() : null;
  const injuriesKind = readFieldKind(fields.injuries) ?? (typeof fields.injuries === 'string' ? fields.injuries.trim().toLowerCase() : null);
  const injuriesText = readFieldText(fields.injuries);
  const injuriesEvidence = typeof fields.injuries?.evidence === 'string' ? normalizeWhitespace(fields.injuries.evidence).toLowerCase() : null;
  const categoryKind = readFieldKind(fields.category);
  const locationNeedsReview = Boolean(
    incident?.locationNeedsReview ||
      fields.location?.uncertain ||
      fields.location?.needsClarification ||
      fields.location?.status === 'needs-clarification',
  );

  const canonical = JSON.stringify({
    location: location ? normalizeLocationComparable(location) : null,
    locationRaw: location ? normalizeWhitespace(location).toLowerCase() : null,
    unit: unit ? normalizeWhitespace(unit).toLowerCase() : null,
    callerLocation: callerLocation ? normalizeLocationComparable(callerLocation) : null,
    summary: summary ? normalizeWhitespace(summary).toLowerCase() : null,
    threat: threatKind || threatText || threatEvidence ? [threatKind, threatText?.toLowerCase() ?? null, threatEvidence] : null,
    injuries: injuriesKind || injuriesText || injuriesEvidence ? [injuriesKind, injuriesText?.toLowerCase() ?? null, injuriesEvidence] : null,
    category: categoryKind,
    locationNeedsReview,
  });

  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function resolveEffectiveIncidentLocation(incident) {
  const fields = getFields(incident);
  const rawLocation = readFieldText(fields.location);
  const rawUnit = readFieldText(fields.unit);
  const rawLocationUncertain = Boolean(
    incident?.locationNeedsReview ||
      fields.location?.uncertain ||
      fields.location?.needsClarification ||
      fields.location?.status === 'needs-clarification',
  );
  if (!rawLocationUncertain && rawUnit && (!rawLocation || isPurePlanningAreaText(rawLocation))) {
    const promoted = extractPromotableAddressFromUnit(rawUnit);
    if (promoted?.address) {
      return {
        location: promoted.address,
        unit: promoted.unit,
        promotedFromUnit: true,
      };
    }
  }
  return {
    location: rawLocation,
    unit: rawUnit,
    promotedFromUnit: false,
  };
}

/**
 * Checks whether the latest active SPF dispatch's pinned location differs materially
 * from the current effective incident location (e.g. Blk 183 -> Blk 185).
 * Pure function: NEVER mutates `incident` or any action/snapshot in `dispatchActions`.
 */
export function evaluatePostDispatchConflict(incident, dispatchActions) {
  const latestDispatch = getLatestActiveDispatch(dispatchActions);
  if (!latestDispatch) return null;

  const originalLocation = extractPinnedLocation(latestDispatch);
  if (!originalLocation) return null;

  const fields = getFields(incident);
  const currentLocationField = fields.location;
  const effectiveCurrent = resolveEffectiveIncidentLocation(incident);
  const currentLocation = effectiveCurrent.location;
  if (!currentLocation) return null;

  const originalComparable = normalizeLocationComparable(originalLocation);
  const currentComparable = normalizeLocationComparable(currentLocation);
  if (!originalComparable || !currentComparable || originalComparable === currentComparable) {
    return null;
  }

  let source = null;
  if (currentLocationField && typeof currentLocationField === 'object' && currentLocationField.source) {
    source = cloneValue(currentLocationField.source);
  } else if (
    effectiveCurrent.promotedFromUnit &&
    fields.unit &&
    typeof fields.unit === 'object' &&
    fields.unit.source
  ) {
    source = cloneValue(fields.unit.source);
  } else if (Array.isArray(incident?.changes)) {
    for (let i = incident.changes.length - 1; i >= 0; i -= 1) {
      if (incident.changes[i]?.field === 'location' && incident.changes[i]?.source) {
        source = cloneValue(incident.changes[i].source);
        break;
      }
    }
  }

  return {
    dispatchId: latestDispatch.id,
    stationId: latestDispatch.station?.id ?? null,
    stationName: latestDispatch.station?.name ?? 'SPF Patrol',
    originalLocation,
    currentLocation,
    originalUnit: extractPinnedUnit(latestDispatch),
    currentUnit: effectiveCurrent.unit,
    evidenceKey: computeDispatchEvidenceKey(incident),
    source,
  };
}

export function resolveDispatchMode(incident, requestedMode) {
  if (typeof requestedMode === 'string') {
    const cleaned = requestedMode.trim().toLowerCase();
    if (VALID_DISPATCH_MODES.includes(cleaned)) return cleaned;
  }
  const fields = getFields(incident);
  if (
    readFieldKind(fields.threat) === 'active' ||
    incident?.review === 'immediate-threat' ||
    incident?.proposedAction?.type === 'urgent-dispatch'
  ) {
    return 'urgent-dispatch';
  }
  return 'priority-patrol';
}

function buildSubmittedDispatchMessage({
  station,
  mode,
  location,
  unit,
  callerLocation,
  summary,
  threat,
  injuries,
  etaMinutes,
  isUpdate,
  previousLocation,
}) {
  const header = isUpdate
    ? '[UPDATED SPF DISPATCH]'
    : mode === 'urgent-dispatch'
      ? '[SPF URGENT DISPATCH]'
      : '[SPF PRIORITY PATROL]';

  const segments = [
    `${header} ${station.name}${station.division ? ` (${station.division})` : ''}.`,
  ];

  const fullLocation = [location, unit].filter(Boolean).join(', ');
  if (fullLocation) {
    if (isUpdate && previousLocation) {
      segments.push(`Corrected location: ${fullLocation} (updated from ${previousLocation}).`);
    } else {
      segments.push(`Location: ${fullLocation}.`);
    }
  }

  if (summary) {
    segments.push(`Incident: ${summary.replace(/\.$/, '')}.`);
  }

  const threatKind = readFieldKind(threat);
  if (threatKind === 'active') {
    const detail = typeof threat?.evidence === 'string' && threat.evidence.trim() ? ` (${threat.evidence.trim()})` : '';
    segments.push(`Active threat ongoing${detail}.`);
  } else if (threatKind === 'ended' || threatKind === 'denied') {
    segments.push(`Threat status: ${readFieldText(threat) ?? threatKind}.`);
  }

  const injuryKind = readFieldKind(injuries);
  if (injuryKind === 'reported') {
    const detail = typeof injuries?.evidence === 'string' && injuries.evidence.trim() ? ` (${injuries.evidence.trim()})` : '';
    segments.push(`Injuries reported${detail}.`);
  } else if (injuryKind === 'none') {
    segments.push('No injuries reported.');
  }

  if (
    callerLocation &&
    normalizeLocationComparable(callerLocation) !== normalizeLocationComparable(location ?? '')
  ) {
    segments.push(`Third-party caller at: ${callerLocation}.`);
  }

  segments.push(`Simulated ETA ~${etaMinutes} min.`);
  return segments.join(' ');
}

/**
 * Builds a complete, revision-pinned SPF dispatch submission record.
 * Deep-clones incident facts so later edits never mutate the recorded dispatch snapshot.
 */
export function buildDispatchSubmission({
  incident,
  station,
  mode,
  now = Date.now(),
  dispatchId = null,
  etaMinutes = DEFAULT_DISPATCH_ETA_MINUTES,
  enRouteDelayMs = DEFAULT_EN_ROUTE_DELAY_MS,
  arrivalDelayMs = DEFAULT_ARRIVAL_DELAY_MS,
  isUpdate = false,
  supersedesDispatchId = null,
  previousLocation = null,
  locationRevision = null,
  resolvedLocation = null,
  resolvedUnit = undefined,
} = {}) {
  if (!station || typeof station !== 'object' || !station.id || !station.name) {
    throw new Error('A verified SPF station with id and name is required to build a dispatch submission.');
  }

  const requestedAt = Number.isFinite(now) ? Math.floor(now) : Date.now();
  const safeEtaMinutes = Number.isFinite(etaMinutes) && etaMinutes > 0 ? Math.round(etaMinutes) : DEFAULT_DISPATCH_ETA_MINUTES;
  const safeEnRouteDelay = Number.isFinite(enRouteDelayMs) && enRouteDelayMs >= 0 ? Math.floor(enRouteDelayMs) : DEFAULT_EN_ROUTE_DELAY_MS;
  const safeArrivalDelay = Number.isFinite(arrivalDelayMs) && arrivalDelayMs > safeEnRouteDelay
    ? Math.floor(arrivalDelayMs)
    : Math.max(DEFAULT_ARRIVAL_DELAY_MS, safeEnRouteDelay + 1_000);

  const enRouteAt = requestedAt + safeEnRouteDelay;
  const arrivesAt = requestedAt + safeArrivalDelay;
  const resolvedMode = resolveDispatchMode(incident, mode);
  const modeLabel = DISPATCH_MODE_LABELS[resolvedMode];
  const fields = getFields(incident);

  const effective = resolveEffectiveIncidentLocation(incident);
  const location =
    typeof resolvedLocation === 'string' && resolvedLocation.trim()
      ? resolvedLocation.trim()
      : effective.location;
  const unit =
    resolvedUnit !== undefined
      ? (typeof resolvedUnit === 'string' && resolvedUnit.trim() ? resolvedUnit.trim() : null)
      : effective.unit;
  const callerLocation = readFieldText(fields.callerLocation);
  const summary = readFieldText(fields.incident ?? fields.summary);
  const evidenceKey = computeDispatchEvidenceKey(incident);
  const updatedDispatch = Boolean(isUpdate || supersedesDispatchId);

  const revision = {
    messageSequence: Number.isSafeInteger(incident?.revision?.messageSequence) ? incident.revision.messageSequence : 0,
    editSequence: Number.isSafeInteger(incident?.revision?.editSequence) ? incident.revision.editSequence : 0,
  };

  const stationRecord = {
    id: String(station.id),
    name: String(station.name),
    division: station.division ? String(station.division) : null,
    address: station.address ? String(station.address) : null,
    lat: Number.isFinite(Number(station.lat)) ? Number(station.lat) : null,
    lon: Number.isFinite(Number(station.lon)) ? Number(station.lon) : null,
    distanceKm: Number.isFinite(Number(station.distanceKm)) ? Number(station.distanceKm) : null,
    source: station.source ? String(station.source) : null,
  };

  const incidentSnapshot = {
    pinnedAt: requestedAt,
    mode: resolvedMode,
    modeLabel,
    etaMinutes: safeEtaMinutes,
    enRouteAt,
    arrivesAt,
    isUpdate: updatedDispatch,
    supersedesDispatchId: supersedesDispatchId ?? null,
    previousLocation: previousLocation ?? null,
    location,
    unit,
    callerLocation,
    summary,
    threat: cloneValue(fields.threat ?? null),
    injuries: cloneValue(fields.injuries ?? null),
    suspectOnScene: cloneValue(fields.suspectOnScene ?? null),
    weapon: cloneValue(fields.weapon ?? null),
    category: cloneValue(fields.category ?? null),
    revision,
    evidenceKey,
    locationRevision: locationRevision ?? null,
    fields: cloneValue(fields),
  };

  const submittedMessage = buildSubmittedDispatchMessage({
    station: stationRecord,
    mode: resolvedMode,
    location,
    unit,
    callerLocation,
    summary,
    threat: fields.threat,
    injuries: fields.injuries,
    etaMinutes: safeEtaMinutes,
    isUpdate: updatedDispatch,
    previousLocation,
  });

  const id =
    typeof dispatchId === 'string' && dispatchId.trim()
      ? dispatchId.trim()
      : 'dsp_' + crypto.randomBytes(8).toString('hex');

  return {
    id,
    kind: 'dispatch',
    mode: resolvedMode,
    modeLabel,
    status: 'confirmed',
    progress: 'sent',
    progressLabel: DISPATCH_PROGRESS_LABELS.sent,
    dispatched: true,
    unitCount: 1,
    isUpdate: updatedDispatch,
    supersedesDispatchId: supersedesDispatchId ?? null,
    station: stationRecord,
    incidentSnapshot,
    submittedMessage,
    guidance: null,
    etaMinutes: safeEtaMinutes,
    remainingEtaMinutes: safeEtaMinutes,
    etaLabel: `Simulated ETA ~${safeEtaMinutes} min`,
    requestedAt,
    enRouteAt,
    arrivesAt,
    updatedAt: requestedAt,
  };
}

/**
 * Pure deterministic progression for a simulated SPF dispatch action:
 * `sent` -> `en-route` (after enRouteAt / default 8s) -> `arrived` (after arrivesAt / default 60s).
 * Returns a new object with updated progress and live remaining ETA label; never mutates input.
 */
export function advanceDispatchStatus(
  action,
  now = Date.now(),
  { enRouteAfterMs = DEFAULT_EN_ROUTE_DELAY_MS, arrivesAfterMs = DEFAULT_ARRIVAL_DELAY_MS } = {},
) {
  if (!action || typeof action !== 'object') return null;

  if (isRoutineGuidanceAction(action)) {
    return {
      ...action,
      kind: 'guidance',
      progress: null,
      progressLabel: null,
      dispatched: false,
      unitCount: 0,
      etaMinutes: null,
      remainingEtaMinutes: null,
      remainingSeconds: 0,
      etaLabel: 'No emergency dispatch',
      arrived: false,
    };
  }

  const currentNow = Number.isFinite(now) ? Math.floor(now) : Date.now();
  const requestedAt = Number.isFinite(action.requestedAt) ? action.requestedAt : currentNow;
  const arrivesAt = Number.isFinite(action.arrivesAt) ? action.arrivesAt : requestedAt + arrivesAfterMs;
  const totalDurationMs = Math.max(1, arrivesAt - requestedAt);
  const rawEnRouteAt =
    Number.isFinite(action.enRouteAt)
      ? action.enRouteAt
      : Number.isFinite(action.incidentSnapshot?.enRouteAt)
        ? action.incidentSnapshot.enRouteAt
        : requestedAt + Math.min(enRouteAfterMs, Math.floor(totalDurationMs / 2));
  const enRouteAt = Math.min(rawEnRouteAt, arrivesAt);

  let progress = 'sent';
  if (currentNow >= arrivesAt) {
    progress = 'arrived';
  } else if (currentNow >= enRouteAt) {
    progress = 'en-route';
  }

  const baseEtaMinutes =
    Number.isFinite(action.etaMinutes) && action.etaMinutes > 0
      ? action.etaMinutes
      : Number.isFinite(action.incidentSnapshot?.etaMinutes) && action.incidentSnapshot.etaMinutes > 0
        ? action.incidentSnapshot.etaMinutes
        : DEFAULT_DISPATCH_ETA_MINUTES;

  const remainingMs = Math.max(0, arrivesAt - currentNow);
  const remainingSeconds = Math.ceil(remainingMs / 1_000);
  const remainingEtaMinutes =
    progress === 'arrived'
      ? 0
      : Math.max(1, Math.min(baseEtaMinutes, Math.ceil((remainingMs / totalDurationMs) * baseEtaMinutes)));

  const etaLabel =
    progress === 'arrived'
      ? 'Arrived'
      : `Simulated ETA ~${remainingEtaMinutes} min`;

  const mode = action.mode ?? action.incidentSnapshot?.mode ?? 'priority-patrol';
  const isUpdate = Boolean(action.isUpdate ?? action.incidentSnapshot?.isUpdate ?? action.supersedesDispatchId);

  return {
    ...action,
    mode,
    modeLabel: action.modeLabel ?? action.incidentSnapshot?.modeLabel ?? DISPATCH_MODE_LABELS[mode] ?? 'Priority patrol',
    isUpdate,
    supersedesDispatchId: action.supersedesDispatchId ?? action.incidentSnapshot?.supersedesDispatchId ?? null,
    dispatched: true,
    unitCount: 1,
    progress,
    progressLabel: DISPATCH_PROGRESS_LABELS[progress],
    etaMinutes: baseEtaMinutes,
    remainingEtaMinutes,
    remainingSeconds,
    etaLabel,
    enRouteAt,
    arrivesAt,
    arrived: progress === 'arrived',
    updatedAt: Math.max(action.updatedAt ?? requestedAt, currentNow),
  };
}

export const ROUTINE_SPF_GUIDANCE_STEPS = Object.freeze([
  Object.freeze({
    step: 1,
    id: 'bank-kill-switch',
    title: 'Trigger bank kill-switch / freeze account immediately',
    detail:
      'Use your banking app kill-switch or call your bank fraud hotline immediately to freeze accounts and stop further transfers.',
  }),
  Object.freeze({
    step: 2,
    id: 'spf-e-report',
    title: 'File an SPF e-Report online',
    detail:
      'Submit a police report online via the SPF e-Services portal (police.gov.sg) with bank records, screenshots, and scammer contact details.',
  }),
  Object.freeze({
    step: 3,
    id: 'scamshield-1799',
    title: 'Call 1799 ScamShield helpline for verification/support',
    detail:
      'Call the 24/7 ScamShield Helpline at 1799 for official scam verification, victim support, and next-step advice.',
  }),
]);

/**
 * Builds an Operator-approved Routine SPF Guidance (No Dispatch) record for
 * non-emergency police matters (such as suspected scams or financial fraud with no physical danger).
 * Explicitly records `dispatched: false` and `unitCount: 0`.
 */
export function buildRoutineGuidanceRecord({
  incident = null,
  guidanceType = 'scam-fraud-routine',
  notes = null,
  now = Date.now(),
  actionId = null,
} = {}) {
  const requestedAt = Number.isFinite(now) ? Math.floor(now) : Date.now();
  const fields = getFields(incident);
  const summary = readFieldText(fields.incident ?? fields.summary);
  const scamBank = readFieldText(fields.scamBank);
  const scamAmount = readFieldText(fields.scamAmount);
  const scamTransferTiming = readFieldText(fields.scamTransferTiming);
  const cleanedNotes = typeof notes === 'string' && notes.trim() ? normalizeWhitespace(notes).slice(0, 400) : null;
  const normalizedType =
    typeof guidanceType === 'string' && guidanceType.trim()
      ? guidanceType.trim().slice(0, 64)
      : 'scam-fraud-routine';

  const steps = ROUTINE_SPF_GUIDANCE_STEPS.map((item) => {
    if (item.id === 'bank-kill-switch' && scamBank) {
      return {
        ...item,
        detail: `Contact ${scamBank} immediately or trigger the ${scamBank} mobile app kill-switch to freeze accounts and block further transfers.`,
      };
    }
    return { ...item };
  });

  const guidance = {
    type: normalizedType,
    label: 'Routine SPF Guidance (No Dispatch)',
    dispatched: false,
    unitCount: 0,
    bank: scamBank,
    amount: scamAmount,
    transferTiming: scamTransferTiming,
    notes: cleanedNotes,
    steps,
  };

  const evidenceKey = computeDispatchEvidenceKey(incident);
  const revision = {
    messageSequence: Number.isSafeInteger(incident?.revision?.messageSequence) ? incident.revision.messageSequence : 0,
    editSequence: Number.isSafeInteger(incident?.revision?.editSequence) ? incident.revision.editSequence : 0,
  };

  const incidentSnapshot = {
    pinnedAt: requestedAt,
    dispatched: false,
    unitCount: 0,
    guidanceType: normalizedType,
    summary,
    scamBank,
    scamAmount,
    scamTransferTiming,
    revision,
    evidenceKey,
    fields: cloneValue(fields),
  };

  const parts = [
    '[ROUTINE SPF GUIDANCE — NO EMERGENCY DISPATCH]',
    'No emergency police unit dispatched (0 units).',
    'Next steps: 1. Trigger bank kill-switch / freeze account immediately; 2. File an SPF e-Report online; 3. Call 1799 ScamShield helpline for verification/support.',
  ];
  if (scamBank || scamAmount) {
    const context = [scamBank, scamAmount, scamTransferTiming].filter(Boolean).join(' · ');
    parts.splice(1, 0, `Reported case: ${context}.`);
  }
  if (cleanedNotes) {
    parts.push(`Operator notes: ${cleanedNotes}`);
  }

  const id =
    typeof actionId === 'string' && actionId.trim()
      ? actionId.trim()
      : 'gdn_' + crypto.randomBytes(8).toString('hex');

  return {
    id,
    kind: 'guidance',
    guidanceType: normalizedType,
    status: 'confirmed',
    progress: null,
    dispatched: false,
    unitCount: 0,
    station: null,
    incidentSnapshot,
    submittedMessage: parts.join(' '),
    guidance,
    etaMinutes: null,
    requestedAt,
    arrivesAt: null,
    updatedAt: requestedAt,
  };
}

/**
 * Guard helper for Operator approval endpoints:
 * - Returns `{ ok: true, idempotent: true, action }` when the same `decisionId` was already persisted.
 * - Rejects duplicate physical dispatches when an active dispatch already covers the current location
 *   (no post-dispatch location conflict).
 * - Permits an updated dispatch when `locationConflict` is active.
 */
export function evaluateDispatchGuard({ incident, dispatchActions = [], decisionId = null } = {}) {
  if (decisionId) {
    const existingById = dispatchActions.find((action) => action?.id === decisionId);
    if (existingById) {
      if (!isPhysicalDispatchAction(existingById)) {
        return {
          ok: false,
          status: 409,
          code: 'action_id_conflict',
          error: 'Action ID already belongs to a non-dispatch record.',
          existingAction: existingById,
          conflict: null,
        };
      }
      return {
        ok: true,
        idempotent: true,
        isUpdate: Boolean(existingById.isUpdate ?? existingById.incidentSnapshot?.isUpdate),
        existingAction: existingById,
        conflict: null,
      };
    }
  }

  const latestActive = getLatestActiveDispatch(dispatchActions);
  if (!latestActive) {
    return { ok: true, idempotent: false, isUpdate: false, existingAction: null, conflict: null };
  }

  const conflict = evaluatePostDispatchConflict(incident, dispatchActions);
  if (conflict) {
    return {
      ok: true,
      idempotent: false,
      isUpdate: true,
      supersedesDispatchId: latestActive.id,
      previousLocation: conflict.originalLocation,
      existingAction: latestActive,
      conflict,
    };
  }

  return {
    ok: false,
    status: 409,
    code: 'duplicate_dispatch',
    error: `A simulated SPF dispatch to ${latestActive.station?.name ?? 'an SPF station'} is already active for this location.`,
    existingAction: latestActive,
    conflict: null,
  };
}

/**
 * Guard helper for Routine SPF Guidance (No Dispatch) approval.
 */
export function evaluateRoutineGuidanceGuard({ dispatchActions = [], actionId = null } = {}) {
  if (actionId) {
    const existingById = dispatchActions.find((action) => action?.id === actionId);
    if (existingById) {
      if (!isRoutineGuidanceAction(existingById)) {
        return {
          ok: false,
          status: 409,
          code: 'action_id_conflict',
          error: 'Action ID already belongs to an emergency dispatch record.',
          existingAction: existingById,
        };
      }
      return { ok: true, idempotent: true, existingAction: existingById };
    }
  }

  const activeDispatch = getLatestActiveDispatch(dispatchActions);
  if (activeDispatch) {
    return {
      ok: false,
      status: 409,
      code: 'dispatch_already_active',
      error: `An emergency SPF dispatch to ${activeDispatch.station?.name ?? 'an SPF station'} is already active.`,
      existingAction: activeDispatch,
    };
  }

  const existingGuidance = getLatestRoutineGuidance(dispatchActions);
  if (existingGuidance) {
    return { ok: true, idempotent: true, existingAction: existingGuidance };
  }

  return { ok: true, idempotent: false, existingAction: null };
}

/**
 * Builds concise, authoritative `[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]`
 * messages to inject directly into the active Gemini 4 Live session.
 */
export function buildOperatorVoiceUpdate(action) {
  if (!action || typeof action !== 'object') {
    throw new Error('An approved operator action is required to build a voice update.');
  }

  if (isRoutineGuidanceAction(action)) {
    const bank = action.guidance?.bank ?? action.incidentSnapshot?.scamBank ?? null;
    const notes = action.guidance?.notes ?? null;
    const bankInstruction = bank
      ? `1) Immediately trigger the ${bank} kill-switch or call ${bank} to freeze accounts and stop further transfers;`
      : '1) Immediately trigger your bank app kill-switch or call your bank fraud hotline to freeze accounts and stop further transfers;';

    const lines = [
      '[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]',
      'Disposition: Routine SPF Guidance approved. NO emergency police unit has been dispatched.',
      `Please calmly reassure the caller and walk them through these three SPF next steps: ${bankInstruction} 2) File an SPF e-Report online at police.gov.sg with transaction details and screenshots; 3) Call the 1799 ScamShield helpline for official verification and support.`,
    ];
    if (notes) {
      lines.push(`Additional operator note: ${notes}`);
    }
    return lines.join(' ');
  }

  const stationName = action.station?.name ?? 'the nearest SPF Neighbourhood Police Centre';
  const pinnedLocation = extractPinnedLocation(action) ?? 'the reported location';
  const pinnedUnit = extractPinnedUnit(action);
  const fullLocation = [pinnedLocation, pinnedUnit].filter(Boolean).join(', ');
  const etaMinutes =
    Number.isFinite(action.etaMinutes) && action.etaMinutes > 0
      ? action.etaMinutes
      : Number.isFinite(action.incidentSnapshot?.etaMinutes) && action.incidentSnapshot.etaMinutes > 0
        ? action.incidentSnapshot.etaMinutes
        : DEFAULT_DISPATCH_ETA_MINUTES;
  const mode = action.mode ?? action.incidentSnapshot?.mode ?? 'priority-patrol';
  const modePhrase = mode === 'urgent-dispatch' ? 'urgent SPF dispatch' : 'priority SPF patrol';
  const isUpdate = Boolean(action.isUpdate ?? action.incidentSnapshot?.isUpdate ?? action.supersedesDispatchId);
  const previousLocation = action.incidentSnapshot?.previousLocation ?? null;

  if (isUpdate) {
    const changePhrase = previousLocation
      ? `updated from ${previousLocation} to the corrected address ${fullLocation}`
      : `updated to the corrected address ${fullLocation}`;
    return [
      '[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]',
      `Updated ${modePhrase} confirmed from ${stationName}, ${changePhrase}. Simulated ETA is approximately ${etaMinutes} minutes.`,
      `Calmly confirm to the caller right now that officers from ${stationName} have been redirected to ${fullLocation} (about ${etaMinutes} minutes away) and remind them to stay safe.`,
    ].join(' ');
  }

  return [
    '[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]',
    `Approved ${modePhrase} from ${stationName} to ${fullLocation}. Simulated ETA is approximately ${etaMinutes} minutes.`,
    `Calmly inform the caller right now that SPF officers from ${stationName} have been dispatched to ${fullLocation} and are expected in about ${etaMinutes} minutes. Give one brief safety reminder and stay on the line.`,
  ].join(' ');
}

/**
 * Derives the short, caller-safe `dispatchStatus` banner object for the Caller phone screen.
 */
export function buildCallerDispatchBanner(actions, conflict = null, now = Date.now()) {
  if (!Array.isArray(actions) || actions.length === 0) return null;

  const latestDispatch = getLatestActiveDispatch(actions);
  if (latestDispatch) {
    const progressed = advanceDispatchStatus(latestDispatch, now);
    const stationName = latestDispatch.station?.name ?? 'SPF Patrol';
    const pinnedLocation = extractPinnedLocation(latestDispatch);
    const isUpdate = Boolean(progressed.isUpdate);

    if (conflict) {
      return {
        id: latestDispatch.id,
        kind: 'dispatch',
        status: 'location-updating',
        progress: progressed.progress,
        headline: 'Updating SPF officers with corrected location',
        detail: `${stationName} · Confirming ${conflict.currentLocation} (~${progressed.etaMinutes} min ETA)`,
        etaMinutes: progressed.remainingEtaMinutes || progressed.etaMinutes,
        arrivesAt: progressed.arrivesAt,
        stationName,
        dispatched: true,
        unitCount: 1,
        updatedLocationPending: true,
      };
    }

    if (progressed.progress === 'arrived') {
      return {
        id: latestDispatch.id,
        kind: 'dispatch',
        status: 'arrived',
        progress: 'arrived',
        headline: 'SPF officers have arrived',
        detail: [stationName, pinnedLocation].filter(Boolean).join(' · '),
        etaMinutes: 0,
        arrivesAt: progressed.arrivesAt,
        stationName,
        dispatched: true,
        unitCount: 1,
        updatedLocationPending: false,
      };
    }

    if (progressed.progress === 'en-route') {
      return {
        id: latestDispatch.id,
        kind: 'dispatch',
        status: 'en-route',
        progress: 'en-route',
        headline: isUpdate ? 'Updated SPF dispatch en route' : 'SPF officers are en route',
        detail: `${stationName}${pinnedLocation ? ` · ${pinnedLocation}` : ''} · Simulated ETA ~${progressed.remainingEtaMinutes} min`,
        etaMinutes: progressed.remainingEtaMinutes,
        arrivesAt: progressed.arrivesAt,
        stationName,
        dispatched: true,
        unitCount: 1,
        updatedLocationPending: false,
      };
    }

    return {
      id: latestDispatch.id,
      kind: 'dispatch',
      status: 'sent',
      progress: 'sent',
      headline: isUpdate ? 'Updated SPF dispatch sent' : 'SPF dispatch sent',
      detail: `${stationName}${pinnedLocation ? ` · ${pinnedLocation}` : ''} · Simulated ETA ~${progressed.etaMinutes} min`,
      etaMinutes: progressed.etaMinutes,
      arrivesAt: progressed.arrivesAt,
      stationName,
      dispatched: true,
      unitCount: 1,
      updatedLocationPending: false,
    };
  }

  const latestGuidance = getLatestRoutineGuidance(actions);
  if (latestGuidance) {
    const bank = latestGuidance.guidance?.bank ?? latestGuidance.incidentSnapshot?.scamBank ?? null;
    const bankStep = bank ? `Trigger ${bank} kill-switch` : 'Trigger bank kill-switch';
    return {
      id: latestGuidance.id,
      kind: 'guidance',
      status: 'guidance-approved',
      progress: null,
      headline: 'SPF routine guidance (no emergency dispatch)',
      detail: `${bankStep}, file an SPF e-Report online, and call 1799 ScamShield.`,
      etaMinutes: null,
      arrivesAt: null,
      stationName: null,
      dispatched: false,
      unitCount: 0,
      updatedLocationPending: false,
    };
  }

  return null;
}
