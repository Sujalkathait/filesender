/**
 * FileShare WebRTC Receiver Channel with Smart Optimization Support
 *
 * Handles incoming binary chunks and batches, verifies checksums,
 * requests selective retries for dropped chunks without full-file restarts,
 * and streams decrypted data directly to disk via File System Access API.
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
    this.startTime = 0;
    this.lastSpeedCheckTime = 0;
    this.lastSpeedCheckBytes = 0;
    this.currentSpeed = 0;

    if (attachListeners) {
      this.setupDataChannelListeners();
    }
  }

  setupDataChannelListeners() {
    if (!this.dataChannel) return;

    this.dataChannel.onmessage = async (event) => {
      try {
        if (typeof event.data === 'string') {
          const msg = JSON.parse(event.data);
          if (msg.type === 'TRANSFER_COMPLETE') {
            this.onStatus?.('Transfer complete notification received.');
          } else if (msg.type === 'CANCEL') {
            this.onStatus?.('Sender cancelled transfer.');
            this.streamReceiver?.cancel();
          }
        } else if (event.data instanceof ArrayBuffer || event.data instanceof Uint8Array) {
          const buffer = event.data instanceof Uint8Array ? event.data : new Uint8Array(event.data);
          await this.handleIncomingPacket(buffer);
        }
      } catch (err) {
        this.onError?.(`Receiver error: ${err.message}`);
      }
    };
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

    this.key = this.fileMeta?.encryptionKey || await deriveKey(password, salt);

    this.streamReceiver = new StreamBatchReceiver({
      fileMeta: this.fileMeta,
      key: this.key,
      baseIV: this.baseIV,
      onProgress: (p) => this.handleReceiverProgress(p),
      onStatus: this.onStatus,
      onComplete: this.onComplete,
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
      // Batch format
      const result = await this.streamReceiver.acceptBatch(meta, encryptedData);
      if (result.retry) {
        this.requestBatchRetry(result.batchIndex);
      }
    }
  }

  requestChunkRetry(chunkIndex) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.onStatus?.(`Requesting retransmission for chunk ${chunkIndex + 1}...`);
      this.dataChannel.send(JSON.stringify({
        type: 'RETRY_CHUNK',
        chunkIndex
      }));
    }
  }

  requestBatchRetry(batchIndex) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      this.onStatus?.(`Requesting retransmission for batch ${batchIndex + 1}...`);
      this.dataChannel.send(JSON.stringify({
        type: 'RETRY_BATCH',
        batchIndex
      }));
    }
  }

  handleReceiverProgress({ percent, currentBatch, totalBatches, receivedChunks, totalChunks, bytesWritten, totalBytes, hasDirectDiskWrite }) {
    const now = Date.now();
    const timeDelta = (now - this.lastSpeedCheckTime) / 1000;

    if (timeDelta >= 0.5) {
      const bytesDelta = bytesWritten - this.lastSpeedCheckBytes;
      this.currentSpeed = Math.round(bytesDelta / timeDelta);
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
    this.frameReassembler?.clear();
    this.streamReceiver?.cancel();
    try {
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'CANCEL' }));
      }
    } catch (_) {}
  }
}
