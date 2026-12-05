export function createAudioArbiter() {
  const waiting = [];
  let pendingReply;
  let pendingRecovery;
  let assistantBlocked = false;
  let assistantRepliesDisabled = false;
  let assistant;
  let liveAudioPlaying = false;
  let operator;
  let closed = false;

  function advance() {
    if (closed || assistant || liveAudioPlaying || operator) return;
    const request = waiting.shift();
    if (request) {
      operator = request;
      request.resolve(() => {
        if (operator !== request) return;
        operator = undefined;
        advance();
      });
    } else if ((pendingReply || pendingRecovery) && !assistantBlocked) {
      const send = pendingReply?.send ?? pendingRecovery;
      if (pendingReply) pendingReply = undefined;
      else pendingRecovery = undefined;
      assistant = { done: false, started: false, drained: false };
      send();
    }
  }

  function requestAssistantReply(send, essential = false) {
    if (closed || assistantRepliesDisabled || (pendingReply?.essential && !essential)) return;
    pendingReply = { send, essential };
    advance();
  }

  function requestRecoveryReply(send) {
    if (closed || assistantRepliesDisabled) return;
    pendingRecovery = send;
    advance();
  }

  function clearRecoveryReply() {
    pendingRecovery = undefined;
  }

  function disableAssistantReplies() {
    assistantRepliesDisabled = true;
    pendingReply = undefined;
    clearRecoveryReply();
  }

  function setAssistantBlocked(blocked) {
    assistantBlocked = blocked;
    if (!blocked) advance();
  }

  function acquireOperatorOutput(signal) {
    signal.throwIfAborted();
    if (closed) throw new DOMException('The voice connection has ended.', 'AbortError');
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = waiting.indexOf(request);
        if (index !== -1) waiting.splice(index, 1);
        reject(signal.reason);
      };
      const request = {
        resolve: (release) => { signal.removeEventListener('abort', abort); resolve(release); },
        reject: (error) => { signal.removeEventListener('abort', abort); reject(error); },
      };
      signal.addEventListener('abort', abort, { once: true });
      waiting.push(request);
      advance();
    });
  }

  function finishAssistant() {
    if (!assistant?.done || (!assistant.drained && assistant.waitForAudio)) return;
    assistant = undefined;
    advance();
  }

  function matchReply(id) {
    if (!assistant) return false;
    if (!id) return true;
    assistant.id ??= id;
    return assistant.id === id;
  }

  function assistantStarted(id) {
    if (matchReply(id)) assistant.started = true;
  }

  function assistantDone(hasAudio, id) {
    if (!matchReply(id)) return;
    assistant.done = true;
    assistant.waitForAudio = assistant.started || hasAudio;
    finishAssistant();
  }

  function assistantDrained(id) {
    if (!matchReply(id)) return;
    assistant.drained = true;
    finishAssistant();
  }

  function trackAssistantOutput(playing) {
    liveAudioPlaying = playing;
    if (!playing) advance();
  }

  function stop() {
    closed = true;
    const error = new DOMException('The voice connection has ended.', 'AbortError');
    for (const request of waiting.splice(0)) request.reject(error);
    disableAssistantReplies();
    assistant = undefined;
    operator = undefined;
  }

  return { requestAssistantReply, requestRecoveryReply, clearRecoveryReply, disableAssistantReplies, setAssistantBlocked, acquireOperatorOutput, assistantStarted, assistantDone, assistantDrained, trackAssistantOutput, stop };
}
