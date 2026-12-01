/**
 * Custom hook for Zero-Server-Storage P2P Encrypted File Sharing.
 * Generates a 6-digit OTP & AES-256-GCM key locally, opens a WebRTC signaling room,
 * and streams files of unlimited size directly peer-to-peer with zero server storage.
 */

import { useState, useCallback } from 'react';
import { createTransferCode, deriveFileId } from '../crypto';
import { SmartTransferOptimizer } from '../services/smartTransferOptimizer';
import { api } from '../services/api';
import { TransferState } from '../stateMachine';
import { saveTransferToHistory } from '../services/transferHistory';

function generateSixDigitPin() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

export function useEncryptAndSend(stateMachine, p2pSession = null) {
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [shareUrl, setShareUrl] = useState('');
  const [error, setError] = useState(null);

  const sendFiles = useCallback(async ({
    files,
    totalSelectedSize,
    customSettings = null,
    ttlSeconds = 0
  }) => {
    if (!files || files.length === 0) return;

    stateMachine?.transitionTo(TransferState.PREPARE);
    setError(null);

    const effectiveTtl = Number(ttlSeconds) > 0 ? Math.min(86400, Math.round(Number(ttlSeconds))) : 0;
    const smartAnalysis = SmartTransferOptimizer.analyzeBatch(files);
    const primarySmart = files.length === 1 ? SmartTransferOptimizer.analyzeFile(files[0]) : null;
    const primaryName = files.length === 1
      ? files[0].name
      : `${files.length} files (${files[0]?.name || 'bundle'})`;

    try {
      stateMachine?.transitionTo(TransferState.CREATING_TRANSFER);

      const pin = generateSixDigitPin();
      const roomId = await deriveFileId(pin);
      const transferCode = createTransferCode(roomId, pin);

      if (p2pSession?.startSenderP2P) {
        await p2pSession.startSenderP2P(roomId, files, pin, effectiveTtl);
      }

      let bestUrl = `${window.location.origin}/download?code=${encodeURIComponent(transferCode)}#key=${encodeURIComponent(pin)}`;
      const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (isLocal) {
        try {
          const netData = await api.networkInfo();
          const lanIp = (netData.local_ips || []).find((ip) => ip !== '127.0.0.1' && !ip.startsWith('127.'));
          if (lanIp) {
            const portStr = window.location.port ? `:${window.location.port}` : '';
            bestUrl = `http://${lanIp}${portStr}/download?code=${encodeURIComponent(transferCode)}#key=${encodeURIComponent(pin)}`;
          }
        } catch (_) {}
      }

      setShareUrl(bestUrl);
      stateMachine?.transitionTo(TransferState.WAITING_FOR_RECEIVER);

      const nowMs = Date.now();
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = effectiveTtl > 0 ? new Date(nowMs + effectiveTtl * 1000).toISOString() : null;
      const resultPayload = {
        fileId: roomId,
        transferId: roomId,
        transferCode,
        pin,
        originalName: primaryName,
        createdAt,
        expiresAt,
        ttlSeconds: effectiveTtl,
        originalSize: totalSelectedSize,
        fileCount: files.length,
        isBundle: files.length > 1,
        fileList: files.map((f) => ({ name: f.name, size: f.size, type: f.type })),
        isBurn: true,
        isP2P: true,
        zeroServerStorage: true,
        smartOptimization: primarySmart || smartAnalysis,
        isSmartOptimized: !customSettings
      };

      setResult(resultPayload);

      saveTransferToHistory({
        fileId: roomId,
        transferCode,
        fileName: primaryName,
        fileSize: totalSelectedSize,
        fileCount: files.length,
        createdAt,
        expiresAt,
        ttlSeconds: effectiveTtl,
        maxDownloads: 0,
        downloadCount: 0,
        downloadsRemaining: null,
        burnOnRead: true,
        isP2P: true
      });
    } catch (err) {
      setError(err?.message || 'Failed to initialize P2P room. Please check your connection and retry.');
      stateMachine?.transitionTo(TransferState.FAILED);
      setProgress(null);
    }
  }, [stateMachine, p2pSession]);

  const resetSendState = useCallback(() => {
    p2pSession?.stopP2P?.();
    setProgress(null);
    setResult(null);
    setShareUrl('');
    setError(null);
  }, [p2pSession]);

  const cancelTransfer = useCallback(async () => {
    p2pSession?.stopP2P?.();
    return true;
  }, [p2pSession]);

  return {
    progress: p2pSession?.p2pProgress || progress,
    result,
    shareUrl,
    error: error || p2pSession?.p2pError || null,
    sendFiles,
    cancelTransfer,
    resetSendState
  };
}
