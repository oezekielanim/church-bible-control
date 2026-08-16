/**
 * obs-websocket v5 client (spec section 16).
 *
 * Runs in the dock's browser context rather than on the server, for one good
 * reason: the dock is already inside OBS, and the browser gives us a WebSocket
 * client for free. The server would need a second hand-written one.
 *
 * Everything discovered here is POSTed to the Bible Control service so the
 * phone remote and the settings screen see the same scene list.
 *
 * If obs-websocket is disabled or password-protected with a password we do not
 * have, this fails quietly. Scene detection is a convenience - scripture
 * display never depends on it, because the Browser Source pulls from our own
 * server.
 */

const OPCODE = {
  HELLO: 0,
  IDENTIFY: 1,
  IDENTIFIED: 2,
  EVENT: 5,
  REQUEST: 6,
  REQUEST_RESPONSE: 7,
};

const DEFAULT_URL = 'ws://127.0.0.1:4455';
const CONNECT_TIMEOUT_MS = 4000;

export async function connectObs(ctx, { url = null, password = null } = {}) {
  const target = url || readStoredUrl() || DEFAULT_URL;

  let socket;
  try {
    socket = new WebSocket(target);
  } catch {
    return null;
  }

  const pending = new Map();
  let requestId = 0;

  const request = (type, data = {}) =>
    new Promise((resolve, reject) => {
      const id = String(++requestId);
      pending.set(id, { resolve, reject });
      socket.send(
        JSON.stringify({ op: OPCODE.REQUEST, d: { requestType: type, requestId: id, requestData: data } }),
      );
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`${type} timed out`));
        }
      }, 5000);
    });

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('obs-websocket did not respond')), CONNECT_TIMEOUT_MS);

    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('could not reach obs-websocket'));
    });
    socket.addEventListener('close', () => clearTimeout(timer));

    socket.addEventListener('message', async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.op) {
        case OPCODE.HELLO: {
          const identify = { rpcVersion: 1, eventSubscriptions: (1 << 2) | (1 << 0) }; // scenes + general
          const auth = msg.d && msg.d.authentication;
          if (auth) {
            if (!password) {
              clearTimeout(timer);
              socket.close();
              reject(new Error('obs-websocket requires a password'));
              return;
            }
            identify.authentication = await buildAuth(password, auth.salt, auth.challenge);
          }
          socket.send(JSON.stringify({ op: OPCODE.IDENTIFY, d: identify }));
          return;
        }

        case OPCODE.IDENTIFIED:
          clearTimeout(timer);
          resolve();
          return;

        case OPCODE.REQUEST_RESPONSE: {
          const entry = pending.get(msg.d.requestId);
          if (!entry) return;
          pending.delete(msg.d.requestId);
          if (msg.d.requestStatus && msg.d.requestStatus.result) entry.resolve(msg.d.responseData || {});
          else entry.reject(new Error((msg.d.requestStatus && msg.d.requestStatus.comment) || 'request failed'));
          return;
        }

        case OPCODE.EVENT: {
          // Re-scan when the scene collection changes, so the settings list
          // does not go stale between services.
          const type = msg.d && msg.d.eventType;
          if (['SceneListChanged', 'SceneItemCreated', 'SceneItemRemoved', 'CurrentProgramSceneChanged'].includes(type)) {
            scheduleScan();
          }
          return;
        }

        default:
          return;
      }
    });
  });

  try {
    await ready;
  } catch (err) {
    // Tell the service so the settings screen can explain the situation.
    ctx.client.post('/api/obs/error', { message: err.message }).catch(() => {});
    return null;
  }

  // ── scanning ────────────────────────────────────────────────────────────

  let scanTimer = null;
  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => scan().catch(() => {}), 400);
  }

  async function scan() {
    const [sceneList, versionInfo] = await Promise.all([
      request('GetSceneList'),
      request('GetVersion').catch(() => ({})),
    ]);

    const scenes = [];
    for (const scene of sceneList.scenes || []) {
      const name = scene.sceneName;
      let sources = [];
      try {
        const items = await request('GetSceneItemList', { sceneName: name });
        sources = (items.sceneItems || []).map((item) => ({
          name: item.sourceName,
          kind: item.inputKind || item.sourceType || null,
        }));
      } catch {
        sources = [];
      }
      scenes.push({ name, sources });
    }

    await ctx.client.post('/api/obs/report', {
      scenes,
      currentScene: sceneList.currentProgramSceneName || null,
      obsVersion: versionInfo.obsVersion || null,
      via: 'obs-websocket',
    });
  }

  await scan().catch(() => {});

  socket.addEventListener('close', () => {
    ctx.client.post('/api/obs/error', { message: 'obs-websocket disconnected' }).catch(() => {});
  });

  return { request, scan, close: () => socket.close() };
}

/**
 * obs-websocket v5 authentication:
 *   secret = base64(sha256(password + salt))
 *   auth   = base64(sha256(secret + challenge))
 */
async function buildAuth(password, salt, challenge) {
  const secret = await sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

async function sha256Base64(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function readStoredUrl() {
  try {
    return localStorage.getItem('bibleControl.obsWebsocketUrl');
  } catch {
    return null;
  }
}
