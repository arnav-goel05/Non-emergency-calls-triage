import crypto from 'node:crypto';

export function createSseHub({ observability, keepaliveMs = 15_000 } = {}) {
  const bySession = new Map();
  const broadcastCounts = new Map();
  const closedSessions = new Set();
  let eventSeq = 0;
  let keepaliveTimer = null;

  function ensureKeepalive() {
    if (keepaliveTimer || keepaliveMs <= 0) return;
    keepaliveTimer = setInterval(() => {
      for (const subscribers of [...bySession.values()]) {
        for (const sub of [...subscribers]) {
          if (sub.res.writableEnded || sub.res.destroyed) {
            removeSubscriber(sub, 'keepalive-closed');
            continue;
          }
          try {
            sub.res.write(': keepalive\n\n');
          } catch {
            removeSubscriber(sub, 'keepalive-error', true);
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

  function removeSubscriber(sub, reason = 'closed', endStream = false) {
    if (sub.closed) return;
    sub.closed = true;

    sub.req?.off?.('close', sub.onReqClose);
    sub.res?.off?.('close', sub.onResClose);
    sub.res?.off?.('error', sub.onResError);

    const set = bySession.get(sub.sessionId);
    if (set) {
      set.delete(sub);
      if (set.size === 0) {
        bySession.delete(sub.sessionId);
        if (closedSessions.has(sub.sessionId)) {
          broadcastCounts.delete(sub.sessionId);
          closedSessions.delete(sub.sessionId);
        }
      }
    }

    if (endStream && sub.res && !sub.res.writableEnded && !sub.res.destroyed) {
      try {
        sub.res.end();
      } catch {
        // Ignore close errors.
      }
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
    req.socket?.setNoDelay?.(true);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.flushHeaders?.();

    const sub = {
      id: crypto.randomBytes(6).toString('hex'),
      sessionId,
      role,
      req,
      res,
      connectedAt: Date.now(),
      closed: false,
      onReqClose: null,
      onResClose: null,
      onResError: null,
    };

    sub.onReqClose = () => removeSubscriber(sub, 'client-close');
    sub.onResClose = () => removeSubscriber(sub, 'response-close');
    sub.onResError = () => removeSubscriber(sub, 'stream-error', true);

    let set = bySession.get(sessionId);
    if (!set) {
      set = new Set();
      bySession.set(sessionId, set);
    }
    set.add(sub);
    ensureKeepalive();

    req.on('close', sub.onReqClose);
    res.on('close', sub.onResClose);
    res.on('error', sub.onResError);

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
      removeSubscriber(sub, 'initial-write-error', true);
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

      if (payload === null || payload === undefined) {
        continue;
      }

      try {
        sub.res.write(formatEvent(eventName, payload));
        deliveredCount += 1;
      } catch {
        removeSubscriber(sub, 'broadcast-error', true);
      }
    }

    const activeSubscribers = bySession.get(sessionId)?.size ?? 0;
    if (deliveredCount > 0) {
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
    }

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

  function evictSession(sessionId) {
    if (!sessionId) return;
    const set = bySession.get(sessionId);
    if (!set || set.size === 0) {
      broadcastCounts.delete(sessionId);
      closedSessions.delete(sessionId);
    } else {
      closedSessions.add(sessionId);
    }
  }

  function closeSession(sessionId, reason = 'session-reset') {
    for (const sub of [...(bySession.get(sessionId) ?? [])]) {
      removeSubscriber(sub, reason, true);
    }
    broadcastCounts.delete(sessionId);
    closedSessions.delete(sessionId);
  }

  function closeAll() {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    for (const set of [...bySession.values()]) {
      for (const sub of [...set]) {
        removeSubscriber(sub, 'server-shutdown', true);
      }
    }
    bySession.clear();
    broadcastCounts.clear();
    closedSessions.clear();
  }

  return {
    subscribe,
    broadcast,
    getStats,
    evictSession,
    closeSession,
    closeAll,
  };
}
