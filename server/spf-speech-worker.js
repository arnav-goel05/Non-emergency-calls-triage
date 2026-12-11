import { parentPort, workerData } from 'node:worker_threads';

// The WASM loader otherwise tries to fetch its local file as an HTTP URL.
// Keep synthesis offline and isolate the loader and its CPU work from HTTP.
globalThis.fetch = undefined;
const { default: synthesize } = await import('text2wav');
const wav = await synthesize(workerData, { voice: 'en', speed: 170 });
parentPort.postMessage(wav, [wav.buffer]);
