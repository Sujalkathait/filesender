/**
 * Custom hook for discovering, downloading, decrypting, previewing, and saving files.
 * Supports synchronized countdown timers, P2P discovery without 404 console errors,
 * abortable downloads, and Burn-after-read without expiry conflicts.
 */

import { useState, useRef, useCallback } from 'react';
import { decryptFile, extractKeyFromUrl, parseTransferCode, isChunkedMarker, computeAccessProof, deriveFileId } from '../crypto';
import { unpackFiles } from '../fileManager';
import { zip } from 'fflate';
import { api } from '../services/api';
import { createProgressThrottle } from '../services/progress';
import { TransferState } from '../stateMachine';
import { computeClockOffsetMs } from '../utils/expiry';

function mapDownloadError(err, fallback) {
  const status = err.status;
  const msg = (err.message || '').toLowerCase();
  const name = err.name || '';
  if (status === 429) return 'Too many requests. Please wait a moment and retry.';
  if (status === 413) return 'File exceeds maximum size limit (1 GB).';
  if (status === 410 || msg.includes('expired') || msg.includes('gone') || msg.includes('deleted')) {
    if (msg.includes('preview')) return 'Preview limit reached for this transfer. Save & Download directly.';
    if (msg.includes('burn') || msg.includes('self-destruct')) return 'This file had Burn After Read enabled and was permanently deleted after download.';
    if (msg.includes('limit') || msg.includes('maximum') || msg.includes('reached')) return 'The download limit has been reached. This file is no longer available.';
    return 'This file is no longer available because the sharing time limit has expired.';
  }
  if (status === 403) return 'Access error: Paste the complete 6-digit transfer code.';
  if (status === 404) return 'Transfer not found: Code does not exist, expired, or was deleted.';
  if (status === 400) return 'Invalid transfer code format. Please check and try again.';
  if (name === 'AbortError') return 'Download cancelled.';
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('failed to fetch') || msg.includes('network')) {
    return 'Connection error or timed out. Check your connection and retry.';
  }
  if (name === 'OperationError' || msg.includes('operationerror') || msg.includes('decrypt') || msg.includes('tag')) {
    return 'Decryption failed: Invalid transfer code or corrupted data.';
  }
  return fallback;
}

export function useDownload(stateMachine, p2pSession = null) {
  const [fileInfo, setFileInfo] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);
  const [isBurned, setIsBurned] = useState(false);
  const [isExpired, setIsExpired] = useState(false);
  const [expiredReason, setExpiredReason] = useState('expired');
  const [expiredMessage, setExpiredMessage] = useState('');
  const [manualKey, setManualKey] = useState('');
  const [needsKey, setNeedsKey] = useState(false);
  const [decryptedFiles, setDecryptedFiles] = useState([]);
  const [decryptedBlobUrl, setDecryptedBlobUrl] = useState(null);

  const searchInFlightRef = useRef(false);
  const downloadAbortRef = useRef(null);

  const fetchServerFileInfo = useCallback(async (id, activeKey, preferP2P = false) => {
    if (!activeKey) {
      setNeedsKey(true);
      setError('Paste the full transfer code. File ID alone cannot open this transfer.');
      stateMachine?.transitionTo(TransferState.INVALID_TOKEN);
      return;
    }

    const applyBurnedOrExpired = (reason, msg) => {
      setIsExpired(true);
      if (reason === 'burned') {
        setIsBurned(true);
        setExpiredReason('burned');
      } else {
        setExpiredReason(reason);
      }
      setExpiredMessage(msg);
      stateMachine?.transitionTo(TransferState.EXPIRED);
    };

    const tryP2P = async (forceConnect = false) => {
      if (!p2pSession?.connectP2PReceiver) return false;

      if (!forceConnect) {
        const probe = await api.p2pRoomStatus(id).catch(() => null);
        if (probe?.burned) {
          applyBurnedOrExpired('burned', 'This file was protected with Burn After Read and has self-destructed.');
          return true;
        }
        if (probe?.expired) {
          applyBurnedOrExpired('time_expired', 'This P2P transfer link time limit has expired.');
          return true;
        }
        if (!probe?.active && !preferP2P) {
          return false;
        }
      }

      const meta = await p2pSession.connectP2PReceiver(id, { preferP2P });
      if (!meta) return false;
      if (meta._burned) {
        applyBurnedOrExpired('burned', meta.message || 'This file was protected with Burn After Read and has self-destructed.');
        return true;
      }
      if (meta._expired) {
        applyBurnedOrExpired('time_expired', meta.message || 'This P2P transfer link time limit has expired.');
        return true;
      }

      const clockOffsetMs = meta.clockOffsetMs ?? computeClockOffsetMs({
        serverNow: meta.serverNow,
        expiresAt: meta.expiresAt,
        remainingSeconds: meta.remainingSeconds
      });

      setFileInfo({
        id,
        transfer_id: meta.transferId || id,
        original_name: meta.originalName || meta.fileName || 'p2p-transfer',
        original_size: meta.originalSize ?? meta.fileSize ?? 0,
        mime_type: meta.mimeType || 'application/octet-stream',
        file_count: meta.fileCount || 1,
        isBundle: Boolean(meta.isBundle),
        expires_at: meta.expiresAt || null,
        expiresAt: meta.expiresAt || null,
        server_now: meta.serverNow || null,
        clockOffsetMs,
        max_downloads: 1,
        downloads_remaining: 1,
        max_previews: 2,
        previews_remaining: 2,
        burn_on_read: true,
        iv: meta.iv,
        salt: meta.salt,
        wrapped_key: meta.wrappedKey || '',
        wrap_iv: meta.wrapIV || '',
        isP2P: true
      });
      setNeedsKey(false);
      setIsExpired(false);
      stateMachine?.transitionTo(TransferState.DOWNLOAD);
      return true;
    };

    // Always probe lightweight P2P status first (returns 200) so P2P lookups never trigger 404 console errors
    const p2pHandled = await tryP2P(preferP2P);
    if (p2pHandled) return;

    try {
      const proof = await computeAccessProof(activeKey);
      const data = await api.fileInfo(id, proof);
      const clockOffsetMs = computeClockOffsetMs({
        serverNow: data.serverNow || data.server_now,
        expiresAt: data.expiresAt || data.expires_at,
        remainingSeconds: data.remainingSeconds ?? data.remaining_seconds
      });
      setFileInfo({ ...data, clockOffsetMs });
      setNeedsKey(false);
      setIsExpired(false);
      stateMachine?.transitionTo(TransferState.DOWNLOAD);
    } catch (err) {
      const mapped = mapDownloadError(err, err.message || 'Could not reach server. Check your network connection.');
      const msg = (err.message || '').toLowerCase();
      if (err.status === 410 || msg.includes('expired') || msg.includes('gone') || msg.includes('limit') || msg.includes('burn')) {
        if (msg.includes('burn') || msg.includes('self-destruct')) {
          applyBurnedOrExpired('burned', mapped);
        } else if (msg.includes('limit') || msg.includes('maximum') || msg.includes('reached')) {
          applyBurnedOrExpired('limit_reached', mapped);
        } else {
          applyBurnedOrExpired('time_expired', mapped);
        }
      } else {
        setError(mapped);
        stateMachine?.transitionTo(TransferState.FAILED);
      }
    }
  }, [stateMachine, p2pSession]);

  const searchCode = useCallback(async (codeInput, targetKey = null) => {
    if (searchInFlightRef.current) return;
    const code = (codeInput || '').trim();
    if (!code) return;

    const parsed = parseTransferCode(code);
    const activeKey = targetKey || parsed.key || extractKeyFromUrl();
    setManualKey(activeKey || '');

    searchInFlightRef.current = true;
    setIsLoading(true);
    setError(null);
    setIsBurned(false);
    setIsExpired(false);
    setFileInfo(null);
    setSuccess(false);
    setProgress(null);
    setDecryptedFiles([]);

    stateMachine?.transitionTo(TransferState.CONNECT);

    let derivedId = parsed.fileId;
    if (activeKey && activeKey.length === 6 && /^\d{6}$/.test(activeKey)) {
      derivedId = await deriveFileId(activeKey);
    }

    if (!derivedId) {
      setError('Invalid transfer code format. Please check and try again.');
      stateMachine?.transitionTo(TransferState.INVALID_TOKEN);
      searchInFlightRef.current = false;
      setIsLoading(false);
      return;
    }

    const preferP2P = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mode') === 'p2p';
    await fetchServerFileInfo(derivedId, activeKey, preferP2P);

    searchInFlightRef.current = false;
    setIsLoading(false);
  }, [fetchServerFileInfo, stateMachine]);

  const downloadSingleFile = useCallback((file) => {
    if (!file || !file.blob) return;
    const url = window.URL.createObjectURL(file.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      try { window.URL.revokeObjectURL(url); } catch (_) {}
    }, 1000);
  }, []);

  const downloadAsZip = useCallback((filesToZip) => {
    if (!filesToZip || filesToZip.length === 0) return;

    const zipObj = {};
    filesToZip.forEach(file => {
      zipObj[file.name] = file.data || new Uint8Array(0);
    });

    zip(zipObj, { level: 0 }, (err, zippedData) => {
      if (err) {
        console.error('Failed to generate ZIP', err);
        return;
      }
      const blob = new Blob([zippedData], { type: 'application/zip' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Filenexa_Bundle_${filesToZip.length}_files.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => {
        try { window.URL.revokeObjectURL(url); } catch (_) {}
      }, 1000);
    });
  }, []);

  const downloadAllFiles = useCallback(() => {
    if (!decryptedFiles || decryptedFiles.length === 0) return;
    if (decryptedFiles.length === 1) {
      downloadSingleFile(decryptedFiles[0]);
    } else {
      downloadAsZip(decryptedFiles);
    }
  }, [decryptedFiles, downloadSingleFile, downloadAsZip]);

  const executeDownload = useCallback(async (triggerBrowserSave = true, onPreviewDataReady = null) => {
    if (!fileInfo) return;

    const key = manualKey.trim() || extractKeyFromUrl();
    if (!key) {
      setNeedsKey(true);
      setError('Decryption key required. Paste the full transfer code.');
      return;
    }

    // In P2P mode, if Step 1 Preview already streamed & decrypted the files into browser memory,
    // Step 2 Save to Disk saves immediately and finalizes Burn After Read without re-streaming!
    if (fileInfo.isP2P && decryptedFiles.length > 0) {
      if (!triggerBrowserSave && onPreviewDataReady) {
        stateMachine?.transitionTo(TransferState.PREVIEW);
        onPreviewDataReady(decryptedFiles[0], { files: decryptedFiles });
        return;
      }
      if (triggerBrowserSave) {
        stateMachine?.transitionTo(TransferState.COMPLETE);
        if (decryptedFiles.length === 1) {
          downloadSingleFile(decryptedFiles[0]);
        } else {
          downloadAsZip(decryptedFiles);
        }
        const primaryUrl = window.URL.createObjectURL(decryptedFiles[0].blob);
        setDecryptedBlobUrl(primaryUrl);
        p2pSession?.confirmBurn?.();
        setIsBurned(true);
        setSuccess(true);
        return;
      }
    }

    const controller = new AbortController();
    downloadAbortRef.current = controller;

    setIsDecrypting(true);
    setError(null);
    stateMachine?.transitionTo(TransferState.TRANSFER);
    setProgress({ stage: 'downloading', percent: 5, transferredBytes: 0, totalBytes: fileInfo.original_size });
    const throttle = createProgressThrottle(setProgress);

    try {
      if (fileInfo.isP2P && p2pSession?.receiveP2PFile) {
        const res = await p2pSession.receiveP2PFile(key, {
          useDirectDisk: false,
          burnOnComplete: triggerBrowserSave,
          onProgress: (p) => {
            throttle.push({
              stage: 'downloading',
              percent: p.percent || 0,
              transferredBytes: p.transferredBytes || 0,
              totalBytes: p.totalBytes || fileInfo.original_size,
              speedBytesPerSec: p.speedBytesPerSec || 0,
              etaSeconds: p.etaSeconds || 0
            });
          }
        });
        throttle.flush();

        if (!res?.blob) {
          throw new Error('P2P transfer finished without file data.');
        }

        const rawBytes = new Uint8Array(await res.blob.arrayBuffer());
        const unpacked = unpackFiles(rawBytes, fileInfo.original_name, fileInfo.mime_type);
        setDecryptedFiles(unpacked.files);

        if (!triggerBrowserSave && onPreviewDataReady) {
          setFileInfo(prev => prev ? {
            ...prev,
            previews_remaining: Math.max(0, (prev.previews_remaining ?? 2) - 1),
            previewsRemaining: Math.max(0, (prev.previewsRemaining ?? 2) - 1)
          } : prev);
          stateMachine?.transitionTo(TransferState.PREVIEW);
          onPreviewDataReady(unpacked.files[0], unpacked);
        } else if (triggerBrowserSave) {
          stateMachine?.transitionTo(TransferState.COMPLETE);
          if (unpacked.files.length === 1) {
            downloadSingleFile(unpacked.files[0]);
          } else {
            downloadAsZip(unpacked.files);
          }
          const primaryUrl = window.URL.createObjectURL(unpacked.files[0].blob);
          setDecryptedBlobUrl(primaryUrl);
          setIsBurned(true);
          setSuccess(true);
        }

        setProgress({ stage: 'complete', percent: 100 });
        return;
      }

      const proof = await computeAccessProof(key);
      const { blob, headers } = await api.download(fileInfo.id, {
        preview: !triggerBrowserSave,
        proof,
        signal: controller.signal,
        onProgress: (received, total) => {
          throttle.push({
            stage: 'downloading',
            percent: 5 + Math.round((received / total) * 60),
            transferredBytes: received,
            totalBytes: total
          });
        },
      });

      if (headers) {
        setFileInfo(prev => prev ? {
          ...prev,
          preview_count: headers.previewCount !== undefined ? headers.previewCount : prev.preview_count,
          previewCount: headers.previewCount !== undefined ? headers.previewCount : prev.previewCount,
          previews_remaining: headers.previewsRemaining !== null && headers.previewsRemaining !== undefined ? headers.previewsRemaining : prev.previews_remaining,
          previewsRemaining: headers.previewsRemaining !== null && headers.previewsRemaining !== undefined ? headers.previewsRemaining : prev.previewsRemaining,
          download_count: headers.downloadCount !== undefined ? headers.downloadCount : prev.download_count,
          downloadCount: headers.downloadCount !== undefined ? headers.downloadCount : prev.downloadCount,
          downloads_remaining: headers.downloadsRemaining !== null && headers.downloadsRemaining !== undefined ? headers.downloadsRemaining : prev.downloads_remaining,
          downloadsRemaining: headers.downloadsRemaining !== null && headers.downloadsRemaining !== undefined ? headers.downloadsRemaining : prev.downloadsRemaining,
        } : prev);
      }

      stateMachine?.transitionTo(TransferState.VERIFY);
      throttle.push({ stage: 'decrypting', percent: 70 });

      const chunked = isChunkedMarker(headers.checksum || fileInfo.checksum);
      const decryptedData = await decryptFile(
        blob,
        key,
        headers.iv || fileInfo.iv,
        headers.salt || fileInfo.salt,
        (p) => {
          const basePercent = p.stage === 'complete' ? 100 : 72 + Math.round(p.percent * 0.28);
          throttle.push({ stage: p.stage, percent: basePercent });
        },
        chunked,
        fileInfo.compressed !== false,
        headers.wrappedKey || fileInfo.wrapped_key || '',
        headers.wrapIV || fileInfo.wrap_iv || ''
      );
      throttle.flush();

      const unpacked = unpackFiles(decryptedData, fileInfo.original_name, fileInfo.mime_type);
      setDecryptedFiles(unpacked.files);

      if (!triggerBrowserSave && onPreviewDataReady) {
        stateMachine?.transitionTo(TransferState.PREVIEW);
        onPreviewDataReady(unpacked.files[0], unpacked);
      } else if (triggerBrowserSave) {
        if (headers.isBurn) {
          setIsBurned(true);
        }
        stateMachine?.transitionTo(TransferState.COMPLETE);
        if (unpacked.files.length === 1) {
          downloadSingleFile(unpacked.files[0]);
        } else {
          downloadAsZip(unpacked.files);
        }

        const primaryBlob = unpacked.files[0].blob;
        const primaryUrl = window.URL.createObjectURL(primaryBlob);
        setDecryptedBlobUrl(primaryUrl);
        setSuccess(true);
      }

      setProgress({ stage: 'complete', percent: 100 });
    } catch (err) {
      if (err?.name === 'AbortError') {
        setProgress(null);
        setError(null);
        stateMachine?.transitionTo(TransferState.DOWNLOAD);
        return;
      }
      const msg = (err.message || '').toLowerCase();
      if (!triggerBrowserSave && (msg.includes('preview') || msg.includes('preview limit'))) {
        setFileInfo(prev => prev ? { ...prev, previews_remaining: 0, previewsRemaining: 0, preview_count: 2, previewCount: 2 } : prev);
        setError('Preview limit reached (2/2 views). Save & Download directly to device.');
        stateMachine?.transitionTo(TransferState.DOWNLOAD);
      } else if (err.status === 410 || msg.includes('expired') || msg.includes('gone') || msg.includes('limit') || msg.includes('burn')) {
        setIsExpired(true);
        if (msg.includes('burn') || msg.includes('self-destruct')) {
          setIsBurned(true);
          setExpiredReason('burned');
        } else if (msg.includes('limit') || msg.includes('maximum') || msg.includes('reached')) {
          setExpiredReason('limit_reached');
        } else {
          setExpiredReason('time_expired');
        }
        setExpiredMessage(mapDownloadError(err, 'This file is no longer available.'));
        stateMachine?.transitionTo(TransferState.EXPIRED);
      } else if (!isBurned) {
        setError(mapDownloadError(err, 'Download failed. Please check the code and retry.'));
        stateMachine?.transitionTo(TransferState.FAILED);
      }
      setProgress(null);
    } finally {
      downloadAbortRef.current = null;
      setIsDecrypting(false);
      throttle.dispose();
    }
  }, [fileInfo, manualKey, isBurned, decryptedFiles, stateMachine, p2pSession, downloadSingleFile, downloadAsZip]);

  const cancelDownload = useCallback(() => {
    try { downloadAbortRef.current?.abort(); } catch (_) {}
    if (fileInfo?.isP2P) {
      p2pSession?.stopP2P?.();
    }
    setIsDecrypting(false);
    setProgress(null);
    stateMachine?.transitionTo(TransferState.DOWNLOAD);
  }, [fileInfo, p2pSession, stateMachine]);

  const handleTimerExpire = useCallback(() => {
    if (success || isBurned || isDecrypting) return;
    p2pSession?.stopP2P?.();
    setIsExpired(true);
    setExpiredReason('time_expired');
    setExpiredMessage('This file is no longer available because the sharing time limit has expired.');
    stateMachine?.transitionTo(TransferState.EXPIRED);
  }, [success, isBurned, isDecrypting, p2pSession, stateMachine]);

  const revokeDecryptedUrl = useCallback(() => {
    setDecryptedBlobUrl((current) => {
      if (current) {
        try { window.URL.revokeObjectURL(current); } catch (_) {}
      }
      return null;
    });
  }, []);

  const resetDownloadState = useCallback(() => {
    try { downloadAbortRef.current?.abort(); } catch (_) {}
    revokeDecryptedUrl();
    setFileInfo(null);
    setError(null);
    setSuccess(false);
    setIsBurned(false);
    setIsExpired(false);
    setExpiredReason('expired');
    setExpiredMessage('');
    setProgress(null);
    setManualKey('');
    setNeedsKey(false);
    setDecryptedFiles([]);
  }, [revokeDecryptedUrl]);

  return {
    fileInfo,
    isLoading,
    isDecrypting,
    progress,
    error,
    success,
    isBurned,
    isExpired,
    expiredReason,
    expiredMessage,
    manualKey,
    needsKey,
    decryptedFiles,
    decryptedBlobUrl,
    setManualKey,
    searchCode,
    executeDownload,
    cancelDownload,
    handleTimerExpire,
    downloadSingleFile,
    downloadAllFiles,
    resetDownloadState,
    revokeDecryptedUrl
  };
}
