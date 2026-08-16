'use strict';
/**
 * Real-time channel between the controllers and the displays
 * (spec sections 5 and 19: Communication Layer).
 *
 * Roles
 *   display  a Browser Source showing scripture. Receives display:state only.
 *   control  the OBS dock. Sends commands, receives full state.
 *   remote   a phone or tablet. Same as control, but must present a token
 *            when it is not on loopback.
 *
 * Why a WebSocket rather than rewriting the Browser Source's URL or settings:
 * changing an OBS source's settings forces the browser to reload, which flashes
 * on stream and costs hundreds of milliseconds. A persistent socket pushes a
 * new verse in one frame with no reload at all - which is what "must not
 * require refreshing the browser source" means in practice.
 */

const { WebSocketServer } = require('./wsserver');
const { AppError, Errors } = require('../core/errors');
const { logger } = require('../core/logger');

const log = logger('channel');

const ROLES = new Set(['display', 'control', 'remote']);

function attachWebSocket(httpServer, ctx) {
  const { state, commands, config, settings } = ctx;

  const wss = new WebSocketServer(httpServer, {
    verify(url, req) {
      if (url.pathname !== '/ws') return 'unknown path';

      const remote = req.socket.remoteAddress || '';
      const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';

      // Loopback is always trusted - that is OBS itself.
      if (isLoopback) return true;

      // Anything off-machine requires LAN access to be deliberately enabled
      // AND a matching token (spec section 23).
      if (!config.lanAccess) return 'LAN access is disabled';
      const token = url.searchParams.get('token');
      if (!config.remoteToken || token !== config.remoteToken) return 'invalid token';
      return true;
    },
  });

  // -- broadcast helpers ----------------------------------------------------

  const isDisplay = (c) => c.meta.role === 'display';
  const isController = (c) => c.meta.role === 'control' || c.meta.role === 'remote';

  /**
   * Push the current state to everyone.
   * Displays get their own output's resolved styles; controllers get the
   * operator view. Both carry the same revision number, which is how a
   * reconnecting client knows whether it missed anything.
   */
  function broadcastState(reason = 'change') {
    // Group displays by output so each resolved state is built once, not once
    // per client - a church with four projectors should not pay four times.
    const byOutput = new Map();
    for (const conn of wss.clients) {
      if (!conn.open || !isDisplay(conn)) continue;
      const outputId = conn.meta.output || 'stream';
      if (!byOutput.has(outputId)) byOutput.set(outputId, state.displayState(outputId));
      conn.send(byOutput.get(outputId));
    }

    const controlMessage = {
      type: 'control:state',
      reason,
      ...state.snapshot(),
      versionId: settings.get('defaultVersion'),
      playlistId: ctx.session.playlistId || null,
      connections: connectionSummary(),
    };
    wss.broadcast(controlMessage, isController);
  }

  function connectionSummary() {
    return {
      displays: wss.countBy(isDisplay),
      controllers: wss.countBy(isController),
      outputs: [...new Set([...wss.clients].filter(isDisplay).map((c) => c.meta.output || 'stream'))],
    };
  }

  /** Tell controllers something happened that is not a state change. */
  function notify(name, data) {
    wss.broadcast({ type: 'event', name, data }, isController);
  }

  // -- state subscription ---------------------------------------------------

  state.on('change', ({ reason }) => broadcastState(reason));

  // Restyle every display when the operator edits a template or toggles a label.
  settings.onChange(() => broadcastState('settings'));

  // -- connection handling --------------------------------------------------

  wss.on('connection', (conn, url) => {
    const requestedRole = url.searchParams.get('role');
    conn.meta.role = ROLES.has(requestedRole) ? requestedRole : 'control';
    conn.meta.output = url.searchParams.get('output') || 'stream';
    conn.meta.name = (url.searchParams.get('name') || '').slice(0, 60);
    conn.meta.connectedAt = Date.now();

    log.info(`${conn.meta.role} connected${conn.meta.role === 'display' ? ` (output: ${conn.meta.output})` : ''}`);

    // Immediate state so a display that starts mid-service catches up without
    // the operator having to press SHOW again.
    conn.send({
      type: 'welcome',
      role: conn.meta.role,
      output: conn.meta.output,
      serverTime: Date.now(),
      protocol: 1,
    });

    if (conn.meta.role === 'display') {
      conn.send(state.displayState(conn.meta.output));
    } else {
      conn.send({
        type: 'control:state',
        reason: 'welcome',
        ...state.snapshot(),
        versionId: settings.get('defaultVersion'),
        playlistId: ctx.session.playlistId || null,
        connections: connectionSummary(),
      });
    }

    // Let controllers know a display came online, so the dock can show a
    // "display connected" indicator rather than the operator discovering it
    // live (spec section 21: connection lost between controller and display).
    notify('connections', connectionSummary());

    conn.on('message', (msg) => handleMessage(conn, msg));

    conn.on('close', () => {
      log.info(`${conn.meta.role} disconnected`);
      notify('connections', connectionSummary());
    });

    conn.on('invalid', () => {
      conn.send({ type: 'error', error: { code: 'BAD_MESSAGE', message: 'Message was not valid JSON.' } });
    });
  });

  async function handleMessage(conn, msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      conn.send({ type: 'pong', t: msg.t ?? null });
      return;
    }

    // A display announcing which output it is (alternative to the query string).
    if (msg.type === 'hello') {
      if (msg.output) conn.meta.output = String(msg.output).slice(0, 40);
      if (msg.name) conn.meta.name = String(msg.name).slice(0, 60);
      if (conn.meta.role === 'display') conn.send(state.displayState(conn.meta.output));
      return;
    }

    if (msg.type !== 'command') return;

    // Displays are strictly read-only. A compromised or buggy Browser Source
    // page must not be able to drive the service.
    if (conn.meta.role === 'display') {
      conn.send({
        type: 'result',
        id: msg.id ?? null,
        ok: false,
        error: { code: 'FORBIDDEN', message: 'Display clients cannot send commands.' },
      });
      return;
    }

    const handler = commands[msg.action];
    if (typeof handler !== 'function') {
      conn.send({
        type: 'result',
        id: msg.id ?? null,
        ok: false,
        error: { code: 'UNKNOWN_COMMAND', message: `Unknown command "${msg.action}".` },
      });
      return;
    }

    const params = { ...(msg.params || {}), origin: conn.meta.role };
    try {
      const data = await handler(params);
      conn.send({ type: 'result', id: msg.id ?? null, ok: true, action: msg.action, data });
    } catch (err) {
      const appError = err instanceof AppError ? err : Errors.internal(err);
      if (!(err instanceof AppError)) log.error(`command "${msg.action}" failed`, err);
      else log.debug(`command "${msg.action}" rejected: ${appError.code}`);
      conn.send({ type: 'result', id: msg.id ?? null, ok: false, action: msg.action, ...appError.toJSON() });
    }
  }

  return {
    wss,
    broadcastState,
    notify,
    connectionSummary,
    close: () => wss.close(),
  };
}

module.exports = { attachWebSocket };
