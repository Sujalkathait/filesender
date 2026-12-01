/**
 * Zero-Server-Storage P2P WebRTC Session Hook
 * Coordinates WebRTCSession for unlimited-size direct peer-to-peer streaming.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { WebRTCSession } from '../webrtc';

export function useP2PSession() {
  const sessionRef = useRef(null);
  const [p2pStatus, setP2pStatus] = useState('');
  const [p2pState, setP2pState] = useState('idle');
  const [connectionMode, setConnectionMode] = useState('detecting');
  const [manifest, setManifest] = useState(null);
  const [p2pProgress, setP2pProgress] = useState(null);
  const [receivedFiles, setReceivedFiles] = useState([]);
  const [p2pError, setP2pError] = useState(null);
  const [p2pExpired, setP2pExpired] = useState(false);

  const stopP2P = useCallback(() => {
    try { sessionRef.current?.destroy(); } catch (_) {}
    sessionRef.current = null;
    setP2pState('idle');
    setP2pStatus('');
    setConnectionMode('detecting');
    setManifest(null);
    setP2pProgress(null);
    setReceivedFiles([]);
    setP2pError(null);
    setP2pExpired(false);
  }, []);

  const startSenderP2P = useCallback(async (roomCode, files, password, ttlSeconds = 0) => {
    if (!roomCode || !files?.length) return null;
    stopP2P();
    setP2pState('waiting');
    setP2pStatus('Opening direct P2P channel...');
    setP2pError(null);
    setP2pExpired(false);

    const session = new WebRTCSession({
      roomCode: String(roomCode).toLowerCase(),
      role: 'sender',
      password,
      ttlSeconds,
      onStatus: (msg) => {
        setP2pStatus(msg);
        const lower = String(msg || '').toLowerCase();
        if (lower.includes('datachannel connected') || lower.includes('peer connected')) {
          setP2pState((prev) => (prev === 'transferring' || prev === 'complete' ? prev : 'connected'));
        }
      },
      onConnectionMode: (mode) => setConnectionMode(mode),
      onProgress: (p) => {
        setP2pState('transferring');
        setP2pProgress(p);
      },
      onExpired: (msg) => {
        setP2pExpired(true);
        setP2pError(msg || 'Transfer session time limit expired.');
        setP2pState('expired');
        setP2pStatus('Transfer time limit expired');
      },
      onError: (err) => {
        const msg = typeof err === 'string' ? err : (err?.message || 'P2P connection error');
        setP2pError(msg);
        setP2pState('error');
        setP2pStatus(msg);
      },
      onComplete: (data) => {
        setP2pState('complete');
        setP2pStatus('Direct P2P transfer complete!');
        return data;
      }
    });

    sessionRef.current = session;
    const preparedManifest = await session.prepareFiles(files, password, ttlSeconds);

    try {
      const joined = await session.initSignaling();
      if ((joined?.peer_count || 1) >= 2) {
        setP2pState('connected');
        setP2pStatus('Receiver joined! Establishing encrypted DataChannel...');
      } else {
        setP2pState('waiting');
        setP2pStatus('Waiting for receiver to enter the 6-digit code...');
      }
    } catch (err) {
      try { session.destroy(); } catch (_) {}
      if (sessionRef.current === session) {
        sessionRef.current = null;
      }
      setP2pState('error');
      const msg = err?.message || 'Signaling server unreachable. Ensure the FileNexa server is running.';
      setP2pError(msg);
      setP2pStatus(msg);
      throw err;
    }

    return preparedManifest;
  }, [stopP2P]);

  const startReceiverP2P = useCallback(async (roomCode, password) => {
    if (!roomCode || !password) return;
    stopP2P();
    setP2pState('waiting');
    setP2pStatus('Connecting to sender peer...');
    setP2pError(null);
    setP2pExpired(false);

    const session = new WebRTCSession({
      roomCode: String(roomCode).toLowerCase(),
      role: 'receiver',
      password,
      onStatus: (msg) => setP2pStatus(msg),
      onConnectionMode: (mode) => setConnectionMode(mode),
      onManifest: (incomingManifest) => {
        setManifest(incomingManifest);
        setP2pState('manifest_ready');
      },
      onProgress: (p) => {
        setP2pState('transferring');
        setP2pProgress(p);
      },
      onFileComplete: (fileRecord) => {
        setReceivedFiles((prev) => [...prev, fileRecord]);
      },
      onExpired: (msg) => {
        setP2pExpired(true);
        setP2pError(msg || 'This transfer link time limit has expired.');
        setP2pState('expired');
        setP2pStatus('Transfer time limit expired');
      },
      onError: (err) => {
        const msg = typeof err === 'string' ? err : (err?.message || 'P2P receive error');
        setP2pError(msg);
        setP2pState('error');
        setP2pStatus(msg);
      },
      onComplete: (data) => {
        setP2pState('complete');
        setP2pStatus('All files received & decrypted!');
        if (data?.files) {
          setReceivedFiles(data.files);
        }
      }
    });

    sessionRef.current = session;
    try {
      await session.initSignaling();
    } catch (err) {
      try { session.destroy(); } catch (_) {}
      if (sessionRef.current === session) {
        sessionRef.current = null;
      }
      setP2pState((prev) => (prev === 'expired' ? 'expired' : 'error'));
      const msg = err?.message || 'Could not reach signaling server.';
      setP2pError(msg);
      setP2pStatus(msg);
      throw err;
    }
  }, [stopP2P]);

  const acceptP2PTransfer = useCallback(async (options = { useDirectDisk: true }) => {
    if (!sessionRef.current) return;
    setP2pState('transferring');
    await sessionRef.current.acceptTransfer(options);
  }, []);

  const pauseP2P = useCallback(() => {
    sessionRef.current?.pause();
  }, []);

  const resumeP2P = useCallback(() => {
    sessionRef.current?.resume();
  }, []);

  // Legacy compatibility wrapper
  const startP2P = useCallback(async (roomCode, role = 'sender') => {
    if (role === 'receiver') {
      return startReceiverP2P(roomCode, '');
    }
  }, [startReceiverP2P]);

  return useMemo(() => ({
    p2pStatus,
    p2pState,
    connectionMode,
    manifest,
    p2pProgress,
    receivedFiles,
    p2pError,
    p2pExpired,
    startSenderP2P,
    startReceiverP2P,
    acceptP2PTransfer,
    pauseP2P,
    resumeP2P,
    startP2P,
    stopP2P
  }), [
    p2pStatus,
    p2pState,
    connectionMode,
    manifest,
    p2pProgress,
    receivedFiles,
    p2pError,
    p2pExpired,
    startSenderP2P,
    startReceiverP2P,
    acceptP2PTransfer,
    pauseP2P,
    resumeP2P,
    startP2P,
    stopP2P
  ]);
}
