const clip = (scenario, name) => `/assets/spf-scenarios/${scenario}/${name}.mp3`;
const caller = (scenario, name) => ({ speak }) => speak(clip(scenario, name));
const played = (output, id) => output.some(item => item.id === id && item.state === 'ended');
const finished = id => ({ output }) => played(output, id);
const firstAmount = /\b(?:480|four hundred(?: and)? eighty)\b(?![- ]five)/i;
const correctedAmount = /\b(?:485|four hundred(?: and)? eighty[- ]five)\b/i;
const mrtReply = /^lost-property:\d+:(?:smrt|clarify-theft|clarify-operator)(?::|$)/;
const correctedMrtReply = /^lost-property:\d+:sbs-transit(?::|$)/;

function scamReadback(amount) {
  return ({ output, snapshot }) => {
    const currentReview = snapshot?.nextSteps?.find(step => step.title === 'Draft awaiting confirmation');
    if (!Number.isInteger(currentReview?.draftRevision) || !amount.test(currentReview.text ?? '')) return false;
    const readbackId = `scam-report-review-${currentReview.draftRevision}`;
    return output.some(item => item.state === 'ended' && item.id.split(':', 1)[0] === readbackId && amount.test(item.text ?? ''));
  };
}

function hasUrgentRequest(handoff) {
  return handoff?.priority === 'urgent' &&
    Boolean(handoff.transferId && (handoff.evidence?.length || handoff.evidenceIds?.length));
}

function requestedUrgent({ snapshot }) {
  return hasUrgentRequest(snapshot?.handoff) && snapshot.handoff.status === 'waiting';
}

function urgentIntake(scenario, dangerClip = 'danger') {
  return [
    { expect: 'the opening disclosure', run: caller(scenario, 'open') },
    {
      expect: 'Atlas to finish the routine neighbour question',
      until: ({ output }) => output.some(item => /^neighbour-intake(?::|$)/.test(item.id) && item.state === 'ended'),
      run: caller('neighbour-turns-urgent', dangerClip),
    },
  ];
}

const operatorCheck = 'This is the demo operator. Can you hear me?';
const callerConfirmation = 'Yes, I can hear you. I’m still inside my flat.';
const operatorAddress = 'This is the demo operator. I have Block one hundred and eighty-three Toa Payoh Central on the map. Is that the right block?';
const callerAddress = 'Yes, that’s the right block. I’m still inside my flat.';

function hasMappedAddress(snapshot) {
  return snapshot?.details?.some(({ location }) => location?.id === 'incidentLocation' &&
    location.precision === 'point' && location.label === 'Blk 183 Toa Payoh Central');
}

export const scenarioScripts = {
  'recent-scam-transfer': {
    steps: [
      { expect: 'the opening disclosure', run: caller('recent-scam-transfer', 'open') },
      {
        expect: 'Atlas to finish the bank-first guidance',
        until: ({ snapshot, output }) => {
          const bank = snapshot?.nextSteps?.find(step => /^scam-bank-first(?::|$)/.test(step.speechId));
          return bank?.playbackStatus === 'played' && played(output, bank.speechId);
        },
      },
      {
        expect: 'Atlas to finish offering help with a report draft',
        until: ({ output }) => output.some(item => /^scam-offer-report-draft(?::|$)/.test(item.id) && item.state === 'ended'),
        run: caller('recent-scam-transfer', 'request-draft'),
      },
      {
        expect: 'Atlas to finish reading the $480 draft',
        timeoutMs: 95_000,
        live: true,
        until: scamReadback(firstAmount),
        run: caller('recent-scam-transfer', 'correct-amount'),
      },
      {
        expect: 'Atlas to finish reading the corrected $485 draft',
        timeoutMs: 95_000,
        live: true,
        until: scamReadback(correctedAmount),
        run: caller('recent-scam-transfer', 'confirm-draft'),
      },
      {
        expect: 'Draft ready and the completed filing guidance',
        until: ({ snapshot, output }) => {
          const filing = snapshot?.nextSteps?.find(step => /^scam-report-ready-\d+$/.test(step.speechId));
          return snapshot?.outcome?.status === 'draft-ready' && filing?.playbackStatus === 'played' &&
            played(output, filing.speechId);
        },
      },
    ],
  },
  'neighbour-turns-urgent': {
    steps: [
      ...urgentIntake('neighbour-turns-urgent', 'danger-with-address'),
      {
        expect: 'the urgent operator request',
        until: requestedUrgent,
        run: ({ answer }) => answer(),
      },
      {
        expect: 'the operator to connect on the same call',
        until: ({ snapshot }) => snapshot?.handoff?.priority === 'urgent' && snapshot.handoff.status === 'connected',
      },
      {
        expect: 'both handoff audio receivers to be ready',
        timeoutMs: 5000,
        until: ({ snapshot, events }) => snapshot?.handoff?.status === 'connected' && events.some(({ type, data }) =>
          type === 'spf-scenario-handoff-ready' && data.transferId === snapshot.handoff.transferId),
        run: ({ speak, snapshot }) => {
          const mapped = hasMappedAddress(snapshot);
          return speak(clip('neighbour-turns-urgent', mapped ? 'operator-confirms-address' : 'operator-check'), {
            speaker: 'operator', text: mapped ? operatorAddress : operatorCheck,
          });
        },
      },
      {
        expect: 'the caller’s confirmation to the connected operator',
        until: ({ snapshot }) => snapshot?.handoff?.priority === 'urgent' && snapshot.handoff.status === 'connected',
        run: ({ speak, snapshot }) => {
          const mapped = hasMappedAddress(snapshot);
          return speak(clip('neighbour-turns-urgent', mapped ? 'caller-confirms-address' : 'caller-confirmation'), {
            speaker: 'caller', text: mapped ? callerAddress : callerConfirmation,
          });
        },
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
  'urgent-no-answer': {
    finish: 'retain',
    reviewReason: 'handoff_missed',
    steps: [
      ...urgentIntake('urgent-no-answer'),
      {
        expect: 'the urgent operator request',
        until: ({ snapshot }) => hasUrgentRequest(snapshot?.handoff) &&
          ['waiting', 'missed'].includes(snapshot.handoff.status),
      },
      {
        expect: 'the urgent handoff to go unanswered and Atlas to finish emergency guidance',
        timeoutMs: 45_000,
        until: ({ snapshot, output }) => snapshot?.handoff?.status === 'missed' &&
          snapshot.handoff.fallback?.playbackStatus === 'played' && played(output, 'handoff-emergency-fallback'),
      },
      {
        expect: 'the call to close after the unanswered handoff',
        until: ({ snapshot }) => snapshot?.state === 'review' && snapshot.reason === 'handoff_missed',
      },
    ],
  },
  'unclear-call': {
    finish: 'retain',
    steps: [
      { expect: 'the opening disclosure', run: caller('unclear-call', 'hesitation-one') },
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
  'mrt-line-interruption': {
    preload: [clip('mrt-line-interruption', 'correct-line')],
    steps: [
      { expect: 'the opening disclosure', run: caller('mrt-line-interruption', 'open') },
      {
        expect: 'Atlas to start an audible reply about the MRT line',
        live: true,
        until: ({ output }) => output.some(item => mrtReply.test(item.id) && item.state === 'playing'),
        run: caller('mrt-line-interruption', 'correct-line'),
      },
      {
        expect: 'Atlas to finish the corrected Downtown Line guidance',
        until: ({ snapshot, output }) => snapshot?.outcome?.status === 'guidance-given' &&
          snapshot.nextSteps?.some(step => correctedMrtReply.test(step.speechId) &&
            step.playbackStatus === 'played' && played(output, step.speechId)),
        run: caller('mrt-line-interruption', 'confirm-guidance'),
      },
    ],
  },
};
