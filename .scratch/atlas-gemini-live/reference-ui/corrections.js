const fieldNames = {
  location: 'Location', unit: 'Location', threat: 'Threat', injuries: 'Injury', callbackSafety: 'Callback safety',
};

const decisions = { acknowledge: 'Acknowledged', accept: 'Accepted reported value', retain: 'Kept verified value' };

function formatTime(value) {
  return new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

function priorRoute(correction) {
  if (!correction.dispatch) return '';
  const { location, unit, affectedValue } = correction.dispatch;
  const destination = [location, unit].filter(Boolean).join(', ');
  const route = destination ? 'Original simulated dispatch used ' + destination + '.' : 'Original simulated dispatch had no confirmed address.';
  if (['location', 'unit'].includes(correction.field)) return route;
  return route + ' Value used for this detail: ' + (affectedValue ?? 'unknown') + '.';
}

function summary(correction) {
  const { previous, incoming, proposed } = correction;
  const { role, channel, createdAt } = incoming.source;
  const author = role === 'operator' ? 'Operator' : 'Caller by ' + channel;
  return (proposed ? 'Proposed: ' : '') + (previous?.value ?? 'Unknown') + ' → ' + incoming.value
    + ' · ' + author + ' at ' + formatTime(createdAt);
}

function heading(correction) {
  return fieldNames[correction.field] + ' correction needs review';
}

export function createCorrectionPanel({ read, save }) {
  const element = (id) => document.getElementById(id);
  const notice = element('correction-notice');
  const button = element('review-correction');
  const history = element('correction-history');
  const items = element('correction-history-items');
  const dialog = element('correction-dialog');
  const done = element('decide-correction');
  const retain = element('retain-correction');
  const close = element('close-correction');
  const error = element('correction-error');
  const sourceButton = element('correction-source');
  const status = element('correction-status');
  let sessionId;
  let current;
  let opened;
  let submitting;
  let historyFingerprint;
  let announced = new Set();

  function update() {
    const { snapshot, available } = read();
    if (snapshot?.id !== sessionId) {
      sessionId = snapshot?.id;
      current = undefined;
      submitting = undefined;
      announced = new Set();
      status.textContent = '';
      history.open = false;
      if (dialog.open) dialog.close();
    }
    const corrections = snapshot?.corrections ?? [];
    current = corrections.find((correction) => correction.status === 'needs-review');
    const focused = document.activeElement === button;
    notice.hidden = !current;
    button.setAttribute('aria-disabled', String(!available));
    history.hidden = !corrections.length;
    if (current) {
      element('correction-title').textContent = heading(current);
      element('correction-summary').textContent = summary(current);
      const route = element('correction-route');
      const text = priorRoute(current);
      route.hidden = !text;
      route.textContent = text;
      if (!announced.has(current.id)) {
        status.textContent = heading(current) + '. ' + summary(current);
        announced.add(current.id);
      }
    } else if (focused && !history.hidden) {
      element('correction-history-summary').focus();
    }

    const descriptions = corrections.map((correction) => {
      const review = correction.review;
      const state = review ? decisions[review.decision] + ' at ' + formatTime(review.reviewedAt)
        : correction.status === 'needs-review' ? 'Needs review' : 'Superseded';
      return fieldNames[correction.field] + ' · ' + state + '. ' + summary(correction) + '. ' + priorRoute(correction);
    });
    const fingerprint = JSON.stringify(descriptions);
    if (fingerprint !== historyFingerprint) {
      historyFingerprint = fingerprint;
      items.replaceChildren(...descriptions.map((description) => {
        const row = document.createElement('li');
        row.textContent = description;
        return row;
      }));
    }

    if (dialog.open && opened) {
      const selected = corrections.find((correction) => correction.id === opened.id);
      const stale = selected?.status !== 'needs-review'
        || opened.revision.messageSequence !== snapshot.incident.revision.messageSequence
        || opened.revision.editSequence !== snapshot.incident.revision.editSequence;
      for (const control of [done, retain]) control.setAttribute('aria-disabled', String(!available || stale || Boolean(submitting)));
      if (stale && !submitting) {
        error.textContent = 'The case changed. Close this review and check the current correction.';
        error.hidden = false;
      }
    }
  }

  button.addEventListener('click', () => {
    if (!current || button.getAttribute('aria-disabled') === 'true') return;
    opened = { ...current, revision: read().snapshot.incident.revision };
    element('correction-dialog-title').textContent = heading(opened);
    element('correction-dialog-summary').textContent = summary(opened);
    const route = element('correction-dialog-route');
    route.textContent = priorRoute(opened);
    route.hidden = !route.textContent;
    element('correction-dialog-state').textContent = opened.proposed
      ? 'The operator-confirmed value stays in use until you accept the report.'
      : 'The current value is shown in incident details. Acknowledge that you reviewed the change.';
    sourceButton.hidden = !opened.incoming.source.messageId;
    done.textContent = opened.proposed ? 'Accept reported value' : 'Acknowledge';
    retain.hidden = !opened.proposed;
    error.hidden = true;
    dialog.showModal();
    close.focus();
    update();
  });

  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    opened = undefined;
    if (!notice.hidden) button.focus();
    else if (!history.hidden) element('correction-history-summary').focus();
  });
  sourceButton.addEventListener('click', () => {
    const turn = element('turn-' + opened?.incoming.source.messageId);
    if (!turn) return;
    dialog.close();
    requestAnimationFrame(() => {
      turn.scrollIntoView({ block: 'nearest' });
      turn.focus({ preventScroll: true });
    });
  });

  async function record(control, decision) {
    if (!opened || control.getAttribute('aria-disabled') === 'true') return;
    const attempt = opened;
    submitting = attempt;
    error.hidden = true;
    update();
    try {
      await save({ correctionId: attempt.id, revision: attempt.revision, decision });
      if (submitting === attempt) {
        if (opened === attempt) dialog.close();
        status.textContent = 'Correction review recorded.';
      }
    } catch (failure) {
      if (opened === attempt) {
        error.textContent = failure.status ? failure.message : 'The decision could not be confirmed. Try again.';
        error.hidden = false;
      }
    } finally {
      if (submitting === attempt) submitting = undefined;
      update();
    }
  }

  done.addEventListener('click', () => { void record(done, opened?.proposed ? 'accept' : 'acknowledge'); });
  retain.addEventListener('click', () => { void record(retain, 'retain'); });
  return { update };
}
