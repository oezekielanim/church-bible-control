/**
 * Client for the Bible Control service.
 *
 * Shared by the dock and the phone remote. Two transports:
 *   WebSocket  live control + state. Auto-reconnects with backoff, because a
 *              dropped socket mid-service must recover without the operator
 *              noticing.
 *   REST       configuration and CRUD.
 *
 * Commands sent over the socket are correlated by id and returned as promises,
 * so calling code reads like ordinary async work.
 */

const RECONNECT_MIN_MS = 400;
const RECONNECT_MAX_MS = 5000;
const COMMAND_TIMEOUT_MS = 15000;

export class BibleControlClient extends EventTarget {
  /**
   * @param {object} opts
   * @param {'control'|'remote'|'display'} opts.role
   * @param {string} [opts.token]  required for off-machine remotes
   * @param {string} [opts.base]   defaults to the page origin
   */
  constructor({ role = 'control', token = null, base = null, name = '' } = {}) {
    super();
    this.role = role;
    this.token = token;
    this.name = name;
    this.base = base || location.origin;

    this.socket = null;
    this.connected = false;
    this.state = null;

    this._pending = new Map();
    this._nextId = 1;
    this._backoff = RECONNECT_MIN_MS;
    this._reconnectTimer = null;
    this._closedByUs = false;
  }

  // -- lifecycle ----------------------------------------------------------

  connect() {
    this._closedByUs = false;
    this._openSocket();
  }

  disconnect() {
    this._closedByUs = true;
    clearTimeout(this._reconnectTimer);
    if (this.socket) {
      try {
        this.socket.close(1000, 'client closing');
      } catch {
        /* ignore */
      }
    }
  }

  _openSocket() {
    const url = new URL('/ws', this.base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('role', this.role);
    if (this.name) url.searchParams.set('name', this.name);
    if (this.token) url.searchParams.set('token', this.token);

    let socket;
    try {
      socket = new WebSocket(url);
    } catch (err) {
      this._scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener('open', () => {
      this.connected = true;
      this._backoff = RECONNECT_MIN_MS;
      this._emit('connection', { connected: true });
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      this._handle(msg);
    });

    socket.addEventListener('close', () => {
      this.connected = false;
      this._failPending('Connection to Bible Control was lost.');
      this._emit('connection', { connected: false });
      if (!this._closedByUs) this._scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      // 'close' always follows; reconnect is handled there.
    });
  }

  _scheduleReconnect() {
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => this._openSocket(), this._backoff);
    this._backoff = Math.min(RECONNECT_MAX_MS, Math.round(this._backoff * 1.7));
  }

  _handle(msg) {
    switch (msg.type) {
      case 'welcome':
        this._emit('welcome', msg);
        return;

      case 'control:state':
      case 'display:state':
        this.state = msg;
        this._emit('state', msg);
        return;

      case 'event':
        this._emit(`event:${msg.name}`, msg.data);
        this._emit('event', msg);
        return;

      case 'result': {
        const pending = this._pending.get(msg.id);
        if (!pending) return;
        this._pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.ok) pending.resolve(msg.data);
        else pending.reject(toError(msg.error));
        return;
      }

      case 'error':
        this._emit('server-error', msg.error);
        return;

      default:
        return;
    }
  }

  _failPending(message) {
    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error(message), { code: 'DISCONNECTED' }));
    }
    this._pending.clear();
  }

  // -- commands -----------------------------------------------------------

  /**
   * Send a live command.
   * Falls back to the REST endpoint when the socket is down so a single
   * dropped frame never blocks the operator (SHOW must always work).
   */
  command(action, params = {}) {
    if (!this.connected || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return this.post(`/api/command/${encodeURIComponent(action)}`, params);
    }

    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(Object.assign(new Error(`"${action}" timed out.`), { code: 'TIMEOUT' }));
      }, COMMAND_TIMEOUT_MS);

      this._pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ type: 'command', id, action, params }));
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  // -- REST ---------------------------------------------------------------

  async request(method, path, body = null, { raw = false } = {}) {
    const url = new URL(path, this.base);
    if (this.token) url.searchParams.set('token', this.token);

    const init = { method, headers: {} };
    if (this.token) init.headers['X-Bible-Token'] = this.token;

    if (body instanceof Blob || body instanceof ArrayBuffer) {
      init.body = body;
      init.headers['Content-Type'] = 'application/octet-stream';
    } else if (body !== null && body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['Content-Type'] = 'application/json';
    }

    let res;
    try {
      res = await fetch(url, init);
    } catch (err) {
      throw Object.assign(new Error('Bible Control is not responding. Is the service running?'), {
        code: 'SERVICE_UNREACHABLE',
        cause: err,
      });
    }

    if (raw) return res;

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (!res.ok) throw toError(payload && payload.error, res.status);
    return payload;
  }

  get(path) {
    return this.request('GET', path);
  }
  post(path, body) {
    return this.request('POST', path, body ?? {});
  }
  put(path, body) {
    return this.request('PUT', path, body ?? {});
  }
  del(path) {
    return this.request('DELETE', path);
  }

  /** Upload raw file bytes (Bible modules, logos, backgrounds). */
  upload(path, file) {
    const url = `${path}${path.includes('?') ? '&' : '?'}filename=${encodeURIComponent(file.name)}`;
    return this.request('POST', url, file);
  }

  // -- events -------------------------------------------------------------

  _emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  /** Convenience wrapper so callers can `client.on('state', fn)`. */
  on(name, handler) {
    const wrapped = (e) => handler(e.detail, e);
    this.addEventListener(name, wrapped);
    return () => this.removeEventListener(name, wrapped);
  }
}

/** Normalise a server error object into a real Error with a `code`. */
export function toError(error, status = 0) {
  const message = (error && error.message) || 'Something went wrong.';
  return Object.assign(new Error(message), {
    code: (error && error.code) || 'ERROR',
    detail: error && error.detail,
    status,
  });
}
