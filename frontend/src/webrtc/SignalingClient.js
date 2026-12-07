/**
 * FileNexa WebRTC Signaling Client
 * Supports both Socket.IO WebSockets (persistent hosts) and stateless HTTP Polling
 * signaling (Vercel serverless / WebSocket-restricted networks) with automatic fallback.
 */

import { io } from 'socket.io-client';

const defaultSignalingUrl = (() => {
  const envUrl = (typeof import.meta !== 'undefined' && import.meta.env && (import.meta.env.VITE_SIGNALING_URL || import.meta.env.VITE_API_URL))
    ? String(import.meta.env.VITE_SIGNALING_URL || import.meta.env.VITE_API_URL).trim()
    : '';
  if (envUrl) return envUrl.replace(/\/+$/, '');
  return typeof window !== 'undefined' ? window.location.origin : '';
})();

export class SignalingClient {
  constructor(serverUrl, roomCode, role, ttlSeconds = 0, transportMode = 'socketio') {
    this.serverUrl = (serverUrl ? String(serverUrl).trim().replace(/\/+$/, '') : '') || defaultSignalingUrl;
    this.roomCode = roomCode;
    this.role = role;
    this.ttlSeconds = Number(ttlSeconds) || 0;
    this.transportMode = transportMode === 'http' ? 'http' : 'socketio';
    this.socket = null;
    this.handlers = {};
    this.isClosed = false;

    // HTTP polling signaling state
    this._httpPeerId = null;
    this._httpLastSeq = 0;
    this._httpPollTimer = null;
    this._httpPollDelayMs = 550;
    this._httpSendQueue = Promise.resolve();
    this._httpJoined = false;
    this._unloadHandler = null;
  }

  on(event, callback) {
    this.handlers[event] = callback;
  }

  emit(event, data) {
    if (this.isClosed) return;
    if (this.transportMode === 'http') {
      this._emitHttp(event, data);
      return;
    }
    if (this.socket && this.socket.connected) {
      this.socket.emit(event, data);
    }
  }

  _emitHttp(event, data) {
    if (!this._httpPeerId || this.isClosed) return;
    const room = encodeURIComponent(this.roomCode);
    const body = JSON.stringify({
      peer_id: this._httpPeerId,
      event,
      data: data || {},
    });
    this._httpSendQueue = this._httpSendQueue
      .then(() =>
        fetch(`${this.serverUrl}/api/v1/p2p/rooms/${room}/signal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body,
        })
      )
      .then(async (res) => {
        if (!res.ok) {
          const payload = await res.json().catch(() => null);
          const detail = payload?.detail || '';
          if (res.status === 410) {
            if (detail.toLowerCase().includes('burn')) {
              this.handlers.burned?.(detail);
            } else {
              this.handlers.expired?.(detail);
            }
            this.disconnect();
          }
        }
      })
      .catch(() => {});
  }

  _startHttpPolling() {
    if (this._httpPollTimer) {
      clearTimeout(this._httpPollTimer);
      this._httpPollTimer = null;
    }
    const tick = async () => {
      if (this.isClosed || !this._httpPeerId || this.transportMode !== 'http') return;
      try {
        const room = encodeURIComponent(this.roomCode);
        const peer = encodeURIComponent(this._httpPeerId);
        const res = await fetch(
          `${this.serverUrl}/api/v1/p2p/rooms/${room}/poll?peer_id=${peer}&after=${this._httpLastSeq}`,
          { headers: { Accept: 'application/json' } }
        );
        if (this.isClosed) return;
        if (res.ok) {
          const payload = await res.json();
          if (typeof payload.last_seq === 'number') {
            this._httpLastSeq = Math.max(this._httpLastSeq, payload.last_seq);
          }
          for (const ev of payload.events || []) {
            if (this.isClosed) return;
            if (ev.event === 'webrtc_offer' || ev.event === 'webrtc_answer') {
              this._httpPollDelayMs = 1500;
            }
            this._dispatchHttpEvent(ev.event, ev.data);
          }
          if (payload.burned) {
            this._httpJoined = false;
            this.handlers.burned?.('This transfer was protected with Burn After Read and has self-destructed.', payload);
            this.disconnect();
            return;
          }
          if (payload.expired) {
            this._httpJoined = false;
            this.handlers.expired?.('This transfer link time limit has expired.');
            this.disconnect();
            return;
          }
        }
      } catch (_) {
        // retry on next poll tick
      }
      if (!this.isClosed && this.transportMode === 'http') {
        this._httpPollTimer = setTimeout(tick, this._httpPollDelayMs);
      }
    };
    this._httpPollTimer = setTimeout(tick, 250);
  }

  _dispatchHttpEvent(eventName, data) {
    if (eventName === 'room_joined') {
      this.handlers.status?.(`Joined transfer room (${data?.peer_count || 1} peer(s))`);
      this.handlers.room_joined?.(data);
    } else if (eventName === 'room_expired') {
      this.handlers.expired?.('This transfer link time limit has expired.');
    } else if (eventName === 'transfer_burned') {
      this.handlers.burned?.('This transfer was protected with Burn After Read and has self-destructed.', data);
    } else if (eventName && typeof this.handlers[eventName] === 'function') {
      this.handlers[eventName](data);
    }
  }

  async _connectHttp() {
    this.transportMode = 'http';
    this.handlers.status?.('Connecting via HTTP P2P signaling...');
    const room = encodeURIComponent(this.roomCode);
    const res = await fetch(`${this.serverUrl}/api/v1/p2p/rooms/${room}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        role: this.role,
        ttl_seconds: this.ttlSeconds,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.detail || `Could not join P2P room (${res.status}).`;
      if (res.status === 410 && msg.toLowerCase().includes('burn')) {
        this.handlers.burned?.(msg, data);
        throw Object.assign(new Error(msg), { burned: true });
      }
      if (res.status === 410) {
        this.handlers.expired?.(msg);
        throw new Error(msg);
      }
      this.handlers.error?.(msg);
      throw new Error(msg);
    }

    this._httpPeerId = data.peer_id;
    this._httpLastSeq = Number(data.last_seq || 0);
    this._httpJoined = true;

    this.handlers.status?.(`Joined transfer room (${data.peer_count} peer(s))`);
    this.handlers.room_joined?.(data);
    this._startHttpPolling();
    return data;
  }

  connect() {
    this.isClosed = false;
    if (typeof window !== 'undefined' && !this._unloadHandler && this.role === 'sender') {
      this._unloadHandler = () => { this.disconnect(); };
      window.addEventListener('pagehide', this._unloadHandler);
    }
    if (this.transportMode === 'http') {
      return this._connectHttp();
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let connectTimer = null;

      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        fn(value);
      };

      const fallbackToHttp = () => {
        if (this.isClosed || settled) return;
        if (this.socket) {
          try {
            this.socket.removeAllListeners();
            this.socket.disconnect();
          } catch (_) {}
          this.socket = null;
        }
        this._connectHttp()
          .then((data) => settle(resolve, data))
          .catch((err) => settle(reject, err));
      };

      connectTimer = setTimeout(() => {
        fallbackToHttp();
      }, 6000);

      this.socket = io(this.serverUrl, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 6,
        reconnectionDelay: 500,
        reconnectionDelayMax: 2500,
        timeout: 5500
      });

      this.socket.on('connect', () => {
        if (this.isClosed) return;
        this.handlers.status?.(settled ? 'Reconnected to signaling server...' : 'Connected to signaling server. Joining room...');
        this.socket.emit('join_room', {
          room: this.roomCode,
          role: this.role,
          ttl_seconds: this.ttlSeconds
        });
      });

      this.socket.on('room_joined', (data) => {
        if (this.isClosed) return;
        this.handlers.status?.(`Joined transfer room (${data.peer_count} peer(s))`);
        this.handlers.room_joined?.(data);
        settle(resolve, data);
      });

      this.socket.on('room_error', (data) => {
        if (this.isClosed) return;
        const msg = data?.detail || 'Could not join P2P room.';
        this.handlers.error?.(msg);
        if (!settled) {
          this.disconnect();
          settle(reject, new Error(msg));
        }
      });

      this.socket.on('room_full', (data) => {
        if (this.isClosed) return;
        const msg = data?.detail
          || (data?.reason === 'system_capacity_reached'
            ? 'Signaling server capacity reached. Please try again shortly.'
            : 'This transfer room is already full (2 peers connected).');
        this.handlers.error?.(msg);
        if (!settled) {
          this.disconnect();
          settle(reject, new Error(msg));
        }
      });

      this.socket.on('room_expired', () => {
        if (this.isClosed) return;
        const msg = 'This transfer link time limit has expired.';
        this.handlers.expired?.(msg);
        if (!settled) {
          this.disconnect();
          settle(reject, new Error(msg));
        }
      });

      this.socket.on('transfer_burned', (data) => {
        if (this.isClosed) return;
        const msg = 'This transfer was protected with Burn After Read and has self-destructed.';
        this.handlers.burned?.(msg, data);
        if (!settled) {
          this.disconnect();
          settle(reject, Object.assign(new Error(msg), { burned: true }));
        }
      });

      this.socket.on('webrtc_offer', (data) => !this.isClosed && this.handlers.webrtc_offer?.(data));
      this.socket.on('webrtc_answer', (data) => !this.isClosed && this.handlers.webrtc_answer?.(data));
      this.socket.on('ice_candidate', (data) => !this.isClosed && this.handlers.ice_candidate?.(data));
      this.socket.on('transfer_meta', (data) => !this.isClosed && this.handlers.transfer_meta?.(data));
      this.socket.on('request_resume', (data) => !this.isClosed && this.handlers.request_resume?.(data));
      this.socket.on('request_ice_restart', (data) => !this.isClosed && this.handlers.request_ice_restart?.(data));
      this.socket.on('transfer_status', (data) => !this.isClosed && this.handlers.transfer_status?.(data));
      this.socket.on('peer_disconnected', (data) => !this.isClosed && this.handlers.peer_disconnected?.(data));

      this.socket.on('connect_error', () => {
        if (this.isClosed) return;
        if (!settled) {
          fallbackToHttp();
        } else {
          this.handlers.status?.('Reconnecting to signaling server...');
        }
      });
    });
  }

  disconnect() {
    this.isClosed = true;
    if (this._unloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this._unloadHandler);
      this._unloadHandler = null;
    }
    if (this._httpPollTimer) {
      clearTimeout(this._httpPollTimer);
      this._httpPollTimer = null;
    }
    if (this.transportMode === 'http' && this._httpPeerId && this._httpJoined) {
      const peerId = this._httpPeerId;
      this._httpPeerId = null;
      this._httpJoined = false;
      try {
        fetch(`${this.serverUrl}/api/v1/p2p/rooms/${encodeURIComponent(this.roomCode)}/signal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ peer_id: peerId, event: 'leave_room', data: {} }),
          keepalive: true,
        }).catch(() => {});
      } catch (_) {}
    }
    if (this.socket) {
      try {
        if (this.socket.connected) {
          this.socket.emit('leave_room', { room: this.roomCode });
        }
        this.socket.removeAllListeners();
        this.socket.disconnect();
      } catch (_) {}
      this.socket = null;
    }
  }
}
