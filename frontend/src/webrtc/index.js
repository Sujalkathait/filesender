/**
 * FileNexa WebRTC Module (Zero-Server-Storage P2P Orchestration)
 * Assembles SignalingClient, PeerManager, SenderChannel, and ReceiverChannel.
 * Streams 1..N files of unlimited size directly between peers with zero server storage.
 */

import { SignalingClient } from './SignalingClient.js';
import { PeerManager, DEFAULT_ICE_SERVERS } from './PeerManager.js';
import { SenderChannel } from './SenderChannel.js';
import { ReceiverChannel } from './ReceiverChannel.js';
import { computeAccessProof, deriveKey } from '../crypto.js';
import { bytesToHex, hexToBytes } from '../hexUtils.js';
import { calculateTransferPlan } from '../chunkManager.js';
import { api } from '../services/api.js';

function sanitizeFileName(name, fallback = 'file') {
  const base = String(name || '').replace(/\\/g, '/').split('/').pop() || '';
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
  return cleaned.slice(0, 200) || fallback;
}

export class WebRTCSession {
  constructor({
    serverUrl,
    roomCode,
    role = 'sender',
    password = null,
    ttlSeconds = 0,
    onStatus,
    onProgress,
    onError,
    onExpired,
    onComplete,
    onConnectionMode,
    onManifest,
    onFileComplete
  }) {
    this.serverUrl = serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    this.roomCode = roomCode;
    this.role = role;
    this.password = password;
    this.ttlSeconds = Number(ttlSeconds) || 0;
    this.expiresAt = null;

    this.onStatus = onStatus || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onError = onError || (() => {});
    this.onExpired = onExpired || (() => {});
    this.onComplete = onComplete || (() => {});
    this.onConnectionMode = onConnectionMode || (() => {});
    this.onManifest = onManifest || (() => {});
    this.onFileComplete = onFileComplete || (() => {});

    this.signaling = new SignalingClient(this.serverUrl, this.roomCode, this.role, this.ttlSeconds);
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
    this.directoryHandle = null;
    this._usedDirNames = new Set();
    this._fileReadyWaiters = new Map();
    this._peerAuthenticated = false;
    this._iceServersPromise = null;

    this.setupSignalingHandlers();
  }

  setupSignalingHandlers() {
    this.signaling.on('status', (msg) => this.onStatus(msg));
    this.signaling.on('error', (err) => this.onError(err));
    this.signaling.on('expired', (msg) => this.onExpired(msg));

    this.signaling.on('room_joined', (data) => {
      if (data?.expires_at) {
        this.expiresAt = data.expires_at;
        if (this.manifest && !this.manifest.expiresAt) {
          this.manifest.expiresAt = data.expires_at;
        }
      }
      if (data.peer_count >= 2 && this.role === 'sender') {
        this.startWebRTCSender().catch((err) => this.onError(err?.message || 'Failed to initiate P2P connection'));
      }
    });

    this.signaling.on('webrtc_offer', async ({ offer }) => {
      if (this.role === 'receiver') {
        await this.handleWebRTCOffer(offer).catch((err) => this.onError(err?.message || 'Failed to answer P2P offer'));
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

  async _resolveIceServers() {
    if (!this._iceServersPromise) {
      this._iceServersPromise = (async () => {
        const merged = [...DEFAULT_ICE_SERVERS];
        try {
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('network-info timeout')), 2500)
          );
          const info = await Promise.race([api.networkInfo(), timeoutPromise]);
          const seen = new Set(merged.map((s) => JSON.stringify(s)));
          for (const url of info?.stun_servers || []) {
            const entry = typeof url === 'string' ? { urls: url } : url;
            const key = JSON.stringify(entry);
            if (entry && !seen.has(key)) {
              seen.add(key);
              merged.push(entry);
            }
          }
          for (const turn of info?.turn_servers || []) {
            if (turn && turn.urls) {
              const key = JSON.stringify(turn);
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(turn);
              }
            }
          }
        } catch (_) {}
        return merged;
      })();
    }
    return this._iceServersPromise;
  }

  async createPeerConnection() {
    const iceServers = await this._resolveIceServers();
    this.peerManager = new PeerManager({
      iceServers,
      onIceCandidate: (candidate) => {
        this.signaling.emit('ice_candidate', { room: this.roomCode, candidate });
      },
      onConnectionStateChange: (state) => {
        this.onStatus(`ICE State: ${state}`);
        if (state === 'failed') {
          this.onError('Direct P2P connection failed (network/firewall blocked direct connection).');
        }
      },
      onModeDetected: (mode) => {
        this.connectionMode = mode;
        this.onConnectionMode(mode);
      }
    });

    return this.peerManager.createPeerConnection();
  }

  async startWebRTCSender() {
    const pc = await this.createPeerConnection();

    this.dataChannel = pc.createDataChannel('fileTransfer', { ordered: true });
    this.dataChannel.binaryType = 'arraybuffer';
    this.setupDataChannelEvents();

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    this.signaling.emit('webrtc_offer', { room: this.roomCode, offer });
  }

  async handleWebRTCOffer(offer) {
    const pc = await this.createPeerConnection();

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
  async prepareFiles(files, password, ttlSeconds = this.ttlSeconds) {
    const fileArray = Array.from(files || []);
    this.files = fileArray;
    const effectivePassword = password || this.password;
    this.password = effectivePassword;
    const activeTtl = Number(ttlSeconds ?? this.ttlSeconds) || 0;
    this.ttlSeconds = activeTtl;
    this.expiresAt = activeTtl > 0 ? new Date(Date.now() + activeTtl * 1000).toISOString() : null;

    const baseIv = crypto.getRandomValues(new Uint8Array(12));
    const salt = crypto.getRandomValues(new Uint8Array(16));
    this.encryptionKey = await deriveKey(effectivePassword, salt);
    this.keyMeta = {
      iv: baseIv,
      salt,
      ivHex: bytesToHex(baseIv),
      saltHex: bytesToHex(salt),
      password: effectivePassword
    };

    const transferId = `p2p_${Date.now().toString(36)}`;
    let totalSize = 0;

    const fileEntries = fileArray.map((file, index) => {
      const size = file.size || 0;
      totalSize += size;
      const plan = calculateTransferPlan(size);
      // Distinct 96-bit base IV per file guarantees zero (key, IV) reuse across multi-file transfers
      const fileIv = crypto.getRandomValues(new Uint8Array(12));
      return {
        index,
        fileId: `${transferId}_f${index}`,
        name: file.name,
        originalName: file.name,
        size,
        mimeType: file.type || 'application/octet-stream',
        iv: bytesToHex(fileIv),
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
      ttlSeconds: activeTtl,
      expiresAt: this.expiresAt,
      files: fileEntries
    };

    return this.manifest;
  }

  setupDataChannelEvents() {
    this.dataChannel.onopen = async () => {
      this.onStatus('WebRTC DataChannel connected.');
      if (this.role === 'receiver' && this.password) {
        const proof = await computeAccessProof(`${this.password}:${this.roomCode}`);
        this.dataChannel.send(JSON.stringify({ type: 'PEER_HELLO', proof }));
      } else if (this.role === 'sender' && !this.password && this.manifest) {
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

    this.dataChannel.onclose = () => {
      this._rejectAllFileWaiters(new Error('DataChannel closed'));
      this.onStatus('DataChannel closed');
    };
    this.dataChannel.onerror = (err) => {
      const msg = err?.message || 'Connection error';
      this._rejectAllFileWaiters(new Error(msg));
      this.onError(`DataChannel error: ${msg}`);
    };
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

  _waitForFileReady(fileIndex, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._fileReadyWaiters.delete(fileIndex);
        reject(new Error(`Receiver timed out preparing file ${fileIndex + 1}`));
      }, timeoutMs);
      this._fileReadyWaiters.set(fileIndex, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  _rejectAllFileWaiters(err) {
    for (const [, waiter] of this._fileReadyWaiters) {
      waiter.reject(err);
    }
    this._fileReadyWaiters.clear();
  }

  async handleControlMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'PEER_HELLO' && this.role === 'sender') {
      const expected = this.password ? await computeAccessProof(`${this.password}:${this.roomCode}`) : '';
      if (!expected || msg.proof === expected) {
        this._peerAuthenticated = true;
        this.sendManifest();
      } else {
        this.onError('Unauthorized peer failed transfer code verification.');
        try { this.dataChannel?.close(); } catch (_) {}
      }
      return;
    }

    if (msg.type === 'MANIFEST' && this.role === 'receiver') {
      this.manifest = msg.manifest;
      if (this.manifest?.salt && this.password) {
        this.encryptionKey = await deriveKey(this.password, hexToBytes(this.manifest.salt));
      }
      this.onStatus(`Connected! Ready to receive ${this.manifest.fileCount} file(s).`);
      this.onManifest(this.manifest);
      return;
    }

    if (msg.type === 'ACCEPT_TRANSFER' && this.role === 'sender') {
      if (this.password && !this._peerAuthenticated) return;
      await this.streamAllFiles();
      return;
    }

    if (msg.type === 'FILE_START' && this.role === 'receiver') {
      await this.prepareReceiverForFile(msg.fileIndex, this.useDirectDisk);
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'FILE_READY', fileIndex: msg.fileIndex }));
      }
      return;
    }

    if (msg.type === 'FILE_READY' && this.role === 'sender') {
      const waiter = this._fileReadyWaiters.get(msg.fileIndex);
      if (waiter) {
        this._fileReadyWaiters.delete(msg.fileIndex);
        waiter.resolve();
      }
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
    const maxFrameSize = this.peerManager?.getMaxFrameSize();

    try {
      for (let i = 0; i < this.files.length; i++) {
        this.currentFileIndex = i;
        const file = this.files[i];
        const meta = this.manifest.files[i];
        const fileIv = meta.iv ? hexToBytes(meta.iv) : this.keyMeta.iv;
        const readyPromise = this._waitForFileReady(i, i === 0 ? 45000 : 15000);

        this.dataChannel.send(JSON.stringify({
          type: 'FILE_START',
          fileIndex: i,
          fileId: meta.fileId,
          fileName: file.name
        }));

        await readyPromise;

        await new Promise((resolve, reject) => {
          this.senderChannel = new SenderChannel({
            dataChannel: this.dataChannel,
            file,
            encryptionKey: this.encryptionKey,
            keyMeta: { ...this.keyMeta, iv: fileIv },
            fileId: meta.fileId,
            transferId: this.manifest.transferId,
            chunkSize: meta.chunkSize,
            maxFrameSize,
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
   * Receiver: User clicks "Receive & Save" (user gesture enables showSaveFilePicker / showDirectoryPicker).
   */
  async acceptTransfer({ useDirectDisk = true } = {}) {
    if (!this.manifest || !this.dataChannel || this.dataChannel.readyState !== 'open') {
      throw new Error('Peer connection is not ready yet.');
    }
    this.useDirectDisk = useDirectDisk;
    this.receivedFiles = [];
    this.totalBytesTransferred = 0;
    this.directoryHandle = null;
    this._usedDirNames.clear();

    if (useDirectDisk && this.manifest.fileCount > 1 && typeof window !== 'undefined' && 'showDirectoryPicker' in window) {
      try {
        this.directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      } catch (_) {
        this.directoryHandle = null;
      }
    }

    // Pre-initialize first file while user gesture is active
    await this.prepareReceiverForFile(0, useDirectDisk);

    this.dataChannel.send(JSON.stringify({ type: 'ACCEPT_TRANSFER' }));
  }

  async _openDirectoryWritable(rawName, fileIndex) {
    if (!this.directoryHandle) return null;
    let candidate = sanitizeFileName(rawName, `file_${fileIndex + 1}`);
    if (this._usedDirNames.has(candidate)) {
      const dotIdx = candidate.lastIndexOf('.');
      const stem = dotIdx > 0 ? candidate.slice(0, dotIdx) : candidate;
      const ext = dotIdx > 0 ? candidate.slice(dotIdx) : '';
      candidate = `${stem}_(${fileIndex + 1})${ext}`;
    }
    this._usedDirNames.add(candidate);
    try {
      const handle = await this.directoryHandle.getFileHandle(candidate, { create: true });
      return await handle.createWritable();
    } catch (_) {
      return null;
    }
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

    const writableStream = this.directoryHandle
      ? await this._openDirectoryWritable(entry.name, fileIndex)
      : null;

    const fileMeta = {
      ...entry,
      iv: entry.iv || this.manifest.iv,
      salt: this.manifest.salt,
      password: this.password,
      encryptionKey: this.encryptionKey,
      writableStream,
      useDirectDisk: Boolean(writableStream) || (fileIndex === 0 && useDirectDisk && !this.directoryHandle)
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
          directSaved: Boolean(data?.directToDisk ?? data?.directSaved)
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
    this._rejectAllFileWaiters(new Error('Session destroyed'));
    try { this.senderChannel?.cancel(); } catch (_) {}
    try { this.receiverChannel?.cancel(); } catch (_) {}
    if (this.dataChannel) {
      try { this.dataChannel.close(); } catch (_) {}
    }
    this.peerManager?.close();
    this.signaling.disconnect();
  }
}
