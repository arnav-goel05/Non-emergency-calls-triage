import { spokenFarewell } from './spf-scenario-scripts.js';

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
      expect: 'Atlas to say SMRT Lost and Found while still speaking',
      live: true,
      until: ({ output }) => output.some(item => item.state === 'playing' && smrt.test(item.id) &&
        /\bs\s*m\s*r\s*t\b.*\blost (?:and|&) found\b/i.test(item.text)),
      run: speak('downtown-line'),
    },
    {
      expect: 'Atlas to finish the corrected Downtown Line guidance in Mandarin',
      timeoutMs: 84_000,
      until: ({ snapshot, output }) => (
        snapshot?.outcome?.route === 'sbs-transit' && finished(output, sbs)
      ) || snapshot?.nextSteps?.some(step => step.playbackStatus === 'unavailable' && sbs.test(step.playbackId)) === true,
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
      until: ({ snapshot, output }) => finished(output, /^lost-form-answer:\d+(?::retry-1)?$/) &&
        snapshot?.details?.some(detail => detail.rows?.some(row =>
          row.label === 'Alighting station' && row.location?.precision === 'point' && /bugis/i.test(row.location.label))),
      // Let policy select the closing after the form guidance.
      run: speak('thanks', { captureReply: true }),
    },
    {
      expect: 'Atlas to finish replying in English',
      timeoutFailure: 'Atlas did not finish an audible English reply.',
      until: ({ output, snapshot, closingCallerCaptionIds }) => finished(output, /^lost-close:\d+$/) ||
        Boolean(closingCallerCaptionIds && snapshot?.transcript?.some(item =>
          item.speaker === 'caller' && !closingCallerCaptionIds.has(item.eventId)) &&
          output.some(spokenFarewell)),
    },
  ],
};
