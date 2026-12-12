import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from './env.js';
import { createDatabase } from './db.js';
import { createObservability } from './observability.js';
import { createSseHub } from './sse.js';
import { createSessionService } from './sessions.js';
import { createGptLiveProvider } from './spf-live-provider.js';
import { createSpfPolicy } from './spf-policy.js';
import { createSpfLocationResolver } from './spf-triage-location.js';
import { createSpfSessions } from './spf-sessions.js';
import { createSpfSpeechAudio } from './spf-speech-audio.js';
import { createVoiceProxy } from './voice-ws.js';
import { sanitizeSecretText } from './gemini-live.js';
import { resolveEligibleStation, resolveIncidentMap } from './sg-geocoder.js';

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
    ...(options.geminiApiKey !== undefined
      ? { geminiApiKey: options.geminiApiKey, hasGeminiApiKey: Boolean(options.geminiApiKey) }
      : {}),
    ...(options.geminiLiveModel !== undefined ? { geminiLiveModel: options.geminiLiveModel } : {}),
  };
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const mapFetcher = options.mapFetcher ?? globalThis.fetch;
  const mapTimeoutMs = options.mapTimeoutMs;
  const mapMinIntervalMs = options.mapMinIntervalMs;
  const db = createDatabase(config.dbPath);
  const observability = createObservability({ db, logJson: config.logJson });
  const sse = createSseHub({ observability, keepaliveMs: options.sseKeepaliveMs ?? 15_000 });
  const spfSessions = createSpfSessions({
    sse,
    observability,
    provider: options.spfProvider ?? createGptLiveProvider({ apiKey: options.openaiApiKey ?? config.openaiApiKey }),
    createPolicy: options.spfPolicy ?? (call => createSpfPolicy(call, {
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
  const sessions = createSessionService({
    db,
    observability,
    sse,
    dispatchProgressMs: options.dispatchProgressMs ?? null,
  });
  const voiceProxy = createVoiceProxy({
    sessions,
    observability,
    config,
    geminiWsUrl: options.geminiWsUrl ?? null,
    geminiApiKey: config.geminiApiKey,
    geminiLiveModel: config.geminiLiveModel,
    voiceName: options.voiceName,
    systemInstruction: options.systemInstruction,
    tools: options.geminiTools ?? null,
    onToolCall: options.onGeminiToolCall ?? null,
    onToolCallCancellation: options.onGeminiToolCallCancellation ?? null,
    metricsIntervalMs: options.voiceMetricsIntervalMs,
    maxAudioBufferedBytes: options.maxAudioBufferedBytes,
    toolResponseBatchMs: options.toolResponseBatchMs,
  });

  function requireAuth(req, url, sessionId, { operatorOnly = false, allowQueryToken = false } = {}) {
    const token = readBearerToken(req, url, { allowQueryToken });
    const auth = sessions.authenticate(sessionId, token);
    if (!auth.ok) return auth;
    if (operatorOnly && auth.role !== 'operator') {
      return { ok: false, status: 403, error: 'Operator authorization required.' };
    }
    return auth;
  }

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

    const sessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-f]{24})(?:\/([a-z-]+))?$/i);
    if (sessionMatch) {
      trackedSessionId = sessionMatch[1];
    }

    res.on('finish', () => {
      if (isSse) return;
      if (!pathname.startsWith('/api/')) return;
      if (method === 'GET' && sessionMatch?.[2] === 'diagnostics') return;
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
      // Health check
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
        sendJson(res, 200, {
          ok: true,
          time: Date.now(),
          model: config.geminiLiveModel,
          geminiConfigured: config.hasGeminiApiKey,
        });
        return;
      }

      // Create session (zero-friction one-click start)
      if (pathname === '/api/sessions' && method === 'POST') {
        const body = await readJsonBody(req);
        const created = sessions.createSession({
          title: body.title,
          scenarioId: body.scenarioId,
        });
        trackedSessionId = created.id;
        sendJson(res, 201, created);
        return;
      }

      // List incident history (operator-authenticated, metadata only — never returns tokens)
      if (pathname === '/api/sessions' && method === 'GET') {
        const token = readBearerToken(req, url);
        if (!token) {
          sendJson(res, 401, { error: 'Session authorization required.' });
          return;
        }
        const owner = db.findTokenOwner(token);
        if (!owner || owner.role !== 'operator') {
          sendJson(res, 403, { error: 'Operator authorization required.' });
          return;
        }
        const limit = url.searchParams.get('limit');
        const history = sessions.listHistory({ limit });
        sendJson(res, 200, { sessions: history, serverTime: Date.now() });
        return;
      }

      // Session-scoped API routes
      if (sessionMatch) {
        const sessionId = sessionMatch[1];
        const subroute = sessionMatch[2] || '';

        if (!subroute && method === 'GET') {
          const auth = requireAuth(req, url, sessionId);
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const snapshot = sessions.getSnapshot(sessionId, auth.role);
          sendJson(res, 200, snapshot);
          return;
        }

        if (subroute === 'events' && method === 'GET') {
          const auth = requireAuth(req, url, sessionId, { allowQueryToken: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          isSse = true;
          const initialSnapshot = sessions.getSnapshot(sessionId, auth.role);
          sse.subscribe({
            sessionId,
            role: auth.role,
            req,
            res,
            initialSnapshot,
          });
          return;
        }

        if (subroute === 'messages' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId);
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const body = await readJsonBody(req);
          const result = sessions.addMessage(sessionId, auth.role, body);
          if (!result.ok) {
            sendJson(res, result.status, { error: result.error });
            return;
          }
          sendJson(res, 201, result);
          return;
        }

        if (subroute === 'fresh' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId, { operatorOnly: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const body = await readJsonBody(req);
          const result = sessions.createFreshSession(sessionId, body);
          if (!result.ok) {
            sendJson(res, result.status, { error: result.error });
            return;
          }
          sendJson(res, 201, result.session);
          return;
        }

        if (subroute === 'incident' && (method === 'PATCH' || method === 'POST')) {
          const auth = requireAuth(req, url, sessionId, { operatorOnly: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const body = await readJsonBody(req);
          const result = sessions.updateIncident(sessionId, body);
          if (!result.ok) {
            sendJson(res, result.status, { error: result.error });
            return;
          }
          if (body.incidentClosed === true || body.voiceHungUp === true) {
            voiceProxy.closeSession(sessionId, {
              hungUp: body.voiceHungUp === true,
              reason: body.incidentClosed === true ? 'incident_closed' : 'operator_hangup',
            });
          }
          sendJson(res, 200, result);
          return;
        }

        if (subroute === 'map' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId, { operatorOnly: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const snapshot = sessions.getSnapshot(sessionId, 'operator');
          if (!snapshot) {
            sendJson(res, 404, { error: 'Session not found.' });
            return;
          }
          const resolved = await resolveIncidentMap(snapshot.incident, {
            fetcher: mapFetcher,
            ...(mapTimeoutMs !== undefined ? { timeoutMs: mapTimeoutMs } : {}),
            ...(mapMinIntervalMs !== undefined ? { minIntervalMs: mapMinIntervalMs } : {}),
          });
          const rawFields = snapshot.incident?.fields ?? {};
          const readRawField = (field) => {
            if (typeof field === 'string') return field.trim() || null;
            const value = field?.value ?? field?.text;
            return typeof value === 'string' && value.trim() ? value.trim() : null;
          };
          const eventName = resolved.lookupUnavailable
            ? 'map.unavailable'
            : resolved.needsReview
              ? 'map.uncertain'
              : 'map.resolved';
          observability.emit({
            sessionId,
            category: 'map',
            event: eventName,
            level: resolved.lookupUnavailable ? 'warn' : 'info',
            payload: {
              key: resolved.key,
              status: resolved.status,
              input: {
                location: readRawField(rawFields.location),
                area: readRawField(rawFields.area ?? rawFields.initialArea),
                unit: readRawField(rawFields.unit),
                callerLocation: readRawField(rawFields.callerLocation),
                locationNeedsReview: Boolean(snapshot.incident?.locationNeedsReview),
              },
              callerSeparateFromIncident: Boolean(resolved.caller),
              lookupSource: resolved.lookupSource,
              needsReview: resolved.needsReview,
              lookupUnavailable: resolved.lookupUnavailable,
              hasArea: Boolean(resolved.area),
              hasIncidentPin: Boolean(resolved.incident),
              stationCount: resolved.stations.length,
              eligibleStations: resolved.stations.map((station) => ({
                id: station.id,
                name: station.name,
                distanceKm: station.distanceKm,
              })),
            },
          });
          sendJson(res, 200, resolved);
          return;
        }

        if (subroute === 'dispatch' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId, { operatorOnly: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const body = await readJsonBody(req);
          const result = await sessions.approveDispatch(sessionId, body, {
            resolveStation: (incident, stationId) =>
              resolveEligibleStation(incident, stationId, {
                fetcher: mapFetcher,
                ...(mapTimeoutMs !== undefined ? { timeoutMs: mapTimeoutMs } : {}),
                ...(mapMinIntervalMs !== undefined ? { minIntervalMs: mapMinIntervalMs } : {}),
              }),
            deliverVoiceUpdate: (text, meta) =>
              voiceProxy.injectOperatorSystemUpdate(sessionId, text, {
                actionType: meta?.actionType ?? 'dispatch',
              }),
          });
          if (!result.ok) {
            sendJson(res, result.status, {
              error: result.error,
              ...(result.code ? { code: result.code } : {}),
            });
            return;
          }
          sendJson(res, result.status, {
            ok: true,
            idempotent: result.idempotent,
            duplicateIgnored: result.duplicateIgnored,
            action: result.action,
            voiceUpdateDelivered: result.voiceUpdateDelivered,
            snapshot: result.snapshot,
          });
          return;
        }

        if (subroute === 'guidance' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId, { operatorOnly: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const body = await readJsonBody(req);
          const result = sessions.approveGuidance(sessionId, body, {
            deliverVoiceUpdate: (text, meta) =>
              voiceProxy.injectOperatorSystemUpdate(sessionId, text, {
                actionType: meta?.actionType ?? 'routine_guidance',
              }),
          });
          if (!result.ok) {
            sendJson(res, result.status, {
              error: result.error,
              ...(result.code ? { code: result.code } : {}),
            });
            return;
          }
          sendJson(res, result.status, {
            ok: true,
            idempotent: result.idempotent,
            duplicateIgnored: result.duplicateIgnored,
            action: result.action,
            voiceUpdateDelivered: result.voiceUpdateDelivered,
            snapshot: result.snapshot,
          });
          return;
        }

        if (subroute === 'voice-text' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId);
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          if (auth.role !== 'caller') {
            sendJson(res, 403, { error: 'Caller authorization required.' });
            return;
          }
          const body = await readJsonBody(req);
          const result = await voiceProxy.injectCallerTextTurn(sessionId, body.text, {
            channel: body.channel === 'text' ? 'text' : 'voice',
          });
          if (!result.ok) {
            sendJson(res, result.status, { error: result.error });
            return;
          }
          sendJson(res, 201, result);
          return;
        }

        if (subroute === 'voice-cue' && method === 'POST') {
          const auth = requireAuth(req, url, sessionId);
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          if (auth.role !== 'caller') {
            sendJson(res, 403, { error: 'Caller authorization required.' });
            return;
          }
          const body = await readJsonBody(req);
          const result = sessions.recordVoiceCue(sessionId, {
            voiceCue: body.voiceCue,
            voiceLevelDropDb: body.voiceLevelDropDb ?? body.dropDb,
            messageId: typeof body.messageId === 'string' ? body.messageId : null,
          });
          if (!result.ok) {
            sendJson(res, result.status, { error: result.error });
            return;
          }
          sendJson(res, 201, {
            ok: true,
            recorded: true,
            voiceCue: result.observation.voiceCue,
            voiceLevelDropDb: result.observation.voiceLevelDropDb,
            sourceTurnId: result.sourceTurnId,
          });
          return;
        }

        if (subroute === 'diagnostics' && method === 'GET') {
          const auth = requireAuth(req, url, sessionId, { operatorOnly: true });
          if (!auth.ok) {
            sendJson(res, auth.status, { error: auth.error });
            return;
          }
          const limit = url.searchParams.get('limit');
          const diagnostics = sessions.getDiagnostics(sessionId, {
            limit,
            voiceStats: voiceProxy.getSessionStats(sessionId),
          });
          sendJson(res, 200, diagnostics);
          return;
        }

        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'API route not found.' });
        return;
      }

      // Static frontend routes
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed.' });
        return;
      }

      const relPath =
        pathname === '/' || /^\/spf(?:\/caller)?\/?$/.test(pathname)
          ? 'spf.html'
          : /^\/(?:gemini|caller)\/?$/.test(pathname)
            ? 'index.html'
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
      const spfError = pathname.startsWith('/api/spf/');
      const safeErrorMessage = spfError && status >= 500 && !error.spfPublic
        ? 'Internal server error.'
        : sanitizeSecretText(error?.message || 'Internal server error.', config.geminiApiKey);
      observability.emit({
        sessionId: trackedSessionId,
        category: 'error',
        event: 'http.error',
        level: 'error',
        payload: {
          method,
          path: pathname,
          statusCode: status,
          ...(spfError ? {} : { message: safeErrorMessage }),
        },
      });
      if (!res.headersSent) {
        sendJson(res, status, { error: status >= 500 && !(spfError && error.spfPublic) ? 'Internal server error.' : safeErrorMessage });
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
  voiceProxy.attach(server);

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
    sessions.close();
    voiceProxy.closeAll();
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
    sessions,
    spfSessions,
    voiceProxy,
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
