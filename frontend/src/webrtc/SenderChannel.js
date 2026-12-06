/**
 * FileNexa WebRTC Sender Channel with Smart Optimization, Backpressure & Resume
 *
 * Handles streaming binary transmission over WebRTC DataChannel with:
 * - Dynamic backpressure flow control via bufferedAmountLowThreshold
 * - Configurable Chunk Parallelism and automatic downgrade on retries
 * - Single-chunk / single-batch selective recovery without full file restarts
 * - Resumable transfer support across reconnects (skipping confirmed batches)
 * - Smoothed speed & ETA metrics
 */

import { StreamBatchSender } from '../chunkManager.js';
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
    this.isCompleted = false;
    this.isSending = false;
    this.sentBatches = new Set();

    this.startTime = 0;
    this.lastSpeedCheckTime = 0;
    this.lastSpeedCheckBytes = 0;
    this.currentSpeed = 0;

    if (attachListeners) {
      this.setupDataChannelListeners();
    }
  }

  attachDataChannel(newChannel, maxFrameSize = null) {
    this.dataChannel = newChannel;
    if (maxFrameSize) {
      this.maxFrameSize = maxFrameSize;
    }
    if (this.dataChannel) {
      try {
        this.dataChannel.bufferedAmountLowThreshold = this.bufferThreshold;
      } catch (_) {}
    }
  }

  async handleControlMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'RETRY_CHUNK' && typeof msg.chunkIndex === 'number') {
      await this.handleChunkRetryRequest(msg.chunkIndex);
    } else if (msg.type === 'RETRY_BATCH' && typeof msg.batchIndex === 'number') {
      await this.retransmitBatch(msg.batchIndex);
    } else if (msg.type === 'REQUEST_RESUME') {
      const missing = Array.isArray(msg.missingBatches)
        ? msg.missingBatches
        : (Array.isArray(msg.missingChunks) ? msg.missingChunks : null);
      await this.handleResumeRequest(missing, msg.receivedBatches);
    } else if (msg.type === 'TRANSFER_VERIFIED') {
      this.isCompleted = true;
      this.onStatus?.('Transfer verified and delivered!');
      this.onComplete?.({ verified: true });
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
  async waitForBufferDrain(targetThreshold = this.bufferThreshold) {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
      throw new Error('DataChannel is not open');
    }

    if (this.dataChannel.bufferedAmount > targetThreshold) {
      if (this.activeParallelism > 1 && this.dataChannel.bufferedAmount > this.bufferThreshold * 2) {
        this.activeParallelism = Math.max(1, this.activeParallelism - 1);
      }

      await new Promise((resolve, reject) => {
        let settled = false;
        let pollId = null;
        const cleanup = () => {
          if (pollId) clearInterval(pollId);
          try {
            this.dataChannel?.removeEventListener('bufferedamountlow', onLow);
            this.dataChannel?.removeEventListener('close', onClose);
            this.dataChannel?.removeEventListener('error', onError);
          } catch (_) {}
        };
        const finish = (fn, arg) => {
          if (settled) return;
          settled = true;
          cleanup();
          fn(arg);
        };
        const onLow = () => {
          if (!this.dataChannel || this.dataChannel.bufferedAmount <= targetThreshold) {
            finish(resolve);
          }
        };
        const onClose = () => finish(reject, new Error('DataChannel closed during transfer'));
        const onError = () => finish(reject, new Error('DataChannel error during transfer'));

        try {
          this.dataChannel.bufferedAmountLowThreshold = targetThreshold;
        } catch (_) {}
        this.dataChannel.addEventListener('bufferedamountlow', onLow);
        this.dataChannel.addEventListener('close', onClose);
        this.dataChannel.addEventListener('error', onError);

        // Safety poll in case browser misses bufferedamountlow at targetThreshold === 0
        pollId = setInterval(() => {
          if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
            finish(reject, new Error('DataChannel closed during transfer'));
          } else if (this.dataChannel.bufferedAmount <= targetThreshold) {
            finish(resolve);
          }
        }, 60);

        if (this.dataChannel.bufferedAmount <= targetThreshold) {
          finish(resolve);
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

  async _sendBatchObject(batch) {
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
    this.sentBatches.add(batch.batchIndex);
  }

  async _emitTransferComplete() {
    if (this.isCancelled || !this.dataChannel || this.dataChannel.readyState !== 'open') return;
    await this.waitForBufferDrain(0);
    if (this.isCancelled || !this.dataChannel || this.dataChannel.readyState !== 'open') return;
    this.dataChannel.send(JSON.stringify({
      type: 'TRANSFER_COMPLETE',
      fileId: this.fileId,
      fileName: this.file.name,
      totalBatches: this.plan.totalBatches,
      totalChunks: this.plan.totalChunks
    }));
    this.onStatus?.('All chunks streamed! Verifying integrity with receiver...');
    this.onComplete?.({ verified: false });
  }

  async startSending({ skipBatches = null } = {}) {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;
    if (this.isPaused || this.isCancelled || this.isSending) return;

    this.isSending = true;
    this.startTime = Date.now();
    this.lastSpeedCheckTime = Date.now();
    this.lastSpeedCheckBytes = 0;

    try {
      this.dataChannel.bufferedAmountLowThreshold = this.bufferThreshold;
    } catch (_) {}

    try {
      for await (const batch of this.streamSender.streamBatches(skipBatches)) {
        if (this.isCancelled) break;
        await this._sendBatchObject(batch);
      }

      if (!this.isCancelled) {
        await this._emitTransferComplete();
      }
    } catch (err) {
      if (!this.isCancelled) {
        this.onError?.(`Transmission interrupted: ${err.message}`);
      }
    } finally {
      this.isSending = false;
    }
  }

  /**
   * Handle single chunk retry request from receiver
   */
  async handleChunkRetryRequest(chunkIndex) {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open' || this.isCancelled) return;

    this.consecutiveRetries++;
    if (this.consecutiveRetries > 2 && this.activeParallelism > 1) {
      this.activeParallelism = 1;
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
    if (!this.dataChannel || this.dataChannel.readyState !== 'open' || this.isCancelled) return;
    this.onStatus?.(`Retransmitting batch ${batchIndex + 1}/${this.plan.totalBatches}...`);

    this.consecutiveRetries++;
    if (this.consecutiveRetries > 2 && this.activeParallelism > 1) {
      this.activeParallelism = 1;
    }

    try {
      const batch = await this.streamSender.processBatch(batchIndex);
      await this.sendPacket({
        type: 'BATCH_RETRY',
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
        batchChecksum: batch.batchChecksum
      }, batch.data);
    } catch (err) {
      this.onError?.(`Failed to retransmit batch ${batchIndex}: ${err.message}`);
    }
  }

  /**
   * Handle resume request: retransmits only specified missing batches and completes cleanly.
   */
  async handleResumeRequest(missingItems, receivedBatches = null) {
    if (this.isCancelled || this.isCompleted) return;
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') return;

    this.isPaused = false;
    this.streamSender.resume();

    const missing = Array.isArray(missingItems) ? missingItems : [];
    if (missing.length === 0 && Array.isArray(receivedBatches)) {
      const receivedSet = new Set(receivedBatches);
      for (let b = 0; b < this.plan.totalBatches; b++) {
        if (!receivedSet.has(b)) missing.push(b);
      }
    }

    if (missing.length === 0) {
      await this._emitTransferComplete();
      return;
    }

    if (this.isSending) return;
    this.isSending = true;

    try {
      const total = this.plan.totalBatches;
      const doneAlready = Math.max(0, total - missing.length);
      this.onStatus?.(`Resuming transfer (${doneAlready}/${total} batches verified)...`);

      for (let idx = 0; idx < missing.length; idx++) {
        if (this.isCancelled) break;
        const itemIndex = missing[idx];
        await this.retransmitBatch(itemIndex);
        const completedBatches = doneAlready + idx + 1;
        const bytesProcessed = Math.min(this.file.size, completedBatches * this.plan.batchSize);
        const percent = this.file.size > 0
          ? Math.min(100, Math.round((bytesProcessed / this.file.size) * 100))
          : 100;
        this.handleSenderProgress({
          percent,
          currentBatch: completedBatches,
          totalBatches: total,
          currentChunk: Math.min(this.plan.totalChunks, completedBatches * this.plan.chunksPerBatch),
          totalChunks: this.plan.totalChunks,
          bytesProcessed,
          totalBytes: this.file.size,
          chunkSize: this.plan.chunkSize,
          mode: this.plan.mode,
          isSmartOptimized: this.plan.isSmartOptimized
        });
      }

      if (!this.isCancelled) {
        await this._emitTransferComplete();
      }
    } catch (err) {
      if (!this.isCancelled) {
        this.onError?.(`Resume transmission failed: ${err.message}`);
      }
    } finally {
      this.isSending = false;
    }
  }

  handleSenderProgress({ percent, currentBatch, totalBatches, currentChunk, totalChunks, bytesProcessed, totalBytes, chunkSize, mode, isSmartOptimized }) {
    const now = Date.now();
    const timeDelta = (now - this.lastSpeedCheckTime) / 1000;

    if (timeDelta >= 0.35) {
      const bytesDelta = Math.max(0, bytesProcessed - this.lastSpeedCheckBytes);
      const instantSpeed = bytesDelta / timeDelta;
      this.currentSpeed = this.currentSpeed > 0
        ? Math.round(this.currentSpeed * 0.65 + instantSpeed * 0.35)
        : Math.round(instantSpeed);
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
    this.isSending = false;
    this.streamSender.cancel();
    try {
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.dataChannel.send(JSON.stringify({ type: 'CANCEL' }));
      }
    } catch (_) {}
  }
}
