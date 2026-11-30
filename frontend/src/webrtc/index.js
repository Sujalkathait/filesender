/**
 * SecureShare WebRTC Module (Zero-Server-Storage P2P Orchestration)
 * Assembles SignalingClient, PeerManager, SenderChannel, and ReceiverChannel.
 * Streams 1..N files of unlimited size directly between peers with zero server storage.
 */

import { SignalingClient } from './SignalingClient.js';
import { PeerManager } from './PeerManager.js';
import { SenderChannel } from './SenderChannel.js';
import { ReceiverChannel } from './ReceiverChannel.js';
import { deriveKey } from '../crypto.js';
import { bytesToHex } from '../hexUtils.js';
import { calculateTransferPlan } from '../chunkManager.js';

export class WebRTCSession {
  constructor({
    serverUrl,
    roomCode,
    role = 'sender',
    password = null,
    onStatus,
    onProgress,
    onError,
    onComplete,
    onConnectionMode,
    onManifest,
    onFileComplete
  }) {
    this.serverUrl = serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    this.roomCode = roomCode;
    this.role = role;
    this.password = password;

    this.onStatus = onStatus || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onError = onError || (() => {});
    this.onComplete = onComplete || (() => {});
    this.onConnectionMode = onConnectionMode || (() => {});
    this.onManifest = onManifest || (() => {});
    this.onFileComplete = onFileComplete || (() => {});

    this.signaling = new SignalingClient(this.serverUrl, this.roomCode, this.role);
    this.peerManager = null;
    this.senderChannel = null;
    this.receiverChannel = null;
    this.dataChannel = null;

    this.connectionMode = 'detecting';
    this.files = [];
    this.manifest = null;
    this.encryptionKey = null;
    this.keyMeta = null;
    this.currentFileIndex = 0;
    this.receivedFiles = [];
    this.totalBytesTransferred = 0;
    this.isSending = false;

    this.setupSignalingHandlers();
  }

  setupSignalingHandlers() {
    this.signaling.on('status', (msg) => this.onStatus(msg));
    this.signaling.on('error', (err) => this.onError(err));

    this.signaling.on('room_joined', (data) => {
      if (data.peer_count >= 2 && this.role === 'sender') {
        this.startWebRTCSender();
      }
    });

    this.signaling.on('webrtc_offer', async ({ offer }) => {
      if (this.role === 'receiver') {
        await this.handleWebRTCOffer(offer);
      }
    });

    this.signaling.on('webrtc_answer', async ({ answer }) => {
      if (this.role === 'sender' && this.peerManager?.peerConnection) {
        await this.peerManager.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
      }
    });

    this.signaling.on('ice_candidate', async ({ candidate }) => {
      if (this.peerManager?.peerConnection && candidate) {
        try {
          await this.peerManager.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn('Error adding ICE candidate:', e);
        }
      }
    });

    this.signaling.on('peer_disconnected', () => {
      this.onStatus('Remote peer disconnected.');
    });
  }

  async initSignaling() {
    return await this.signaling.connect();
  }

  createPeerConnection() {
    this.peerManager = new PeerManager({
      onIceCandidate: (candidate) => {
        this.signaling.emit('ice_candidate', { room: this.roomCode, candidate });
      },
      onConnectionStateChange: (state) => {
        this.onStatus(`ICE State: ${state}`);
      },
      onModeDetected: (mode) => {
        this.connectionMode = mode;
        this.onConnectionMode(mode);
      }
    });

    return this.peerManager.createPeerConnection();
  }

  async startWebRTCSender() {
    const pc = this.createPeerConnection();

    this.dataChannel = pc.createDataChannel('fileTransfer', { ordered: true });
    this.dataChannel.binaryType = 'arraybuffer';
    this.setupDataChannelEvents();

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    this.signaling.emit('webrtc_offer', { room: this.roomCode, offer });
  }

  async handleWebRTCOffer(offer) {
    const pc = this.createPeerConnection();

    pc.ondatachannel = (event) => {
      this.dataChannel = event.channel;
      this.dataChannel.binaryType = 'arraybuffer';
      this.setupDataChannelEvents();
    };

    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    this.signaling.emit('webrtc_answer', { room: this.roomCode, answer });
  }

  /**
   * Prepare 1..N files for zero-storage P2P streaming without loading them into RAM.
   */
  async prepareFiles(files, password) {
    const fileArray = Array.from(files || []);
    this.files = fileArray;
    const effectivePassword = password || this.password;
    this.password = effectivePassword;

    const iv = crypto.getRandomValues(new Uint8Array(12));
    const salt = crypto.getRandomValues(new Uint8Array(16));
    this.encryptionKey = await deriveKey(effectivePassword, salt);
    this.keyMeta = {
      iv,
      salt,
      ivHex: bytesToHex(iv),
      saltHex: bytesToHex(salt),
      password: effectivePassword
    };

    const transferId = `p2p_${Date.now().toString(36)}`;
    let totalSize = 0;

    const fileEntries = fileArray.map((file, index) => {
      const size = file.size || 0;
      totalSize += size;
      const plan = calculateTransferPlan(size);
      return {
        index,
        fileId: `${transferId}_f${index}`,
        name: file.name,
        originalName: file.name,
        size,
        mimeType: file.type || 'application/octet-stream',
        totalChunks: plan.totalChunks,
        totalBatches: plan.totalBatches,
        chunkSize: plan.chunkSize,
        mode: plan.mode
      };
    });

    this.manifest = {
      transferId,
      fileCount: fileEntries.length,
      totalSize,
      iv: this.keyMeta.ivHex,
      salt: this.keyMeta.saltHex,
      files: fileEntries
    };

    return this.manifest;
  }

  setupDataChannelEvents() {
    this.dataChannel.onopen = () => {
      this.onStatus('WebRTC DataChannel connected.');
      if (this.role === 'sender' && this.manifest) {
        this.sendManifest();
      }
    };

    this.dataChannel.onmessage = async (event) => {
      try {
        if (typeof event.data === 'string') {
          const msg = JSON.parse(event.data);
          await this.handleControlMessage(msg);
        } else if (event.data instanceof ArrayBuffer || event.data instanceof Uint8Array) {
          if (this.receiverChannel) {
            const buffer = event.data instanceof Uint8Array ? event.data : new Uint8Array(event.data);
            await this.receiverChannel.handleIncomingPacket(buffer);
          }
        }
      } catch (err) {
        this.onError(`Transfer message error: ${err?.message || err}`);
      }
    };

    this.dataChannel.onclose = () => this.onStatus('DataChannel closed');
    this.dataChannel.onerror = (err) => this.onError(`DataChannel error: ${err?.message || 'Connection error'}`);
  }

  sendManifest() {
    if (this.dataChannel && this.dataChannel.readyState === 'open' && this.manifest) {
      this.dataChannel.send(JSON.stringify({
        type: 'MANIFEST',
        manifest: this.manifest
      }));
      this.onStatus('Peer connected. Waiting for receiver to accept...');
    }
  }

  async handleControlMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'MANIFEST' && this.role === 'receiver') {
      this.manifest = msg.manifest;
      this.onStatus(`Connected! Ready to receive ${this.manifest.fileCount} file(s).`);
      this.onManifest(this.manifest);
      return;
    }

    if (msg.type === 'ACCEPT_TRANSFER' && this.role === 'sender') {
      await this.streamAllFiles();
      return;
    }

    if (msg.type === 'FILE_START' && this.role === 'receiver') {
      await this.prepareReceiverForFile(msg.fileIndex, msg.useDirectDisk);
      return;
    }

    if (msg.type === 'TRANSFER_COMPLETE' && this.role === 'receiver') {
      this.onStatus(`Finished receiving ${msg.fileName || 'file'}.`);
      return;
    }

    if (msg.type === 'ALL_COMPLETE' && this.role === 'receiver') {
      this.onStatus('All files received and decrypted!');
      this.onComplete({
        mode: this.connectionMode,
        files: this.receivedFiles,
        manifest: this.manifest
      });
      return;
    }

    if (msg.type === 'pause') {
      this.senderChannel?.pause();
      this.onStatus('Transfer paused by remote peer');
      return;
    }

    if (msg.type === 'resume') {
      this.senderChannel?.resume();
      this.onStatus('Transfer resumed');
      return;
    }

    if (this.senderChannel) {
      await this.senderChannel.handleControlMessage(msg);
    }
  }

  /**
   * Sender: Stream all files sequentially over the open DataChannel.
   */
  async streamAllFiles() {
    if (this.isSending || !this.files.length) return;
    this.isSending = true;
    let completedBytes = 0;
    const totalAllBytes = this.manifest?.totalSize || this.files.reduce((s, f) => s + (f.size || 0), 0);

    try {
      for (let i = 0; i < this.files.length; i++) {
        this.currentFileIndex = i;
        const file = this.files[i];
        const meta = this.manifest.files[i];

        this.dataChannel.send(JSON.stringify({
          type: 'FILE_START',
          fileIndex: i,
          fileId: meta.fileId,
          fileName: file.name
        }));

        // Small yield so receiver initializes StreamBatchReceiver before binary packets arrive
        await new Promise((r) => setTimeout(r, 40));

        await new Promise((resolve, reject) => {
          this.senderChannel = new SenderChannel({
            dataChannel: this.dataChannel,
            file,
            encryptionKey: this.encryptionKey,
            keyMeta: this.keyMeta,
            fileId: meta.fileId,
            transferId: this.manifest.transferId,
            chunkSize: meta.chunkSize,
            attachListeners: false,
            onProgress: (p) => {
              const overallTransferred = completedBytes + (p.transferredBytes || 0);
              const overallPercent = totalAllBytes > 0
                ? Math.min(99, Math.round((overallTransferred / totalAllBytes) * 100))
                : p.percent;
              this.onProgress({
                ...p,
                percent: overallPercent,
                transferredBytes: overallTransferred,
                totalBytes: totalAllBytes,
                currentFileIndex: i,
                fileCount: this.files.length,
                currentFileName: file.name,
                connectionMode: this.connectionMode
              });
            },
            onStatus: (s) => this.onStatus(s),
            onComplete: () => {
              completedBytes += file.size || 0;
              this.onFileComplete({ fileIndex: i, fileName: file.name });
              resolve();
            },
            onError: (err) => reject(new Error(err))
          });

          this.senderChannel.startSending().catch(reject);
        });
      }

      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'ALL_COMPLETE' }));
      }

      this.onProgress({
        stage: 'complete',
        percent: 100,
        transferredBytes: totalAllBytes,
        totalBytes: totalAllBytes,
        fileCount: this.files.length,
        currentFileName: this.files[this.files.length - 1]?.name || 'transfer',
        connectionMode: this.connectionMode
      });
      this.onComplete({ mode: this.connectionMode, manifest: this.manifest });
    } catch (err) {
      this.onError(err?.message || 'P2P transfer failed');
    } finally {
      this.isSending = false;
    }
  }

  /**
   * Receiver: User clicks "Receive & Save" (user gesture enables showSaveFilePicker for unlimited sizes).
   */
  async acceptTransfer({ useDirectDisk = true } = {}) {
    if (!this.manifest || !this.dataChannel || this.dataChannel.readyState !== 'open') {
      throw new Error('Peer connection is not ready yet.');
    }
    this.useDirectDisk = useDirectDisk;
    this.receivedFiles = [];
    this.totalBytesTransferred = 0;

    // Pre-initialize first file's direct disk stream while user gesture is active!
    await this.prepareReceiverForFile(0, useDirectDisk);

    this.dataChannel.send(JSON.stringify({ type: 'ACCEPT_TRANSFER' }));
  }

  async prepareReceiverForFile(fileIndex, useDirectDisk = this.useDirectDisk) {
    if (!this.manifest?.files?.[fileIndex]) return;
    if (this.receiverChannel && this.currentFileIndex === fileIndex) return;

    this.currentFileIndex = fileIndex;
    const entry = this.manifest.files[fileIndex];
    const totalAllBytes = this.manifest.totalSize || entry.size;
    const priorBytes = this.manifest.files
      .slice(0, fileIndex)
      .reduce((s, f) => s + (f.size || 0), 0);

    const fileMeta = {
      ...entry,
      iv: this.manifest.iv,
      salt: this.manifest.salt,
      password: this.password,
      useDirectDisk: fileIndex === 0 ? useDirectDisk : false
    };

    this.receiverChannel = new ReceiverChannel({
      dataChannel: this.dataChannel,
      fileMeta,
      attachListeners: false,
      onProgress: (p) => {
        const overallTransferred = priorBytes + (p.transferredBytes || 0);
        const overallPercent = totalAllBytes > 0
          ? Math.min(99, Math.round((overallTransferred / totalAllBytes) * 100))
          : p.percent;
        this.onProgress({
          ...p,
          percent: overallPercent,
          transferredBytes: overallTransferred,
          totalBytes: totalAllBytes,
          currentFileIndex: fileIndex,
          fileCount: this.manifest.fileCount,
          currentFileName: entry.name,
          connectionMode: this.connectionMode
        });
      },
      onStatus: (s) => this.onStatus(s),
      onComplete: (data) => {
        const fileRecord = {
          name: entry.name,
          size: entry.size,
          type: entry.mimeType,
          blob: data?.blob || null,
          directSaved: Boolean(data?.directSaved)
        };
        this.receivedFiles.push(fileRecord);
        this.onFileComplete(fileRecord);
      },
      onError: (err) => this.onError(err)
    });

    await this.receiverChannel.initializeReceiver(this.password);
  }

  pause() {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.dataChannel.send(JSON.stringify({ type: 'pause' }));
    }
    this.senderChannel?.pause();
    this.onStatus('Transfer paused');
  }

  resume() {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.dataChannel.send(JSON.stringify({ type: 'resume' }));
    }
    this.senderChannel?.resume();
    this.onStatus('Resuming transfer...');
  }

  destroy() {
    try { this.senderChannel?.cancel(); } catch (_) {}
    try { this.receiverChannel?.cancel(); } catch (_) {}
    if (this.dataChannel) {
      try { this.dataChannel.close(); } catch (_) {}
    }
    this.peerManager?.close();
    this.signaling.disconnect();
  }
}
