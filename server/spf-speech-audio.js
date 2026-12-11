import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

async function macSpeech(text, signal) {
  const directory = await mkdtemp(join(tmpdir(), 'atlas-speech-'));
  try {
    const output = join(directory, 'guidance.wav');
    await new Promise((resolve, reject) => {
      const child = execFile('/usr/bin/say', [
        '-v', 'Samantha', '--file-format=WAVE', '--data-format=LEI16@16000', '-o', output, '-f', '-',
      ], { signal, timeout: 1900 }, error => error ? reject(error) : resolve());
      child.stdin.on('error', reject);
      child.stdin.end(text);
    });
    return await readFile(output, { signal });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function offlineSpeech(text, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./spf-speech-worker.js', import.meta.url), { workerData: text, execArgv: [] });
    const abort = () => {
      void worker.terminate();
      reject(signal.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('message', audio => resolve(Buffer.from(audio)));
    worker.once('error', reject);
    worker.once('exit', () => {
      signal?.removeEventListener('abort', abort);
      reject(new Error('Offline speech ended before producing audio.'));
    });
  });
}

export function createSpfSpeechAudio({ nativeSpeech = process.platform === 'darwin' ? macSpeech : null } = {}) {
  return async (text, signal, id) => {
    if (id === 'handoff-notice') return readFile(new URL('./assets/spf-handoff-notice.wav', import.meta.url), { signal });
    if (nativeSpeech) {
      try {
        const audio = await nativeSpeech(text, signal);
        if (audio?.length > 44 && audio.toString('ascii', 0, 4) === 'RIFF' &&
            audio.toString('ascii', 8, 12) === 'WAVE') return audio;
      } catch {
        signal?.throwIfAborted();
      }
    }
    return offlineSpeech(text, signal);
  };
}
