const clips = '/assets/spf-scenarios/mrt-lost-item/';
const speak = (name, options) => ({ speak }) => speak(clips + name + '.mp3', options);

const finished = (output, route) => output.some(({ id, state }) =>
  state === 'ended' && new RegExp(`^lost-property:\\d+:${route}(?::|$)`).test(id));

export const mrtScenario = {
  steps: [
    { expect: 'the first caller line', run: speak('backpack') },
    {
      expect: 'Atlas to finish asking about the trip or suspected theft',
      until: ({ output }) => finished(output, 'clarify-operator') || finished(output, 'clarify-theft'),
      run: speak('north-south-line'),
    },
    {
      expect: 'Atlas to finish the North South Line guidance',
      until: ({ output }) => finished(output, 'smrt'),
      run: speak('downtown-line'),
    },
    {
      expect: 'Atlas to finish the Downtown Line guidance',
      until: ({ output }) => finished(output, 'sbs-transit'),
      run: speak('thanks', { closingReply: true }),
    },
    {
      expect: 'Atlas to finish the closing reply',
      until: ({ output }) => output.some(({ channel, state, text }) => channel === 'native' &&
        state === 'ended' && /\b(?:welcome|hope|(?:good\s?)?bye|take care|happy to help|glad|anything else|good luck|good day|thanks|thank you)\b/i.test(text)),
    },
  ],
};
