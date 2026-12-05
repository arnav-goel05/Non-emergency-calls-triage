import crypto from 'node:crypto';

export function createSseHub({ observability, keepaliveMs = 15_000 } = {}) {
  const bySession = new Map();
  const broadcastCounts = new Map();
  let eventSeq = 0;
  let keepaliveTimer = null;

  function ensureKeepalive() {
    if (keepaliveTimer || keepaliveMs <= 0) return;
    keepaliveTimer = setInterval(() => {
      for (const subscribers of bySession.values()) {
        for (const sub of [...subscribers]) {
          if (sub.res.writableEnded || sub.res.destroyed) {
            removeSubscriber(sub, 'keepalive-closed');
            continue;
          }
          try {
            sub.res.write(': keepalive\n\n');
          } catch {
            removeSubscriber(sub, 'keepalive-error');
          }
        }
      }
      if (bySession.size === 0 && keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    }, keepaliveMs);
    keepaliveTimer.unref?.();
  }

  function formatEvent(eventName, payload) {
    eventSeq += 1;
    return `id: ${eventSeq}\nevent: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  function removeSubscriber(sub, reason = 'closed') {
    if (sub.closed) return;
    sub.closed = true;
    const set = bySession.get(sub.sessionId);
    if (set) {
      set.delete(sub);
      if (set.size === 0) bySession.delete(sub.sessionId);
    }
    const activeSubscribers = bySession.get(sub.sessionId)?.size ?? 0;
    observability?.emit({
      sessionId: sub.sessionId,
      category: 'sse',
      event: 'sse.disconnect',
      payload: {
        subscriberId: sub.id,
        role: sub.role,
        reason,
        activeSubscribers,
      },
    });
    if (bySession.size === 0 && keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function subscribe({ sessionId, role, req, res, initialSnapshot }) {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Referrer-Policy': 'no-referrer',
    });
    res.flushHeaders?.();

    const sub = {
      id: crypto.randomBytes(6).toString('hex'),
      sessionId,
      role,
      res,
      connectedAt: Date.now(),
      closed: false,
    };

    let set = bySession.get(sessionId);
    if (!set) {
      set = new Set();
      bySession.set(sessionId, set);
    }
    set.add(sub);
    ensureKeepalive();

    const cleanup = () => removeSubscriber(sub, 'client-close');
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', () => removeSubscriber(sub, 'stream-error'));

    observability?.emit({
      sessionId,
      category: 'sse',
      event: 'sse.connect',
      payload: {
        subscriberId: sub.id,
        role,
        activeSubscribers: set.size,
      },
    });

    try {
      res.write('retry: 2000\n\n');
      if (initialSnapshot) {
        res.write(formatEvent('snapshot', initialSnapshot));
      }
    } catch {
      removeSubscriber(sub, 'initial-write-error');
    }

    return sub;
  }

  function broadcast(sessionId, eventName, payloadOrFactory) {
    const set = bySession.get(sessionId);
    if (!set || set.size === 0) {
      return { deliveredCount: 0, activeSubscribers: 0 };
    }

    const cacheByRole = new Map();
    let deliveredCount = 0;

    for (const sub of [...set]) {
      if (sub.closed || sub.res.writableEnded || sub.res.destroyed) {
        removeSubscriber(sub, 'stale-subscriber');
        continue;
      }
      let payload;
      if (typeof payloadOrFactory === 'function') {
        if (!cacheByRole.has(sub.role)) {
          cacheByRole.set(sub.role, payloadOrFactory(sub.role));
        }
        payload = cacheByRole.get(sub.role);
      } else {
        payload = payloadOrFactory;
      }

      try {
        sub.res.write(formatEvent(eventName, payload));
        deliveredCount += 1;
      } catch {
        removeSubscriber(sub, 'broadcast-error');
      }
    }

    const activeSubscribers = bySession.get(sessionId)?.size ?? 0;
    const nextBroadcastCount = (broadcastCounts.get(sessionId) ?? 0) + 1;
    broadcastCounts.set(sessionId, nextBroadcastCount);

    observability?.emit({
      sessionId,
      category: 'sse',
      event: 'sse.broadcast',
      payload: {
        eventName,
        deliveredCount,
        activeSubscribers,
        totalBroadcasts: nextBroadcastCount,
      },
    });

    return { deliveredCount, activeSubscribers };
  }

  function getStats(sessionId) {
    const set = bySession.get(sessionId);
    let operatorSubscribers = 0;
    let callerSubscribers = 0;
    if (set) {
      for (const sub of set) {
        if (sub.role === 'operator') operatorSubscribers += 1;
        else if (sub.role === 'caller') callerSubscribers += 1;
      }
    }
    return {
      activeSubscribers: set?.size ?? 0,
      operatorSubscribers,
      callerSubscribers,
      totalBroadcasts: broadcastCounts.get(sessionId) ?? 0,
    };
  }

  function closeAll() {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    for (const set of [...bySession.values()]) {
      for (const sub of [...set]) {
        removeSubscriber(sub, 'server-shutdown');
        try {
          sub.res.end();
        } catch {
          // Ignore close errors.
        }
      }
    }
    bySession.clear();
  }

  return {
    subscribe,
    broadcast,
    getStats,
    closeAll,
  };
}
