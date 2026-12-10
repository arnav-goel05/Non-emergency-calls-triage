import WebSocket from 'ws';

const LIVE_URL = 'https://api.openai.com/v1/live/sessions';
const MODEL = 'gpt-live-1.1';

const INSTRUCTIONS = `You are Atlas, the English-speaking AI voice in a fictional Singapore SPF non-emergency demo. The browser plays the disclosure before connecting you. Listen first. Use brief, empathetic, conversational responses and allow corrections. A short acknowledgement such as yes, yeah, or okay is not a request to restart. Yield for a sustained interruption or explicit request to stop. Delegate once when meaningful caller evidence arrives, and again when new evidence changes the request. In particular delegate any danger, human request, lost property or scam. The application alone will speak approved questions and official guidance. Do not ask a duplicate question, invent service details, give official advice, or claim a transfer, dispatch, report, or other action. Use a short acknowledgement only when needed. Never request credentials or one-time codes.`;

function providerError(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

export function createGptLiveProvider({ apiKey, fetcher = globalThis.fetch } = {}) {
  async function open({ sdp, onEvent, onDisconnect }) {
    if (!apiKey) throw providerError(503, 'GPT-Live is not configured on this server.', 'unconfigured');
    const headers = { Authorization: `Bearer ${apiKey}` };
    let upstream;
    try {
      upstream = await fetcher(LIVE_URL, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          session: {
            model: MODEL,
            instructions: INSTRUCTIONS,
            store: false,
            delegation: { type: 'client' },
          },
          transport: { type: 'webrtc', sdp },
        }),
      });
    } catch {
      throw providerError(502, 'Could not reach GPT-Live.', 'create_failed');
    }
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      throw providerError(502, 'GPT-Live declined the connection.', 'create_rejected');
    }

    const { session, transport } = await upstream.json().catch(() => ({}));
    const id = session?.id;
    if (!/^[\w-]{1,128}$/.test(id ?? '') || typeof transport?.sdp !== 'string') {
      throw providerError(502, 'GPT-Live did not return a valid connection.', 'invalid_answer');
    }

    const sidebandUrl = LIVE_URL.replace('https:', 'wss:') + '/' + encodeURIComponent(id) + '/attach';
    const ws = new WebSocket(sidebandUrl, { headers, handshakeTimeout: 6_000, maxPayload: 256 * 1024 });
    let closing = false;
    let closed = false;
    let confirmed = false;
    let closeTimer;
    let closedResolve;
    const closedPromise = new Promise((resolve) => { closedResolve = resolve; });
    function send(event) {
      if (ws.readyState !== WebSocket.OPEN || closed || confirmed) return false;
      try {
        ws.send(JSON.stringify(event));
        return true;
      } catch {
        return false;
      }
    }
    ws.on('message', (raw) => {
      let event;
      try { event = JSON.parse(raw); } catch { return; }
      if (event?.type === 'session.closed') {
        confirmed = true;
        onEvent(event);
        ws.close();
        return;
      }
      if (!closing) onEvent(event);
    });
    ws.on('error', () => {});
    ws.once('close', () => {
      closed = true;
      clearTimeout(closeTimer);
      closedResolve(confirmed);
      if (!closing && !confirmed) onDisconnect('sideband_lost');
    });

    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', () => reject(providerError(502, 'GPT-Live controls could not connect.', 'attach_failed')));
      ws.once('close', () => reject(providerError(502, 'GPT-Live controls closed during startup.', 'attach_failed')));
    });
    return {
      id,
      sdp: transport.sdp,
      send,
      close() {
        if (closing || closed || confirmed) return closedPromise;
        closing = true;
        if (send({ type: 'session.close' })) {
          closeTimer = setTimeout(() => ws.terminate(), 1500);
          closeTimer.unref?.();
        } else {
          ws.terminate();
        }
        return closedPromise;
      },
    };
  }

  return { open };
}
