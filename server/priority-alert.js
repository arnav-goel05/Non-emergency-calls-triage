import {
  advanceDispatchStatus,
  evaluatePostDispatchConflict,
  extractPinnedLocation,
  getLatestActiveDispatch,
  getLatestRoutineGuidance,
} from './dispatch.js';

function cloneSource(source) {
  if (!source || typeof source !== 'object') return null;
  return structuredClone(source);
}

function readText(field) {
  if (!field) return null;
  if (typeof field === 'string') return field.trim() || null;
  if (typeof field === 'object') {
    const raw = field.value ?? field.text ?? '';
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  }
  return null;
}

/**
 * Deterministic single-alert selector for the Operator Priority alert banner.
 * Returns `null` or the single highest-severity active alert with NO dismiss action:
 * `{ severity: 'critical' | 'warning' | 'information', code, title, detail, source }`.
 *
 * Precedence (strict):
 * 1. critical: Post-dispatch location conflict (`location-changed-after-dispatch`)
 * 2. critical: Ongoing immediate threat with no SPF unit dispatched yet (`ongoing-threat`)
 * 3. warning:  Clarified location needed / ambiguous address (`location-needs-review`)
 * 4. warning:  Pending SPF priority patrol / dispatch proposal (`patrol-review`)
 * 5. information: Active SPF dispatch sent / en route / arrived (`dispatch-active`)
 * 6. information: Approved or proposed Routine SPF Guidance (`routine-guidance`)
 */
export function selectPriorityAlert({
  incident = null,
  dispatchActions = [],
  locationConflict,
  now = Date.now(),
} = {}) {
  const actions = Array.isArray(dispatchActions) ? dispatchActions : [];
  const fields = incident?.fields && typeof incident.fields === 'object' ? incident.fields : {};

  // Compute conflict automatically when caller omits `locationConflict`, while honoring explicit `null`.
  const conflict =
    locationConflict !== undefined
      ? locationConflict
      : evaluatePostDispatchConflict(incident, actions);

  const activeDispatch = getLatestActiveDispatch(actions);
  const latestGuidance = getLatestRoutineGuidance(actions);
  const locationField = fields.location ?? null;
  const locationNeedsReview = Boolean(
    incident?.locationNeedsReview ||
      locationField?.uncertain ||
      locationField?.needsClarification ||
      locationField?.status === 'needs-clarification',
  );

  // 1. CRITICAL: Post-dispatch location conflict (always highest priority)
  if (conflict) {
    const source =
      cloneSource(conflict.source) ??
      cloneSource(locationField?.source) ??
      (conflict.dispatchId ? { actionId: conflict.dispatchId } : null);

    const detail = locationNeedsReview
      ? `Dispatched to ${conflict.originalLocation}, now reported as uncertain (“${conflict.currentLocation}”). Clarify the exact Singapore address before sending an updated dispatch.`
      : `Dispatched to ${conflict.originalLocation}, now reported at ${conflict.currentLocation}. Select an SPF station to send an updated dispatch.`;

    return {
      severity: 'critical',
      code: 'location-changed-after-dispatch',
      title: 'Location changed after dispatch',
      detail,
      source,
    };
  }

  // 2. CRITICAL: Ongoing immediate threat when no SPF unit is dispatched yet
  const threatField = fields.threat ?? null;
  const hasOngoingThreat =
    threatField?.kind === 'active' || incident?.review === 'immediate-threat';

  if (hasOngoingThreat && !activeDispatch) {
    const threatEvidence =
      (typeof threatField?.evidence === 'string' && threatField.evidence.trim()) ||
      readText(fields.incident) ||
      'Active physical threat reported';
    const cleanEvidence = threatEvidence.replace(/\.$/, '');
    const source = cloneSource(threatField?.source) ?? cloneSource(fields.incident?.source) ?? { editId: 'threat' };
    const isPriorityPatrolProposal = incident?.proposedAction?.type === 'priority-patrol';

    return {
      severity: 'critical',
      code: 'ongoing-threat',
      title: isPriorityPatrolProposal ? 'Active incident in progress' : 'Ongoing threat',
      detail: isPriorityPatrolProposal
        ? `${cleanEvidence}. No unit dispatched yet — verify location and approve SPF dispatch.`
        : `${cleanEvidence}. No unit dispatched yet — verify location and approve urgent SPF dispatch.`,
      source,
    };
  }

  // 3. WARNING: Clarified location needed / ambiguous address (both pre-dispatch and post-dispatch)
  if (locationNeedsReview) {
    const reported = readText(locationField);
    const detail = activeDispatch
      ? reported
        ? `Active dispatch to ${activeDispatch.station?.name ?? 'SPF Patrol'}, but reported location (“${reported}”) is now uncertain. Clarify the exact Singapore address before sending an updated dispatch.`
        : `Active dispatch to ${activeDispatch.station?.name ?? 'SPF Patrol'}, but incident location is now uncertain. Clarify the exact Singapore address before sending an updated dispatch.`
      : reported
        ? `Reported location (“${reported}”) is uncertain or incomplete. Clarify the exact Singapore address before dispatching.`
        : 'Incident location is uncertain. Clarify the exact Singapore block or address before dispatching.';
    const source = cloneSource(locationField?.source) ?? null;

    return {
      severity: 'warning',
      code: 'location-needs-review',
      title: 'Location needs clarification',
      detail,
      source,
    };
  }

  // 4. WARNING: Pending SPF priority patrol / dispatch proposal (no unit dispatched yet)
  const proposal = incident?.proposedAction ?? null;
  if (
    proposal &&
    !activeDispatch &&
    (proposal.type === 'priority-patrol' || proposal.type === 'urgent-dispatch')
  ) {
    const detailBase =
      (typeof proposal.summary === 'string' && proposal.summary.trim()) ||
      (typeof proposal.reason === 'string' && proposal.reason.trim()) ||
      'Review incident details and select an SPF station on the map to dispatch.';
    const cleanDetail = detailBase.replace(/\.$/, '');

    return {
      severity: 'warning',
      code: 'patrol-review',
      title: proposal.type === 'urgent-dispatch' ? 'Urgent SPF dispatch proposed' : 'SPF priority patrol proposed',
      detail: `${cleanDetail}. Select a verified SPF station to approve dispatch.`,
      source: cloneSource(proposal.source) ?? { editId: 'proposal' },
    };
  }

  // 5. INFORMATION: Active SPF dispatch sent / en route / arrived
  if (activeDispatch) {
    const progressed = advanceDispatchStatus(activeDispatch, now);
    const stationName = activeDispatch.station?.name ?? 'SPF Patrol';
    const pinnedLocation = extractPinnedLocation(activeDispatch);

    const title =
      progressed.progress === 'arrived'
        ? 'SPF unit arrived'
        : progressed.progress === 'en-route'
          ? 'SPF dispatch en route'
          : 'SPF dispatch sent';

    const detailParts = [stationName];
    if (pinnedLocation) detailParts.push(pinnedLocation);
    if (progressed.etaLabel) detailParts.push(progressed.etaLabel);

    return {
      severity: 'information',
      code: 'dispatch-active',
      title,
      detail: detailParts.join(' · '),
      source: {
        actionId: activeDispatch.id,
        stationId: activeDispatch.station?.id ?? null,
      },
    };
  }

  // 6. INFORMATION: Approved or proposed Routine SPF Guidance (No Dispatch)
  if (latestGuidance) {
    return {
      severity: 'information',
      code: 'routine-guidance',
      title: 'Routine SPF guidance approved',
      detail:
        'No emergency unit dispatched. Caller briefed on bank kill-switch, SPF e-Report, and 1799 ScamShield.',
      source: {
        actionId: latestGuidance.id,
      },
    };
  }

  if (proposal && proposal.type === 'routine-guidance') {
    const detailBase =
      (typeof proposal.summary === 'string' && proposal.summary.trim()) ||
      (typeof proposal.reason === 'string' && proposal.reason.trim()) ||
      'Non-emergency police matter with no physical danger';
    const cleanDetail = detailBase.replace(/\.$/, '');

    return {
      severity: 'information',
      code: 'routine-guidance',
      title: 'Routine SPF guidance recommended',
      detail: `${cleanDetail}. Approve Routine SPF Guidance (No Dispatch) in Dispatch help.`,
      source: cloneSource(proposal.source) ?? { editId: 'proposal' },
    };
  }

  return null;
}
