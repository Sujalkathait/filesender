/**
 * FileNexa WebRTC Receiver Channel with Automatic Retry & Resume Support
 *
 * Handles incoming binary chunks and batches, verifies checksums,
 * requests selective retries for dropped/corrupted batches without full-file restarts,
 * detects stalls, sends TRANSFER_VERIFIED ACK, and streams decrypted data to disk or Blob.
 */

import { StreamBatchReceiver } from '../chunkManager.js';
import { deriveKey } from '../crypto.js';
import { hexToBytes } from '../hexUtils.js';
import { FrameReassembler } from './packetFraming.js';

export class ReceiverChannel {
  constructor({ dataChannel, fileMeta, onProgress, onStatus, onComplete, onError, attachListeners = true }) {
    this.dataChannel = dataChannel;
    this.fileMeta = fileMeta;
    this.onProgress = onProgress;
    this.onStatus = onStatus;
    this.onComplete = onComplete;
    this.onError = onError;

    this.streamReceiver = null;
    this.frameReassembler = new FrameReassembler();
    this.key = null;
    this.baseIV = null;
    this.isCancelled = false;
    this.isCompleted = false;
    this.startTime = 0;
    this.lastActivityTime = 0;
    this.lastSpeedCheckTime = 0;
    this.lastSpeedCheckBytes = 0;
    this.currentSpeed = 0;
    this._resumeAttempts = 0;
    this._maxResumeAttempts = 5;
    this._stallTimer = null;

    if (attachListeners) {
      this.setupDataChannelListeners();
    }
  }

  attachDataChannel(newChannel) {
    this.dataChannel = newChannel;
    this.frameReassembler.clear();
    this.lastActivityTime = Date.now();
  }

  setupDataChannelListeners() {
    if (!this.dataChannel) return;

    this.dataChannel.onmessage = async (event) => {
      try {
        if (typeof event.data === 'string') {
          await this.handleControlMessage(JSON.parse(event.data));
        } else if (event.data instanceof ArrayBuffer || event.data instanceof Uint8Array) {
          const buffer = event.data instanceof Uint8Array ? event.data : new Uint8Array(event.data);
          await this.handleIncomingPacket(buffer);
        }
      } catch (err) {
        this.onError?.(`Receiver error: ${err.message}`);
      }
    };
  }

  async handleControlMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'TRANSFER_COMPLETE') {
      await this.handleTransferCompleteSignal();
    } else if (msg.type === 'CANCEL') {
      this.stopStallWatchdog();
      this.onStatus?.('Sender cancelled transfer.');
      this.streamReceiver?.cancel();
      this.onError?.('Transfer cancelled by sender.');
    }
  }

  async handleTransferCompleteSignal() {
    if (!this.streamReceiver || this.isCompleted || this.isCancelled) return;
    const missing = this.streamReceiver.getMissingBatches();
    if (missing.length === 0) {
      await this.streamReceiver.finalizeTransfer();
      return;
    }

    if (this._resumeAttempts < this._maxResumeAttempts) {
      this._resumeAttempts += 1;
      this.requestMissingBatches(missing);
    } else {
      this.stopStallWatchdog();
      this.onError?.(`Transfer incomplete (${missing.length} batches missing after retries).`);
    }
  }

  startStallWatchdog() {
    this.stopStallWatchdog();
    this.lastActivityTime = Date.now();
    this._stallTimer = setInterval(() => {
      if (this.isCompleted || this.isCancelled || !this.streamReceiver) {
        this.stopStallWatchdog();
        return;
      }
      if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
      const idleMs = Date.now() - this.lastActivityTime;
      if (idleMs > 4500) {
        const missing = this.streamReceiver.getMissingBatches();
        if (missing.length > 0 && this._resumeAttempts < this._maxResumeAttempts) {
          this._resumeAttempts += 1;
          this.lastActivityTime = Date.now();
          this.requestMissingBatches(missing);
        }
      }
    }, 2000);
  }

  stopStallWatchdog() {
    if (this._stallTimer) {
      clearInterval(this._stallTimer);
      this._stallTimer = null;
    }
  }

  /**
   * Initialize decryption keys and receiver stream
   */
  async initializeReceiver(passwordOverride) {
    const password = passwordOverride || this.fileMeta?.password;
    const ivHex = this.fileMeta?.iv;
    const saltHex = this.fileMeta?.salt;

    if (!ivHex || !saltHex || (!this.fileMeta?.encryptionKey && !password)) {
      throw new Error('Missing decryption parameters (password, IV, or Salt)');
    }

    this.baseIV = hexToBytes(ivHex);
    const salt = hexToBytes(saltHex);
    if (!this.baseIV || !salt) {
      throw new Error('Invalid IV or Salt format');
    }

    this.key = this.fileMeta?.encryptionKey || await deriveKey(
      password,
      salt,
      this.fileMeta?.wrappedKey || this.fileMeta?.wrapped_key,
      this.fileMeta?.wrapIV || this.fileMeta?.wrap_iv
    );

    this.streamReceiver = new StreamBatchReceiver({
      fileMeta: this.fileMeta,
      key: this.key,
      baseIV: this.baseIV,
      onProgress: (p) => this.handleReceiverProgress(p),
      onStatus: this.onStatus,
      onComplete: (res) => {
        this.isCompleted = true;
        this.stopStallWatchdog();
        try {
          if (this.dataChannel && this.dataChannel.readyState === 'open') {
            this.dataChannel.send(JSON.stringify({
              type: 'TRANSFER_VERIFIED',
              fileId: this.fileMeta.transferId || this.fileMeta.fileId || ''
            }));
          }
        } catch (_) {}
        this.onComplete?.(res);
      },
      onError: this.onError
    });

    if (this.fileMeta?.writableStream) {
      this.streamReceiver.setWritableStream(this.fileMeta.writableStream);
    } else if (this.fileMeta?.useDirectDisk === true) {
      try {
        await this.streamReceiver.initDirectDiskStream(this.fileMeta.name || this.fileMeta.originalName || this.fileMeta.original_name);
      } catch (_) {
        // Fallback to Blob assembly if user gesture wasn't active or picker cancelled
      }
    }
  }

  async handleIncomingPacket(rawBytes) {
    this.lastActivityTime = Date.now();
    const { complete, packet } = this.frameReassembler.push(rawBytes);
    if (!complete || !packet) return;

    if (packet.length < 4) return;
    if (!this.streamReceiver) {
      await this.initializeReceiver();
    }

    if (!this.startTime) {
      this.startTime = Date.now();
      this.lastSpeedCheckTime = Date.now();
      this.lastSpeedCheckBytes = 0;
    }

    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    const headerLength = view.getUint32(0, false);
    if (headerLength === 0 || 4 + headerLength > packet.length) {
      throw new Error('Malformed packet header received');
    }
    const headerBytes = packet.subarray(4, 4 + headerLength);
    const headerJson = new TextDecoder().decode(headerBytes);
    const meta = JSON.parse(headerJson);

    const encryptedData = packet.subarray(4 + headerLength);

    if (meta.type === 'CHUNK_DATA' || meta.type === 'CHUNK_RETRY') {
      const result = await this.streamReceiver.acceptChunk(meta, encryptedData);
      if (result.retry) {
        this.requestChunkRetry(result.chunkIndex);
      }
    } else {
      const result = await this.streamReceiver.acceptBatch(meta, encryptedData);
      if (result.retry) {
        this.requestBatchRetry(result.batchIndex);
      }
    }
  }

  requestChunkRetry(chunkIndex) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.onStatus?.(`Retrying chunk ${chunkIndex + 1}...`);
      this.dataChannel.send(JSON.stringify({
        type: 'RETRY_CHUNK',
        chunkIndex
      }));
    }
  }

  requestBatchRetry(batchIndex) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.onStatus?.(`Retrying batch ${batchIndex + 1}...`);
      this.dataChannel.send(JSON.stringify({
        type: 'RETRY_BATCH',
        batchIndex
      }));
    }
  }

  requestMissingBatches(missingBatches = null) {
    if (!this.streamReceiver || !this.dataChannel || this.dataChannel.readyState !== 'open') return;
    const missing = missingBatches || this.streamReceiver.getMissingBatches();
    if (missing.length === 0) return;
    this.onStatus?.(`Resuming missing segments (${missing.length} left)...`);
    this.dataChannel.send(JSON.stringify({
      type: 'REQUEST_RESUME',
      missingBatches: missing,
      receivedBatches: Array.from(this.streamReceiver.receivedBatches.keys())
    }));
  }

  handleReceiverProgress({ percent, currentBatch, totalBatches, receivedChunks, totalChunks, bytesWritten, totalBytes, hasDirectDiskWrite }) {
    const now = Date.now();
    const timeDelta = (now - this.lastSpeedCheckTime) / 1000;

    if (timeDelta >= 0.35) {
      const bytesDelta = Math.max(0, bytesWritten - this.lastSpeedCheckBytes);
      const instantSpeed = bytesDelta / timeDelta;
      this.currentSpeed = this.currentSpeed > 0
        ? Math.round(this.currentSpeed * 0.65 + instantSpeed * 0.35)
        : Math.round(instantSpeed);
      this.lastSpeedCheckTime = now;
      this.lastSpeedCheckBytes = bytesWritten;
    }

    const remainingBytes = Math.max(0, totalBytes - bytesWritten);
    const etaSeconds = this.currentSpeed > 0 ? Math.ceil(remainingBytes / this.currentSpeed) : 0;

    this.onProgress?.({
      percent,
      transferredBytes: bytesWritten,
      totalBytes,
      currentBatch,
      totalBatches,
      currentChunk: receivedChunks,
      totalChunks,
      speedBytesPerSec: this.currentSpeed,
      etaSeconds,
      hasDirectDiskWrite,
      isSmartOptimized: true
    });
  }

  cancel() {
    this.isCancelled = true;
    this.stopStallWatchdog();
    this.frameReassembler?.clear();
    this.streamReceiver?.cancel();
    try {
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'CANCEL' }));
      }
    } catch (_) {}
  }
}
