export function createReferralPanel({ read, approve, announce }) {
  const panel = document.getElementById('referral-panel');
  const title = document.getElementById('referral-title');
  const message = document.getElementById('referral-message');
  const source = document.getElementById('referral-source');
  const approval = document.getElementById('referral-approve');
  const conflictRow = document.getElementById('referral-conflict');
  const conflict = document.getElementById('referral-acknowledge');
  const error = document.getElementById('referral-error');
  const handoff = document.getElementById('referral-handoff');
  const handoffDetail = document.getElementById('referral-handoff-detail');
  let currentKey;
  let request;
  let pending;
  let completed;
  let lastTitle;

  function showError(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }

  function update() {
    const { snapshot, available } = read();
    const proposal = snapshot?.referrals?.[0];
    const saved = snapshot?.referralActions ?? [];
    const latest = saved.at(-1);
    const approved = Boolean(proposal && (saved.some((action) => action.proposalKey === proposal.key)
      || (completed?.sessionId === snapshot.id && completed?.proposalKey === proposal.key)));
    const reviewKey = proposal && JSON.stringify([snapshot.id, proposal.key, snapshot.incident.revision]);
    panel.hidden = !proposal && !latest;
    handoff.hidden = proposal?.id !== 'scdf-handoff' || approved;
    if (reviewKey !== currentKey) {
      currentKey = reviewKey;
      request = undefined;
      conflict.checked = false;
      showError();
    }
    if (!handoff.hidden) {
      const details = [proposal.services.join(' and ') + ' assistance',
        proposal.policeConcern && 'Police concern remains active',
        proposal.locationNeedsReview && 'Address or landmark needed'].filter(Boolean).join(' · ');
      if (handoffDetail.textContent !== details) handoffDetail.textContent = details;
    }
    if (panel.hidden) {
      lastTitle = undefined;
      return;
    }

    const approvalText = proposal?.id === 'scdf-handoff' ? 'Approve simulated handoff' : 'Approve and send';
    const heading = proposal?.label ?? 'Last recommendation approved';
    if (heading !== lastTitle && proposal) announce('Suggested next step. ' + heading + '.');
    lastTitle = heading;
    if (title.textContent !== heading) title.textContent = heading;
    const preview = proposal?.message ?? latest?.messageText ?? '';
    if (message.textContent !== preview) message.textContent = preview;
    source.hidden = !proposal?.sources.length;
    if (proposal?.sources.length) source.href = proposal.sources[0];
    conflictRow.hidden = !proposal?.policeConcern || approved;
    approval.hidden = !proposal;
    approval.textContent = approved ? 'Recommendation sent' : pending ? 'Sending…' : approvalText;
    approval.setAttribute('aria-disabled', String(!available || approved || Boolean(pending)
      || Boolean(proposal?.policeConcern && !conflict.checked)));
  }

  conflict.addEventListener('change', update);
  approval.addEventListener('click', async () => {
    const { snapshot } = read();
    const proposal = snapshot?.referrals?.[0];
    if (approval.getAttribute('aria-disabled') === 'true' || !proposal) return;
    if (!request || request.acknowledgePoliceConcern !== conflict.checked) {
      request = {
        id: crypto.randomUUID(), proposalId: proposal.id, revision: snapshot.incident.revision,
        acknowledgePoliceConcern: conflict.checked,
      };
    }

    const attempt = request;
    const sessionId = snapshot.id;
    pending = attempt;
    showError();
    update();
    try {
      const { action } = await approve(attempt);
      if (read().snapshot?.id === sessionId) {
        completed = { sessionId, proposalKey: action.proposalKey };
        announce('Operator recommendation sent.');
      }
    } catch (failure) {
      if (request === attempt) {
        if (failure.status && failure.status < 500) request = undefined;
        showError(failure.message);
      }
    } finally {
      if (pending === attempt) pending = undefined;
      update();
    }
  });

  return { update };
}
