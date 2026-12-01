/**
 * FileNexa Peer Connection Manager
 * Manages RTCPeerConnection lifecycle, ICE servers, ICE restart recovery, and mode detection (LAN / STUN / TURN).
 */

import { DEFAULT_MAX_FRAME_PAYLOAD } from './packetFraming.js';

export const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' }
];

export class PeerManager {
  constructor({ iceServers, onIceCandidate, onConnectionStateChange, onModeDetected }) {
    this.iceServers = iceServers && iceServers.length > 0 ? iceServers : DEFAULT_ICE_SERVERS;
    this.onIceCandidate = onIceCandidate;
    this.onConnectionStateChange = onConnectionStateChange;
    this.onModeDetected = onModeDetected;
    this.peerConnection = null;
    this.connectionMode = 'detecting';
    this._reconnectTimer = null;
    this._didRestartIce = false;
  }

  createPeerConnection() {
    this.peerConnection = new RTCPeerConnection({ iceServers: this.iceServers });

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate && this.onIceCandidate) {
        this.onIceCandidate(event.candidate);
      }
    };

    this.peerConnection.oniceconnectionstatechange = () => {
      const state = this.peerConnection.iceConnectionState;
      this.onConnectionStateChange?.(state);

      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }

      if (state === 'connected' || state === 'completed') {
        this._didRestartIce = false;
        this.detectConnectionMode();
      } else if (state === 'disconnected') {
        this.onModeDetected?.('reconnecting');
        if (!this._didRestartIce && typeof this.peerConnection.restartIce === 'function') {
          this._reconnectTimer = setTimeout(() => {
            if (this.peerConnection && this.peerConnection.iceConnectionState === 'disconnected') {
              this._didRestartIce = true;
              try { this.peerConnection.restartIce(); } catch (_) {}
            }
          }, 3000);
        }
      } else if (state === 'failed') {
        this.onModeDetected?.('failed');
      }
    };

    return this.peerConnection;
  }

  /**
   * Compute a conservative SCTP-safe frame payload size for DataChannel.send().
   */
  getMaxFrameSize() {
    const sctpMax = this.peerConnection?.sctp?.maxMessageSize;
    if (typeof sctpMax === 'number' && Number.isFinite(sctpMax) && sctpMax > 2048) {
      return Math.max(16384, Math.min(32768, Math.floor((sctpMax - 256) / 1024) * 1024));
    }
    return DEFAULT_MAX_FRAME_PAYLOAD;
  }

  async detectConnectionMode() {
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
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this.peerConnection) {
      try { this.peerConnection.close(); } catch (_) {}
    }
  }
}
