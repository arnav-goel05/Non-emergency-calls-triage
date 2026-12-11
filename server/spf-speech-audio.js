import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export function createSpfSpeechAudio() {
  return async (text, signal, id) => {
    if (id === 'handoff-notice') return readFile(new URL('./assets/spf-handoff-notice.wav', import.meta.url), { signal });
    if (process.platform !== 'darwin') return null;
    const directory = await mkdtemp(join(tmpdir(), 'atlas-speech-'));
    try {
      const output = join(directory, 'guidance.wav');
      await exec('/usr/bin/say', ['-v', 'Samantha', '--file-format=WAVE', '--data-format=LEI16@16000', '-o', output, '--', text], {
        signal, timeout: 2800,
      });
      return await readFile(output);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}
