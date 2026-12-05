import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAtlasServer } from '../server/index.js';
import { SPF_STATIONS, distanceKm } from '../server/sg-stations.js';
import { resolveEligibleStation } from '../server/sg-geocoder.js';

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-t04-${label}-`));
  return { dir, dbPath: path.join(dir, 'atlas.db') };
}

function cleanupTempDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

async function apiJson(baseUrl, pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data };
}

function openSseClient(url) {
  const controller = new AbortController();
  const events = [];
  const waiters = [];
  let closed = false;

  function notify() {
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => events.some(w.predicate));
      if (idx === -1) break;
      const [waiter] = waiters.splice(idx, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(events.find(waiter.predicate));
    }
  }

  const readyPromise = (async () => {
    const res = await fetch(url, {
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    (async () => {
      try {
        while (!closed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) !== -1) {
            const rawBlock = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            if (!rawBlock.trim() || rawBlock.startsWith(':')) continue;
            let eventName = 'message';
            const dataLines = [];
            for (const line of rawBlock.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              events.push({ event: eventName, data: JSON.parse(dataLines.join('\n')) });
              notify();
            }
          }
        }
      } catch {
        // Expected on abort/close.
      }
    })();
  })();

  return {
    ready: readyPromise,
    waitFor(predicate, { timeoutMs = 4000 } = {}) {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for SSE event (${events.length} received).`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, timer });
      });
    },
    close() {
      closed = true;
      controller.abort();
    },
  };
}

test('T04-1: POST /api/sessions/:id/map enforces operator-only auth, CSP allows OneMap, and HTML includes SLA attribution', async () => {
  const { dir, dbPath } = createTempDbPath('auth-csp');
  const app = createAtlasServer({ dbPath, port: 0, host: '127.0.0.1' });
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const createdA = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const createdB = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(createdA.status, 201);
    assert.equal(createdB.status, 201);
    const { id: sessionA, operatorToken: opA, callerToken: callerA } = createdA.data;
    const { operatorToken: opB } = createdB.data;

    // Missing token -> 401
    const noAuth = await apiJson(url, `/api/sessions/${sessionA}/map`, { method: 'POST', body: {} });
    assert.equal(noAuth.status, 401);

    // Caller token -> 403
    const callerAuth = await apiJson(url, `/api/sessions/${sessionA}/map`, {
      method: 'POST',
      token: callerA,
      body: {},
    });
    assert.equal(callerAuth.status, 403);

    // Cross-session operator token -> 403
    const crossAuth = await apiJson(url, `/api/sessions/${sessionA}/map`, {
      method: 'POST',
      token: opB,
      body: {},
    });
    assert.equal(crossAuth.status, 403);

    // Non-existent session -> 404
    const missing = await apiJson(url, `/api/sessions/${'f'.repeat(24)}/map`, {
      method: 'POST',
      token: opA,
      body: {},
    });
    assert.equal(missing.status, 404);

    // Caller snapshot must NOT leak incidentMapKey
    const callerSnap = await apiJson(url, `/api/sessions/${sessionA}`, { token: callerA });
    assert.equal(callerSnap.status, 200);
    assert.equal('incidentMapKey' in callerSnap.data, false);

    // Operator HTML & incident-map.js serve with OneMap CSP + SLA attribution
    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.match(csp, /img-src[^;]*https:\/\/www\.onemap\.gov\.sg/);
    const html = await htmlRes.text();
    assert.match(html, /https:\/\/www\.onemap\.gov\.sg\/web-assets\/images\/logo\/om_logo\.png/);
    assert.match(html, /Singapore Land Authority/);
    assert.match(html, /OpenStreetMap contributors/);
    assert.match(html, /Singapore Police Force/);

    const mapJsRes = await fetch(`${url}/incident-map.js`);
    assert.equal(mapJsRes.status, 200);
    const mapJs = await mapJsRes.text();
    assert.match(mapJs, /https:\/\/www\.onemap\.gov\.sg\/maps\/tiles\/GreyLite\//);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T04-2: Curated Singapore directory resolves Initial area -> Clarified Blk 183 -> Blk 185 shift and verified SPF NPCs without network calls', async () => {
  const { dir, dbPath } = createTempDbPath('local-sg');
  let nominatimCalls = 0;
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    mapFetcher: async () => {
      nominatimCalls += 1;
      throw new Error('Nominatim should not be invoked for curated Singapore locations');
    },
  });

  try {
    assert.equal(SPF_STATIONS.length, 15);
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: sessionId, operatorToken } = created.data;
    assert.equal(created.data.incidentMapKey, null);

    // Step 1: Initial area only ("Toa Payoh")
    const areaPatch = await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: 'Toa Payoh' } } },
    });
    assert.equal(areaPatch.status, 200);
    const areaKey = areaPatch.data.snapshot.incidentMapKey;
    assert.ok(areaKey, 'incidentMapKey should be set once area is reported');

    const areaMap = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(areaMap.status, 200);
    assert.equal(areaMap.data.key, areaKey);
    assert.equal(areaMap.data.lookupSource, 'local');
    assert.equal(areaMap.data.status, 'initial_area');
    assert.equal(areaMap.data.needsReview, false);
    assert.equal(areaMap.data.incident, null);
    assert.ok(areaMap.data.area);
    assert.match(areaMap.data.area.label, /Toa Payoh/i);
    assert.deepEqual(areaMap.data.stations, []);

    // Step 2: Clarified exact location ("Blk 183 Toa Payoh Central" + unit "#08-142")
    const blk183Patch = await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          location: { value: 'Blk 183 Toa Payoh Central', status: 'caller-confirmed' },
          unit: { value: '#08-142' },
        },
      },
    });
    assert.equal(blk183Patch.status, 200);
    const key183 = blk183Patch.data.snapshot.incidentMapKey;
    assert.notEqual(key183, areaKey);

    const map183 = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(map183.status, 200);
    assert.equal(map183.data.key, key183);
    assert.equal(map183.data.lookupSource, 'local');
    assert.equal(map183.data.status, 'clarified');
    assert.equal(map183.data.needsReview, false);
    assert.equal(map183.data.incident.label, 'Blk 183 Toa Payoh Central');
    assert.equal(map183.data.incident.unit, '#08-142');
    assert.ok(map183.data.area, 'Initial area should remain available for precision toggling');
    assert.ok(map183.data.stations.length >= 3, 'Must return at least 3 verified SPF NPCs');
    assert.equal(map183.data.stations[0].id, 'toa-payoh-npc');
    assert.equal(map183.data.stations[0].division, 'Tanglin Division');
    assert.ok(map183.data.stations[0].distanceKm < 0.25);
    assert.match(map183.data.stations[0].source, /^https:\/\/www\.police\.gov\.sg\//);
    for (let i = 1; i < map183.data.stations.length; i += 1) {
      assert.ok(
        map183.data.stations[i - 1].distanceKm <= map183.data.stations[i].distanceKm,
        'SPF NPCs must be sorted ascending by straight-line distance',
      );
    }

    // Step 3: Post-dispatch location correction to Blk 185 Toa Payoh Central shifts pin ~130 m
    const blk185Patch = await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: 'Blk 185 Toa Payoh Central' } } },
    });
    assert.equal(blk185Patch.status, 200);
    const key185 = blk185Patch.data.snapshot.incidentMapKey;
    assert.notEqual(key185, key183);

    const map185 = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(map185.status, 200);
    assert.equal(map185.data.incident.label, 'Blk 185 Toa Payoh Central');
    const shiftMeters = distanceKm(map183.data.incident, map185.data.incident) * 1000;
    assert.ok(shiftMeters >= 100 && shiftMeters <= 180, `Expected ~130m shift, got ${shiftMeters}m`);
    assert.equal(map185.data.stations[0].id, 'toa-payoh-npc');
    assert.equal(nominatimCalls, 0);

    // Eligible station guard
    const eligible = await resolveEligibleStation(blk185Patch.data.snapshot.incident, 'toa-payoh-npc');
    assert.equal(eligible.ok, true);
    assert.equal(eligible.station.id, 'toa-payoh-npc');

    const ineligible = await resolveEligibleStation(blk185Patch.data.snapshot.incident, 'jurong-east-npc');
    assert.equal(ineligible.ok, false);
    assert.equal(ineligible.reason, 'station_not_eligible');
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T04-3: Singapore-scoped Nominatim fallback resolves arbitrary spoken SG address, caches repeated lookups, and degrades gracefully on error', async () => {
  const { dir, dbPath } = createTempDbPath('nominatim');
  const requests = [];
  let mode = 'orchard-plaza';

  const stubFetcher = async (url, init) => {
    requests.push({ url, headers: init?.headers ?? {} });
    if (mode === 'error') {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    if (mode === 'outside-sg') {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            lat: '3.1390',
            lon: '101.6869',
            display_name: 'Kuala Lumpur, Malaysia',
            address: { country_code: 'my' },
          },
        ],
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => [
        {
          lat: '1.30090',
          lon: '103.84140',
          display_name: '150 Orchard Road, Orchard Plaza, Singapore 238841',
          address: { country_code: 'sg', suburb: 'Orchard' },
        },
      ],
    };
  };

  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    mapFetcher: stubFetcher,
    mapMinIntervalMs: 0,
  });

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: sessionId, operatorToken } = created.data;

    // 150 Orchard Road has a distinct street number (150 vs ION's 2) -> must fall back to Nominatim
    await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: '150 Orchard Road' } } },
    });

    const first = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.lookupSource, 'nominatim');
    assert.equal(first.data.lookupUnavailable, false);
    assert.equal(first.data.needsReview, false);
    assert.equal(first.data.incident.lat, 1.3009);
    assert.equal(first.data.incident.lon, 103.8414);
    assert.equal(first.data.stations[0].id, 'orchard-npc');
    assert.equal(requests.length, 1);

    const parsedUrl = new URL(requests[0].url);
    assert.equal(parsedUrl.searchParams.get('countrycodes'), 'sg');
    assert.equal(parsedUrl.searchParams.get('bounded'), '1');
    assert.ok(parsedUrl.searchParams.get('viewbox'));
    assert.match(requests[0].headers['User-Agent'], /AtlasSPFIntakeDemo/);

    // Second identical lookup hits per-fetcher cache
    const second = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(second.status, 200);
    assert.equal(requests.length, 1, 'Repeated Nominatim query should be served from cache');

    // Out-of-Singapore result is rejected cleanly without placing a pin
    mode = 'outside-sg';
    await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: '88 Jalan Bukit Bintang' } } },
    });
    const outSg = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(outSg.status, 200);
    assert.equal(outSg.data.incident, null);
    assert.equal(outSg.data.needsReview, true);
    assert.deepEqual(outSg.data.stations, []);

    // Upstream 503 degrades gracefully with lookupUnavailable: true
    mode = 'error';
    await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: '88 Syed Alwi Road' } } },
    });
    const down = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(down.status, 200);
    assert.equal(down.data.incident, null);
    assert.equal(down.data.lookupUnavailable, true);
    assert.equal(down.data.needsReview, true);
    assert.deepEqual(down.data.stations, []);

    const diag = await apiJson(url, `/api/sessions/${sessionId}/diagnostics`, { token: operatorToken });
    const mapEvents = diag.data.events.filter((e) => e.category === 'map');
    assert.ok(mapEvents.some((e) => e.event === 'map.unavailable' && e.payload.lookupUnavailable === true));
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T04-4: Ambiguous or uncertain locations are strictly refused with zero guessed pin and zero Nominatim calls', async () => {
  const { dir, dbPath } = createTempDbPath('ambiguous');
  let nominatimCalls = 0;
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    mapFetcher: async () => {
      nominatimCalls += 1;
      throw new Error('Nominatim must not be called for ambiguous/uncertain phrases');
    },
  });

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: sessionId, operatorToken } = created.data;

    const uncertainInputs = [
      'not sure',
      'maybe Blk 183 Toa Payoh Central',
      'somewhere near Bugis Junction',
      'near the MRT',
      'at the coffeeshop',
      'void deck',
      'by the bus stop',
      'Blk 183 or Blk 185 Toa Payoh',
    ];

    for (const value of uncertainInputs) {
      await apiJson(url, `/api/sessions/${sessionId}/incident`, {
        method: 'PATCH',
        token: operatorToken,
        body: { fields: { location: { value } }, locationNeedsReview: false },
      });
      const res = await apiJson(url, `/api/sessions/${sessionId}/map`, {
        method: 'POST',
        token: operatorToken,
        body: {},
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.incident, null, `Must refuse pin for "${value}"`);
      assert.equal(res.data.needsReview, true, `Must flag needsReview for "${value}"`);
      assert.deepEqual(res.data.stations, [], `Must return zero stations for "${value}"`);
    }

    // Explicit locationNeedsReview flag on an otherwise valid address also blocks pinning
    await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: { location: { value: 'Blk 183 Toa Payoh Central' } },
        locationNeedsReview: true,
      },
    });
    const flagged = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(flagged.status, 200);
    assert.equal(flagged.data.incident, null);
    assert.equal(flagged.data.needsReview, true);
    assert.deepEqual(flagged.data.stations, []);
    assert.equal(nominatimCalls, 0);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T04-5: Third-party witness whereabouts stay strictly separate from incident location, SSE broadcasts incidentMapKey, and diagnostics record geocoding details', async () => {
  const { dir, dbPath } = createTempDbPath('witness-sse-diag');
  const app = createAtlasServer({ dbPath, port: 0, host: '127.0.0.1' });
  let sseClient;

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: sessionId, operatorToken } = created.data;

    sseClient = openSseClient(
      `${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(operatorToken)}`,
    );
    await sseClient.ready;

    // 1. Third-party witness shares ONLY their own whereabouts (Tiong Bahru) — incident pin & area MUST remain null!
    await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { callerLocation: { value: 'Tiong Bahru' } } },
    });

    const witnessOnlySse = await sseClient.waitFor(
      (e) => e.event === 'snapshot' && e.data?.incident?.fields?.callerLocation?.value === 'Tiong Bahru',
    );
    assert.ok(witnessOnlySse.data.incidentMapKey);

    const witnessOnlyMap = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(witnessOnlyMap.status, 200);
    assert.equal(witnessOnlyMap.data.incident, null);
    assert.equal(witnessOnlyMap.data.area, null);
    assert.equal(witnessOnlyMap.data.currentArea, null);
    assert.deepEqual(witnessOnlyMap.data.stations, []);
    assert.equal(witnessOnlyMap.data.caller.text, 'Tiong Bahru');
    assert.equal(witnessOnlyMap.data.caller.separateFromIncident, true);

    // 2. Witness reports the actual break-in at Bugis Junction (200 Victoria St)
    await apiJson(url, `/api/sessions/${sessionId}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: 'Bugis Junction, 200 Victoria St' } } },
    });

    const bugisSse = await sseClient.waitFor(
      (e) =>
        e.event === 'snapshot' &&
        e.data?.incident?.fields?.location?.value === 'Bugis Junction, 200 Victoria St',
    );
    assert.notEqual(bugisSse.data.incidentMapKey, witnessOnlySse.data.incidentMapKey);

    const bugisMap = await apiJson(url, `/api/sessions/${sessionId}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(bugisMap.status, 200);
    assert.equal(bugisMap.data.incident.label, 'Bugis Junction (200 Victoria St)');
    assert.equal(bugisMap.data.stations[0].id, 'rochor-npc');
    assert.ok(bugisMap.data.stations[0].distanceKm < 1.2);
    assert.equal(bugisMap.data.caller.text, 'Tiong Bahru');

    // 3. Diagnostics record geocoding inputs, lookupSource, uncertainty flags, and eligible SPF stations
    const diag = await apiJson(url, `/api/sessions/${sessionId}/diagnostics`, { token: operatorToken });
    assert.equal(diag.status, 200);
    const resolvedEvent = diag.data.events.find(
      (e) => e.category === 'map' && e.event === 'map.resolved' && e.payload?.hasIncidentPin === true,
    );
    assert.ok(resolvedEvent, 'Expected map.resolved diagnostic event for Bugis Junction');
    assert.equal(resolvedEvent.payload.input.location, 'Bugis Junction, 200 Victoria St');
    assert.equal(resolvedEvent.payload.input.callerLocation, 'Tiong Bahru');
    assert.equal(resolvedEvent.payload.lookupSource, 'local');
    assert.equal(resolvedEvent.payload.needsReview, false);
    assert.ok(resolvedEvent.payload.stationCount >= 3);
    assert.equal(resolvedEvent.payload.eligibleStations[0].id, 'rochor-npc');
  } finally {
    sseClient?.close();
    await app.close();
    cleanupTempDir(dir);
  }
});
