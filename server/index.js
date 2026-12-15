import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from './env.js';
import { createDatabase } from './db.js';
import { createObservability } from './observability.js';
import { createSseHub } from './sse.js';
import { createGptLiveProvider } from './spf-live-provider.js';
import { createSpfPolicy } from './spf-policy.js';
import { createSpfLocationResolver } from './spf-triage-location.js';
import { createSpfSessions } from './spf-sessions.js';
import { createSpfSpeechAudio } from './spf-speech-audio.js';
import { createSpfTurnResolver } from './spf-turn-resolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https://www.onemap.gov.sg https://basemaps.cartocdn.com",
  "connect-src 'self' ws: wss:",
  "media-src 'self' blob:",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function setCommonHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  setCommonHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendWav(res, audio) {
  setCommonHeaders(res);
  res.writeHead(200, {
    'Content-Type': 'audio/wav',
    'Content-Length': audio.length,
    'Cache-Control': 'no-store',
  });
  res.end(audio);
}

function readBearerToken(req, url, { allowQueryToken = false } = {}) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (allowQueryToken && url) {
    const queryToken = url.searchParams.get('token');
    return queryToken ? queryToken.trim() : '';
  }
  return '';
}

async function readBody(req, maxBytes, signal) {
  const chunks = [];
  let total = 0;
  function abort() {
    chunks.length = 0;
    req.destroy();
  }
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for await (const chunk of req) {
      signal?.throwIfAborted();
      total += chunk.length;
      if (total > maxBytes) {
        throw Object.assign(new Error('Request body too large.'), { status: 413 });
      }
      chunks.push(chunk);
    }
    signal?.throwIfAborted();
    return Buffer.concat(chunks, total);
  } finally {
    chunks.length = 0;
    signal?.removeEventListener('abort', abort);
  }
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const raw = (await readBody(req, maxBytes)).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    throw new Error('Expected JSON object.');
  } catch {
    throw Object.assign(new Error('Invalid JSON request body.'), { status: 400 });
  }
}

function serveStaticFile(res, filePath, method) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);
  setCommonHeaders(res);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.woff2' || ext === '.jpg' || ext === '.png' ? 'public, max-age=86400' : 'no-cache',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy();
  });
  stream.pipe(res);
}

export function createAtlasServer(options = {}) {
  const config = {
    ...loadEnv({ applyToProcess: options.applyEnvToProcess ?? false }),
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.host !== undefined ? { host: options.host } : {}),
    ...(options.dbPath !== undefined ? { dbPath: options.dbPath } : {}),
    ...(options.logJson !== undefined ? { logJson: options.logJson } : {}),
  };
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const apiKey = options.openaiApiKey ?? config.openaiApiKey;
  const resolveTurn = apiKey && !options.spfProvider
    ? createSpfTurnResolver({
      apiKey,
      fallbackAudio: () => fs.promises.readFile(path.join(publicDir, 'assets/spf-scenarios/recent-scam-transfer/transfer.mp3')),
    })
    : undefined;
  const mapFetcher = options.mapFetcher ?? globalThis.fetch;
  const mapTimeoutMs = options.mapTimeoutMs;
  const mapMinIntervalMs = options.mapMinIntervalMs;
  const db = createDatabase(config.dbPath);
  const observability = createObservability({ db, logJson: config.logJson });
  const sse = createSseHub({ observability, keepaliveMs: options.sseKeepaliveMs ?? 15_000 });
  const spfSessions = createSpfSessions({
    sse,
    observability,
    provider: options.spfProvider ?? createGptLiveProvider({ apiKey }),
    createPolicy: options.spfPolicy ?? (call => createSpfPolicy(call, {
      resolveTurn,
      fragmentQuietMs: call.snapshot().scenario ? 650 : undefined,
      resolveLocation: createSpfLocationResolver({
        fetcher: mapFetcher, timeoutMs: mapTimeoutMs, minIntervalMs: mapMinIntervalMs,
      }),
      ...options.spfPolicySettings,
      recovery: {
        firstWaitMs: config.spfSilenceFirstMs,
        secondWaitMs: config.spfSilenceSecondMs,
        ...options.spfPolicySettings?.recovery,
      },
    })),
    now: options.spfNow,
    liveSpeech: options.spfLiveSpeech ?? !options.spfProvider,
    speechAudio: options.spfSpeechAudio ?? createSpfSpeechAudio(),
  });
  async function handleRequest(req, res) {
    const startedAt = Date.now();
    const method = req.method || 'GET';
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL or Host header.' });
      return;
    }
    const pathname = url.pathname;
    let trackedSessionId = null;
    let isSse = false;

    res.on('finish', () => {
      if (isSse) return;
      if (!pathname.startsWith('/api/')) return;
      observability.emit({
        sessionId: trackedSessionId,
        category: 'http',
        event: 'http.request',
        level: res.statusCode >= 500 ? 'error' : 'info',
        payload: {
          method,
          path: pathname,
          statusCode: res.statusCode,
          durationMs: Date.now() - startedAt,
        },
      });
    });

    try {
      if (pathname === '/api/spf/sessions' && method === 'POST') {
        sendJson(res, 201, spfSessions.create(await readJsonBody(req, 1024)));
        return;
      }
      const spfMatch = pathname.match(/^\/api\/spf\/sessions\/([a-f0-9]{24})(?:\/([a-z-]{1,50}(?:\/[a-z-]{1,50})?))?$/);
      if (spfMatch) {
        const [, id, route] = spfMatch;
        trackedSessionId = id;
        const token = readBearerToken(req, url, { allowQueryToken: route === 'events' && method === 'GET' });
        const { role, session } = spfSessions.authenticate(id, token);
        if (!route && method === 'GET') {
          sendJson(res, 200, session.snapshot(role));
          return;
        }
        if (route === 'events' && method === 'GET') {
          isSse = true;
          sse.subscribe({ sessionId: id, role, req, res, initialSnapshot: session.snapshot(role) });
          return;
        }
        if ((['reset', 'diagnostics', 'basemap', 'scenario/playback', 'handoff/scenario-caption'].includes(route) || route === 'replay' && method === 'GET') && role !== 'operator') {
          sendJson(res, 403, { error: 'Operator authorization required.' });
          return;
        }
        if (route === 'replay' && method === 'GET') {
          const audio = session.replayAudio();
          if (audio) sendWav(res, audio);
          else sendJson(res, 404, { error: 'Call recording is unavailable.' });
          return;
        }
        if ((route === 'replay' || route === 'speech-audio') && method === 'POST') {
          if (role !== 'caller') {
            sendJson(res, 403, { error: 'Caller authorization required.' });
            return;
          }
          if (route === 'speech-audio') {
            sendWav(res, await session.prepareSpeech(await readJsonBody(req)));
          } else {
            await session.uploadReplay(req.headers['x-spf-attempt'], Number(req.headers['content-length']),
              (max, signal) => readBody(req, max, signal));
            sendJson(res, 201, { ok: true });
          }
          return;
        }
        if (route === 'basemap' && method === 'GET') {
          sendJson(res, 200, { key: (options.cartoBasemapKey ?? config.cartoBasemapKey) || null });
          return;
        }
        if (route === 'diagnostics' && method === 'GET') {
          sendJson(res, 200, observability.getSessionDiagnostics(id, { limit: url.searchParams.get('limit'), sseStats: sse.getStats(id) }));
          return;
        }
        if (route === 'scenario/playback' && method === 'POST') {
          sendJson(res, 200, session.setScenarioPlayback(await readJsonBody(req, 1024)));
          return;
        }
        if (route === 'handoff/scenario-caption' && method === 'POST') {
          sendJson(res, 200, session.scenarioCaption(await readJsonBody(req, 8192)));
          return;
        }
        if (route === 'reset' && method === 'POST') {
          session.reset();
          sendJson(res, 200, { ok: true });
          return;
        }
        if (['offer', 'media', 'hangup'].includes(route) && method === 'POST') {
          if (role !== 'caller') {
            sendJson(res, 403, { error: 'Caller authorization required.' });
            return;
          }
          const body = await readJsonBody(req);
          if (route === 'offer') sendJson(res, 201, await session.offer(body));
          if (route === 'media') sendJson(res, 200, session.media(body));
          if (route === 'hangup') {
            session.assertAttempt(body);
            const cause = ['track_ended', 'audio_unavailable', 'page_closed'].includes(body.reason) ? body.reason : 'hangup';
            session.finish(cause);
            sendJson(res, 200, { ok: true });
          }
          return;
        }
        const custom = await session.customRequest({
          route, role, method,
          body: method === 'POST' ? await readJsonBody(req) : {},
        });
        if (custom) {
          sendJson(res, custom.status ?? 200, custom.body ?? custom);
          return;
        }
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, time: Date.now() });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'API route not found.' });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed.' });
        return;
      }

      const relPath =
        pathname === '/' || /^\/spf(?:\/caller)?\/?$/.test(pathname)
          ? 'spf.html'
          : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(publicDir, relPath);
      if (!resolved.startsWith(publicDir + path.sep) && resolved !== publicDir) {
        sendJson(res, 403, { error: 'Forbidden.' });
        return;
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      serveStaticFile(res, resolved, method);
    } catch (error) {
      if (res.destroyed || req.destroyed && !req.complete) return;
      const status = Number.isInteger(error?.status) ? error.status : 500;
      const safeErrorMessage = status >= 500 && !error?.spfPublic
        ? 'Internal server error.'
        : error?.message || 'Internal server error.';
      observability.emit({
        sessionId: trackedSessionId,
        category: 'error',
        event: 'http.error',
        level: 'error',
        payload: {
          method,
          path: pathname,
          statusCode: status,
        },
      });
      if (!res.headersSent) {
        sendJson(res, status, { error: safeErrorMessage });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  async function listen(port = config.port, host = config.host) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    const resolvedHost = typeof address === 'object' && address ? address.address : host;
    const resolvedPort = typeof address === 'object' && address ? address.port : port;
    return {
      host: resolvedHost,
      port: resolvedPort,
      url: `http://${resolvedHost === '0.0.0.0' ? '127.0.0.1' : resolvedHost}:${resolvedPort}`,
    };
  }

  async function close() {
    spfSessions.close();
    sse.closeAll();
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    db.close();
  }

  return {
    server,
    db,
    observability,
    sse,
    spfSessions,
    config,
    listen,
    close,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const app = createAtlasServer({ applyEnvToProcess: true });
  const { url } = await app.listen();
  console.log(`Atlas Singapore Police Force demo listening at ${url}`);
  console.log(`SQLite database: ${app.config.dbPath}`);

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
