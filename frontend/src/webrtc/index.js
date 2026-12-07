/**
 * FileNexa WebRTC Module (Facade & Orchestration)
 * Assembles SignalingClient, PeerManager, SenderChannel, and ReceiverChannel
 * with ICE candidate queuing, automatic ICE restart renegotiation,
 * seamless resume across network drops, and synchronized expiry/burn handling.
 */

import { SignalingClient } from './SignalingClient.js';
import { PeerManager } from './PeerManager.js';
import { SenderChannel } from './SenderChannel.js';
import { ReceiverChannel } from './ReceiverChannel.js';
import { generateKey } from '../crypto.js';
import { calculateTransferPlan } from '../chunkManager.js';
import { bytesToHex } from '../hexUtils.js';

export class WebRTCSession {
  constructor({
    serverUrl,
    roomCode,
    role = 'sender',
    ttlSeconds = 0,
    transportMode = 'socketio',
    iceServers = null,
    autoStart = false,
    onStatus,
    onProgress,
    onError,
    onComplete,
    onConnectionMode,
    onMeta,
    onExpired,
    onBurned,
    onSync,
    onPeerJoined
  }) {
    this.serverUrl = serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    this.roomCode = roomCode;
    this.role = role;
    this.ttlSeconds = Number(ttlSeconds) || 0;
    this.transportMode = transportMode || 'socketio';
    this.iceServers = iceServers;
    this.autoStart = autoStart;

    this.onStatus = onStatus || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onError = onError || (() => {});
    this.onComplete = onComplete || (() => {});
    this.onConnectionMode = onConnectionMode || (() => {});
    this.onMeta = onMeta || (() => {});
    this.onExpired = onExpired || (() => {});
    this.onBurned = onBurned || (() => {});
    this.onSync = onSync || (() => {});
    this.onPeerJoined = onPeerJoined || (() => {});

    this.signaling = new SignalingClient(this.serverUrl, this.roomCode, this.role, this.ttlSeconds, this.transportMode);
    this.peerManager = null;
    this.senderChannel = null;
    this.receiverChannel = null;
    this.dataChannel = null;

    this.connectionMode = 'detecting';
    this.file = null;
    this.fileMeta = null;
    this.encryptionKey = null;
    this.keyMeta = null;
    this._transferStarted = false;
    this._pendingStart = false;
    this._transferVerified = false;
    this._burnedNotified = false;
    this._destroyed = false;
    this._dcOpenWaiters = [];
    this._pendingIceCandidates = [];
    this._offerEpoch = 0;
    this._remoteSdpSessionId = null;

    this.setupSignalingHandlers();
  }

  _flushPendingIceCandidates() {
    const pc = this.peerManager?.peerConnection;
    if (!pc || !pc.remoteDescription) return;
    while (this._pendingIceCandidates.length > 0) {
      const candidate = this._pendingIceCandidates.shift();
      pc.addIceCandidate(new RTCIceCandidate(candidate)).catch((e) => {
        console.warn('Error adding buffered ICE candidate:', e);
      });
    }
  }

  setupSignalingHandlers() {
    this.signaling.on('status', (msg) => this.onStatus(msg));
    this.signaling.on('error', (err) => {
      if (!this._transferVerified && !this._destroyed) {
        this.onError(err);
      }
    });
    this.signaling.on('expired', (msg) => {
      if (!this._transferVerified && !this._destroyed) {
        this.onExpired(msg);
      }
    });
    this.signaling.on('burned', (msg) => {
      if (!this._destroyed) {
        this._burnedNotified = true;
        this.onBurned(msg);
      }
    });

    this.signaling.on('room_joined', (data) => {
      if (this._destroyed) return;

      if (data?.expires_at || data?.server_now) {
        this.onSync({
          serverNow: data.server_now,
          expiresAt: data.expires_at,
          ttlSeconds: data.ttl_seconds,
          remainingSeconds: data.remaining_seconds
        });
      }

      if (this.role === 'sender' && this.fileMeta) {
        this.signaling.emit('transfer_meta', { room: this.roomCode, meta: this.fileMeta });
      }
      if (this.role === 'receiver' && data?.meta) {
        this.fileMeta = data.meta;
        this.onMeta(data.meta);
      }

      if (data.peer_count >= 2 && !this._transferVerified) {
        this.onPeerJoined(data);
        if (this.role === 'sender') {
          const pcState = this.peerManager?.peerConnection?.iceConnectionState;
          const dcState = this.dataChannel?.readyState;
          const isFreshReceiverJoin = data.role === 'receiver';
          if (isFreshReceiverJoin || !this.peerManager || pcState === 'failed' || pcState === 'closed' || (dcState && dcState === 'closed')) {
            this.startWebRTCSender().catch((err) => this.onError(err?.message || 'Failed to start WebRTC offer'));
          }
        }
      }
    });

    this.signaling.on('webrtc_offer', async ({ offer }) => {
      if (this.role === 'receiver' && !this._destroyed) {
        await this.handleWebRTCOffer(offer);
      }
    });

    this.signaling.on('webrtc_answer', async ({ answer }) => {
      if (this.role === 'sender' && this.peerManager?.peerConnection && !this._destroyed) {
        try {
          await this.peerManager.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
          this._flushPendingIceCandidates();
        } catch (err) {
          console.warn('Error setting remote answer:', err);
        }
      }
    });

    this.signaling.on('ice_candidate', async ({ candidate }) => {
      if (!candidate || this._destroyed) return;
      const pc = this.peerManager?.peerConnection;
      if (pc && pc.remoteDescription) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn('Error adding ICE candidate:', e);
        }
      } else {
        this._pendingIceCandidates.push(candidate);
      }
    });

    this.signaling.on('request_ice_restart', async () => {
      if (this.role === 'sender' && !this._destroyed && !this._transferVerified) {
        await this.performIceRestartOffer();
      }
    });

    this.signaling.on('transfer_meta', (payload) => {
      const meta = payload?.meta || payload;
      if (this.role === 'receiver' && meta && !this._destroyed) {
        if (payload?.expires_at || payload?.server_now || meta.serverNow || meta.expiresAt) {
          this.onSync({
            serverNow: payload?.server_now || meta.serverNow,
            expiresAt: payload?.expires_at || meta.expiresAt,
            ttlSeconds: meta.ttlSeconds,
            remainingSeconds: payload?.remaining_seconds ?? meta.remainingSeconds
          });
        }
        this.fileMeta = meta;
        this.onMeta(meta);
        this.onStatus(`Connected to sender: ${meta.fileName || meta.originalName || 'file'}`);
      }
    });

    this.signaling.on('request_resume', ({ last_chunk_index }) => {
      if (this.role === 'sender' && this.senderChannel && !this._transferVerified) {
        this.onStatus(`Resuming transfer from segment ${last_chunk_index + 1}...`);
        this.senderChannel.resume();
      }
    });

    this.signaling.on('peer_disconnected', () => {
      if (!this._transferVerified && !this._destroyed) {
        if (this.role === 'sender' && !this._transferStarted) {
          this._closeDataChannel();
          if (this.peerManager) {
            this.peerManager.close();
            this.peerManager = null;
          }
        }
        this.onStatus('Peer connection interrupted. Waiting for automatic reconnect...');
        this.onConnectionMode('reconnecting');
      }
    });
  }

  _closeDataChannel() {
    if (!this.dataChannel) return;
    try {
      this.dataChannel.onopen = null;
      this.dataChannel.onmessage = null;
      this.dataChannel.onclose = null;
      this.dataChannel.onerror = null;
      this.dataChannel.close();
    } catch (_) {}
    this.dataChannel = null;
  }

  async initSignaling() {
    return await this.signaling.connect();
  }

  createPeerConnection() {
    this._closeDataChannel();
    if (this.peerManager) {
      this.peerManager.close();
      this.peerManager = null;
    }
    this._pendingIceCandidates = [];

    this.peerManager = new PeerManager({
      iceServers: this.iceServers,
      onIceCandidate: (candidate) => {
        this.signaling.emit('ice_candidate', { room: this.roomCode, candidate });
      },
      onConnectionStateChange: (state) => {
        this.onStatus(`P2P Link: ${state}`);
      },
      onModeDetected: (mode) => {
        this.connectionMode = mode;
        this.onConnectionMode(mode);
      },
      onNeedIceRestart: () => {
        if (this._destroyed || this._transferVerified) return;
        this.onStatus('Network changed — reconnecting P2P channel...');
        if (this.role === 'sender') {
          this.performIceRestartOffer().catch(() => {});
        } else {
          this.signaling.emit('request_ice_restart', { room: this.roomCode });
        }
      },
      onConnectionFailed: (msg) => {
        if (!this._transferVerified && !this._destroyed) {
          this.onError(msg);
        }
      }
    });

    return this.peerManager.createPeerConnection();
  }

  async performIceRestartOffer() {
    if (this._destroyed || this._transferVerified) return;
    const pc = this.peerManager?.peerConnection;
    if (!pc || pc.signalingState === 'closed') {
      await this.startWebRTCSender();
      return;
    }
    const epoch = ++this._offerEpoch;
    try {
      const offer = await pc.createOffer({ iceRestart: true });
      if (this._destroyed || this._transferVerified || epoch !== this._offerEpoch || this.peerManager?.peerConnection !== pc) {
        return;
      }
      await pc.setLocalDescription(offer);
      if (this._destroyed || this._transferVerified || epoch !== this._offerEpoch || this.peerManager?.peerConnection !== pc) {
        return;
      }
      this.signaling.emit('webrtc_offer', { room: this.roomCode, offer: pc.localDescription || offer });
    } catch (err) {
      if (epoch === this._offerEpoch && !this._destroyed && !this._transferVerified) {
        console.warn('ICE restart offer failed, recreating peer connection:', err);
        await this.startWebRTCSender();
      }
    }
  }

  async startWebRTCSender() {
    if (this._destroyed || this._transferVerified) return;
    const epoch = ++this._offerEpoch;
    const pc = this.createPeerConnection();

    this.dataChannel = pc.createDataChannel('fileTransfer', { ordered: true });
    this.dataChannel.binaryType = 'arraybuffer';
    this.setupDataChannelEvents();

    try {
      const offer = await pc.createOffer();
      if (this._destroyed || this._transferVerified || epoch !== this._offerEpoch || this.peerManager?.peerConnection !== pc) {
        return;
      }
      await pc.setLocalDescription(offer);
      if (this._destroyed || this._transferVerified || epoch !== this._offerEpoch || this.peerManager?.peerConnection !== pc) {
        return;
      }
      this.signaling.emit('webrtc_offer', { room: this.roomCode, offer: pc.localDescription || offer });
    } catch (err) {
      if (epoch === this._offerEpoch && !this._destroyed && !this._transferVerified) {
        throw err;
      }
    }
  }

  async handleWebRTCOffer(offer) {
    // Reuse existing PeerConnection on ICE restart offer (same SDP o= session id);
    // create a fresh PeerConnection if sender re-initiated a new session or old PC/DC is absent.
    const offerSessId = offer?.sdp?.match(/^o=\S+\s+(\S+)/m)?.[1] || null;
    let pc = this.peerManager?.peerConnection;
    const isNewSenderSession = Boolean(this._remoteSdpSessionId && offerSessId && this._remoteSdpSessionId !== offerSessId);
    const needsFreshPc = !pc || pc.signalingState === 'closed' || !this.dataChannel || isNewSenderSession;
    if (offerSessId) {
      this._remoteSdpSessionId = offerSessId;
    }
    if (needsFreshPc) {
      pc = this.createPeerConnection();
      pc.ondatachannel = (event) => {
        this.dataChannel = event.channel;
        this.dataChannel.binaryType = 'arraybuffer';
        this.setupDataChannelEvents();
      };
    }

    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    this._flushPendingIceCandidates();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    this.signaling.emit('webrtc_answer', { room: this.roomCode, answer: pc.localDescription || answer });
  }

  _beginSenderStream(resumeSkipBatches = null) {
    if (!this.file || !this.encryptionKey || !this.keyMeta) return;
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
    if (this._transferVerified) return;

    this.signaling.emit('transfer_started', { room: this.roomCode });

    if (this.senderChannel && resumeSkipBatches) {
      this.senderChannel.attachDataChannel(this.dataChannel, this.peerManager?.getMaxFrameSize());
      this.senderChannel.handleResumeRequest(null, resumeSkipBatches);
      return;
    }

    if (this._transferStarted && this.senderChannel) {
      this.senderChannel.attachDataChannel(this.dataChannel, this.peerManager?.getMaxFrameSize());
      return;
    }

    this._transferStarted = true;
    this.senderChannel = new SenderChannel({
      dataChannel: this.dataChannel,
      file: this.file,
      encryptionKey: this.encryptionKey,
      keyMeta: this.keyMeta,
      fileId: this.roomCode,
      transferId: this.fileMeta?.transferId || this.roomCode,
      maxFrameSize: this.peerManager?.getMaxFrameSize(),
      attachListeners: false,
      onProgress: (p) => this.onProgress({ ...p, connectionMode: this.connectionMode }),
      onStatus: (s) => this.onStatus(s),
      onComplete: (info) => {
        if (info?.verified) {
          this._transferVerified = true;
          this.onComplete({ mode: this.connectionMode, meta: this.fileMeta, verified: true });
        } else {
          this.onComplete({ mode: this.connectionMode, meta: this.fileMeta, verified: false });
        }
      },
      onError: (err) => this.onError(err)
    });
    this.senderChannel.startSending();
  }

  setupDataChannelEvents() {
    this.dataChannel.onopen = () => {
      this.onStatus('WebRTC DataChannel connected.');
      while (this._dcOpenWaiters.length > 0) {
        const resolve = this._dcOpenWaiters.shift();
        resolve();
      }
      if (this.role === 'sender') {
        this.sendTransferMeta();
        if (this.senderChannel && this._transferStarted && !this._transferVerified) {
          this.senderChannel.attachDataChannel(this.dataChannel, this.peerManager?.getMaxFrameSize());
        } else if (this.autoStart || this._pendingStart) {
          this._pendingStart = false;
          this._beginSenderStream();
        } else {
          this.onStatus('Direct P2P connected. Waiting for receiver to start transfer...');
        }
      } else if (this.role === 'receiver') {
        if (this.receiverChannel && !this.receiverChannel.isCompleted && !this.receiverChannel.isCancelled) {
          // Reconnected mid-transfer: attach new DataChannel and auto-resume missing batches!
          this.receiverChannel.attachDataChannel(this.dataChannel);
          this.receiverChannel.startStallWatchdog();
          const missing = this.receiverChannel.streamReceiver?.getMissingBatches() || [];
          if (missing.length > 0) {
            this.receiverChannel.requestMissingBatches(missing);
          } else {
            this.dataChannel.send(JSON.stringify({ type: 'START_TRANSFER' }));
          }
        }
      }
    };

    this.dataChannel.onmessage = async (event) => {
      try {
        if (typeof event.data === 'string') {
          const msg = JSON.parse(event.data);
          if (msg.type === 'meta' && this.role === 'receiver' && msg.meta) {
            this.fileMeta = msg.meta;
            this.onMeta(msg.meta);
          } else if (msg.type === 'START_TRANSFER' && this.role === 'sender') {
            if (this.file && this.encryptionKey) {
              this._beginSenderStream(Array.isArray(msg.receivedBatches) ? msg.receivedBatches : null);
            } else {
              this._pendingStart = true;
            }
          } else if (msg.type === 'pause') {
            this.senderChannel?.pause();
            this.onStatus('Transfer paused by remote peer');
          } else if (msg.type === 'resume') {
            this.senderChannel?.resume();
            this.onStatus('Transfer resumed');
          } else if (msg.type === 'TRANSFER_COMPLETE' && this.role === 'receiver') {
            this.onStatus('All P2P segments arrived. Verifying integrity...');
            await this.receiverChannel?.handleTransferCompleteSignal();
          } else if (msg.type === 'CANCEL') {
            this.senderChannel?.cancel();
            this.receiverChannel?.cancel();
            this.onStatus('Transfer cancelled by peer.');
          } else if (this.role === 'sender' && this.senderChannel) {
            await this.senderChannel.handleControlMessage(msg);
          }
        } else if (this.role === 'receiver' && this.receiverChannel) {
          const bytes = event.data instanceof Uint8Array ? event.data : new Uint8Array(event.data);
          await this.receiverChannel.handleIncomingPacket(bytes);
        }
      } catch (err) {
        this.onError(err?.message || 'WebRTC message handling error');
      }
    };

    this.dataChannel.onclose = () => {
      if (!this._transferVerified && !this._destroyed) {
        this.onStatus('DataChannel closed');
      }
    };
    this.dataChannel.onerror = (err) => {
      if (!this._transferVerified && !this._destroyed) {
        this.onStatus(`DataChannel reconnecting: ${err?.message || 'transient error'}`);
      }
    };
  }

  /**
   * Prepare file metadata and zero-knowledge key materials without loading file into RAM.
   */
  async prepareFile(file, keyBundle = null, extraMeta = {}) {
    this.file = file;
    const keys = keyBundle || await generateKey();
    this.encryptionKey = keys.key;
    this.keyMeta = {
      iv: keys.iv,
      salt: keys.salt,
      password: keys.password,
      wrappedKey: keys.wrappedKey,
      wrapIV: keys.wrapIV
    };

    const plan = calculateTransferPlan(file.size);
    this.fileMeta = {
      fileName: extraMeta.originalName || file.name,
      originalName: extraMeta.originalName || file.name,
      fileSize: extraMeta.originalSize ?? file.size,
      originalSize: extraMeta.originalSize ?? file.size,
      bundleSize: file.size,
      fileCount: extraMeta.fileCount || 1,
      mimeType: file.type || 'application/octet-stream',
      transferId: extraMeta.transferId || this.roomCode,
      isBundle: Boolean(extraMeta.isBundle),
      burnOnRead: true,
      chunkSize: plan.chunkSize,
      totalChunks: plan.totalChunks,
      iv: bytesToHex(keys.iv),
      salt: bytesToHex(keys.salt),
      wrappedKey: keys.wrappedKey || '',
      wrapIV: keys.wrapIV || '',
      expiresAt: extraMeta.expiresAt || '',
      ttlSeconds: this.ttlSeconds
    };

    return this.fileMeta;
  }

  async waitForDataChannelOpen(timeoutMs = 15000) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this._dcOpenWaiters.indexOf(onOpen);
        if (idx >= 0) this._dcOpenWaiters.splice(idx, 1);
        reject(new Error('Direct P2P connection timed out. Ensure both devices are online and retry.'));
      }, timeoutMs);
      const onOpen = () => {
        clearTimeout(timer);
        resolve();
      };
      this._dcOpenWaiters.push(onOpen);
    });
  }

  async startReceiving(password, options = {}) {
    if (!this.fileMeta) {
      throw new Error('Missing P2P file metadata from sender.');
    }
    await this.waitForDataChannelOpen();
    this.signaling.emit('transfer_started', { room: this.roomCode });

    this.receiverChannel = new ReceiverChannel({
      dataChannel: this.dataChannel,
      fileMeta: {
        ...this.fileMeta,
        name: this.fileMeta.originalName || this.fileMeta.fileName,
        size: this.fileMeta.bundleSize || this.fileMeta.originalSize || this.fileMeta.fileSize,
        ...options
      },
      attachListeners: false,
      onProgress: (p) => this.onProgress({ ...p, connectionMode: this.connectionMode }),
      onStatus: (s) => this.onStatus(s),
      onComplete: (data) => {
        this._transferVerified = true;
        this.onComplete({ ...data, mode: this.connectionMode, isBundle: this.fileMeta.isBundle });
      },
      onError: (err) => this.onError(err)
    });
    await this.receiverChannel.initializeReceiver(password);
    this.receiverChannel.startStallWatchdog();
    this.dataChannel.send(JSON.stringify({ type: 'START_TRANSFER' }));
  }

  confirmBurn() {
    if (this._burnedNotified) return;
    this._burnedNotified = true;
    this.signaling.emit('transfer_completed', { room: this.roomCode });
  }

  sendTransferMeta() {
    if (this.fileMeta) {
      this.signaling.emit('transfer_meta', { room: this.roomCode, meta: this.fileMeta });
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'meta', meta: this.fileMeta }));
      }
    }
  }

  pause() {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.dataChannel.send(JSON.stringify({ type: 'pause' }));
    }
    this.senderChannel?.pause();
    this.onStatus('Transfer paused');
  }

  resume() {
    if (this.role === 'receiver') {
      if (this.receiverChannel && this.dataChannel?.readyState === 'open') {
        this.receiverChannel.requestMissingBatches();
      } else {
        this.signaling.emit('request_resume', {
          room: this.roomCode,
          last_chunk_index: (this.receiverChannel?.streamReceiver?.receivedChunksBitmask?.size || 0) - 1
        });
      }
    } else if (this.role === 'sender') {
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'resume' }));
      }
      this.senderChannel?.resume();
    }
    this.onStatus('Resuming transfer...');
  }

  destroy() {
    this._destroyed = true;
    this._dcOpenWaiters = [];
    this._pendingIceCandidates = [];
    this.senderChannel?.cancel();
    this.receiverChannel?.cancel();
    this._closeDataChannel();
    this.peerManager?.close();
    this.signaling.disconnect();
  }
}
