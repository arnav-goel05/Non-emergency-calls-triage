import { createSpfHandoffPeer } from './spf-handoff.js';

const statusLabels = {
  waiting: 'Waiting for a human operator',
  connecting: 'Connecting operator audio',
  connected: 'Operator connected',
  missed: 'No operator answered',
  failed: 'Operator audio could not connect',
  disconnected: 'Handoff disconnected',
};

function createNode(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function installSpfHandoffView({
  role, getRole = () => role, request, subscribe, callerVoice, highlightFragments, onAnswering,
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
  status.after(detail);
  detail.hidden = true;
  let sessionId;
  let peer;
  let snapshot;
  let handoff;
  let displayedKey;
  let answerError;
  let answering = false;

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

    const anchors = handoff?.evidence?.length ? handoff.evidence : (handoff?.evidenceIds ?? []).map(eventId => ({ eventId }));
    const evidence = anchors.flatMap(anchor => {
      const fragment = snapshot?.transcript?.find(item => item.eventId === anchor.eventId && item.speaker === 'caller');
      return fragment ? [fragment.text.slice(anchor.start, anchor.end)] : [];
    });
    const key = JSON.stringify([handoff, evidence, answerError, answering]);
    status.textContent = label ? `${handoff.priority === 'urgent' ? 'Urgent' : 'Ordinary'} · ${label}` : 'No handoff requested.';
    if (key === displayedKey) return;
    displayedKey = key;
    detail.replaceChildren();
    actions.replaceChildren();
    if (!label) return;
    if (handoff.reason) detail.append(createNode('p', handoff.reason));
    if (evidence.length) {
      const excerpt = createNode('button', `“${evidence.join('').trim()}”`, 'secondary');
      excerpt.type = 'button';
      excerpt.addEventListener('click', () => highlightFragments?.(anchors));
      detail.append(excerpt);
    }
    if (handoff.source?.url) {
      const link = createNode('a', handoff.source.name);
      link.href = handoff.source.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      const source = createNode('p');
      source.append(link);
      detail.append(source);
    }
    if (handoff.fallback?.display) detail.append(createNode('p', handoff.fallback.display));
    if (handoff.status === 'waiting') {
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
      if (sessionId) {
        peer = createSpfHandoffPeer({
          role, request, subscribe, audio,
          microphone: () => callerVoice?.microphone(),
          onTakeover: () => {
            if (callerMode) {
              callerVoice?.finishReplay();
              callerVoice?.closeProvider();
            }
          },
          onDiagnostic: detail => document.dispatchEvent(new CustomEvent('spf-handoff-media', { detail })),
          onState: state => {
            handoff = state;
            render();
          },
        });
      }
    }
    const currentHandoff = snapshot.handoff?.transferId ? snapshot.handoff : null;
    const live = snapshot.state !== 'review' && snapshot.state !== 'reset';
    if (live && peer) peer.update(currentHandoff);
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
