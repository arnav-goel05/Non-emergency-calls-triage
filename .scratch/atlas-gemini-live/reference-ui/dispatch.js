const labels = {
  sent: 'Sent',
  'en-route': 'En route',
  arrived: 'Arrived',
};
const stages = Object.keys(labels);
const callerLabels = {
  sent: 'Simulated dispatch sent.',
  'en-route': 'Simulated help is en route.',
  arrived: 'Simulated help has arrived.',
};

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export function createDispatchPanel({ map, read, approve, settle, refresh }) {
  const byId = (id) => document.getElementById(id);
  const empty = byId('dispatch-empty');
  const progress = byId('dispatch-progress');
  const stationName = byId('dispatch-station');
  const steps = [...byId('dispatch-steps').children];
  const eta = byId('dispatch-eta');
  const message = byId('dispatch-message');
  const details = byId('dispatch-details');
  const announcement = byId('dispatch-announcement');
  const failure = byId('dispatch-error');
  const callerStatus = byId('caller-dispatch');
  let sessionId;
  let decision;
  let submitting;
  let accepted;
  let settling;

  function showError(text = '') {
    setText(failure, text);
    failure.hidden = !text;
  }

  function update() {
    const { snapshot, available } = read();
    if (snapshot?.id !== sessionId) {
      sessionId = snapshot?.id;
      decision = undefined;
      submitting = undefined;
      accepted = undefined;
      settling = undefined;
      details.open = false;
      showError();
    }

    const saved = snapshot?.dispatchActions?.at(-1);
    const latest = saved?.progress ? saved : accepted ?? saved;
    const status = snapshot?.dispatchStatus ?? accepted;
    const stage = status?.progress;
    const active = ['pending', 'confirmed'].includes(latest?.status);
    const remaining = Math.max(0, Math.ceil((status?.arrivesAt - Math.max(snapshot?.serverTime ?? 0, accepted?.requestedAt ?? 0)) / 1_000));
    const etaText = stage && stage !== 'arrived' ? 'Simulated ETA ' + remaining + ' s' : '';
    callerStatus.hidden = !stage;
    setText(callerStatus, callerLabels[stage] ?? '');
    map?.setStationAction(approveStation, {
      disabled: !available || active || Boolean(submitting),
      label: submitting ? 'Sending…' : active ? 'Dispatch approved' : 'Send simulated dispatch',
    });
    if (latest?.progress) {
      progress.hidden = false;
      empty.hidden = true;
      setText(stationName, latest.station.name);
      setText(eta, etaText);
      eta.hidden = !etaText;
      setText(message, latest.submittedMessage);
      for (const step of steps) {
        const isCurrent = step.dataset.progress === stage;
        step.setAttribute('aria-current', isCurrent ? 'step' : 'false');
        step.classList.toggle('reached', stages.indexOf(step.dataset.progress) <= stages.indexOf(stage));
      }
      setText(announcement, labels[stage] + ' · Simulated dispatch to ' + latest.station.name);
    } else {
      progress.hidden = true;
      empty.hidden = false;
      setText(empty, latest?.status === 'pending' ? 'Awaiting a response from the simulator.'
        : latest?.status === 'confirmed' ? 'Simulated dispatch confirmed.'
          : snapshot?.dispatchFailure ? 'Send failed. Choose a station on the map to retry.'
          : latest?.status === 'failed' ? 'The simulator could not confirm dispatch. Choose a station to try again.'
            : 'No units have been dispatched yet.');
      setText(announcement, '');
    }

    if (available && latest?.status === 'pending' && !settling && snapshot.serverTime >= latest.settleAt) {
      const attempt = { id: latest.id };
      settling = attempt;
      void settle(attempt.id).then(refresh).catch((error) => {
        if (settling === attempt) showError(error.message);
      }).finally(() => { if (settling === attempt) settling = undefined; });
    }
  }

  async function approveStation(station) {
    const { snapshot, available } = read();
    if (!available || submitting || accepted || !snapshot?.incident) return;
    const { revision } = snapshot.incident;
    const locationRevision = snapshot.incidentMapKey;
    const evidenceKey = snapshot.dispatchEvidenceKey;
    decision ??= snapshot.dispatchFailure?.command;
    if (decision?.revision.messageSequence !== revision.messageSequence
      || decision?.revision.editSequence !== revision.editSequence
      || decision?.evidenceKey !== evidenceKey
      || decision?.stationId !== station.id || decision?.locationRevision !== locationRevision) {
      decision = { id: crypto.randomUUID(), revision, locationRevision, evidenceKey, stationId: station.id };
    }
    const attempt = decision;
    submitting = attempt;
    showError();
    update();
    try {
      const { action } = await approve(attempt);
      if (submitting !== attempt) return;
      accepted = action;
      await refresh();
    } catch (error) {
      if (submitting !== attempt) return;
      if (error.status && error.status < 500) decision = undefined;
      if (!error.dispatchFailureRecorded) {
        showError(error.status ? error.message : 'Could not confirm the send. Try sending again.');
      }
      if (error.dispatchFailureRecorded || error.status === 409) await refresh();
    } finally {
      if (submitting === attempt) {
        submitting = undefined;
        update();
      }
    }
  }

  return { update };
}
