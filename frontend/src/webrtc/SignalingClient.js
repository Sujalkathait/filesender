/**
 * SecureShare WebRTC Signaling Client
 * Handles Socket.IO connection and event emission/listening.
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
  }

  on(event, callback) {
    this.handlers[event] = callback;
  }

  emit(event, data) {
    if (this.socket && this.socket.connected) {
      this.socket.emit(event, data);
    }
  }

  connect() {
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
      }, 8000);

      this.socket = io(this.serverUrl, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 3,
        timeout: 7000
      });

      this.socket.on('connect', () => {
        this.handlers.status?.('Connected to signaling server. Joining room...');
        this.socket.emit('join_room', {
          room: this.roomCode,
          role: this.role,
          ttl_seconds: this.ttlSeconds
        });
      });

      this.socket.on('room_joined', (data) => {
        this.handlers.status?.(`Joined transfer room (${data.peer_count} peer(s))`);
        this.handlers.room_joined?.(data);
        settle(resolve, data);
      });

      this.socket.on('room_full', (data) => {
        const msg = data?.detail
          || (data?.reason === 'system_capacity_reached'
            ? 'Signaling server capacity reached. Please try again shortly.'
            : 'This transfer room is already full (2 peers connected).');
        this.handlers.error?.(msg);
        this.disconnect();
        settle(reject, new Error(msg));
      });

      this.socket.on('room_expired', () => {
        const msg = 'This transfer link time limit has expired.';
        this.handlers.expired?.(msg);
        this.handlers.error?.(msg);
        this.disconnect();
        settle(reject, new Error(msg));
      });

      this.socket.on('webrtc_offer', (data) => this.handlers.webrtc_offer?.(data));
      this.socket.on('webrtc_answer', (data) => this.handlers.webrtc_answer?.(data));
      this.socket.on('ice_candidate', (data) => this.handlers.ice_candidate?.(data));
      this.socket.on('transfer_meta', (data) => this.handlers.transfer_meta?.(data));
      this.socket.on('request_resume', (data) => this.handlers.request_resume?.(data));
      this.socket.on('transfer_status', (data) => this.handlers.transfer_status?.(data));
      this.socket.on('peer_disconnected', (data) => this.handlers.peer_disconnected?.(data));

      this.socket.on('connect_error', (err) => {
        const msg = `Signaling server unreachable: ${err?.message || 'connection failed'}`;
        this.handlers.error?.(msg);
        if (!settled) {
          this.disconnect();
          settle(reject, new Error(msg));
        }
      });
    });
  }

  disconnect() {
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
