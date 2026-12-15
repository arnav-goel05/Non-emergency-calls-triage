const clips = '/assets/spf-scenarios/mrt-lost-item/';
const speak = (name, options) => ({ speak }) => speak(clips + name + '.mp3', options);

const finished = (output, route) => output.some(item => item.state === 'ended' && route.test(item.id));
const theft = /^lost-property:\d+:clarify-theft(?::|$)/;
const line = /^lost-property:\d+:clarify-operator(?::|$)/;
const smrt = /^lost-property:\d+:smrt(?::|$)/;
const sbs = /^lost-property:\d+:sbs-transit(?::resume-\d+:zh|:zh(?::resume-\d+)?)(?::retry-1)?$/;

export const mrtScenario = {
  preload: [clips + 'downtown-line.mp3'],
  steps: [
    { expect: 'the opening greeting', run: speak('backpack') },
    {
      expect: 'Atlas to finish asking about suspected theft',
      until: ({ output }) => finished(output, theft),
      run: speak('left-behind'),
    },
    {
      expect: 'Atlas to finish asking which line',
      until: ({ output }) => finished(output, line),
      run: speak('north-south-line'),
    },
    {
      expect: 'Atlas to start speaking the SMRT guidance',
      live: true,
      until: ({ output }) => output.some(item => item.state === 'playing' && smrt.test(item.id)),
      async run({ signal, speak }) {
        // Give the opening of the guidance time to play before the caller cuts in.
        await new Promise(resolve => setTimeout(resolve, 2800));
        signal.throwIfAborted();
        await speak(clips + 'downtown-line.mp3');
      },
    },
    {
      expect: 'Atlas to finish the corrected Downtown Line guidance in Mandarin',
      timeoutMs: 84_000,
      timeoutFailure: 'Atlas did not finish the corrected SBS Transit guidance.',
      until: ({ snapshot, output }) => snapshot?.outcome?.route === 'sbs-transit' && finished(output, sbs),
      run: speak('form-question'),
    },
    {
      expect: 'Atlas to finish asking in Mandarin where the caller got off',
      timeoutMs: 56_000,
      until: ({ output }) => finished(output, /^lost-form-station:\d+:zh(?::retry-1)?$/),
      run: speak('bugis'),
    },
    {
      expect: 'the Bugis map pin and Atlas to finish the form guidance in English',
      timeoutMs: 84_000,
      timeoutFailure: 'Atlas did not finish the English form guidance with the Bugis exit station.',
      until: ({ snapshot, output }) => finished(output, /^lost-form-answer:\d+(?::retry-1)?$/) &&
        snapshot?.details?.some(detail => detail.rows?.some(row =>
          row.label === 'Alighting station' && row.location?.precision === 'point' && /bugis/i.test(row.location.label))),
      run: speak('thanks'),
    },
    {
      expect: 'Atlas to finish replying in English',
      timeoutFailure: 'Atlas did not finish an audible English reply.',
      until: ({ output }) => finished(output, /^lost-close:\d+$/),
    },
  ],
};
