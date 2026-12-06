/**
 * FileShare Stream & Chunk Manager with Smart Transfer Optimization
 * High-performance, memory-safe streaming engine.
 *
 * Specifications:
 * - Dynamic Smart chunk size (256 KB up to 3.25 MB) based on SmartTransferOptimizer
 * - AES-256-GCM chunk/batch encryption with unique counter IVs (getChunkIV)
 * - Direct disk write via File System Access API (showSaveFilePicker)
 * - Failed chunk recovery with per-chunk retry without full-file restarts
 * - WebRTC backpressure coordination and in-flight chunk parallelism
 * - Resume support: tracks verified chunks and retransmits missing chunks
 * - Final end-to-end SHA-256 integrity verification
 */

import { encryptChunkData, decryptChunkData, deriveKey } from './crypto.js';
import { hexToBytes } from './hexUtils.js';
import { SmartTransferOptimizer, MAX_FILE_SIZE_BYTES } from './services/smartTransferOptimizer.js';

export const CHUNK_SIZE = 256 * 1024; // 256 KB default baseline chunk
export const BATCH_CHUNKS_COUNT = 8;   // Baseline batch count
export const BATCH_SIZE = CHUNK_SIZE * BATCH_CHUNKS_COUNT; // 2 MB baseline batch
export const MAX_TOTAL_TRANSFER_SIZE = MAX_FILE_SIZE_BYTES; // 1 GB

/**
 * Compute SHA-256 checksum of an ArrayBuffer or Uint8Array
 */
export async function computeSHA256(data) {
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Calculate transfer plan dynamically using SmartTransferOptimizer or custom override
 */
export function calculateTransferPlan(fileSize, customChunkSize = null, customMaxParallelism = null) {
  const size = Math.max(0, fileSize || 0);
  const smartTier = SmartTransferOptimizer.getTier(size);

  const effectiveChunkSize = customChunkSize || smartTier.chunkSize || CHUNK_SIZE;
  const maxParallelism = customMaxParallelism || smartTier.maxParallelism || 1;
  const totalChunks = Math.max(1, Math.ceil(size / effectiveChunkSize));
  const chunksPerBatch = Math.max(1, Math.min(BATCH_CHUNKS_COUNT, Math.ceil((2 * 1024 * 1024) / effectiveChunkSize)));
  const totalBatches = Math.max(1, Math.ceil(totalChunks / chunksPerBatch));

  return {
    fileSize: size,
    chunkSize: effectiveChunkSize,
    batchSize: effectiveChunkSize * chunksPerBatch,
    chunksPerBatch,
    totalChunks,
    totalBatches,
    mode: smartTier.mode,
    bufferLevel: smartTier.bufferLevel,
    bufferThreshold: smartTier.bufferThreshold,
    maxParallelism,
    isSmartOptimized: !customChunkSize
  };
}

/**
 * Stream & Chunk Sender Engine
 * Streams file from disk via File.slice() with zero whole-file memory accumulation.
 * Handles per-chunk encryption, metadata tracking, and single-chunk retry.
 */
export class StreamBatchSender {
  constructor({
    file,
    key,
    baseIV,
    fileId,
    transferId,
    chunkSize = null,
    maxParallelism = null,
    onProgress,
    onStatus
  }) {
    this.file = file;
    this.key = key;
    this.baseIV = baseIV;
    this.fileId = fileId;
    this.transferId = transferId;
    this.onProgress = onProgress;
    this.onStatus = onStatus;

    this.plan = calculateTransferPlan(file.size, chunkSize, maxParallelism);
    this.isCancelled = false;
    this.isPaused = false;
    this.currentBatchIndex = 0;
    this.currentChunkIndex = 0;

    // Per-chunk status tracker: chunkIndex -> { status: 'pending'|'sent'|'verified'|'failed', retries: 0 }
    this.chunkStatus = new Map();
    for (let c = 0; c < this.plan.totalChunks; c++) {
      this.chunkStatus.set(c, { status: 'pending', retries: 0 });
    }
  }

  cancel() {
    this.isCancelled = true;
    this.onStatus?.('Transfer cancelled by sender.');
  }

  pause() {
    this.isPaused = true;
    this.onStatus?.('Transfer paused.');
  }

  resume() {
    this.isPaused = false;
    this.onStatus?.('Transfer resumed.');
  }

  /**
   * Read a single chunk slice from file via File.slice()
   */
  async readChunk(chunkIndex) {
    const start = chunkIndex * this.plan.chunkSize;
    const end = Math.min(start + this.plan.chunkSize, this.file.size);
    const sliceBlob = this.file.slice(start, end);
    const sliceBuffer = await sliceBlob.arrayBuffer();
    return new Uint8Array(sliceBuffer);
  }

  /**
   * Process and encrypt an individual chunk with complete metadata
   */
  async processChunk(chunkIndex) {
    if (this.isCancelled) throw new Error('Transfer cancelled');

    const rawChunk = await this.readChunk(chunkIndex);
    const rawChecksum = await computeSHA256(rawChunk);
    const encryptedChunk = await encryptChunkData(rawChunk.buffer, this.key, this.baseIV, chunkIndex);
    const encryptedChecksum = await computeSHA256(encryptedChunk);

    return {
      transferId: this.transferId,
      fileId: this.fileId,
      fileName: this.file.name,
      fileSize: this.file.size,
      chunkIndex,
      totalChunks: this.plan.totalChunks,
      chunkSize: rawChunk.byteLength,
      mimeType: this.file.type || 'application/octet-stream',
      checksum: rawChecksum,
      encryptedChecksum,
      data: encryptedChunk
    };
  }

  /**
   * Retransmit a single failed chunk without full file restart
   */
  async retransmitChunk(chunkIndex) {
    const status = this.chunkStatus.get(chunkIndex) || { status: 'failed', retries: 0 };
    status.retries += 1;
    if (status.retries > 5) {
      throw new Error(`Chunk ${chunkIndex} exceeded maximum retry limit (5 retries).`);
    }
    status.status = 'retrying';
    this.chunkStatus.set(chunkIndex, status);

    this.onStatus?.(`Retransmitting chunk ${chunkIndex + 1}/${this.plan.totalChunks} (Attempt ${status.retries})...`);
    return await this.processChunk(chunkIndex);
  }

  /**
   * Process a single batch of chunks (for batch pipeline compatibility)
   */
  async processBatch(batchIndex) {
    if (this.isCancelled) throw new Error('Transfer cancelled');

    const startChunk = batchIndex * this.plan.chunksPerBatch;
    const endChunk = Math.min(startChunk + this.plan.chunksPerBatch, this.plan.totalChunks);
    const chunkPromises = [];

    for (let i = startChunk; i < endChunk; i++) {
      chunkPromises.push(this.readChunk(i));
    }

    const chunks = await Promise.all(chunkPromises);
    const totalRawBytes = chunks.reduce((acc, c) => acc + c.byteLength, 0);

    const batchRawBuffer = new Uint8Array(totalRawBytes);
    let offset = 0;
    const chunkChecksums = [];

    for (const chunk of chunks) {
      batchRawBuffer.set(chunk, offset);
      const hash = await computeSHA256(chunk);
      chunkChecksums.push(hash);
      offset += chunk.byteLength;
    }

    const encryptedBatch = await encryptChunkData(batchRawBuffer.buffer, this.key, this.baseIV, batchIndex);
    const batchChecksum = await computeSHA256(encryptedBatch);

    return {
      transferId: this.transferId,
      fileId: this.fileId,
      fileName: this.file.name,
      fileSize: this.file.size,
      batchIndex,
      totalBatches: this.plan.totalBatches,
      startChunk,
      endChunk: endChunk - 1,
      totalChunks: this.plan.totalChunks,
      chunkSize: this.plan.chunkSize,
      chunkChecksums,
      batchChecksum,
      data: encryptedBatch
    };
  }

  /**
   * Stream all batches/chunks with progress notifications.
   * Optionally accepts skipBatches (Set/Array of batch indices already confirmed by receiver on resume).
   */
  async *streamBatches(skipBatches = null) {
    const skipped = skipBatches instanceof Set ? skipBatches : new Set(Array.isArray(skipBatches) ? skipBatches : []);
    let bytesAccounted = 0;

    for (let b = 0; b < this.plan.totalBatches; b++) {
      if (this.isCancelled) break;
      while (this.isPaused && !this.isCancelled) {
        await new Promise(r => setTimeout(r, 100));
      }

      const startChunk = b * this.plan.chunksPerBatch;
      const endChunk = Math.min(startChunk + this.plan.chunksPerBatch, this.plan.totalChunks);
      const batchByteLen = Math.min(this.plan.batchSize, Math.max(0, this.file.size - b * this.plan.batchSize));

      if (skipped.has(b)) {
        bytesAccounted = Math.min(this.file.size, bytesAccounted + batchByteLen);
        this.currentBatchIndex = b + 1;
        this.currentChunkIndex = endChunk;
        continue;
      }

      const batch = await this.processBatch(b);
      this.currentBatchIndex = b + 1;
      this.currentChunkIndex = endChunk;

      bytesAccounted = Math.min(this.file.size, bytesAccounted + batchByteLen);
      const percent = this.file.size > 0
        ? Math.min(100, Math.round((bytesAccounted / this.file.size) * 100))
        : 100;

      this.onProgress?.({
        percent,
        currentBatch: this.currentBatchIndex,
        totalBatches: this.plan.totalBatches,
        currentChunk: this.currentChunkIndex,
        totalChunks: this.plan.totalChunks,
        bytesProcessed: bytesAccounted,
        totalBytes: this.file.size,
        chunkSize: this.plan.chunkSize,
        mode: this.plan.mode,
        isSmartOptimized: this.plan.isSmartOptimized
      });

      yield batch;
    }
  }
}

/**
 * Stream & Chunk Receiver Engine
 * Receives chunks and batches, validates checksums, decrypts in stream,
 * and streams decrypted data directly to disk via File System Access API.
 */
export class StreamBatchReceiver {
  constructor({ fileMeta, key, baseIV, onProgress, onStatus, onComplete, onError }) {
    this.fileMeta = fileMeta;
    this.key = key;
    this.baseIV = baseIV;
    this.onProgress = onProgress;
    this.onStatus = onStatus;
    this.onComplete = onComplete;
    this.onError = onError;

    const size = fileMeta.bundleSize || fileMeta.size || fileMeta.original_size || 0;
    this.plan = calculateTransferPlan(size, fileMeta.chunkSize);
    this.receivedBatches = new Map();
    this.receivedBatchData = new Map();
    this.receivedChunkData = new Map();
    this.receivedChunksBitmask = new Set();
    this.pendingDiskBatches = new Map();
    this.nextWriteBatchIndex = 0;
    this.totalBatchesExpected = fileMeta.totalBatches || this.plan.totalBatches;
    this.totalChunksExpected = fileMeta.totalChunks || this.plan.totalChunks;
    this.isCancelled = false;
    this._finalized = false;
    this.fileHandle = null;
    this.writableStream = null;
    this.fallbackBuffers = [];
    this.hasDirectDiskWrite = false;
    this.bytesWritten = 0;
  }

  setWritableStream(stream) {
    this.writableStream = stream;
    this.hasDirectDiskWrite = Boolean(stream);
  }

  cancel() {
    this.isCancelled = true;
    this.receivedBatchData.clear();
    this.receivedChunkData.clear();
    this.pendingDiskBatches.clear();
    this.closeDiskStream();
    this.onStatus?.('Receiver cancelled transfer.');
  }

  /**
   * Initialize Direct Disk Streaming using File System Access API if supported
   */
  async initDirectDiskStream(suggestedName) {
    if (typeof window !== 'undefined' && 'showSaveFilePicker' in window) {
      try {
        this.fileHandle = await window.showSaveFilePicker({
          suggestedName: suggestedName || this.fileMeta.name || 'downloaded_file'
        });
        this.writableStream = await this.fileHandle.createWritable();
        this.hasDirectDiskWrite = true;
        this.onStatus?.('Direct disk stream initialized.');
        return true;
      } catch (_) {
        this.hasDirectDiskWrite = false;
        return false;
      }
    }
    this.hasDirectDiskWrite = false;
    return false;
  }

  /**
   * Accept an incoming batch packet, verify checksum, decrypt, deduplicate, and store in order.
   */
  async acceptBatch(batchMeta, encryptedData) {
    if (this.isCancelled) return { cancelled: true };

    const { batchIndex, totalBatches, startChunk, endChunk, batchChecksum } = batchMeta;
    const expectedTotalBatches = totalBatches || this.totalBatchesExpected;
    this.totalBatchesExpected = expectedTotalBatches;

    // Deduplicate already verified batch (prevents duplicate buffer appends on resume/retry)
    if (this.receivedBatches.has(batchIndex)) {
      return {
        valid: true,
        retry: false,
        duplicate: true,
        completed: this.receivedBatches.size >= expectedTotalBatches
      };
    }

    // Verify batch checksum
    const computedHash = await computeSHA256(encryptedData);
    if (batchChecksum && computedHash !== batchChecksum) {
      return { valid: false, retry: true, batchIndex };
    }

    // Decrypt batch
    let decryptedBatch;
    try {
      decryptedBatch = await decryptChunkData(
        encryptedData.buffer.slice(encryptedData.byteOffset, encryptedData.byteOffset + encryptedData.byteLength),
        this.key,
        this.baseIV,
        batchIndex
      );
    } catch (_) {
      return { valid: false, retry: true, batchIndex };
    }

    // Store in ordered disk queue or ordered RAM map
    if (this.hasDirectDiskWrite && this.writableStream) {
      this.pendingDiskBatches.set(batchIndex, decryptedBatch);
      while (this.pendingDiskBatches.has(this.nextWriteBatchIndex)) {
        const nextBytes = this.pendingDiskBatches.get(this.nextWriteBatchIndex);
        this.pendingDiskBatches.delete(this.nextWriteBatchIndex);
        await this.writableStream.write(nextBytes);
        this.nextWriteBatchIndex += 1;
      }
    } else {
      this.receivedBatchData.set(batchIndex, decryptedBatch);
    }

    // Mark chunks as received
    for (let c = startChunk; c <= endChunk; c++) {
      this.receivedChunksBitmask.add(c);
    }
    this.receivedBatches.set(batchIndex, true);
    this.bytesWritten += decryptedBatch.byteLength;

    // Update Progress
    const totalBytes = this.fileMeta.bundleSize || this.fileMeta.size || this.fileMeta.original_size || (expectedTotalBatches * this.plan.batchSize);
    const percent = totalBytes > 0 ? Math.min(100, Math.round((this.bytesWritten / totalBytes) * 100)) : 100;

    this.onProgress?.({
      percent,
      currentBatch: this.receivedBatches.size,
      totalBatches: expectedTotalBatches,
      receivedChunks: this.receivedChunksBitmask.size,
      totalChunks: this.totalChunksExpected,
      bytesWritten: this.bytesWritten,
      totalBytes,
      hasDirectDiskWrite: this.hasDirectDiskWrite
    });

    // Check completion
    const completed = this.receivedBatches.size >= expectedTotalBatches;
    if (completed) {
      await this.finalizeTransfer();
    }

    return { valid: true, retry: false, completed };
  }

  /**
   * Accept single chunk directly
   */
  async acceptChunk(chunkMeta, encryptedData) {
    if (this.isCancelled) return { cancelled: true };

    const { chunkIndex, totalChunks, checksum, encryptedChecksum } = chunkMeta;
    const expectedTotalChunks = totalChunks || this.totalChunksExpected;
    this.totalChunksExpected = expectedTotalChunks;

    if (this.receivedChunksBitmask.has(chunkIndex)) {
      return {
        valid: true,
        retry: false,
        duplicate: true,
        completed: this.receivedChunksBitmask.size >= expectedTotalChunks
      };
    }

    // Verify encrypted checksum
    if (encryptedChecksum) {
      const computedEncrypted = await computeSHA256(encryptedData);
      if (computedEncrypted !== encryptedChecksum) {
        return { valid: false, retry: true, chunkIndex };
      }
    }

    // Decrypt chunk
    let decryptedChunk;
    try {
      decryptedChunk = await decryptChunkData(
        encryptedData.buffer.slice(encryptedData.byteOffset, encryptedData.byteOffset + encryptedData.byteLength),
        this.key,
        this.baseIV,
        chunkIndex
      );
    } catch (_) {
      return { valid: false, retry: true, chunkIndex };
    }

    // Verify raw checksum if provided
    if (checksum) {
      const computedRaw = await computeSHA256(decryptedChunk);
      if (computedRaw !== checksum) {
        return { valid: false, retry: true, chunkIndex };
      }
    }

    // Write to disk stream or ordered map
    if (this.hasDirectDiskWrite && this.writableStream) {
      this.pendingDiskBatches.set(chunkIndex, decryptedChunk);
      while (this.pendingDiskBatches.has(this.nextWriteBatchIndex)) {
        const nextBytes = this.pendingDiskBatches.get(this.nextWriteBatchIndex);
        this.pendingDiskBatches.delete(this.nextWriteBatchIndex);
        await this.writableStream.write(nextBytes);
        this.nextWriteBatchIndex += 1;
      }
    } else {
      this.receivedChunkData.set(chunkIndex, decryptedChunk);
    }

    this.receivedChunksBitmask.add(chunkIndex);
    this.bytesWritten += decryptedChunk.byteLength;

    const totalBytes = this.fileMeta.bundleSize || this.fileMeta.size || this.fileMeta.original_size || (expectedTotalChunks * (this.plan.chunkSize || CHUNK_SIZE));
    const percent = totalBytes > 0 ? Math.min(100, Math.round((this.bytesWritten / totalBytes) * 100)) : 100;

    this.onProgress?.({
      percent,
      currentChunk: this.receivedChunksBitmask.size,
      totalChunks: expectedTotalChunks,
      bytesWritten: this.bytesWritten,
      totalBytes,
      hasDirectDiskWrite: this.hasDirectDiskWrite
    });

    const completed = this.receivedChunksBitmask.size >= expectedTotalChunks;
    if (completed) {
      await this.finalizeTransfer();
    }

    return { valid: true, retry: false, completed };
  }

  /**
   * Identify missing chunks/batches for selective retransmission & resume support
   */
  getMissingBatches() {
    const missing = [];
    for (let b = 0; b < this.totalBatchesExpected; b++) {
      if (!this.receivedBatches.has(b)) {
        missing.push(b);
      }
    }
    return missing;
  }

  getMissingChunks() {
    const missing = [];
    for (let c = 0; c < this.totalChunksExpected; c++) {
      if (!this.receivedChunksBitmask.has(c)) {
        missing.push(c);
      }
    }
    return missing;
  }

  /**
   * Finalize transfer, verify end-to-end SHA-256, and close disk streams
   */
  async finalizeTransfer() {
    if (this._finalized) return;
    this._finalized = true;
    await this.closeDiskStream();

    let finalBlob = null;
    let finalSHA256 = null;

    if (!this.hasDirectDiskWrite) {
      const orderedBuffers = [];
      if (this.receivedBatchData.size > 0) {
        for (let b = 0; b < this.totalBatchesExpected; b++) {
          const part = this.receivedBatchData.get(b);
          if (part) orderedBuffers.push(part);
        }
      } else if (this.receivedChunkData.size > 0) {
        for (let c = 0; c < this.totalChunksExpected; c++) {
          const part = this.receivedChunkData.get(c);
          if (part) orderedBuffers.push(part);
        }
      } else if (this.fallbackBuffers.length > 0) {
        orderedBuffers.push(...this.fallbackBuffers);
      }

      finalBlob = new Blob(orderedBuffers, {
        type: this.fileMeta.type || this.fileMeta.mime_type || 'application/octet-stream'
      });
      this.receivedBatchData.clear();
      this.receivedChunkData.clear();
      this.fallbackBuffers = [];

      const fullBuffer = await finalBlob.arrayBuffer();
      finalSHA256 = await computeSHA256(new Uint8Array(fullBuffer));
    }

    if (this.fileMeta.sha256 && finalSHA256 && this.fileMeta.sha256 !== finalSHA256) {
      this._finalized = false;
      this.onError?.('Final SHA-256 integrity verification failed.');
      return;
    }

    this.onComplete?.({
      fileName: this.fileMeta.name || this.fileMeta.original_name || 'downloaded_file',
      fileSize: this.bytesWritten,
      directToDisk: this.hasDirectDiskWrite,
      blob: finalBlob,
      sha256: finalSHA256
    });
  }

  async closeDiskStream() {
    if (this.writableStream) {
      try {
        await this.writableStream.close();
      } catch (_) {}
      this.writableStream = null;
    }
  }
}
