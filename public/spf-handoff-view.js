import { createSpfHandoffPeer } from './spf-handoff.js';

const statusLabels = {
  waiting: 'Waiting for a human operator',
  connecting: 'Connecting operator audio',
  connected: 'Operator connected',
  missed: 'No operator answered',
  failed: 'Operator audio could not connect',
  disconnected: 'Handoff disconnected',
  completed: 'Call ended after handoff',
};

function createNode(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function installSpfHandoffView({
  role, getRole = () => role, request, subscribe, callerVoice, onAnswering, hasScenarioCaller = () => false,
}) {
  const callerMode = role === 'caller';
  const status = document.getElementById(callerMode ? 'caller-dispatch' : 'handoff-status');
  const actions = document.getElementById('handoff-actions');
  if (!status || !callerMode && !actions) return () => {};
  const audio = callerMode ? document.getElementById('operator-audio') : createNode('audio');
  if (!audio) return () => {};
  if (!callerMode) {
    audio.hidden = true;
    audio.playsInline = true;
    actions.after(audio);
  }
  const detail = createNode('div');
  if (callerMode) status.after(detail);
  detail.hidden = true;
  let sessionId;
  let peer;
  let snapshot;
  let handoff;
  let displayedKey;
  let answerError;
  let answering = false;

  function displayOnly() {
    if (!snapshot?.scenario) return false;
    return callerMode || snapshot.scenario.id !== 'unclear-call' || snapshot.scenario.status !== 'completed' ||
      snapshot.handoff?.priority !== 'ordinary' || !hasScenarioCaller();
  }

  function render() {
    const label = handoff && statusLabels[handoff.status];
    status.hidden = callerMode && !label;
    detail.hidden = !label;
    if (callerMode) {
      status.textContent = label
        ? (handoff.status === 'connecting' ? statusLabels.waiting : label)
        : '';
      detail.textContent = handoff?.fallback?.display ?? '';
      return;
    }

    const key = JSON.stringify([handoff?.transferId, handoff?.status, answerError, answering, displayOnly()]);
    status.textContent = label ? `${handoff.priority === 'urgent' ? 'Urgent' : 'Ordinary'} · ${label}` : '';
    if (key === displayedKey) return;
    displayedKey = key;
    actions.replaceChildren();
    actions.hidden = (handoff?.status !== 'waiting' || displayOnly()) && !answerError;
    if (!label) return;
    if (handoff.status === 'waiting' && !displayOnly()) {
      const answer = createNode('button', 'Answer call', 'primary');
      answer.type = 'button';
      answer.disabled = answering;
      answer.addEventListener('click', async () => {
        const current = peer;
        answering = true;
        onAnswering?.(true);
        answerError = undefined;
        answer.disabled = true;
        try {
          await current.answer();
        } catch (error) {
          if (current === peer) answerError = error.message;
        } finally {
          if (current === peer) {
            answering = false;
            onAnswering?.(false);
            render();
          }
        }
      });
      actions.append(answer);
    }
    if (answerError) {
      const error = createNode('p', answerError);
      error.setAttribute('role', 'alert');
      actions.append(error);
    }
  }

  function releasePeer() {
    peer?.close();
    peer = undefined;
    if (answering) onAnswering?.(false);
    answering = false;
    answerError = undefined;
  }

  function onSnapshot(event) {
    if (getRole() !== role) return;
    snapshot = event.detail;
    if (snapshot.id !== sessionId) {
      releasePeer();
      sessionId = snapshot.id;
    }
    // The unclear scenario becomes answerable only after the handoff notice.
    const live = snapshot.state !== 'review' && snapshot.state !== 'reset';
    if (live && sessionId && !peer && !displayOnly()) {
      peer = createSpfHandoffPeer({
        role, request, subscribe, audio,
        microphone: () => callerVoice?.microphone(),
        onCutoff: confirmation => callerVoice?.finishReplay(confirmation),
        onDiagnostic: detail => document.dispatchEvent(new CustomEvent('spf-handoff-media', { detail })),
        onState: state => {
          handoff = state;
          render();
        },
      });
    }
    const currentHandoff = snapshot.handoff?.transferId ? snapshot.handoff : null;
    if (live && peer && !displayOnly()) peer.update(currentHandoff);
    else {
      releasePeer();
      handoff = currentHandoff;
      render();
    }
  }

  const unsubscribeState = callerMode ? subscribe('spf-handoff', state => peer?.update(state)) : null;
  function onReset() {
    releasePeer();
    sessionId = undefined;
    snapshot = undefined;
    handoff = undefined;
    render();
  }

  function onView(event) {
    if (event.detail !== role) onReset();
  }

  function onPageHide() {
    peer?.disconnect();
    releasePeer();
  }

  document.addEventListener('spf-snapshot', onSnapshot);
  document.addEventListener('spf-reset', onReset);
  document.addEventListener('spf-view', onView);
  window.addEventListener('pagehide', onPageHide);
  return () => {
    releasePeer();
    unsubscribeState?.();
    document.removeEventListener('spf-snapshot', onSnapshot);
    document.removeEventListener('spf-reset', onReset);
    document.removeEventListener('spf-view', onView);
    window.removeEventListener('pagehide', onPageHide);
  };
}
