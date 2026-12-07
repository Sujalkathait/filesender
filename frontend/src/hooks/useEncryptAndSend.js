/**
 * Custom hook for encryption, upload transmission, and QR refresh.
 * Enforces mandatory expiry countdown, clock synchronization, retry/resume, and abort support.
 */

import { useState, useCallback, useRef } from 'react';
import { encryptFile, createTransferCode, buildChunkMarker, computeAccessProof } from '../crypto';
import { packFiles } from '../fileManager';
import { SmartTransferOptimizer } from '../services/smartTransferOptimizer';
import { api } from '../services/api';
import { createProgressThrottle } from '../services/progress';
import { TransferState } from '../stateMachine';
import { saveTransferToHistory, updateTransferInHistory } from '../services/transferHistory';
import { isValidExpirySeconds, computeClockOffsetMs } from '../utils/expiry';

const MAX_REFRESHES = 5;

export function useEncryptAndSend(stateMachine) {
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [shareUrl, setShareUrl] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const [isRefreshingToken, setIsRefreshingToken] = useState(false);
  const [refreshLimitReached, setRefreshLimitReached] = useState(false);
  const [error, setError] = useState(null);
  const abortControllerRef = useRef(null);

  const sendFiles = useCallback(async ({
    files,
    burnOnRead = true,
    expirySeconds,
    expiryHours,
    maxDownloads = 1,
    totalSelectedSize,
    customSettings = null
  }) => {
    if (!files || files.length === 0) return;

    const rawExp = expirySeconds ?? expiryHours;
    if (!isValidExpirySeconds(rawExp)) {
      const msg = 'Please select an expiry countdown (15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min).';
      setError(msg);
      return;
    }
    const expirySecs = Number(rawExp);

    stateMachine?.transitionTo(TransferState.PREPARE);
    setError(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const smartAnalysis = SmartTransferOptimizer.analyzeBatch(files);
    const primarySmart = files.length === 1 ? SmartTransferOptimizer.analyzeFile(files[0]) : null;

    let lastBytes = 0;
    let lastTime = Date.now();
    let smoothedSpeed = 0;

    const updateProgressWithMetrics = (stage, percent, currentBytes = null) => {
      const now = Date.now();
      const bytes = currentBytes !== null ? currentBytes : Math.round((percent / 100) * totalSelectedSize);
      const timeDelta = (now - lastTime) / 1000;

      if (timeDelta >= 0.35) {
        const instantSpeed = Math.max(0, (bytes - lastBytes) / timeDelta);
        smoothedSpeed = smoothedSpeed > 0
          ? Math.round(smoothedSpeed * 0.65 + instantSpeed * 0.35)
          : Math.round(instantSpeed);
        lastBytes = bytes;
        lastTime = now;
      }

      const remainingBytes = Math.max(0, totalSelectedSize - bytes);
      const etaSeconds = smoothedSpeed > 0 ? Math.ceil(remainingBytes / smoothedSpeed) : 0;

      return {
        stage,
        percent,
        transferredBytes: bytes,
        totalBytes: totalSelectedSize,
        speedBytesPerSec: smoothedSpeed,
        etaSeconds,
        mode: primarySmart ? primarySmart.mode : 'Standard',
        isSmartOptimized: !customSettings,
        fileCount: files.length,
        currentFileName: files[0]?.name || 'transfer'
      };
    };

    setProgress(updateProgressWithMetrics('reading', 2, 0));
    const throttle = createProgressThrottle(setProgress);

    try {
      stateMachine?.transitionTo(TransferState.PROCESSING);

      const packaged = await packFiles(files);
      const targetBlob = packaged.blob;

      const encrypted = await encryptFile(targetBlob, (p) => {
        const prog = updateProgressWithMetrics(
          p.stage,
          Math.min(82, p.percent || 10),
          Math.round(((p.percent || 10) / 100) * totalSelectedSize)
        );
        throttle.push(prog);
      });
      throttle.flush();

      if (controller.signal.aborted) {
        throw Object.assign(new Error('Upload cancelled'), { name: 'AbortError' });
      }

      const uploadBlob = encrypted.encryptedBlob;
      const uploadFileName = packaged.name + '.encrypted';

      stateMachine?.transitionTo(TransferState.CREATING_TRANSFER);
      throttle.push(updateProgressWithMetrics('uploading', 84));

      const effectiveMaxDownloads = burnOnRead ? 1 : Number(maxDownloads || 1);

      const uploadMetadata = {
        filename: uploadFileName,
        original_name: packaged.name,
        original_size: encrypted.originalSize,
        file_count: files.length,
        iv: encrypted.iv,
        salt: encrypted.salt,
        wrapped_key: encrypted.wrappedKey,
        wrap_iv: encrypted.wrapIV,
        compressed: encrypted.compressed ? '1' : '0',
        max_downloads: effectiveMaxDownloads.toString(),
        burn_on_read: burnOnRead ? '1' : '0',
        expiry_seconds: expirySecs.toString(),
        expiry_hours: (expirySecs / 3600).toFixed(6),
        sharing_mode: burnOnRead ? 'burn_on_read' : 'standard',
        checksum: buildChunkMarker(encrypted.chunked),
        access_hash: await computeAccessProof(encrypted.password),
        file_id: encrypted.fileId
      };

      const data = await api.uploadSmart(
        uploadBlob,
        uploadMetadata,
        (p) => {
          const uploadPercent = 84 + Math.round(p.percent * 0.16);
          throttle.push(updateProgressWithMetrics('uploading', uploadPercent, Math.round((uploadPercent / 100) * totalSelectedSize)));
        },
        { signal: controller.signal }
      );

      const transferCode = createTransferCode(data.file_id, encrypted.password);

      if (data.owner_token && data.file_id) {
        try {
          sessionStorage.setItem(`fs_owner_${data.file_id}`, data.owner_token);
        } catch (_) {}
      }

      let bestUrl = `${window.location.origin}/download?code=${encodeURIComponent(transferCode)}#key=${encodeURIComponent(encrypted.password)}`;
      const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (isLocal) {
        try {
          const netData = await api.networkInfo();
          const lanIp = (netData.local_ips || []).find(ip => ip !== '127.0.0.1' && !ip.startsWith('127.'));
          if (lanIp) {
            const portStr = window.location.port ? `:${window.location.port}` : '';
            bestUrl = `http://${lanIp}${portStr}/download?code=${encodeURIComponent(transferCode)}#key=${encodeURIComponent(encrypted.password)}`;
          }
        } catch (_) {}
      }

      setShareUrl(bestUrl);
      setRefreshCount(0);
      setRefreshLimitReached(false);
      stateMachine?.transitionTo(TransferState.WAITING_FOR_RECEIVER);
      throttle.push(updateProgressWithMetrics('complete', 100, totalSelectedSize));
      throttle.flush();

      const createdAt = data.createdAt || data.created_at || new Date().toISOString();
      const expiresAt = data.expiresAt || data.expires_at;
      const serverNow = data.serverNow || data.server_now || createdAt;
      const remainingSeconds = data.remainingSeconds ?? data.remaining_seconds ?? expirySecs;
      const clockOffsetMs = computeClockOffsetMs({ serverNow, expiresAt, remainingSeconds });

      const downloadCount = Number(data.downloadCount ?? data.download_count ?? 0);
      const downloadsRemaining = data.downloadsRemaining !== undefined && data.downloadsRemaining !== null
        ? data.downloadsRemaining
        : data.downloads_remaining !== undefined && data.downloads_remaining !== null
        ? data.downloads_remaining
        : effectiveMaxDownloads > 0
        ? Math.max(0, effectiveMaxDownloads - downloadCount)
        : null;

      const resultPayload = {
        fileId: data.file_id,
        transferId: data.transfer_id || data.file_id,
        transferCode,
        originalName: packaged.name,
        createdAt,
        expiresAt,
        serverNow,
        clockOffsetMs,
        originalSize: totalSelectedSize,
        fileCount: files.length,
        isBundle: packaged.isBundle,
        fileList: packaged.fileList,
        isBurn: Boolean(burnOnRead),
        burnOnRead: Boolean(burnOnRead),
        maxDownloads: effectiveMaxDownloads,
        downloadCount,
        downloadsRemaining,
        expirySeconds: expirySecs,
        ownerToken: data.owner_token || null,
        smartOptimization: primarySmart || smartAnalysis,
        isSmartOptimized: !customSettings
      };

      setResult(resultPayload);

      saveTransferToHistory({
        fileId: data.file_id,
        transferCode,
        shareUrl: bestUrl,
        fileName: packaged.name,
        fileSize: totalSelectedSize,
        fileCount: files.length,
        createdAt,
        expiresAt,
        expirySeconds: expirySecs,
        transferType: 'cloud',
        maxDownloads: effectiveMaxDownloads,
        downloadCount,
        downloadsRemaining,
        burnOnRead,
        ownerToken: data.owner_token || null
      });
      try {
        window.dispatchEvent(new CustomEvent('fs:history-updated'));
      } catch (_) {}
    } catch (err) {
      if (err?.name === 'AbortError') {
        stateMachine?.transitionTo(TransferState.CANCELLED);
        setProgress(null);
        return;
      }
      const status = err.status;
      const msg = (err.message || '').toLowerCase();
      let friendly = err.message || 'Upload failed. Please retry.';
      if (status === 429) friendly = 'Too many uploads. Wait a moment and retry.';
      else if (status === 413 || msg.includes('1 gb') || msg.includes('payload too large') || msg.includes('maximum allowed size')) {
        friendly = 'File exceeds the 1 GB cloud upload limit. Switch on Direct P2P for direct device streaming.';
      } else if (msg.includes('network') || msg.includes('failed to fetch')) {
        friendly = 'Network error during upload. Check your connection and retry.';
      }
      setError(friendly);
      stateMachine?.transitionTo(TransferState.FAILED);
      setProgress(null);
    } finally {
      abortControllerRef.current = null;
      throttle.dispose();
    }
  }, [stateMachine]);

  const abortActiveUpload = useCallback(() => {
    try { abortControllerRef.current?.abort(); } catch (_) {}
  }, []);

  const refreshQRToken = useCallback(async () => {
    if (!result || isRefreshingToken || refreshLimitReached) return;
    if (refreshCount >= MAX_REFRESHES) {
      setRefreshLimitReached(true);
      setError('QR refresh limit reached. Generate a new transfer.');
      return;
    }

    setIsRefreshingToken(true);
    try {
      const res = await api.refreshToken(result.transferId).catch((err) => {
        if (err.status === 429) return { _limited: true };
        throw err;
      });
      if (res && res._limited) {
        setRefreshLimitReached(true);
        setError('QR refresh limit reached. Generate a new transfer.');
        return;
      }
      setRefreshCount(res.refresh_count);
      if (res.refresh_count >= MAX_REFRESHES) {
        setRefreshLimitReached(true);
      }
    } catch (err) {
      console.warn('QR refresh network error:', err);
    } finally {
      setIsRefreshingToken(false);
    }
  }, [result, isRefreshingToken, refreshLimitReached, refreshCount]);

  const resetSendState = useCallback(() => {
    abortActiveUpload();
    setProgress(null);
    setResult(null);
    setShareUrl('');
    setRefreshCount(0);
    setRefreshLimitReached(false);
    setError(null);
  }, [abortActiveUpload]);

  const cancelTransfer = useCallback(async () => {
    if (!result?.fileId) return false;
    let ownerToken = result.ownerToken;
    if (!ownerToken) {
      try {
        ownerToken = sessionStorage.getItem(`fs_owner_${result.fileId}`);
      } catch (_) {}
    }
    if (!ownerToken) {
      setError('Owner token missing for this transfer.');
      return false;
    }
    try {
      await api.deleteFile(result.fileId, ownerToken);
    } catch (err) {
      if (err.status !== 404) {
        setError(err.status === 403
          ? 'Could not cancel this transfer from this browser tab.'
          : (err.message || 'Could not cancel the transfer.'));
        return false;
      }
    }
    try {
      sessionStorage.removeItem(`fs_owner_${result.fileId}`);
    } catch (_) {}
    updateTransferInHistory(result.fileId, { status: 'cancelled' });
    try {
      window.dispatchEvent(new CustomEvent('fs:history-updated'));
    } catch (_) {}
    return true;
  }, [result]);

  return {
    progress,
    result,
    shareUrl,
    refreshCount,
    isRefreshingToken,
    refreshLimitReached,
    error,
    sendFiles,
    refreshQRToken,
    cancelTransfer,
    abortActiveUpload,
    resetSendState
  };
}
