import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function parseEnvContent(content) {
  const result = {};
  for (const rawLine of String(content).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = normalized.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = normalized.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = normalized.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function duration(value) {
  return /^\d+$/.test(value ?? '') ? Number(value) : undefined;
}

function readEnvFiles(cwd, files) {
  const mergedFromFiles = {};
  for (const file of files) {
    const filePath = path.resolve(cwd, file);
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = parseEnvContent(fs.readFileSync(filePath, 'utf8'));
      for (const [key, value] of Object.entries(parsed)) {
        if (!(key in mergedFromFiles)) {
          mergedFromFiles[key] = value;
        }
      }
    } catch {
      // Ignore unreadable optional env files.
    }
  }
  return mergedFromFiles;
}

function readSharedCartoKey(cwd, files) {
  try {
    // A linked worktree points to Git metadata in the primary checkout.
    if (!fs.statSync(path.join(cwd, '.git'), { throwIfNoEntry: false })?.isFile()) return undefined;
    const gitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (path.basename(gitDir) === '.git') {
      return readEnvFiles(path.dirname(gitDir), files).CARTO_BASEMAP_KEY;
    }
  } catch {
    // Atlas also runs outside a regular Git checkout.
  }
  return undefined;
}

export function loadEnv({
  cwd = process.cwd(),
  files = ['.env.local', '.env'],
  env = process.env,
  applyToProcess = true,
} = {}) {
  const mergedFromFiles = readEnvFiles(cwd, files);
  const effective = { ...mergedFromFiles };
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) effective[key] = value;
  }

  if (applyToProcess && env === process.env) {
    for (const [key, value] of Object.entries(mergedFromFiles)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }

  const parsedPort = effective.PORT !== undefined && effective.PORT !== ''
    ? Number.parseInt(effective.PORT, 10)
    : 8787;

  return {
    port: Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 8787,
    host: effective.HOST || '127.0.0.1',
    dbPath: effective.ATLAS_DB_PATH
      ? (effective.ATLAS_DB_PATH === ':memory:' ? ':memory:' : path.resolve(cwd, effective.ATLAS_DB_PATH))
      : path.resolve(cwd, 'atlas.db'),
    spfSilenceFirstMs: duration(effective.ATLAS_SPF_SILENCE_FIRST_MS),
    spfSilenceSecondMs: duration(effective.ATLAS_SPF_SILENCE_SECOND_MS),
    cartoBasemapKey: effective.CARTO_BASEMAP_KEY ?? readSharedCartoKey(cwd, files) ?? '',
    openaiApiKey: effective.OPENAI_API_KEY || '',
    geminiApiKey: effective.GEMINI_API_KEY || '',
    hasGeminiApiKey: Boolean(effective.GEMINI_API_KEY),
    geminiLiveModel: effective.GEMINI_LIVE_MODEL || 'gemini-4-live',
    logJson: effective.ATLAS_LOG_JSON === '1',
  };
}
