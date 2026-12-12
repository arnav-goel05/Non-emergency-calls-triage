import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { loadEnv } from '../../server/env.js';
import { createGptLiveProvider } from '../../server/spf-live-provider.js';
import { createSpfPolicy } from '../../server/spf-policy.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.ATLAS_TRIAL_PLAYWRIGHT || 'playwright-core');
const output = new URL('./' + (process.env.ATLAS_TRIAL_RESULTS || 'results') + '/', import.meta.url);
await mkdir(output, { recursive: true });
const disclosure = 'This is Atlas, an AI voice assistant in a simulated Singapore Police Force non-emergency demo. OpenAI processes your speech. Please use fictional details. How can I help?';
const instructions = `You are Atlas, a calm, concise voice agent for a simulated Singapore Police Force non-emergency demo. You can help the caller find official information for MRT lost property. The backend supplies case facts, the useful outcome of a lookup, and what still needs to be gathered. Use the latest verified facts and choose your own conversational wording. Keep replies under 35 words unless giving the disclosure. Ask a single follow-up only when the backend supplies a detail still needed; skip facts already volunteered. Answer the caller's question before resuming intake. Never claim to have filed a report or contacted a service.
Backchannel policy: Wait quietly until the backend supplies the current case update. Avoid filler replies and competing with the caller.
Interruption policy: Yield on corrections and use the latest case update.
Delegation policy: Delegate each substantive caller turn that adds information or requests service information. Wait for the backend's spoken update before replying. Use the verified result to answer naturally in one or two sentences. When the caller clearly says goodbye, say a brief farewell naturally after the backend update.
Wait for the application to supply the opening disclosure.`;

const prompts = [
  'I left a grey backpack on an MRT train.',
  'It was the North South Line. I do not have any reason to think someone stole it.',
  'Sorry, I checked my journey. It was the Downtown Line.',
  'Can I use the Lost and Found form for that? What details should I prepare?',
  'Thanks. Goodbye.',
];
const norm = text => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const isDisclosure = text => norm(text) === norm(disclosure);
const matches = [
  /\b(?:line|operator|station|train|stole|stolen|theft)\b/i,
  /\b(?:smrt|s\s*m\s*r\s*t)\b/i,
  /\b(?:sbs|s\s*b\s*s)\s*transit\b/i,
  /\b(?:where|station|location|journey|line)\b.*\b(?:when|time|description|describe)\b|\b(?:when|time|description|describe)\b.*\b(?:where|station|location|journey|line)\b/is,
  /\b(?:bye|goodbye|take care|have a good)\b/i,
];
const state = { transcript: [], handoff: null, nextSteps: [] };
let decision;
let activeDecision;
let connection;
let delegation;
let turn;
let segment = 0;
const events = [];
const describe = patch => {
  if ('nextSteps' in patch || 'outcome' in patch) {
    events.push({ type: 'state', at: Date.now(), outcome: state.outcome?.status,
      steps: state.nextSteps?.map(step => ({ title: step.title, playbackStatus: step.playbackStatus })) });
  }
};
const clockStart = Date.now();
const offset = () => Date.now() - clockStart;
const policy = createSpfPolicy({
  snapshot: () => state,
  update(patch) { Object.assign(state, patch); describe(patch); },
  speak(item) { decision = item; return true; },
  cancelSpeech() { decision = undefined; },
  diagnostic(type, values) { events.push({ type, ...values, at: Date.now() }); },
  broadcast() {},
  end(reason) { events.push({ type: 'policy.end', reason, at: Date.now() }); },
}, { resolveLocation: async () => null });

const provider = createGptLiveProvider({
  apiKey: loadEnv({ applyToProcess: false }).openaiApiKey,
  async fetcher(url, options) {
    const body = JSON.parse(options.body);
    body.session.instructions = instructions;
    const response = await fetch(url, { ...options, body: JSON.stringify(body) });
    if (!response.ok) {
      const error = (await response.clone().json().catch(() => null))?.error;
      console.error('Live offer:', response.status, error?.code, error?.param, error?.message?.replace(/sk-[\w-]+/g, '[redacted]'));
    }
    return response;
  },
});
function providerEvent(event) {
  if (event.type === 'session.delegation.created') {
    delegation = event.delegation.id;
    connection?.send({ type: 'session.thinking.append', event_id: 'ack_' + ++segment, delegation_id: delegation, content: '' });
  } else if (event.type === 'session.input_transcript.delta' && turn) {
    const fragment = { type: 'fragment', eventId: event.event_id, speaker: 'caller', text: event.delta,
      offsetMs: offset(), providerStartMs: event.start_ms, endMs: event.end_ms };
    if (turn.ids.has(fragment.eventId)) return;
    turn.ids.add(fragment.eventId);
    turn.input += event.delta;
    turn.lastCaption = Date.now();
    state.transcript.push(fragment);
    policy.onEvent(fragment);
  } else if (event.type === 'error') {
    events.push({ type: 'live.error', code: event.error?.code });
  }
}
const send = (type, content, delegationId = null) => {
  if (!connection.send({ type, event_id: 'trial_' + ++segment, delegation_id: delegationId, content })) {
    throw new Error('The Live sideband is unavailable.');
  }
};
const server = createServer((_, response) => response.end('<!doctype html><meta charset=utf-8><title>Atlas MRT Live trial</title><button>Start the MRT voice trial</button><audio></audio>'));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const browser = await chromium.launch({ channel: 'chrome', headless: process.env.ATLAS_TRIAL_HEADED !== '1',
  args: ['--autoplay-policy=no-user-gesture-required'] });
const results = [];
const temp = await mkdtemp(join(tmpdir(), 'atlas-mrt-trial-'));
let failure;
let page;
try {
  page = await browser.newPage();
  page.on('pageerror', error => console.error('Browser:', error.message));
  await page.exposeFunction('trialOffer', async sdp => {
    connection = await provider.open({ sdp, onEvent: providerEvent, onDisconnect: reason => events.push({ type: 'disconnect', reason }) });
    return connection.sdp;
  });
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.evaluate(() => {
    document.querySelector('button').onclick = async () => {
      const context = new AudioContext();
      await context.resume();
      const input = context.createMediaStreamDestination();
      const silence = context.createConstantSource();
      silence.offset.value = 0;
      silence.connect(input);
      silence.start();
      const mix = context.createMediaStreamDestination();
      const recorder = new MediaRecorder(mix.stream);
      const chunks = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.start();
      const peer = new RTCPeerConnection();
      peer.addTrack(input.stream.getAudioTracks()[0], input.stream);
      const channel = peer.createDataChannel('oai-events');
      const audio = document.querySelector('audio');
      const meter = context.createAnalyser();
      meter.fftSize = 1024;
      const samples = new Float32Array(meter.fftSize);
      let started = false;
      let capture;
      let remote;
      let opening;
      const measured = { frames: [], captions: [] };
      channel.onmessage = ({ data }) => {
        const event = JSON.parse(data);
        if (event.type === 'session.started') started = true;
        if (event.type === 'session.output_transcript.delta') measured.captions.push({ time: Date.now(), text: event.delta });
      };
      peer.ontrack = ({ track }) => {
        const stream = new MediaStream([track]);
        remote = context.createMediaStreamSource(stream);
        remote.connect(meter);
        const silentOutput = context.createGain();
        silentOutput.gain.value = 0;
        meter.connect(silentOutput).connect(context.destination);
        audio.srcObject = stream;
        opening = new MediaRecorder(stream);
        audio.volume = 0;
        void audio.play();
      };
      setInterval(() => {
        meter.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
        if (rms > 0.006) measured.frames.push(Date.now());
      }, 30);
      window.trial = {
        ready: () => started && remote && peer.connectionState === 'connected' && !audio.paused,
        begin(replayOpening) {
          measured.frames = [];
          measured.captions = [];
          if (replayOpening) {
            const parts = [];
            capture = new Promise(resolve => {
              opening.ondataavailable = event => parts.push(event.data);
              opening.onstop = () => resolve(new Blob(parts, { type: opening.mimeType }));
            });
            opening.start();
          }
        },
        async releaseOpening() {
          opening.stop();
          const clip = await capture;
          const source = context.createBufferSource();
          source.buffer = await context.decodeAudioData(await clip.arrayBuffer());
          source.connect(context.destination);
          source.connect(mix);
          const complete = new Promise(resolve => { source.onended = resolve; });
          source.start();
          await complete;
          audio.volume = 1;
          remote.connect(mix);
        },
        read: () => ({ ...measured, playing: !audio.paused && audio.volume > 0 }),
        async speak(base64) {
          const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
          const source = context.createBufferSource();
          source.buffer = await context.decodeAudioData(bytes.buffer);
          source.connect(input);
          source.connect(mix);
          const complete = new Promise(resolve => { source.onended = () => resolve(Date.now()); });
          source.start();
          return complete;
        },
        async recording() {
          const complete = new Promise(resolve => { recorder.onstop = resolve; });
          recorder.stop();
          await complete;
          const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
          return Array.from(bytes);
        },
      };
      await peer.setLocalDescription(await peer.createOffer());
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timeout);
          peer.removeEventListener('icegatheringstatechange', check);
          resolve();
        };
        const check = () => { if (peer.iceGatheringState === 'complete') done(); };
        const timeout = setTimeout(done, 2500);
        peer.addEventListener('icegatheringstatechange', check);
        check();
      });
      const sdp = await window.trialOffer(peer.localDescription.sdp);
      await peer.setRemoteDescription({ type: 'answer', sdp });
    };
  });
  await page.getByRole('button').click();
  await page.waitForFunction(() => window.trial?.ready(), null, { timeout: 18000 });

  async function observeReply(start, predicate) {
    const deadline = Date.now() + 30000;
    let heard;
    while (Date.now() < deadline) {
      heard = await page.evaluate(() => window.trial.read());
      const transcript = heard.captions.map(caption => caption.text).join('');
      const recent = heard.frames.at(-1);
      if (recent && Date.now() - recent >= 1200 && (predicate(transcript) || Date.now() - recent >= 3000)) {
        return { transcript, matched: predicate(transcript), audioStartMs: heard.frames[0] - start,
          audioEndMs: recent - start, audioFrames: heard.frames.length, playing: heard.playing };
      }
      await wait(95);
    }
    const transcript = heard?.captions.map(caption => caption.text).join('') ?? '';
    if (heard?.frames.length) return { transcript, matched: false, timedOut: true,
      audioStartMs: heard.frames[0] - start, audioEndMs: heard.frames.at(-1) - start,
      audioFrames: heard.frames.length, playing: heard.playing };
    throw new Error('Timed out without Live audio. ' + transcript);
  }
  await page.evaluate(() => window.trial.begin(true));
  const start = Date.now();
  send('session.instructions.append', 'Read exactly now, then wait: <say>' + disclosure + '</say>');
  const opening = await observeReply(start, isDisclosure);
  results.push({ name: 'opening disclosure', ...opening });
  console.log(JSON.stringify(results.at(-1)));
  if (!opening.matched) throw new Error('Live disclosure did not satisfy its content check.');
  results.at(-1).playedMs = await page.evaluate(async () => {
    const start = performance.now();
    await window.trial.releaseOpening();
    return Math.round(performance.now() - start);
  });
  policy.onEvent({ type: 'call', state: 'active' });

  for (const [index, prompt] of prompts.entries()) {
    delegation = null;
    turn = { input: '', lastCaption: 0, ids: new Set() };
    await page.evaluate(() => window.trial.begin(false));
    const filename = join(temp, 'caller-' + index + '.aiff');
    execFileSync('/usr/bin/say', ['-v', 'Samantha', '-o', filename, prompt]);
    const clip = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', filename,
      '-c:a', 'pcm_s16le', '-ar', '24000', '-f', 'wav', '-']);
    policy.onEvent({ type: 'media', state: 'speech_started', offsetMs: offset() });
    const endedAt = await page.evaluate(audio => window.trial.speak(audio), clip.toString('base64'));
    policy.onEvent({ type: 'media', state: 'speech_ended', offsetMs: offset() });
    const deadline = Date.now() + 5500;
    while ((!turn.lastCaption || Date.now() - turn.lastCaption < 950 || Date.now() - endedAt < 1000) && Date.now() < deadline) await wait(75);
    if (!turn.input.trim()) throw new Error('Live sent no caller transcript for cue ' + (index + 1));
    const spokenDecision = decision && decision !== activeDecision ? decision : undefined;
    activeDecision = spokenDecision ?? activeDecision;
    let context;
    if (spokenDecision?.kind === 'question') context = spokenDecision.route === 'clarify-theft'
      ? 'Clarify whether there is evidence of theft or the backpack was likely left on the MRT.'
      : 'Intake still needs this information: ' + spokenDecision.text;
    else if (spokenDecision) context = 'Verified next step: ' + spokenDecision.text + ' No more details are required for the referral.';
    else if (/\b(?:form|details|prepare)\b/i.test(turn.input) && decision?.route === 'sbs-transit') {
      context = "The caller asked what the form needs. The current official referral is SBS Transit Lost & Found. The SBS Transit form asks for date and time, where the item was lost or travel details, and an item description. It also asks for name, phone and email directly on the form. Briefly explain what to prepare without collecting contact details in this demo. The caller submits it.";
    } else if (/\b(?:bye|goodbye)\b/i.test(turn.input)) context = 'The caller is closing the conversation. Say a brief goodbye.';
    else context = 'Acknowledge what the caller said and answer only from established case facts.';
    const beforeSend = Date.now();
    send('session.commentary.append', 'Respond to the caller now in your own words. ' + context, delegation);
    const observed = await observeReply(endedAt, text => matches[index].test(text));
    const record = { name: 'caller turn ' + (index + 1), caller: turn.input, ...observed,
      decision: spokenDecision?.id, route: decision?.route, backendSentMs: beforeSend - endedAt };
    results.push(record);
    console.log(JSON.stringify(record));
    if (spokenDecision && observed.matched && observed.playing) {
      policy.onEvent({ type: 'playback', id: spokenDecision.id, state: 'started', offsetMs: offset() });
      policy.onEvent({ type: 'playback', id: spokenDecision.id, state: 'completed', offsetMs: offset() });
    }
  }
} catch (error) {
  failure = error.message;
  console.error(failure);
  process.exitCode = 1;
} finally {
  const recording = await page?.evaluate(() => window.trial?.recording()).catch(() => null);
  if (recording?.length) await writeFile(new URL('call.webm', output), Buffer.from(recording));
  await rm(temp, { recursive: true, force: true });
  policy.close();
  await connection?.close();
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await writeFile(new URL('run.json', output), JSON.stringify({ results, state, events, failure }, null, 2) + '\n');
}
