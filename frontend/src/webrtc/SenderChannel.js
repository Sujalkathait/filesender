/**
 * FileShare WebRTC Sender Channel with Smart Optimization & Dynamic Backpressure
 *
 * Handles streaming binary transmission over WebRTC DataChannel with:
 * - Dynamic backpressure flow control via bufferedAmountLowThreshold
 * - Configurable Chunk Parallelism (up to 3 in-flight chunks)
 * - Single-chunk recovery without full file retransmission
 * - Transfer state preservation and resume support
 * - Dynamic congestion avoidance
 */

import { StreamBatchSender, CHUNK_SIZE } from '../chunkManager.js';
import { SmartTransferOptimizer } from '../services/smartTransferOptimizer.js';
import {
  buildLogicalPacket,
  splitPacketIntoFrames,
  DEFAULT_MAX_FRAME_PAYLOAD
} from './packetFraming.js';

export class SenderChannel {
  constructor({
    dataChannel,
    file,
    encryptionKey,
    keyMeta,
    fileId,
    transferId,
    chunkSize = null,
    maxParallelism = null,
    maxFrameSize = DEFAULT_MAX_FRAME_PAYLOAD,
    onProgress,
    onStatus,
    onComplete,
    onError,
    attachListeners = true
  }) {
    this.dataChannel = dataChannel;
    this.file = file;
    this.encryptionKey = encryptionKey;
    this.keyMeta = keyMeta;
    this.fileId = fileId;
    this.transferId = transferId;
    this.maxFrameSize = maxFrameSize || DEFAULT_MAX_FRAME_PAYLOAD;
    this.nextPacketId = 1;
    this.onProgress = onProgress;
    this.onStatus = onStatus;
    this.onComplete = onComplete;
    this.onError = onError;

    this.streamSender = new StreamBatchSender({
      file,
      key: encryptionKey,
      baseIV: keyMeta.iv,
      fileId,
      transferId,
      chunkSize,
      maxParallelism,
      onProgress: (p) => this.handleSenderProgress(p),
      onStatus
    });

    this.plan = this.streamSender.plan;
    this.bufferThreshold = this.plan.bufferThreshold || (512 * 1024);
    this.activeParallelism = this.plan.maxParallelism || 1;
    this.consecutiveRetries = 0;

    this.isPaused = false;
    this.isCancelled = false;
    this.startTime = 0;
    this.lastSpeedCheckTime = 0;
    this.lastSpeedCheckBytes = 0;
    this.currentSpeed = 0;

    if (attachListeners) {
      this.setupDataChannelListeners();
    }
  }

  async handleControlMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'RETRY_CHUNK' && typeof msg.chunkIndex === 'number') {
      await this.handleChunkRetryRequest(msg.chunkIndex);
    } else if (msg.type === 'RETRY_BATCH' && typeof msg.batchIndex === 'number') {
      await this.retransmitBatch(msg.batchIndex);
    } else if (msg.type === 'REQUEST_RESUME') {
      await this.handleResumeRequest(msg.missingChunks || msg.missingBatches);
    } else if (msg.type === 'CANCEL') {
      this.cancel();
    }
  }

  setupDataChannelListeners() {
    if (!this.dataChannel) return;

    this.dataChannel.onmessage = async (event) => {
      try {
        if (typeof event.data === 'string') {
          await this.handleControlMessage(JSON.parse(event.data));
        }
      } catch (_) {}
    };
  }

  /**
   * Wait for DataChannel buffer to drain below threshold (Backpressure Flow Control)
   */
  async waitForBufferDrain() {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
      throw new Error('DataChannel is not open');
    }

    if (this.dataChannel.bufferedAmount > this.bufferThreshold) {
      if (this.activeParallelism > 1 && this.dataChannel.bufferedAmount > this.bufferThreshold * 2) {
        this.activeParallelism = Math.max(1, this.activeParallelism - 1);
      }

      await new Promise((resolve, reject) => {
        const cleanup = () => {
          this.dataChannel.removeEventListener('bufferedamountlow', onLow);
          this.dataChannel.removeEventListener('close', onClose);
          this.dataChannel.removeEventListener('error', onError);
        };
        const onLow = () => {
          cleanup();
          resolve();
        };
        const onClose = () => {
          cleanup();
          reject(new Error('DataChannel closed during transfer'));
        };
        const onError = () => {
          cleanup();
          reject(new Error('DataChannel error during transfer'));
        };
        this.dataChannel.addEventListener('bufferedamountlow', onLow);
        this.dataChannel.addEventListener('close', onClose);
        this.dataChannel.addEventListener('error', onError);
        if (this.dataChannel.bufferedAmount <= this.bufferThreshold) {
          cleanup();
          resolve();
        }
      });
    }
  }

  /**
   * Frame a logical header + payload packet into SCTP-safe WebRTC messages with backpressure.
   */
  async sendPacket(headerObj, payload) {
    const logicalPacket = buildLogicalPacket(headerObj, payload);
    const packetId = this.nextPacketId++;
    for (const frame of splitPacketIntoFrames(logicalPacket, packetId, this.maxFrameSize)) {
      if (this.isCancelled) return;
      await this.waitForBufferDrain();
      this.dataChannel.send(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength));
    }
  }

  async startSending() {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
    if (this.isPaused || this.isCancelled) return;

    this.startTime = Date.now();
    this.lastSpeedCheckTime = Date.now();
    this.lastSpeedCheckBytes = 0;

    this.dataChannel.bufferedAmountLowThreshold = this.bufferThreshold;

    try {
      for await (const batch of this.streamSender.streamBatches()) {
        if (this.isCancelled) break;

        await this.sendPacket({
          type: 'BATCH_DATA',
          transferId: batch.transferId,
          fileId: batch.fileId,
          fileName: batch.fileName,
          fileSize: batch.fileSize,
          batchIndex: batch.batchIndex,
          totalBatches: batch.totalBatches,
          startChunk: batch.startChunk,
          endChunk: batch.endChunk,
          totalChunks: batch.totalChunks,
          chunkSize: batch.chunkSize,
          chunkChecksums: batch.chunkChecksums,
          batchChecksum: batch.batchChecksum,
          mode: this.plan.mode,
          bufferLevel: this.plan.bufferLevel,
          maxParallelism: this.plan.maxParallelism,
          isSmartOptimized: this.plan.isSmartOptimized
        }, batch.data);
      }

      if (!this.isCancelled) {
        this.dataChannel.send(JSON.stringify({
          type: 'TRANSFER_COMPLETE',
          fileId: this.fileId,
          fileName: this.file.name,
          totalBatches: this.plan.totalBatches,
          totalChunks: this.plan.totalChunks
        }));
        this.onStatus?.('All chunks streamed and sent successfully!');
        this.onComplete?.();
      }
    } catch (err) {
      this.onError?.(`Transmission failed: ${err.message}`);
    }
  }

  /**
   * Handle single chunk retry request from receiver
   */
  async handleChunkRetryRequest(chunkIndex) {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;

    this.consecutiveRetries++;
    if (this.consecutiveRetries > 2 && this.activeParallelism > 1) {
      this.activeParallelism = 1; // Demote concurrency on instability
    }

    try {
      const chunk = await this.streamSender.retransmitChunk(chunkIndex);
      await this.sendPacket({
        type: 'CHUNK_RETRY',
        transferId: chunk.transferId,
        fileId: chunk.fileId,
        fileName: chunk.fileName,
        fileSize: chunk.fileSize,
        chunkIndex: chunk.chunkIndex,
        totalChunks: chunk.totalChunks,
        chunkSize: chunk.chunkSize,
        mimeType: chunk.mimeType,
        checksum: chunk.checksum,
        encryptedChecksum: chunk.encryptedChecksum
      }, chunk.data);
    } catch (err) {
      this.onError?.(`Failed to retransmit chunk ${chunkIndex}: ${err.message}`);
    }
  }

  /**
   * Retransmit batch without restarting file
   */
  async retransmitBatch(batchIndex) {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
    this.onStatus?.(`Retransmitting batch ${batchIndex + 1}/${this.plan.totalBatches}...`);

    this.consecutiveRetries++;
    if (this.consecutiveRetries > 2 && this.activeParallelism > 1) {
      this.activeParallelism = 1;
    }

    try {
      const batch = await this.streamSender.processBatch(batchIndex);
      await this.sendPacket({
        type: 'BATCH_RETRY',
        batchIndex: batch.batchIndex,
        totalBatches: batch.totalBatches,
        startChunk: batch.startChunk,
        endChunk: batch.endChunk,
        chunkSize: batch.chunkSize,
        batchChecksum: batch.batchChecksum
      }, batch.data);
    } catch (err) {
      this.onError?.(`Failed to retransmit batch ${batchIndex}: ${err.message}`);
    }
  }

  /**
   * Handle resume request: retransmits only specified missing chunks
   */
  async handleResumeRequest(missingItems) {
    if (!Array.isArray(missingItems) || missingItems.length === 0) return;
    this.onStatus?.(`Resuming transfer: sending ${missingItems.length} missing items...`);

    for (const itemIndex of missingItems) {
      if (this.isCancelled) break;
      await this.retransmitBatch(itemIndex);
    }
  }

  handleSenderProgress({ percent, currentBatch, totalBatches, currentChunk, totalChunks, bytesProcessed, totalBytes, chunkSize, mode, isSmartOptimized }) {
    const now = Date.now();
    const timeDelta = (now - this.lastSpeedCheckTime) / 1000;

    if (timeDelta >= 0.5) {
      const bytesDelta = bytesProcessed - this.lastSpeedCheckBytes;
      this.currentSpeed = Math.round(bytesDelta / timeDelta);
      this.lastSpeedCheckTime = now;
      this.lastSpeedCheckBytes = bytesProcessed;
    }

    const remainingBytes = Math.max(0, totalBytes - bytesProcessed);
    const etaSeconds = this.currentSpeed > 0 ? Math.ceil(remainingBytes / this.currentSpeed) : 0;

    this.onProgress?.({
      percent,
      transferredBytes: bytesProcessed,
      totalBytes,
      currentBatch,
      totalBatches,
      currentChunk,
      totalChunks,
      chunkSize,
      mode,
      isSmartOptimized: isSmartOptimized !== undefined ? isSmartOptimized : true,
      speedBytesPerSec: this.currentSpeed,
      etaSeconds,
      isPaused: this.isPaused
    });
  }

  pause() {
    this.isPaused = true;
    this.streamSender.pause();
  }

  resume() {
    this.isPaused = false;
    this.streamSender.resume();
  }

  cancel() {
    this.isCancelled = true;
    this.streamSender.cancel();
    try {
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'CANCEL' }));
      }
    } catch (_) {}
  }
}
