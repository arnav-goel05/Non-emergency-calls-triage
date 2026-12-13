import { englishFarewell } from './spf-live-lines.js';

const clip = (scenario, name) => `/assets/spf-scenarios/${scenario}/${name}.mp3`;
const caller = (scenario, name, options) => ({ speak }) => speak(clip(scenario, name), options);
const played = (output, id) => output.some(item => item.id === id && item.state === 'ended');
const finished = id => ({ output }) => played(output, id);
const ended = (output, pattern) => output.some(item => pattern.test(item.id) && item.state === 'ended');

const operatorAddress = 'I’m taking over now. Block 183, Toa Payoh Central, right?';
const callerAddress = 'Yes, that’s right. I’m still inside.';

// Replay can associate a short listening cue with audio too. Only a complete
// farewell can finish the scenario in place of the verified closing prompt.
export function spokenFarewell(item) {
  if (!item.startedThisTurn || !item.spontaneousReply || item.state !== 'ended') return false;
  const text = item.text?.trim().replace(/[’‘]/g, "'").replace(/[,.!\s]+/g, ' ').trim();
  // Captions can arrive in full before audio cuts out. Allow up to 250 words
  // per minute, with a minimum span even for a single word.
  if (!text || !Number.isFinite(item.durationMs) ||
      item.durationMs < Math.max(400, text.split(' ').length * 240)) return false;
  return englishFarewell(text);
}

function asksForAddress({ id, state, text }) {
  if (id !== 'handoff-notice' || state !== 'ended' || !text || !/\boperator\b/i.test(text)) return false;
  const notice = text.replace(/\s+/g, ' ');
  return /\b(?:blok(?: atau (?:jalan|alamat))?|jalan|alamat) (?:yang )?(?:berapa|mana)\b/i.test(notice) ||
    /\b(?:berapa(?:kah)? (?:nombor )?blok|apa(?:kah)? (?:alamat|nombor blok))\b/i.test(notice) ||
    /(?:^|[.!?]\s*|\b(?:boleh(?:kah)?(?: (?:awak|anda))?|tolong|sila) )(?:beritahu|beri|berikan|nyatakan) (?:saya )?(?:alamat|nombor blok)\b/i.test(notice);
}

function hasMappedAddress(snapshot) {
  return snapshot?.details?.some(({ location }) => location?.id === 'incidentLocation' &&
    location.precision === 'point' && location.label === 'Blk 183 Toa Payoh Central');
}

export const scenarioScripts = {
  'recent-scam-transfer': {
    steps: [
      { expect: 'the opening greeting', run: caller('recent-scam-transfer', 'open') },
      {
        expect: 'Atlas to finish asking whether any money was sent',
        until: ({ output }) => ended(output, /^scam-check-transfer(?::|$)/),
        run: caller('recent-scam-transfer', 'fear'),
      },
      {
        expect: 'Atlas to clarify the unanswered transfer question in Tamil',
        until: ({ output }) => played(output, 'scam-check-transfer:clarify'),
        run: caller('recent-scam-transfer', 'transfer'),
      },
      {
        expect: 'Atlas to finish the bank-first guidance',
        timeoutMs: 48_000,
        until: ({ snapshot, output }) => {
          const bank = snapshot?.nextSteps?.find(step => /^scam-bank-first(?::|$)/.test(step.speechId));
          return bank?.playbackStatus === 'played' && played(output, bank.speechId);
        },
        run: caller('recent-scam-transfer', 'evidence-question'),
      },
      {
        expect: 'Atlas to finish answering what evidence to keep',
        timeoutMs: 40_000,
        until: ({ output }) => ended(output, /^scam-evidence-answer:/),
        run: caller('recent-scam-transfer', 'thanks', { captureReply: true }),
      },
      {
        expect: 'Atlas to finish the English closing reply',
        until: ({ output, snapshot, closingCallerCaptionIds }) => ended(output, /^scam-close:/) ||
          Boolean(closingCallerCaptionIds && snapshot?.transcript?.some(item =>
            item.speaker === 'caller' && !closingCallerCaptionIds.has(item.eventId)) &&
            output.some(spokenFarewell)),
      },
    ],
  },
  'neighbour-turns-urgent': {
    preload: [clip('neighbour-turns-urgent', 'danger')],
    steps: [
      { expect: 'the opening greeting', run: caller('neighbour-turns-urgent', 'open') },
      {
        expect: 'Atlas to start the routine question and the approximate Toa Payoh map pin',
        live: true,
        until: ({ snapshot, output }) => snapshot?.details?.some(({ location }) =>
          ['incidentLocation', 'callerLocation'].includes(location?.id) && location.precision === 'area' && /toa payoh/i.test(location.label)) &&
          output.some(item => /^neighbour-intake(?::|$)/.test(item.id) && item.state === 'playing' &&
            /\b(?:happening|going on)\b/i.test(item.text)),
        run: caller('neighbour-turns-urgent', 'danger'),
      },
      {
        expect: 'the urgent operator request and Atlas to finish asking for the block',
        until: ({ snapshot, output }) => snapshot?.handoff?.priority === 'urgent' &&
          snapshot.handoff.status === 'waiting' && output.some(asksForAddress),
        run: caller('neighbour-turns-urgent', 'address'),
      },
      {
        expect: 'the exact block on the map and Atlas to finish acknowledging the address',
        until: ({ snapshot }) => snapshot?.handoff?.status === 'waiting' && hasMappedAddress(snapshot) &&
          ['played', 'unavailable'].includes(snapshot.handoff.addressAcknowledgement),
        run: ({ answer }) => answer(),
      },
      {
        expect: 'the operator to connect and both audio receivers to be ready',
        timeoutMs: 8000,
        until: ({ snapshot, events }) => snapshot?.handoff?.status === 'connected' && events.some(({ type, data }) =>
          type === 'spf-scenario-handoff-ready' && data.transferId === snapshot.handoff.transferId),
        run: ({ speak }) => speak(clip('neighbour-turns-urgent', 'operator-confirms-address'), {
          speaker: 'operator', text: operatorAddress,
        }),
      },
      {
        expect: 'the caller to confirm the address to the connected operator',
        until: ({ snapshot }) => snapshot?.handoff?.priority === 'urgent' && snapshot.handoff.status === 'connected',
        run: ({ speak }) => speak(clip('neighbour-turns-urgent', 'caller-confirms-address'), {
          speaker: 'caller', text: callerAddress,
        }),
      },
    ],
  },
  'silent-call': {
    finish: 'retain',
    reviewReason: 'no_response',
    steps: [
      { expect: 'Atlas to finish the silence check', timeoutMs: 25_000, until: finished('recovery-silence-check') },
      {
        expect: 'No response · unresolved after the second silence wait',
        timeoutMs: 25_000,
        until: ({ snapshot }) => snapshot?.state === 'review' && snapshot.reason === 'no_response',
      },
    ],
  },
  'unclear-call': {
    finish: 'retain',
    steps: [
      { expect: 'the opening greeting', run: caller('unclear-call', 'hesitation-one') },
      {
        expect: 'Atlas to finish asking the caller to repeat',
        until: finished('recovery-repeat-request'),
        run: caller('unclear-call', 'hesitation-two'),
      },
      {
        expect: 'ordinary human assistance and the completed handoff notice',
        until: ({ snapshot, output }) => snapshot?.handoff?.priority === 'ordinary' &&
          snapshot.handoff.status === 'waiting' && snapshot.conversationStatus === 'unclear-after-repeat' &&
          played(output, 'handoff-notice'),
      },
    ],
  },
};
