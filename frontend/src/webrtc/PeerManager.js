/**
 * FileNexa Peer Connection Manager
 * Manages RTCPeerConnection lifecycle, ICE servers, automatic ICE restart recovery,
 * network-change handling, and mode detection (LAN / STUN / TURN).
 */

import { DEFAULT_MAX_FRAME_PAYLOAD } from './packetFraming.js';

export const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' }
];

export class PeerManager {
  constructor({ iceServers, onIceCandidate, onConnectionStateChange, onModeDetected, onNeedIceRestart, onConnectionFailed }) {
    this.iceServers = iceServers && iceServers.length > 0 ? iceServers : DEFAULT_ICE_SERVERS;
    this.onIceCandidate = onIceCandidate;
    this.onConnectionStateChange = onConnectionStateChange;
    this.onModeDetected = onModeDetected;
    this.onNeedIceRestart = onNeedIceRestart;
    this.onConnectionFailed = onConnectionFailed;
    this.peerConnection = null;
    this.connectionMode = 'detecting';
    this._reconnectTimer = null;
    this._iceRestartAttempts = 0;
    this._maxIceRestarts = 3;
    this._closed = false;
    this._onlineHandler = null;
  }

  createPeerConnection() {
    this._closed = false;
    this._iceRestartAttempts = 0;
    this.peerConnection = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 4
    });

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate && this.onIceCandidate && !this._closed) {
        this.onIceCandidate(event.candidate);
      }
    };

    const handleStateCheck = (state) => {
      if (this._closed || !this.peerConnection) return;
      this.onConnectionStateChange?.(state);

      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }

      if (state === 'connected' || state === 'completed') {
        this._iceRestartAttempts = 0;
        this.detectConnectionMode();
      } else if (state === 'disconnected') {
        this.onModeDetected?.('reconnecting');
        if (this._iceRestartAttempts < this._maxIceRestarts) {
          this._reconnectTimer = setTimeout(() => {
            if (!this._closed && this.peerConnection && (this.peerConnection.iceConnectionState === 'disconnected' || this.peerConnection.connectionState === 'disconnected')) {
              this._triggerIceRestart();
            }
          }, 2000);
        }
      } else if (state === 'failed') {
        if (this._iceRestartAttempts < this._maxIceRestarts) {
          this.onModeDetected?.('reconnecting');
          this._triggerIceRestart();
        } else {
          this.onModeDetected?.('failed');
          this.onConnectionFailed?.('Peer connection lost and automatic recovery exhausted.');
        }
      }
    };

    this.peerConnection.oniceconnectionstatechange = () => {
      if (this.peerConnection) {
        handleStateCheck(this.peerConnection.iceConnectionState);
      }
    };

    this.peerConnection.onconnectionstatechange = () => {
      if (this.peerConnection) {
        const cs = this.peerConnection.connectionState;
        if (cs === 'failed' || cs === 'connected') {
          handleStateCheck(cs);
        }
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._onlineHandler = () => {
        if (this._closed || !this.peerConnection) return;
        const st = this.peerConnection.iceConnectionState;
        if (st === 'disconnected' || st === 'failed') {
          this._iceRestartAttempts = Math.min(this._iceRestartAttempts, this._maxIceRestarts - 1);
          this._triggerIceRestart();
        }
      };
      window.addEventListener('online', this._onlineHandler);
    }

    return this.peerConnection;
  }

  _triggerIceRestart() {
    if (this._closed || !this.peerConnection) return;
    if (this._iceRestartAttempts >= this._maxIceRestarts) return;
    this._iceRestartAttempts += 1;
    try {
      if (typeof this.peerConnection.restartIce === 'function') {
        this.peerConnection.restartIce();
      }
    } catch (_) {}
    this.onNeedIceRestart?.(this._iceRestartAttempts);
  }

  /**
   * Compute a conservative SCTP-safe total wire frame budget for DataChannel.send().
   */
  getMaxFrameSize() {
    const sctpMax = this.peerConnection?.sctp?.maxMessageSize;
    if (typeof sctpMax === 'number' && Number.isFinite(sctpMax) && sctpMax > 2048) {
      return Math.max(1024, Math.min(32768, Math.floor((sctpMax - 256) / 1024) * 1024));
    }
    return DEFAULT_MAX_FRAME_PAYLOAD;
  }

  async detectConnectionMode() {
    if (this._closed || !this.peerConnection) return;
    try {
      const stats = await this.peerConnection.getStats();
      let mode = 'wan-stun';

      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded') {
          const localReport = stats.get(report.localCandidateId);
          const remoteReport = stats.get(report.remoteCandidateId);

          if (localReport && remoteReport) {
            const localType = localReport.candidateType;
            const remoteType = remoteReport.candidateType;

            if (localType === 'host' && remoteType === 'host') {
              mode = 'lan';
            } else if (localType === 'relay' || remoteType === 'relay') {
              mode = 'wan-turn';
            } else {
              mode = 'wan-stun';
            }
          }
        }
      });

      this.connectionMode = mode;
      this.onModeDetected?.(mode);
    } catch (_) {
      this.connectionMode = 'wan-stun';
      this.onModeDetected?.('wan-stun');
    }
  }

  close() {
    this._closed = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this._onlineHandler);
      this._onlineHandler = null;
    }
    if (this.peerConnection) {
      try {
        this.peerConnection.onicecandidate = null;
        this.peerConnection.oniceconnectionstatechange = null;
        this.peerConnection.onconnectionstatechange = null;
        this.peerConnection.ondatachannel = null;
        this.peerConnection.close();
      } catch (_) {}
      this.peerConnection = null;
    }
  }
}
