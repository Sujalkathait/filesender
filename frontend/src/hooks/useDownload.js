/**
 * Custom hook for Zero-Server-Storage P2P Receiving & Decryption.
 * Connects to sender peer via WebRTC signaling, displays incoming manifest,
 * and streams decrypted files directly to disk (unlimited size) or Blob.
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import { extractKeyFromUrl, parseTransferCode, deriveFileId } from '../crypto';
import { Zip, ZipPassThrough } from 'fflate';
import { TransferState } from '../stateMachine';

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
  const activeRoomRef = useRef(null);
  const waitTimerRef = useRef(null);

  const clearWaitTimer = useCallback(() => {
    if (waitTimerRef.current) {
      clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearWaitTimer(), [clearWaitTimer]);

  // Sync incoming P2P manifest -> fileInfo card
  useEffect(() => {
    const m = p2pSession?.manifest;
    if (!m) return;

    clearWaitTimer();
    const first = m.files?.[0];
    setFileInfo({
      id: activeRoomRef.current || m.transferId,
      original_name: m.fileCount > 1 ? `${m.fileCount} files (${first?.name || 'transfer'})` : (first?.name || 'file'),
      original_size: m.totalSize,
      file_count: m.fileCount,
      files: m.files,
      expiresAt: m.expiresAt || null,
      expires_at: m.expiresAt || null,
      is_p2p: true,
      zero_server_storage: true,
      burn_on_read: true
    });
    setIsLoading(false);
    setNeedsKey(false);
    setIsExpired(false);
    stateMachine?.transitionTo(TransferState.DOWNLOAD);
  }, [p2pSession?.manifest, stateMachine, clearWaitTimer]);

  // Sync P2P progress & completion
  useEffect(() => {
    if (p2pSession?.p2pProgress) {
      setProgress(p2pSession.p2pProgress);
    }
  }, [p2pSession?.p2pProgress]);

  useEffect(() => {
    if (p2pSession?.p2pState === 'complete') {
      clearWaitTimer();
      setIsDecrypting(false);
      setSuccess(true);
      setDecryptedFiles(p2pSession.receivedFiles || []);
      stateMachine?.transitionTo(TransferState.COMPLETE);
    } else if (p2pSession?.p2pState === 'expired' || p2pSession?.p2pExpired) {
      clearWaitTimer();
      setIsLoading(false);
      setIsDecrypting(false);
      setIsExpired(true);
      setExpiredReason('expired');
      setExpiredMessage(p2pSession?.p2pError || 'This transfer session time limit has expired.');
      stateMachine?.transitionTo(TransferState.EXPIRED);
    } else if (p2pSession?.p2pState === 'error' && p2pSession?.p2pError) {
      clearWaitTimer();
      setIsLoading(false);
      setIsDecrypting(false);
      setError(p2pSession.p2pError);
      stateMachine?.transitionTo(TransferState.FAILED);
    }
  }, [p2pSession?.p2pState, p2pSession?.p2pError, p2pSession?.p2pExpired, p2pSession?.receivedFiles, stateMachine, clearWaitTimer]);

  const searchCode = useCallback(async (codeInput, targetKey = null) => {
    if (searchInFlightRef.current) return;
    const code = (codeInput || '').trim();
    if (!code) return;

    const parsed = parseTransferCode(code);
    const activeKey = targetKey || parsed.key || extractKeyFromUrl();
    setManualKey(activeKey || '');

    clearWaitTimer();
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

    try {
      let derivedId = parsed.fileId;
      if (activeKey && activeKey.length === 6 && /^\d{6}$/.test(activeKey)) {
        derivedId = await deriveFileId(activeKey);
      }

      if (!derivedId || !activeKey) {
        setError('Invalid transfer code. Enter the 6-digit PIN or paste the full share link.');
        stateMachine?.transitionTo(TransferState.INVALID_TOKEN);
        setIsLoading(false);
        searchInFlightRef.current = false;
        return;
      }

      activeRoomRef.current = derivedId;
      if (p2pSession?.startReceiverP2P) {
        await p2pSession.startReceiverP2P(derivedId, activeKey);
        waitTimerRef.current = setTimeout(() => {
          waitTimerRef.current = null;
          p2pSession?.stopP2P?.();
          setIsLoading(false);
          setError('No active sender found for this code. Make sure the sender has clicked Send and kept their browser tab open, then retry.');
          stateMachine?.transitionTo(TransferState.TIMEOUT);
        }, 20000);
      } else {
        setIsLoading(false);
      }
    } catch (err) {
      clearWaitTimer();
      setError(err?.message || 'Could not connect to sender peer.');
      stateMachine?.transitionTo(TransferState.FAILED);
      setIsLoading(false);
    } finally {
      searchInFlightRef.current = false;
    }
  }, [p2pSession, stateMachine, clearWaitTimer]);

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

  const downloadAsZip = useCallback(async (filesToZip) => {
    if (!filesToZip || filesToZip.length === 0) return;

    const chunks = [];
    const zipper = new Zip((err, data) => {
      if (!err && data && data.byteLength > 0) {
        chunks.push(data);
      }
    });

    for (const file of filesToZip) {
      const entry = new ZipPassThrough(file.name);
      zipper.add(entry);

      if (file.data) {
        entry.push(file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data), true);
      } else if (file.blob && typeof file.blob.stream === 'function') {
        const reader = file.blob.stream().getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) entry.push(value, false);
        }
        entry.push(new Uint8Array(0), true);
      } else if (file.blob) {
        entry.push(new Uint8Array(await file.blob.arrayBuffer()), true);
      } else {
        entry.push(new Uint8Array(0), true);
      }
    }
    zipper.end();

    const blob = new Blob(chunks, { type: 'application/zip' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `FileNexa_Bundle_${filesToZip.length}_files.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      try { window.URL.revokeObjectURL(url); } catch (_) {}
    }, 1000);
  }, []);

  const downloadAllFiles = useCallback(() => {
    if (!decryptedFiles || decryptedFiles.length === 0) return;
    const blobFiles = decryptedFiles.filter((f) => f.blob || f.data);
    if (blobFiles.length === 0) return;
    if (blobFiles.length === 1) {
      downloadSingleFile(blobFiles[0]);
    } else {
      downloadAsZip(blobFiles);
    }
  }, [decryptedFiles, downloadSingleFile, downloadAsZip]);

  const executeDownload = useCallback(async (triggerBrowserSave = true) => {
    if (!fileInfo || !p2pSession?.acceptP2PTransfer) return;

    setIsDecrypting(true);
    setError(null);
    stateMachine?.transitionTo(TransferState.TRANSFER);
    setProgress({ stage: 'downloading', percent: 2 });

    try {
      await p2pSession.acceptP2PTransfer({ useDirectDisk: triggerBrowserSave });
    } catch (err) {
      setIsDecrypting(false);
      setError(err?.message || 'Failed to start P2P transfer.');
      stateMachine?.transitionTo(TransferState.FAILED);
    }
  }, [fileInfo, p2pSession, stateMachine]);

  const revokeDecryptedUrl = useCallback(() => {
    if (decryptedBlobUrl) {
      try { window.URL.revokeObjectURL(decryptedBlobUrl); } catch (_) {}
      setDecryptedBlobUrl(null);
    }
  }, [decryptedBlobUrl]);

  const cancelDownload = useCallback(() => {
    clearWaitTimer();
    p2pSession?.stopP2P?.();
    setIsLoading(false);
    setIsDecrypting(false);
    setProgress(null);
    setFileInfo(null);
    setError('Transfer cancelled.');
    stateMachine?.transitionTo(TransferState.CANCELLED);
  }, [clearWaitTimer, p2pSession, stateMachine]);

  const expireTransfer = useCallback((message = 'This transfer link time limit has expired.') => {
    clearWaitTimer();
    p2pSession?.stopP2P?.();
    setIsLoading(false);
    setIsDecrypting(false);
    setProgress(null);
    setFileInfo(null);
    setIsExpired(true);
    setExpiredReason('expired');
    setExpiredMessage(message);
    stateMachine?.transitionTo(TransferState.EXPIRED);
  }, [clearWaitTimer, p2pSession, stateMachine]);

  const resetDownloadState = useCallback(() => {
    clearWaitTimer();
    p2pSession?.stopP2P?.();
    revokeDecryptedUrl();
    setFileInfo(null);
    setIsLoading(false);
    setIsDecrypting(false);
    setProgress(null);
    setError(null);
    setSuccess(false);
    setIsBurned(false);
    setIsExpired(false);
    setManualKey('');
    setNeedsKey(false);
    setDecryptedFiles([]);
    activeRoomRef.current = null;
    stateMachine?.transitionTo(TransferState.IDLE);
  }, [clearWaitTimer, p2pSession, revokeDecryptedUrl, stateMachine]);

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
    expireTransfer,
    downloadSingleFile,
    downloadAllFiles,
    resetDownloadState,
    revokeDecryptedUrl
  };
}
