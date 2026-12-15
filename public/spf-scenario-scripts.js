const clip = (scenario, name) => `/assets/spf-scenarios/${scenario}/${name}.mp3`;
const caller = (scenario, name, options) => ({ speak }) => speak(clip(scenario, name), options);
const played = (output, id) => output.some(item => item.id === id && item.state === 'ended');
const finished = id => ({ output }) => played(output, id);
const ended = (output, pattern) => output.some(item => pattern.test(item.id) && item.state === 'ended');

const operatorAddress = 'I’m taking over now. Block 183, Toa Payoh Central, right?';
const callerAddress = 'Yes, that’s right. I’m still inside.';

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
        timeoutMs: 30_000,
        timeoutFailure: 'Atlas did not finish the Tamil transfer question.',
        until: ({ output }) => ended(output, /^scam-check-transfer:clarify(?::retry-1)?$/),
        run: caller('recent-scam-transfer', 'transfer'),
      },
      {
        expect: 'Atlas to finish the bank-first guidance',
        timeoutMs: 48_000,
        timeoutFailure: 'Atlas did not finish audible bank guidance.',
        until: ({ snapshot, output }) => {
          const bank = snapshot?.nextSteps?.find(step => /^scam-bank-first(?::|$)/.test(step.speechId));
          return bank?.playbackStatus === 'played' && played(output, bank.speechId);
        },
        run: caller('recent-scam-transfer', 'evidence-question'),
      },
      {
        expect: 'Atlas to finish answering what evidence to keep',
        timeoutMs: 40_000,
        timeoutFailure: 'Atlas did not finish the answer about retaining evidence.',
        until: ({ output }) => ended(output, /^scam-evidence-answer:/),
        run: caller('recent-scam-transfer', 'thanks'),
      },
      {
        expect: 'Atlas to finish the English closing reply',
        timeoutMs: 14_000,
        timeoutFailure: 'Atlas did not finish the audible goodbye.',
        until: ({ output }) => ended(output, /^scam-close:/),
      },
    ],
  },
  'neighbour-turns-urgent': {
    preload: [clip('neighbour-turns-urgent', 'danger')],
    steps: [
      { expect: 'the opening greeting', run: caller('neighbour-turns-urgent', 'open') },
      {
        expect: 'Atlas to finish the routine question',
        until: ({ output }) => ended(output, /^neighbour-intake(?::|$)/),
        run: caller('neighbour-turns-urgent', 'danger'),
      },
      {
        expect: 'the urgent operator request and Atlas to finish asking for the block',
        timeoutFailure: 'Atlas did not finish asking for the block.',
        until: ({ snapshot, output }) => snapshot?.handoff?.priority === 'urgent' &&
          snapshot.handoff.status === 'waiting' && played(output, 'handoff-notice'),
        run: caller('neighbour-turns-urgent', 'address'),
      },
      {
        expect: 'Atlas to acknowledge the verified address',
        until: ({ snapshot }) => snapshot?.handoff?.status === 'waiting' && snapshot.handoff.confirmedDemoAddress === true &&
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
        timeoutFailure: 'Atlas did not finish asking the caller to repeat.',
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
