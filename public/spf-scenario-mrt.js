const clips = '/assets/spf-scenarios/mrt-lost-item/';
const speak = (name, options) => ({ speak }) => speak(clips + name + '.mp3', options);

const finished = (output, route) => output.some(({ id, state }) =>
  state === 'ended' && route.test(id));

const clarification = /^lost-property:\d+:clarify-(?:operator|theft)(?::|$)/;
const smrt = /^lost-property:\d+:smrt(?::|$)/;
const sbs = /^lost-property:\d+:sbs-transit(?::|$)/;
const farewell = /^(?:good[ -]?bye|bye(?:[- ]bye)?|take care|have a (?:good|nice|great|lovely) (?:day|one))$/i;

const currentGuidance = route => ({ snapshot, output }) => snapshot?.nextSteps?.some(step =>
  step.playbackStatus === 'played' && route.test(step.speechId) &&
  output.some(item => item.id === step.speechId && item.state === 'ended'));

function closed({ snapshot, output, closingCallerCaptionIds }) {
  if (!closingCallerCaptionIds) return false;
  const caller = snapshot?.transcript?.filter(fragment => fragment.speaker === 'caller' &&
    !closingCallerCaptionIds.has(fragment.eventId)).map(fragment => fragment.text).join('');
  return /\b(?:good[ -]?bye|bye)\b/i.test(caller ?? '') &&
    output.some(({ channel, state, text, startedThisTurn }) => channel === 'native' &&
      state === 'ended' && startedThisTurn &&
      text?.split(/[.!?;,…]/).some(clause => farewell.test(clause.trim())));
}

export const mrtScenario = {
  steps: [
    { expect: 'the first caller line', run: speak('backpack') },
    {
      expect: 'Atlas to finish asking about the trip or suspected theft',
      until: ({ output }) => finished(output, clarification),
      run: speak('north-south-line'),
    },
    {
      expect: 'Atlas to finish the North South Line guidance',
      live: true,
      until: currentGuidance(smrt),
      run: speak('downtown-line'),
    },
    {
      expect: 'Atlas to finish the Downtown Line guidance',
      live: true,
      until: currentGuidance(sbs),
      run: speak('thanks', { closingReply: true }),
    },
    {
      expect: 'Atlas to finish the closing reply',
      until: closed,
    },
  ],
};
