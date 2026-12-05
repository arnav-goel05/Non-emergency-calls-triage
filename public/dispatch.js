const PROGRESS_LABELS = {
  sent: 'Sent',
  'en-route': 'En route',
  arrived: 'Arrived',
};
const PROGRESS_STAGES = Object.keys(PROGRESS_LABELS);

const CALLER_FALLBACK_LABELS = {
  sent: 'SPF dispatch sent.',
  'en-route': 'SPF officers are en route.',
  arrived: 'SPF officers have arrived.',
};

const DEFAULT_ROUTINE_GUIDANCE_STEPS = [
  'Trigger bank kill-switch / freeze account immediately',
  'File an SPF e-Report online (police.gov.sg)',
  'Call 1799 ScamShield helpline for verification and support',
];

function setText(node, text) {
  if (!node) return;
  const value = text ?? '';
  if (node.textContent !== value) node.textContent = value;
}

function isPhysicalDispatch(action) {
  if (!action || typeof action !== 'object') return false;
  if (action.kind === 'guidance' || action.kind === 'routine-guidance') return false;
  if (action.dispatched === false) return false;
  return true;
}

function isRoutineGuidance(action) {
  if (!action || typeof action !== 'object') return false;
  return action.kind === 'guidance' || action.kind === 'routine-guidance' || action.dispatched === false;
}

function isActiveDispatch(action) {
  return isPhysicalDispatch(action) && ['pending', 'confirmed', 'sent', 'en-route', 'arrived'].includes(action.status);
}

function resolveMode(incident) {
  if (
    incident?.fields?.threat?.kind === 'active' ||
    incident?.review === 'immediate-threat' ||
    incident?.proposedAction?.type === 'urgent-dispatch'
  ) {
    return { mode: 'urgent-dispatch', label: 'Urgent dispatch' };
  }
  return { mode: 'priority-patrol', label: 'Priority patrol' };
}

function extractPinnedLocation(action) {
  const snap = action?.incidentSnapshot;
  if (!snap || typeof snap !== 'object') return null;
  const loc = snap.location ?? snap.fields?.location?.value ?? null;
  const unit = snap.unit ?? snap.fields?.unit?.value ?? null;
  return [loc, unit].filter(Boolean).join(', ') || null;
}

function computeProgress(action, nowMs) {
  if (!action) return { stage: null, etaText: '' };
  const requestedAt = Number.isFinite(action.requestedAt) ? action.requestedAt : nowMs;
  const arrivesAt = Number.isFinite(action.arrivesAt) ? action.arrivesAt : requestedAt + 60_000;
  const totalMs = Math.max(1, arrivesAt - requestedAt);
  const enRouteAt = Number.isFinite(action.enRouteAt)
    ? action.enRouteAt
    : Number.isFinite(action.incidentSnapshot?.enRouteAt)
      ? action.incidentSnapshot.enRouteAt
      : requestedAt + Math.min(8_000, Math.floor(totalMs / 2));

  let computedStage = 'sent';
  if (nowMs >= arrivesAt) computedStage = 'arrived';
  else if (nowMs >= enRouteAt) computedStage = 'en-route';

  const serverStage = PROGRESS_STAGES.includes(action.progress) ? action.progress : null;
  const stage =
    serverStage && PROGRESS_STAGES.indexOf(serverStage) > PROGRESS_STAGES.indexOf(computedStage)
      ? serverStage
      : computedStage;

  if (stage === 'arrived') {
    return { stage, etaText: 'Arrived' };
  }

  const baseEtaMinutes =
    Number.isFinite(action.etaMinutes) && action.etaMinutes > 0
      ? action.etaMinutes
      : Number.isFinite(action.incidentSnapshot?.etaMinutes) && action.incidentSnapshot.etaMinutes > 0
        ? action.incidentSnapshot.etaMinutes
        : 5;
  const remainingMs = Math.max(0, arrivesAt - nowMs);
  const remainingMinutes = Math.max(1, Math.min(baseEtaMinutes, Math.ceil((remainingMs / totalMs) * baseEtaMinutes)));
  return { stage, etaText: `Simulated ETA ~${remainingMinutes} min` };
}

function ensureElement(parent, id, tag, className, insertBeforeNode = null) {
  const existing = document.getElementById(id);
  if (existing) return existing;
  if (!parent) return null;
  const el = document.createElement(tag);
  el.id = id;
  if (className) el.className = className;
  if (insertBeforeNode && insertBeforeNode.parentElement === parent) {
    parent.insertBefore(el, insertBeforeNode);
  } else {
    parent.append(el);
  }
  return el;
}

export function createDispatchPanel({
  map,
  read,
  approveDispatch,
  approve,
  approveGuidance,
  refresh,
} = {}) {
  const submitDispatch = approveDispatch ?? approve;
  const byId = (id) => document.getElementById(id);

  const empty = byId('dispatch-empty');
  const progress = byId('dispatch-progress');
  const panel = progress?.closest('.dispatch-panel') ?? empty?.closest('.dispatch-panel') ?? null;
  const stationName = byId('dispatch-station');
  const steps = [...(byId('dispatch-steps')?.children ?? [])];
  const eta = byId('dispatch-eta');
  const message = byId('dispatch-message');
  const details = byId('dispatch-details');
  const announcement = byId('dispatch-announcement');
  const failure = byId('dispatch-error');
  const callerStatus = byId('caller-dispatch');

  // Enhance the Dispatch help panel with conflict, pinned-location, history, and Routine SPF Guidance UI.
  const conflictBox = ensureElement(panel, 'dispatch-conflict', 'div', 'dispatch-conflict', progress);
  if (conflictBox && !conflictBox.children.length) {
    conflictBox.hidden = true;
    conflictBox.setAttribute('role', 'alert');
    const conflictHeading = document.createElement('strong');
    conflictHeading.id = 'dispatch-conflict-title';
    conflictHeading.textContent = 'Location changed after dispatch';
    const conflictDetail = document.createElement('p');
    conflictDetail.id = 'dispatch-conflict-detail';
    const conflictPrompt = document.createElement('p');
    conflictPrompt.id = 'dispatch-conflict-prompt';
    conflictPrompt.className = 'dispatch-conflict-prompt';
    conflictPrompt.textContent = 'Select station to send updated dispatch';
    conflictBox.append(conflictHeading, conflictDetail, conflictPrompt);
  }
  const conflictDetail = byId('dispatch-conflict-detail');
  const conflictPrompt = byId('dispatch-conflict-prompt');

  const summaryRow = stationName?.parentElement ?? null;
  const modeBadge = ensureElement(summaryRow, 'dispatch-mode-badge', 'span', 'dispatch-mode-badge', eta);
  if (modeBadge) modeBadge.hidden = true;

  const pinnedLocationNote = ensureElement(details, 'dispatch-pinned-location', 'p', 'dispatch-pinned-location', message);
  if (pinnedLocationNote) pinnedLocationNote.hidden = true;

  const historyList = ensureElement(progress, 'dispatch-history', 'ul', 'dispatch-history');
  if (historyList) historyList.hidden = true;

  const guidanceBox = ensureElement(panel, 'dispatch-guidance', 'div', 'dispatch-guidance', announcement);
  if (guidanceBox && !guidanceBox.children.length) {
    guidanceBox.hidden = true;
    const header = document.createElement('div');
    header.className = 'dispatch-guidance-header';
    const title = document.createElement('strong');
    title.id = 'dispatch-guidance-title';
    title.textContent = 'Routine SPF Guidance (No Dispatch)';
    const badge = document.createElement('span');
    badge.id = 'dispatch-guidance-badge';
    badge.className = 'dispatch-no-unit-badge';
    badge.textContent = 'No emergency unit dispatched';
    header.append(title, badge);

    const statusLine = document.createElement('p');
    statusLine.id = 'dispatch-guidance-status';
    statusLine.className = 'dispatch-guidance-status';

    const stepsList = document.createElement('ol');
    stepsList.id = 'dispatch-guidance-steps';
    stepsList.className = 'dispatch-guidance-steps';

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'dispatch-guidance-approve';
    button.className = 'secondary dispatch-guidance-btn';
    button.textContent = 'Approve SPF guidance (No dispatch)';

    guidanceBox.append(header, statusLine, stepsList, button);
  }

  const guidanceBadge = byId('dispatch-guidance-badge');
  const guidanceStatus = byId('dispatch-guidance-status');
  const guidanceStepsList = byId('dispatch-guidance-steps');
  const guidanceButton = byId('dispatch-guidance-approve');

  let sessionId;
  let decision;
  let submittingDispatch;
  let acceptedDispatch;
  let guidanceDecision;
  let submittingGuidance;
  let acceptedGuidance;
  let lastRenderedGuidanceStepsKey = '';
  let lastRenderedHistoryKey = '';

  function showError(text = '') {
    if (!failure) return;
    setText(failure, text);
    failure.hidden = !text;
  }

  function renderGuidanceSteps(stepsData) {
    if (!guidanceStepsList) return;
    const stripLeadingNumber = (text) => String(text ?? '').replace(/^\s*\d+[.)]\s+/, '').trim();
    const items = Array.isArray(stepsData) && stepsData.length > 0
      ? stepsData
          .map((item) => stripLeadingNumber(typeof item === 'string' ? item : item?.title ?? ''))
          .filter(Boolean)
      : DEFAULT_ROUTINE_GUIDANCE_STEPS;
    const key = JSON.stringify(items);
    if (key === lastRenderedGuidanceStepsKey) return;
    lastRenderedGuidanceStepsKey = key;
    guidanceStepsList.replaceChildren(
      ...items.map((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
      }),
    );
  }

  function renderPreviousDispatches(previousDispatches) {
    if (!historyList) return;
    if (!previousDispatches.length) {
      historyList.hidden = true;
      if (lastRenderedHistoryKey !== '') {
        lastRenderedHistoryKey = '';
        historyList.replaceChildren();
      }
      return;
    }
    const entries = previousDispatches.map((action) => {
      const station = action.station?.name ?? 'SPF Patrol';
      const loc = extractPinnedLocation(action) ?? 'Original location';
      return `Previous dispatch preserved: ${station} · ${loc}`;
    });
    const key = JSON.stringify(entries);
    historyList.hidden = false;
    if (key === lastRenderedHistoryKey) return;
    lastRenderedHistoryKey = key;
    historyList.replaceChildren(
      ...entries.map((line) => {
        const li = document.createElement('li');
        li.textContent = line;
        return li;
      }),
    );
  }

  function updateCallerBanner(snapshot, latestDispatch, latestGuidance, stage) {
    if (!callerStatus) return;
    const banner = snapshot?.dispatchStatus ?? null;
    if (banner?.headline) {
      const text = banner.detail ? `${banner.headline} — ${banner.detail}` : banner.headline;
      callerStatus.hidden = false;
      callerStatus.dataset.kind = banner.kind ?? '';
      callerStatus.dataset.status = banner.status ?? '';
      setText(callerStatus, text);
      return;
    }

    if (latestGuidance && !latestDispatch) {
      callerStatus.hidden = false;
      callerStatus.dataset.kind = 'guidance';
      callerStatus.dataset.status = 'guidance-approved';
      setText(
        callerStatus,
        'SPF routine guidance (no emergency dispatch) — Trigger bank kill-switch, file an SPF e-Report online, and call 1799 ScamShield.',
      );
      return;
    }

    if (stage) {
      callerStatus.hidden = false;
      callerStatus.dataset.kind = 'dispatch';
      callerStatus.dataset.status = stage;
      setText(callerStatus, CALLER_FALLBACK_LABELS[stage] ?? '');
      return;
    }

    callerStatus.hidden = true;
    callerStatus.dataset.kind = '';
    callerStatus.dataset.status = '';
    setText(callerStatus, '');
  }

  function update() {
    const { snapshot, available } = read ? read() : { snapshot: null, available: false };

    if (snapshot?.id !== sessionId) {
      sessionId = snapshot?.id;
      decision = undefined;
      submittingDispatch = undefined;
      acceptedDispatch = undefined;
      guidanceDecision = undefined;
      submittingGuidance = undefined;
      acceptedGuidance = undefined;
      if (details) details.open = false;
      showError();
    }

    const actions = Array.isArray(snapshot?.dispatchActions) ? snapshot.dispatchActions : [];
    const physicalDispatches = actions.filter(isActiveDispatch);
    const savedLatestDispatch = physicalDispatches.at(-1) ?? null;

    if (acceptedDispatch && physicalDispatches.some((action) => action.id === acceptedDispatch.id)) {
      acceptedDispatch = undefined;
    }

    const latestDispatch =
      acceptedDispatch && (acceptedDispatch.requestedAt ?? 0) >= (savedLatestDispatch?.requestedAt ?? 0)
        ? acceptedDispatch
        : savedLatestDispatch;

    const savedLatestGuidance = [...actions].reverse().find(isRoutineGuidance) ?? null;
    const latestGuidance = savedLatestGuidance ?? acceptedGuidance ?? null;
    if (savedLatestGuidance && acceptedGuidance && savedLatestGuidance.id === acceptedGuidance.id) {
      acceptedGuidance = undefined;
    }

    const conflict = snapshot?.locationConflict ?? null;
    const locationNeedsReview = Boolean(
      snapshot?.incident?.locationNeedsReview ||
        snapshot?.incident?.fields?.location?.uncertain ||
        snapshot?.incident?.fields?.location?.needsClarification ||
        snapshot?.incident?.fields?.location?.status === 'needs-clarification',
    );
    const hasActiveDispatch = Boolean(latestDispatch);
    const closed = Boolean(snapshot?.incidentClosed);
    const { label: modeLabel } = resolveMode(snapshot?.incident);
    const nowMs = Math.max(snapshot?.serverTime ?? 0, latestDispatch?.requestedAt ?? 0) || Date.now();
    const { stage, etaText } = latestDispatch ? computeProgress(latestDispatch, nowMs) : { stage: null, etaText: '' };

    // Wire clickable SPF NPC station button on OneMap tooltip.
    const optimisticCoversConflict = Boolean(
      acceptedDispatch && conflict && acceptedDispatch.supersedesDispatchId === conflict.dispatchId,
    );
    const stationActionLocked =
      !available ||
      closed ||
      Boolean(submittingDispatch) ||
      (hasActiveDispatch && !conflict) ||
      optimisticCoversConflict;

    const stationActionLabel = submittingDispatch
      ? 'Sending…'
      : conflict
        ? `Send updated dispatch · ${modeLabel}`
        : hasActiveDispatch
          ? 'Dispatch approved'
          : `Send simulated dispatch · ${modeLabel}`;

    map?.setStationAction?.(approveStation, {
      disabled: stationActionLocked,
      label: stationActionLabel,
    });

    // Update Caller phone banner.
    updateCallerBanner(snapshot, latestDispatch, latestGuidance, stage);

    // Post-dispatch location conflict banner (keeps original dispatch intact underneath).
    if (conflictBox) {
      conflictBox.hidden = !conflict;
      if (conflict) {
        setText(
          conflictDetail,
          `Original: ${conflict.originalLocation} → Updated: ${conflict.currentLocation}`,
        );
        setText(
          conflictPrompt,
          locationNeedsReview
            ? 'Clarify exact Singapore address before sending an updated dispatch'
            : 'Select station to send updated dispatch',
        );
      }
    }

    // Active SPF dispatch progress rendering.
    if (latestDispatch && progress) {
      progress.hidden = false;
      if (empty) empty.hidden = true;

      setText(stationName, latestDispatch.station?.name ?? 'SPF Patrol');
      const dispatchModeLabel =
        latestDispatch.modeLabel ??
        latestDispatch.incidentSnapshot?.modeLabel ??
        (latestDispatch.mode === 'urgent-dispatch' ? 'Urgent dispatch' : 'Priority patrol');
      const isUpdated = Boolean(latestDispatch.isUpdate ?? latestDispatch.incidentSnapshot?.isUpdate);
      if (modeBadge) {
        modeBadge.hidden = false;
        setText(modeBadge, isUpdated ? `${dispatchModeLabel} · Updated` : dispatchModeLabel);
      }

      const displayEta = snapshot?.dispatchStatus?.kind === 'dispatch' && snapshot.dispatchStatus.progress === stage && stage === 'arrived'
        ? 'Arrived'
        : etaText;
      setText(eta, displayEta);
      if (eta) eta.hidden = !displayEta;

      const pinnedLoc = extractPinnedLocation(latestDispatch);
      if (pinnedLocationNote) {
        pinnedLocationNote.hidden = !pinnedLoc;
        setText(pinnedLocationNote, pinnedLoc ? `Pinned incident location: ${pinnedLoc}` : '');
      }

      setText(message, latestDispatch.submittedMessage ?? '');

      for (const step of steps) {
        const isCurrent = step.dataset.progress === stage;
        step.setAttribute('aria-current', isCurrent ? 'step' : 'false');
        step.classList.toggle(
          'reached',
          stage ? PROGRESS_STAGES.indexOf(step.dataset.progress) <= PROGRESS_STAGES.indexOf(stage) : false,
        );
      }

      renderPreviousDispatches(physicalDispatches.slice(0, -1));
      setText(
        announcement,
        `${PROGRESS_LABELS[stage] ?? 'Sent'} · Simulated dispatch to ${latestDispatch.station?.name ?? 'SPF Patrol'}${pinnedLoc ? ` (${pinnedLoc})` : ''}`,
      );
    } else {
      if (progress) progress.hidden = true;
      renderPreviousDispatches([]);
      if (empty) {
        empty.hidden = Boolean(latestGuidance);
        setText(
          empty,
          latestGuidance
            ? ''
            : snapshot?.incident?.proposedAction?.type === 'routine-guidance'
              ? 'Non-emergency police matter — no emergency unit required.'
              : 'No units have been dispatched yet.',
        );
      }
      if (!latestGuidance) {
        setText(announcement, '');
      }
    }

    // Routine SPF Guidance (No Dispatch) approval card when no physical dispatch is active.
    if (guidanceBox) {
      if (hasActiveDispatch) {
        guidanceBox.hidden = true;
      } else {
        const incident = snapshot?.incident ?? null;
        const proposedType = incident?.proposedAction?.type ?? null;
        const isOngoingThreat =
          incident?.fields?.threat?.kind === 'active' || incident?.review === 'immediate-threat';
        const isActiveOrPropertyCategory =
          incident?.fields?.category?.kind === 'active-threat' ||
          incident?.fields?.category?.kind === 'property-crime';
        const isScamCategory =
          incident?.fields?.category?.kind === 'scam-fraud' || Boolean(incident?.fields?.scamBank);
        const hasIncidentData = Boolean(
          incident?.fields?.incident ||
            incident?.fields?.category ||
            incident?.fields?.scamBank ||
            incident?.proposedAction,
        );
        const recommended = Boolean(
          latestGuidance ||
            proposedType === 'routine-guidance' ||
            isScamCategory ||
            (hasIncidentData &&
              !isOngoingThreat &&
              !isActiveOrPropertyCategory &&
              proposedType !== 'urgent-dispatch' &&
              proposedType !== 'priority-patrol'),
        );

        guidanceBox.hidden = !snapshot || !recommended;
        guidanceBox.dataset.state = latestGuidance ? 'approved' : 'available';
        guidanceBox.dataset.recommended = recommended ? 'true' : 'false';
        guidanceBox.classList.toggle('is-recommended', recommended);
        guidanceBox.classList.toggle('is-approved', Boolean(latestGuidance));

        setText(guidanceBadge, 'No emergency unit dispatched');
        renderGuidanceSteps(latestGuidance?.guidance?.steps ?? null);

        if (latestGuidance) {
          setText(
            guidanceStatus,
            'Approved · No emergency unit dispatched (0 units). Caller briefed on SPF next steps.',
          );
          if (guidanceButton) {
            guidanceButton.hidden = true;
            guidanceButton.disabled = true;
          }
          setText(
            announcement,
            'Routine SPF guidance approved. No emergency unit dispatched.',
          );
        } else {
          setText(
            guidanceStatus,
            recommended
              ? 'Recommended for non-emergency police matters (e.g. suspected scam / fraud with no physical danger). Approving briefs the caller without dispatching a patrol unit.'
              : 'For non-emergency police matters with no physical danger. Approving sends SPF next steps without dispatching a patrol unit.',
          );
          if (guidanceButton) {
            guidanceButton.hidden = false;
            guidanceButton.disabled = !available || closed || Boolean(submittingGuidance) || !approveGuidance;
            setText(
              guidanceButton,
              submittingGuidance ? 'Approving guidance…' : 'Approve SPF guidance (No dispatch)',
            );
          }
        }
      }
    }
  }

  async function approveStation(station) {
    const { snapshot, available } = read ? read() : { snapshot: null, available: false };
    if (!available || !submitDispatch || submittingDispatch || !snapshot?.incident || !station?.id) return;

    const actions = Array.isArray(snapshot.dispatchActions) ? snapshot.dispatchActions : [];
    const hasActiveDispatch = actions.some(isActiveDispatch);
    const conflict = snapshot.locationConflict ?? null;
    if ((hasActiveDispatch || acceptedDispatch) && !conflict) return;

    const { revision } = snapshot.incident;
    const locationRevision = snapshot.incidentMapKey ?? null;
    const evidenceKey = snapshot.dispatchEvidenceKey ?? null;
    const { mode } = resolveMode(snapshot.incident);
    const conflictDispatchId = conflict?.dispatchId ?? null;

    if (
      !decision ||
      decision.revision?.messageSequence !== revision?.messageSequence ||
      decision.revision?.editSequence !== revision?.editSequence ||
      decision.evidenceKey !== evidenceKey ||
      decision.stationId !== station.id ||
      decision.locationRevision !== locationRevision ||
      decision.conflictDispatchId !== conflictDispatchId ||
      decision.mode !== mode
    ) {
      decision = {
        id: 'dsp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16),
        revision,
        locationRevision,
        evidenceKey,
        stationId: station.id,
        mode,
        conflictDispatchId,
      };
    }

    const attempt = decision;
    submittingDispatch = attempt;
    showError();
    update();

    try {
      const response = await submitDispatch(attempt);
      if (submittingDispatch !== attempt) return;
      acceptedDispatch = response?.action ?? response?.dispatch ?? null;
      decision = undefined;
      if (typeof refresh === 'function') await refresh(response?.snapshot);
    } catch (error) {
      if (submittingDispatch !== attempt) return;
      if (error?.status && error.status < 500) decision = undefined;
      showError(error?.status ? error.message : 'Could not confirm SPF dispatch. Please try again.');
      if (error?.status === 409 && typeof refresh === 'function') {
        await refresh();
      }
    } finally {
      if (submittingDispatch === attempt) {
        submittingDispatch = undefined;
        update();
      }
    }
  }

  async function handleApproveGuidance() {
    const { snapshot, available } = read ? read() : { snapshot: null, available: false };
    if (!available || !approveGuidance || submittingGuidance || acceptedGuidance || !snapshot) return;

    const actions = Array.isArray(snapshot.dispatchActions) ? snapshot.dispatchActions : [];
    if (actions.some(isActiveDispatch) || actions.some(isRoutineGuidance)) return;

    const revision = snapshot.incident?.revision ?? { messageSequence: 0, editSequence: 0 };
    const evidenceKey = snapshot.dispatchEvidenceKey ?? null;
    const guidanceType =
      snapshot.incident?.fields?.category?.kind === 'scam-fraud' ? 'scam-fraud-routine' : 'routine-spf-guidance';

    if (
      !guidanceDecision ||
      guidanceDecision.evidenceKey !== evidenceKey ||
      guidanceDecision.revision?.editSequence !== revision.editSequence
    ) {
      guidanceDecision = {
        id: 'gdn_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16),
        guidanceType,
        revision,
        evidenceKey,
      };
    }

    const attempt = guidanceDecision;
    submittingGuidance = attempt;
    showError();
    update();

    try {
      const response = await approveGuidance(attempt);
      if (submittingGuidance !== attempt) return;
      acceptedGuidance = response?.action ?? response?.guidance ?? null;
      guidanceDecision = undefined;
      if (typeof refresh === 'function') await refresh(response?.snapshot);
    } catch (error) {
      if (submittingGuidance !== attempt) return;
      if (error?.status && error.status < 500) guidanceDecision = undefined;
      showError(error?.status ? error.message : 'Could not record routine SPF guidance. Please try again.');
      if (error?.status === 409 && typeof refresh === 'function') {
        await refresh();
      }
    } finally {
      if (submittingGuidance === attempt) {
        submittingGuidance = undefined;
        update();
      }
    }
  }

  guidanceButton?.addEventListener('click', () => {
    void handleApproveGuidance();
  });

  return {
    update,
    approveStation,
    approveGuidance: handleApproveGuidance,
  };
}
