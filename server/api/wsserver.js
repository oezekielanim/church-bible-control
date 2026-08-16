'use strict';
/**
 * Minimal RFC 6455 WebSocket server.
 *
 * Written by hand rather than pulled from npm so the whole plugin installs with
 * zero dependencies - a church media PC should not need `npm install` to work,
 * and the OBS plugin bundle should not ship a node_modules tree.
 *
 * Scope is deliberately narrow and matches exactly what this plugin needs:
 *   - text frames (JSON messages), fragmented or not
 *   - ping/pong keepalive with dead-peer detection
 *   - clean close handshake
 *   - no extensions (permessage-deflate is declined), no binary payloads
 *
 * Verse payloads are a few kilobytes at most, so compression would cost CPU
 * during a stream for no useful gain.
 */

const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const { logger } = require('../core/logger');

const log = logger('ws');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const OP = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
};

/** Refuse absurd frames outright rather than buffering them. */
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const PING_INTERVAL_MS = 20000;
const PONG_TIMEOUT_MS = 45000;

class WebSocketConnection extends EventEmitter {
  constructor(socket, request) {
    super();
    this.socket = socket;
    this.request = request;
    this.open = true;
    this.lastPongAt = Date.now();

    /** Application-assigned metadata (role, output id, client name). */
    this.meta = {};

    this._buffer = Buffer.alloc(0);
    this._fragments = [];
    this._fragmentOp = null;
    this._fragmentBytes = 0;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => {
      log.debug('socket error:', err.message);
      this._teardown(1006, 'socket error');
    });
    socket.on('close', () => this._teardown(1006, 'socket closed'));
  }

  // -- reading ------------------------------------------------------------

  _onData(chunk) {
    this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : chunk;

    // Parse as many complete frames as the buffer holds.
    for (;;) {
      const frame = this._readFrame();
      if (!frame) break;
      try {
        this._handleFrame(frame);
      } catch (err) {
        log.warn('frame handling failed:', err.message);
        this.close(1011, 'internal error');
        break;
      }
    }
  }

  /** @returns {null|{fin, opcode, payload}} null when more bytes are needed. */
  _readFrame() {
    const buf = this._buffer;
    if (buf.length < 2) return null;

    const first = buf[0];
    const second = buf[1];
    const fin = (first & 0x80) !== 0;
    const rsv = first & 0x70;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;

    // We negotiate no extensions, so any reserved bit is a protocol error.
    if (rsv !== 0) {
      this.close(1002, 'reserved bits must be zero');
      return null;
    }

    if (length === 126) {
      if (buf.length < offset + 2) return null;
      length = buf.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      if (buf.length < offset + 8) return null;
      const big = buf.readBigUInt64BE(offset);
      if (big > BigInt(MAX_MESSAGE_BYTES)) {
        this.close(1009, 'message too large');
        return null;
      }
      length = Number(big);
      offset += 8;
    }

    if (length > MAX_MESSAGE_BYTES) {
      this.close(1009, 'message too large');
      return null;
    }

    // RFC 6455: every client-to-server frame must be masked.
    if (!masked) {
      this.close(1002, 'client frames must be masked');
      return null;
    }
    if (buf.length < offset + 4 + length) return null;

    const mask = buf.subarray(offset, offset + 4);
    offset += 4;

    const payload = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i++) payload[i] = buf[offset + i] ^ mask[i & 3];
    offset += length;

    this._buffer = buf.subarray(offset);
    return { fin, opcode, payload };
  }

  _handleFrame({ fin, opcode, payload }) {
    switch (opcode) {
      case OP.PING:
        this._send(OP.PONG, payload);
        return;

      case OP.PONG:
        this.lastPongAt = Date.now();
        return;

      case OP.CLOSE: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        this._send(OP.CLOSE, payload.subarray(0, 2));
        this._teardown(code, 'peer closed');
        return;
      }

      case OP.TEXT:
      case OP.BINARY:
        if (this._fragmentOp !== null) {
          this.close(1002, 'interleaved fragments');
          return;
        }
        if (fin) {
          this._deliver(opcode, payload);
          return;
        }
        this._fragmentOp = opcode;
        this._fragments = [payload];
        this._fragmentBytes = payload.length;
        return;

      case OP.CONTINUATION: {
        if (this._fragmentOp === null) {
          this.close(1002, 'continuation without a start frame');
          return;
        }
        this._fragmentBytes += payload.length;
        if (this._fragmentBytes > MAX_MESSAGE_BYTES) {
          this.close(1009, 'message too large');
          return;
        }
        this._fragments.push(payload);
        if (!fin) return;

        const full = Buffer.concat(this._fragments, this._fragmentBytes);
        const op = this._fragmentOp;
        this._fragments = [];
        this._fragmentOp = null;
        this._fragmentBytes = 0;
        this._deliver(op, full);
        return;
      }

      default:
        this.close(1002, `unknown opcode ${opcode}`);
    }
  }

  _deliver(opcode, payload) {
    if (opcode === OP.BINARY) return; // not used by this protocol
    const text = payload.toString('utf8');
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      this.emit('invalid', text);
      return;
    }
    this.emit('message', message);
  }

  // -- writing ------------------------------------------------------------

  _send(opcode, payload) {
    if (!this.open || this.socket.destroyed) return false;

    const length = payload.length;
    let header;

    if (length < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = length;
    } else if (length < 65536) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(length, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    header[0] = 0x80 | opcode; // FIN + opcode
    // Server-to-client frames are never masked.

    try {
      this.socket.write(header);
      if (length) this.socket.write(payload);
      return true;
    } catch (err) {
      log.debug('write failed:', err.message);
      this._teardown(1006, 'write failed');
      return false;
    }
  }

  /** Send a JSON message. Returns false if the peer is gone. */
  send(message) {
    let json;
    try {
      json = JSON.stringify(message);
    } catch (err) {
      log.error('refusing to send an unserialisable message:', err.message);
      return false;
    }
    return this._send(OP.TEXT, Buffer.from(json, 'utf8'));
  }

  ping() {
    return this._send(OP.PING, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this._send(OP.CLOSE, payload);
    this._teardown(code, reason);
  }

  _teardown(code, reason) {
    if (!this.open) return;
    this.open = false;
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
    this.emit('close', { code, reason });
    this.removeAllListeners();
  }
}

/**
 * Attaches to an existing http.Server and upgrades matching requests.
 */
class WebSocketServer extends EventEmitter {
  /**
   * @param {import('node:http').Server} httpServer
   * @param {object} opts
   * @param {function(URL, import('node:http').IncomingMessage): (boolean|string)} opts.verify
   *        return true to accept, or a string reason to reject with 403
   */
  constructor(httpServer, { verify = () => true } = {}) {
    super();
    this.clients = new Set();
    this.verify = verify;

    httpServer.on('upgrade', (req, socket, head) => this._onUpgrade(req, socket, head));

    this._heartbeat = setInterval(() => this._sweep(), PING_INTERVAL_MS);
    if (this._heartbeat.unref) this._heartbeat.unref();
  }

  _onUpgrade(req, socket, head) {
    const reject = (status, message) => {
      socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };

    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      return reject(400, 'Bad Request');
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) return reject(400, 'Bad Request');
    if (req.headers['sec-websocket-version'] !== '13') {
      socket.write('HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\n\r\n');
      return socket.destroy();
    }

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return reject(400, 'Bad Request');
    }

    const verdict = this.verify(url, req);
    if (verdict !== true) {
      log.warn(`rejected websocket upgrade from ${req.socket.remoteAddress}: ${verdict}`);
      return reject(403, 'Forbidden');
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + GUID)
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    socket.setNoDelay(true); // verse changes are tiny and latency-sensitive
    socket.setKeepAlive(true, 30000);

    const conn = new WebSocketConnection(socket, req);
    conn.url = url;
    this.clients.add(conn);
    conn.on('close', () => this.clients.delete(conn));

    // Any bytes that arrived with the upgrade request.
    if (head && head.length) conn._onData(head);

    this.emit('connection', conn, url, req);
  }

  /** Drop peers that stopped answering pings - a closed OBS leaves sockets open. */
  _sweep() {
    const now = Date.now();
    for (const conn of this.clients) {
      if (now - conn.lastPongAt > PONG_TIMEOUT_MS) {
        log.info('dropping unresponsive client', conn.meta.role || '');
        conn.close(1001, 'no pong');
        continue;
      }
      conn.ping();
    }
  }

  /** Send to every client matching a predicate. */
  broadcast(message, predicate = null) {
    let sent = 0;
    for (const conn of this.clients) {
      if (!conn.open) continue;
      if (predicate && !predicate(conn)) continue;
      if (conn.send(message)) sent++;
    }
    return sent;
  }

  countBy(predicate) {
    let n = 0;
    for (const conn of this.clients) if (conn.open && predicate(conn)) n++;
    return n;
  }

  close() {
    clearInterval(this._heartbeat);
    for (const conn of [...this.clients]) conn.close(1001, 'server shutting down');
    this.clients.clear();
  }
}

module.exports = { WebSocketServer, WebSocketConnection, OP };
