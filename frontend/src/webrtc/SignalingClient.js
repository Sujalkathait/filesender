/**
 * FileNexa WebRTC Signaling Client
 * Handles Socket.IO connection, automatic reconnection, and event emission/listening.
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
  constructor(serverUrl, roomCode, role, ttlSeconds = 0) {
    this.serverUrl = (serverUrl ? String(serverUrl).trim().replace(/\/+$/, '') : '') || defaultSignalingUrl;
    this.roomCode = roomCode;
    this.role = role;
    this.ttlSeconds = Number(ttlSeconds) || 0;
    this.socket = null;
    this.handlers = {};
    this.isClosed = false;
  }

  on(event, callback) {
    this.handlers[event] = callback;
  }

  emit(event, data) {
    if (this.socket && this.socket.connected && !this.isClosed) {
      this.socket.emit(event, data);
    }
  }

  connect() {
    this.isClosed = false;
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

      connectTimer = setTimeout(() => {
        const err = new Error('Signaling server timed out. Check your connection and retry.');
        this.handlers.error?.(err.message);
        this.disconnect();
        settle(reject, err);
      }, 9000);

      this.socket = io(this.serverUrl, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 10,
        reconnectionDelay: 600,
        reconnectionDelayMax: 3000,
        timeout: 8000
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

      this.socket.on('connect_error', (err) => {
        if (this.isClosed) return;
        const msg = `Signaling server unreachable: ${err?.message || 'connection failed'}`;
        if (!settled) {
          this.handlers.error?.(msg);
          this.disconnect();
          settle(reject, new Error(msg));
        } else {
          this.handlers.status?.('Reconnecting to signaling server...');
        }
      });
    });
  }

  disconnect() {
    this.isClosed = true;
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
