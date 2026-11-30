/**
 * Custom hook for Zero-Server-Storage P2P Receiving & Decryption.
 * Connects to sender peer via WebRTC signaling, displays incoming manifest,
 * and streams decrypted files directly to disk (unlimited size) or Blob.
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import { extractKeyFromUrl, parseTransferCode, deriveFileId } from '../crypto';
import { zip } from 'fflate';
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

  // Sync incoming P2P manifest -> fileInfo card
  useEffect(() => {
    const m = p2pSession?.manifest;
    if (!m) return;

    const first = m.files?.[0];
    setFileInfo({
      id: activeRoomRef.current || m.transferId,
      original_name: m.fileCount > 1 ? `${m.fileCount} files (${first?.name || 'transfer'})` : (first?.name || 'file'),
      original_size: m.totalSize,
      file_count: m.fileCount,
      files: m.files,
      is_p2p: true,
      zero_server_storage: true,
      burn_on_read: true
    });
    setIsLoading(false);
    setNeedsKey(false);
    setIsExpired(false);
    stateMachine?.transitionTo(TransferState.DOWNLOAD);
  }, [p2pSession?.manifest, stateMachine]);

  // Sync P2P progress & completion
  useEffect(() => {
    if (p2pSession?.p2pProgress) {
      setProgress(p2pSession.p2pProgress);
    }
  }, [p2pSession?.p2pProgress]);

  useEffect(() => {
    if (p2pSession?.p2pState === 'complete') {
      setIsDecrypting(false);
      setSuccess(true);
      setDecryptedFiles(p2pSession.receivedFiles || []);
      stateMachine?.transitionTo(TransferState.COMPLETE);
    } else if (p2pSession?.p2pState === 'error' && p2pSession?.p2pError) {
      setIsLoading(false);
      setIsDecrypting(false);
      setError(p2pSession.p2pError);
      stateMachine?.transitionTo(TransferState.FAILED);
    }
  }, [p2pSession?.p2pState, p2pSession?.p2pError, p2pSession?.receivedFiles, stateMachine]);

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
      }
    } catch (err) {
      setError(err?.message || 'Could not connect to sender peer.');
      stateMachine?.transitionTo(TransferState.FAILED);
      setIsLoading(false);
    } finally {
      searchInFlightRef.current = false;
    }
  }, [p2pSession, stateMachine]);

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
    Promise.all(
      filesToZip.map(async (file) => {
        if (file.data) {
          zipObj[file.name] = file.data;
        } else if (file.blob) {
          zipObj[file.name] = new Uint8Array(await file.blob.arrayBuffer());
        }
      })
    ).then(() => {
      zip(zipObj, { level: 0 }, (err, zippedData) => {
        if (err) return;
        const blob = new Blob([zippedData], { type: 'application/zip' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `FileShare_Bundle_${filesToZip.length}_files.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => {
          try { window.URL.revokeObjectURL(url); } catch (_) {}
        }, 1000);
      });
    });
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

  const resetDownloadState = useCallback(() => {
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
  }, [p2pSession, revokeDecryptedUrl, stateMachine]);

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
    downloadSingleFile,
    downloadAllFiles,
    resetDownloadState,
    revokeDecryptedUrl
  };
}
