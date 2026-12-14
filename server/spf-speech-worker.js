import { parentPort, workerData } from 'node:worker_threads';

globalThis.fetch = undefined;
const { default: synthesize } = await import('text2wav');
const wav = await synthesize(workerData, { voice: 'en', speed: 170 });
parentPort.postMessage(wav, [wav.buffer]);
