export function createObservability({ db, logJson = false, stream = process.stdout } = {}) {
  function emit({ sessionId = null, category = 'system', event, level = 'info', payload = null }) {
    const createdAt = Date.now();
    const payloadJson = payload == null ? null : JSON.stringify(payload);
    let id = null;
    try {
      id = db.insertDiagnosticEvent({
        sessionId,
        category,
        event,
        level,
        payloadJson,
        createdAt,
      });
    } catch {
      // Never fail caller/operator operations if diagnostic storage is closing.
    }

    const record = {
      id,
      timestamp: new Date(createdAt).toISOString(),
      createdAt,
      sessionId,
      category,
      event,
      level,
      ...(payload != null ? { payload } : {}),
    };

    if (logJson && stream) {
      try {
        stream.write(JSON.stringify(record) + '\n');
      } catch {
        // Ignore broken stdout pipe.
      }
    }

    return record;
  }

  function getSessionDiagnostics(sessionId, { limit = 200, sseStats = null } = {}) {
    const parsedLimit = limit === null || limit === undefined || limit === '' ? NaN : Number(limit);
    const clampedLimit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.max(1, Math.min(500, Math.trunc(parsedLimit)))
        : 200;
    const rows = db.listDiagnosticEvents(sessionId, clampedLimit);
    const counts = db.summarizeDiagnosticEvents(sessionId);

    let totalEvents = 0;
    let errorCount = 0;
    const byCategory = {};
    for (const row of counts) {
      const count = Number(row.count) || 0;
      totalEvents += count;
      if (row.level === 'error') errorCount += count;
      byCategory[row.category] = (byCategory[row.category] ?? 0) + count;
    }

    const events = rows.map((row) => ({
      id: row.id,
      timestamp: new Date(row.created_at).toISOString(),
      createdAt: row.created_at,
      category: row.category,
      event: row.event,
      level: row.level,
      payload: row.payload_json ? safeJsonParse(row.payload_json) : null,
    }));

    return {
      sessionId,
      generatedAt: Date.now(),
      summary: {
        totalEvents,
        returnedEvents: events.length,
        errorCount,
        byCategory,
        sse: sseStats ?? {
          activeSubscribers: 0,
          operatorSubscribers: 0,
          callerSubscribers: 0,
          totalBroadcasts: 0,
        },
      },
      events,
    };
  }

  return {
    emit,
    getSessionDiagnostics,
  };
}

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
