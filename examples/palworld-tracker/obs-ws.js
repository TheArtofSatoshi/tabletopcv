// SPDX-License-Identifier: Apache-2.0
// Native OBS WebSocket v5 browser client (`ws://127.0.0.1:4455`).
// Zero external dependencies: uses standard `WebSocket` + Web Crypto `crypto.subtle.digest("SHA-256", ...)`.
// Implements OBS WebSocket v5 Op 0 (Hello), Op 1 (Identify), Op 2 (Identified),
// Op 5 (Event), Op 6 (Request), and Op 7 (RequestResponse).

export const OBS_WS_OP = Object.freeze({
  HELLO: 0,
  IDENTIFY: 1,
  IDENTIFIED: 2,
  REIDENTIFY: 3,
  EVENT: 5,
  REQUEST: 6,
  REQUEST_RESPONSE: 7,
});

// EventSubscription bitmask: General (1) | Scenes (4) | Outputs (64) = 69.
export const OBS_WS_EVENT_SUBSCRIPTIONS = 69;
export const OBS_WS_RPC_VERSION = 1;

const textEncoder = new TextEncoder();

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function sha256Base64(input) {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error("Web Crypto API unavailable (use http://127.0.0.1 or HTTPS for OBS password auth)");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(String(input)));
  return bytesToBase64(new Uint8Array(digest));
}

/**
 * Compute official OBS WebSocket v5 authentication string:
 * `base64(sha256(base64(sha256(password + salt)) + challenge))`.
 */
export async function computeObsAuth(password, salt, challenge) {
  const secret = await sha256Base64(`${password}${salt}`);
  return sha256Base64(`${secret}${challenge}`);
}

/**
 * Minimal native OBS WebSocket v5 client built on `EventTarget`.
 *
 * Emits `CustomEvent` events:
 * - `state`: connection status & live OBS state snapshot
 * - `record`: `RecordStateChanged` payload
 * - `stream`: `StreamStateChanged` payload
 * - `scene`: `CurrentProgramSceneChanged` payload
 * - `replay`: `ReplayBufferStateChanged` payload
 * - `event`: raw OBS v5 event `{ eventType, eventIntent, eventData }`
 */
export class ObsWebSocketClient extends EventTarget {
  constructor() {
    super();
    this._ws = null;
    this._url = "ws://127.0.0.1:4455";
    this._password = "";
    this._reqCounter = 0;
    this._pending = new Map();
    this._manualClose = false;
    this.state = this._initialState();
  }

  _initialState() {
    return {
      status: "disconnected", // "disconnected" | "connecting" | "authenticating" | "connected" | "error"
      message: "Disconnected",
      obsWebSocketVersion: null,
      scenes: [],
      currentProgramScene: null,
      recordActive: false,
      recordPaused: false,
      streamActive: false,
      replayBufferActive: false,
    };
  }

  get connected() {
    return this.state.status === "connected" && this._ws !== null && this._ws.readyState === WebSocket.OPEN;
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _updateState(patch) {
    this.state = { ...this.state, ...patch };
    this._emit("state", { ...this.state });
  }

  _rejectAllPending(reason) {
    for (const entry of this._pending.values()) {
      globalThis.clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this._pending.clear();
  }

  connect(url = "ws://127.0.0.1:4455", password = "") {
    this.disconnect();
    const targetUrl = typeof url === "string" && url.trim() ? url.trim() : "ws://127.0.0.1:4455";
    this._url = targetUrl;
    this._password = typeof password === "string" ? password : "";
    this._manualClose = false;

    this._updateState({
      ...this._initialState(),
      status: "connecting",
      message: `Connecting to ${targetUrl}`,
    });

    let ws;
    try {
      ws = new WebSocket(targetUrl);
    } catch (err) {
      this._password = "";
      this._updateState({
        status: "error",
        message: err instanceof Error ? err.message : "Invalid WebSocket URL",
      });
      return;
    }

    this._ws = ws;

    ws.addEventListener("message", (ev) => {
      if (this._ws !== ws) return;
      void this._handleMessage(ev.data);
    });

    ws.addEventListener("error", () => {
      if (this._ws !== ws) return;
      if (this.state.status !== "connected") {
        this._updateState({
          status: "error",
          message: "Unable to reach OBS WebSocket (check Tools > WebSocket Server Settings)",
        });
      }
    });

    ws.addEventListener("close", (ev) => {
      if (this._ws !== ws) return;
      this._ws = null;
      this._password = "";
      this._rejectAllPending("OBS WebSocket connection closed");

      if (this._manualClose) {
        this._updateState({
          ...this._initialState(),
          status: "disconnected",
          message: "Disconnected",
        });
        return;
      }

      if (ev.code === 4009) {
        this._updateState({
          ...this._initialState(),
          status: "error",
          message: "Authentication failed (check OBS WebSocket password)",
        });
      } else if (this.state.status === "error") {
        this._updateState({
          scenes: [],
          currentProgramScene: null,
          recordActive: false,
          recordPaused: false,
          streamActive: false,
          replayBufferActive: false,
        });
      } else {
        this._updateState({
          ...this._initialState(),
          status: "disconnected",
          message: ev.reason ? `Closed: ${ev.reason}` : "Disconnected from OBS",
        });
      }
    });
  }

  disconnect() {
    this._manualClose = true;
    this._password = "";
    this._rejectAllPending("Disconnected");
    if (this._ws) {
      const sock = this._ws;
      this._ws = null;
      try {
        sock.close(1000, "Client disconnect");
      } catch {
        // Ignore close errors.
      }
    }
    this._updateState({
      ...this._initialState(),
      status: "disconnected",
      message: "Disconnected",
    });
  }

  _sendFrame(op, d) {
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      throw new Error("OBS WebSocket is not open");
    }
    this._ws.send(JSON.stringify({ op, d }));
  }

  async _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg.op !== "number") return;
    const data = msg.d && typeof msg.d === "object" ? msg.d : {};

    if (msg.op === OBS_WS_OP.HELLO) {
      await this._handleHello(data);
      return;
    }
    if (msg.op === OBS_WS_OP.IDENTIFIED) {
      await this._handleIdentified(data);
      return;
    }
    if (msg.op === OBS_WS_OP.EVENT) {
      this._handleEvent(data);
      return;
    }
    if (msg.op === OBS_WS_OP.REQUEST_RESPONSE) {
      this._handleRequestResponse(data);
    }
  }

  async _handleHello(data) {
    const obsVersion = typeof data.obsWebSocketVersion === "string" ? data.obsWebSocketVersion : null;
    const identify = {
      rpcVersion: OBS_WS_RPC_VERSION,
      eventSubscriptions: OBS_WS_EVENT_SUBSCRIPTIONS,
    };

    const authInfo = data.authentication;
    if (authInfo && typeof authInfo.challenge === "string" && typeof authInfo.salt === "string") {
      this._updateState({
        status: "authenticating",
        message: "Authenticating with OBS",
        obsWebSocketVersion: obsVersion,
      });
      try {
        identify.authentication = await computeObsAuth(
          this._password,
          authInfo.salt,
          authInfo.challenge,
        );
      } catch (err) {
        this._updateState({
          status: "error",
          message: err instanceof Error ? err.message : "Authentication error",
        });
        this.disconnect();
        return;
      }
    } else {
      this._updateState({
        status: "authenticating",
        message: "Identifying with OBS",
        obsWebSocketVersion: obsVersion,
      });
    }

    // Drop in-memory password reference immediately after computing auth hash.
    this._password = "";

    try {
      this._sendFrame(OBS_WS_OP.IDENTIFY, identify);
    } catch (err) {
      this._updateState({
        status: "error",
        message: err instanceof Error ? err.message : "Failed to send Identify",
      });
    }
  }

  async _handleIdentified(_data) {
    this._updateState({
      status: "connected",
      message: this.state.obsWebSocketVersion
        ? `Connected (OBS WS ${this.state.obsWebSocketVersion})`
        : "Connected to OBS",
    });

    const [scenesRes, recRes, streamRes, replayRes] = await Promise.allSettled([
      this.getSceneList(),
      this.getRecordStatus(),
      this.getStreamStatus(),
      this.getReplayBufferStatus(),
    ]);

    if (!this.connected) return;

    const patch = {};
    if (scenesRes.status === "fulfilled" && scenesRes.value) {
      const rawScenes = Array.isArray(scenesRes.value.scenes) ? scenesRes.value.scenes : [];
      patch.scenes = rawScenes
        .map((s) => (s && typeof s.sceneName === "string" ? s.sceneName : null))
        .filter(Boolean)
        .reverse();
      if (typeof scenesRes.value.currentProgramSceneName === "string") {
        patch.currentProgramScene = scenesRes.value.currentProgramSceneName;
      }
    }
    if (recRes.status === "fulfilled" && recRes.value) {
      patch.recordActive = Boolean(recRes.value.outputActive);
      patch.recordPaused = Boolean(recRes.value.outputPaused);
    }
    if (streamRes.status === "fulfilled" && streamRes.value) {
      patch.streamActive = Boolean(streamRes.value.outputActive);
    }
    if (replayRes.status === "fulfilled" && replayRes.value) {
      patch.replayBufferActive = Boolean(replayRes.value.outputActive);
    }
    this._updateState(patch);
  }

  _handleEvent(data) {
    const eventType = typeof data.eventType === "string" ? data.eventType : "";
    const eventData = data.eventData && typeof data.eventData === "object" ? data.eventData : {};
    this._emit("event", { eventType, eventIntent: data.eventIntent ?? 0, eventData });

    if (eventType === "RecordStateChanged") {
      const outputState = typeof eventData.outputState === "string" ? eventData.outputState : "";
      const active =
        typeof eventData.outputActive === "boolean"
          ? eventData.outputActive
          : outputState === "OBS_WEBSOCKET_OUTPUT_STARTED" || outputState === "OBS_WEBSOCKET_OUTPUT_RESUMED";
      const paused = outputState === "OBS_WEBSOCKET_OUTPUT_PAUSED";
      this._updateState({ recordActive: active, recordPaused: paused });
      this._emit("record", {
        outputActive: active,
        outputState,
        outputPath: typeof eventData.outputPath === "string" ? eventData.outputPath : null,
      });
      return;
    }

    if (eventType === "StreamStateChanged") {
      const outputState = typeof eventData.outputState === "string" ? eventData.outputState : "";
      const active =
        typeof eventData.outputActive === "boolean"
          ? eventData.outputActive
          : outputState === "OBS_WEBSOCKET_OUTPUT_STARTED";
      this._updateState({ streamActive: active });
      this._emit("stream", { outputActive: active, outputState });
      return;
    }

    if (eventType === "CurrentProgramSceneChanged") {
      const sceneName = typeof eventData.sceneName === "string" ? eventData.sceneName : null;
      if (sceneName) {
        this._updateState({ currentProgramScene: sceneName });
        this._emit("scene", { sceneName });
      }
      return;
    }

    if (eventType === "SceneListChanged") {
      const rawScenes = Array.isArray(eventData.scenes) ? eventData.scenes : [];
      const scenes = rawScenes
        .map((s) => (s && typeof s.sceneName === "string" ? s.sceneName : null))
        .filter(Boolean)
        .reverse();
      this._updateState({ scenes });
      return;
    }

    if (eventType === "ReplayBufferStateChanged") {
      const outputState = typeof eventData.outputState === "string" ? eventData.outputState : "";
      const active =
        typeof eventData.outputActive === "boolean"
          ? eventData.outputActive
          : outputState === "OBS_WEBSOCKET_OUTPUT_STARTED";
      this._updateState({ replayBufferActive: active });
      this._emit("replay", { outputActive: active, outputState });
    }
  }

  _handleRequestResponse(data) {
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    const pending = this._pending.get(requestId);
    if (!pending) return;
    this._pending.delete(requestId);
    globalThis.clearTimeout(pending.timer);

    const status = data.requestStatus && typeof data.requestStatus === "object" ? data.requestStatus : {};
    if (status.result) {
      pending.resolve(data.responseData ?? {});
    } else {
      const comment = typeof status.comment === "string" && status.comment.trim()
        ? status.comment.trim()
        : `OBS request ${data.requestType || pending.requestType} failed (code ${status.code ?? "unknown"})`;
      pending.reject(new Error(comment));
    }
  }

  request(requestType, requestData = undefined, timeoutMs = 8000) {
    if (!this.connected) {
      return Promise.reject(new Error("Not connected to OBS WebSocket"));
    }
    this._reqCounter += 1;
    const requestId = `tcv-${Date.now()}-${this._reqCounter}`;
    const frame = { requestType, requestId };
    if (requestData !== undefined) {
      frame.requestData = requestData;
    }

    return new Promise((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        if (this._pending.delete(requestId)) {
          reject(new Error(`OBS request ${requestType} timed out`));
        }
      }, timeoutMs);

      this._pending.set(requestId, { resolve, reject, timer, requestType });
      try {
        this._sendFrame(OBS_WS_OP.REQUEST, frame);
      } catch (err) {
        this._pending.delete(requestId);
        globalThis.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  getSceneList() {
    return this.request("GetSceneList");
  }

  setCurrentProgramScene(sceneName) {
    return this.request("SetCurrentProgramScene", { sceneName });
  }

  getRecordStatus() {
    return this.request("GetRecordStatus");
  }

  startRecord() {
    return this.request("StartRecord");
  }

  stopRecord() {
    return this.request("StopRecord");
  }

  getStreamStatus() {
    return this.request("GetStreamStatus");
  }

  getReplayBufferStatus() {
    return this.request("GetReplayBufferStatus");
  }

  saveReplayBuffer() {
    return this.request("SaveReplayBuffer");
  }
}
