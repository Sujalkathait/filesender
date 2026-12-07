/**
 * Direct WebRTC P2P session hook for Send Nearby & zero-server-storage streaming.
 * Handles mandatory expiry validation, server-synchronized countdown offsets,
 * automatic recovery, and burn-after-read lifecycle coordination.
 */
import { useCallback, useRef, useState } from 'react';
import { WebRTCSession } from '../webrtc';
import { generateKey, deriveFileId, createTransferCode } from '../crypto';
import { packFiles } from '../fileManager';
import { api } from '../services/api';
import { TransferState } from '../stateMachine';
import { saveTransferToHistory, updateTransferInHistory } from '../services/transferHistory';
import { isValidExpirySeconds, computeClockOffsetMs } from '../utils/expiry';

function buildIceServers(netInfo) {
  const servers = [];
  for (const url of netInfo?.stun_servers || []) {
    servers.push(typeof url === 'string' ? { urls: url } : url);
  }
  for (const turn of netInfo?.turn_servers || []) {
    if (turn) servers.push(turn);
  }
  return servers.length > 0 ? servers : null;
}

function buildBestShareUrl(transferCode, password, netInfo, isP2P = false) {
  const modePart = isP2P ? '&mode=p2p' : '';
  let origin = typeof window !== 'undefined' ? window.location.origin : '';
  const isLocal = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  if (isLocal && netInfo?.local_ips?.length) {
    const lanIp = netInfo.local_ips.find((ip) => ip !== '127.0.0.1' && !ip.startsWith('127.'));
    if (lanIp) {
      const portStr = window.location.port ? `:${window.location.port}` : '';
      origin = `http://${lanIp}${portStr}`;
    }
  }
  return `${origin}/download?code=${encodeURIComponent(transferCode)}${modePart}#key=${encodeURIComponent(password)}`;
}

export function useP2PSession(stateMachine = null) {
  const sessionRef = useRef(null);
  const [p2pStatus, setP2pStatus] = useState('');
  const [p2pState, setP2pState] = useState('idle'); // idle | waiting | connected | transferring | complete | burned | expired | error
  const [p2pMode, setP2pMode] = useState('detecting');
  const [p2pProgress, setP2pProgress] = useState(null);
  const [p2pSync, setP2pSync] = useState({ expiresAt: null, clockOffsetMs: 0 });

  const stopP2P = useCallback(() => {
    try { sessionRef.current?.destroy(); } catch (_) {}
    sessionRef.current = null;
    setP2pState('idle');
    setP2pStatus('');
    setP2pMode('detecting');
    setP2pProgress(null);
    setP2pSync({ expiresAt: null, clockOffsetMs: 0 });
  }, []);

  const startP2PSender = useCallback(async ({ files, expirySeconds, expiryHours, totalSelectedSize }) => {
    if (!files || files.length === 0) {
      throw new Error('Select at least one file to send.');
    }

    const rawExp = expirySeconds ?? expiryHours;
    if (!isValidExpirySeconds(rawExp)) {
      throw new Error('Please select an expiry countdown (15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min).');
    }
    const expirySecs = Number(rawExp);

    stopP2P();
    stateMachine?.transitionTo(TransferState.PREPARE);
    setP2pState('waiting');
    setP2pStatus('Initializing Direct P2P session...');

    const netInfo = await api.networkInfo().catch(() => null);
    if (netInfo && netInfo.signaling_enabled === false) {
      setP2pState('error');
      throw new Error('Direct P2P signaling is unavailable on this host. Switch to Cloud Relay.');
    }
    const transportMode = netInfo?.signaling_transport || 'socketio';

    const packaged = await packFiles(files);
    const keyBundle = await generateKey();
    const roomCode = await deriveFileId(keyBundle.password);
    const transferCode = createTransferCode(roomCode, keyBundle.password);

    let syncedExpiresAt = new Date(Date.now() + expirySecs * 1000).toISOString();
    let syncedOffsetMs = 0;

    const session = new WebRTCSession({
      roomCode,
      role: 'sender',
      ttlSeconds: expirySecs,
      transportMode,
      iceServers: buildIceServers(netInfo),
      onSync: ({ serverNow, expiresAt, remainingSeconds }) => {
        const offset = computeClockOffsetMs({ serverNow, expiresAt, remainingSeconds });
        syncedOffsetMs = offset;
        if (expiresAt) syncedExpiresAt = expiresAt;
        setP2pSync({ expiresAt: syncedExpiresAt, clockOffsetMs: offset });
        updateTransferInHistory(roomCode, { expiresAt: syncedExpiresAt });
      },
      onStatus: (msg) => {
        setP2pStatus(msg);
        const lower = String(msg || '').toLowerCase();
        if (lower.includes('datachannel connected') || lower.includes('ice state: connected')) {
          setP2pState((prev) => (prev === 'transferring' || prev === 'complete' || prev === 'burned') ? prev : 'connected');
        }
      },
      onConnectionMode: (mode) => setP2pMode(mode || 'detecting'),
      onProgress: (p) => {
        setP2pState('transferring');
        setP2pProgress(p);
      },
      onComplete: (info) => {
        if (info?.verified) {
          setP2pState('complete');
          setP2pStatus('Direct P2P transfer delivered & verified.');
          updateTransferInHistory(roomCode, { status: 'burned' });
          window.dispatchEvent(new CustomEvent('fs:history-updated'));
        } else {
          setP2pState('complete');
          setP2pStatus('Direct P2P stream finished! Confirming receiver checksum...');
        }
      },
      onBurned: (msg) => {
        setP2pState('burned');
        setP2pStatus(msg || 'Delivered & self-destructed (Burn After Read).');
        updateTransferInHistory(roomCode, { status: 'burned' });
        window.dispatchEvent(new CustomEvent('fs:history-updated'));
      },
      onExpired: (msg) => {
        setP2pState((prev) => {
          if (prev === 'complete' || prev === 'burned') return prev;
          setP2pStatus(msg || 'P2P session expired.');
          updateTransferInHistory(roomCode, { status: 'expired' });
          window.dispatchEvent(new CustomEvent('fs:history-updated'));
          return 'expired';
        });
      },
      onError: (err) => {
        setP2pState((prev) => {
          if (prev === 'complete' || prev === 'burned') return prev;
          setP2pStatus(typeof err === 'string' ? err : (err?.message || 'P2P error occurred.'));
          return 'error';
        });
      }
    });

    sessionRef.current = session;
    await session.prepareFile(packaged.blob, keyBundle, {
      originalName: packaged.name,
      originalSize: totalSelectedSize ?? packaged.blob.size,
      fileCount: files.length,
      isBundle: packaged.isBundle,
      transferId: roomCode,
      expiresAt: syncedExpiresAt
    });

    const joinData = await session.initSignaling();
    if (joinData?.expires_at || joinData?.server_now) {
      syncedOffsetMs = computeClockOffsetMs({
        serverNow: joinData.server_now,
        expiresAt: joinData.expires_at,
        remainingSeconds: joinData.remaining_seconds
      });
      if (joinData.expires_at) {
        syncedExpiresAt = joinData.expires_at;
        session.fileMeta.expiresAt = syncedExpiresAt;
      }
      setP2pSync({ expiresAt: syncedExpiresAt, clockOffsetMs: syncedOffsetMs });
    }

    stateMachine?.transitionTo(TransferState.WAITING_FOR_RECEIVER);
    setP2pState('waiting');
    setP2pStatus('Ready! Waiting for receiver to connect...');

    const shareUrl = buildBestShareUrl(transferCode, keyBundle.password, netInfo, true);
    const createdAtIso = new Date(Date.now() + syncedOffsetMs).toISOString();
    const resultPayload = {
      fileId: roomCode,
      transferId: roomCode,
      transferCode,
      originalName: packaged.name,
      createdAt: createdAtIso,
      expiresAt: syncedExpiresAt,
      clockOffsetMs: syncedOffsetMs,
      originalSize: totalSelectedSize ?? packaged.blob.size,
      fileCount: files.length,
      isBundle: packaged.isBundle,
      fileList: packaged.fileList,
      isBurn: true,
      burnOnRead: true,
      maxDownloads: 1,
      downloadCount: 0,
      downloadsRemaining: 1,
      expirySeconds: expirySecs,
      isP2P: true
    };

    saveTransferToHistory({
      fileId: roomCode,
      transferCode,
      shareUrl,
      fileName: packaged.name,
      fileSize: totalSelectedSize ?? packaged.blob.size,
      fileCount: files.length,
      createdAt: createdAtIso,
      expiresAt: syncedExpiresAt,
      expirySeconds: expirySecs,
      burnOnRead: true,
      transferType: 'p2p',
      status: 'active',
    });
    try {
      window.dispatchEvent(new CustomEvent('fs:history-updated'));
    } catch (_) {}

    return { resultPayload, shareUrl };
  }, [stateMachine, stopP2P]);

  /**
   * Probe and join a P2P signaling room as receiver. Resolves with metadata + sync info if sender is active.
   */
  const connectP2PReceiver = useCallback(async (roomCode, { preferP2P = false } = {}) => {
    if (!roomCode) return null;
    stopP2P();

    const netInfo = await api.networkInfo().catch(() => null);
    if (!netInfo || netInfo.signaling_enabled === false) {
      return null;
    }

    setP2pState('waiting');
    setP2pStatus('Connecting to Direct P2P peer...');

    return await new Promise((resolve) => {
      let resolved = false;
      let latestSync = { serverNow: null, expiresAt: null, remainingSeconds: null };

      const done = (val) => {
        if (resolved) return;
        resolved = true;
        resolve(val);
      };

      const timeoutMs = preferP2P ? 7500 : 4500;
      const timer = setTimeout(() => {
        if (!resolved) {
          stopP2P();
          done(null);
        }
      }, timeoutMs);

      const session = new WebRTCSession({
        roomCode: String(roomCode).toLowerCase(),
        role: 'receiver',
        transportMode: netInfo?.signaling_transport || 'socketio',
        iceServers: buildIceServers(netInfo),
        onSync: (syncPayload) => {
          latestSync = { ...latestSync, ...syncPayload };
          const offset = computeClockOffsetMs(latestSync);
          setP2pSync({ expiresAt: latestSync.expiresAt, clockOffsetMs: offset });
        },
        onStatus: (msg) => {
          setP2pStatus(msg);
          const lower = String(msg || '').toLowerCase();
          if (lower.includes('datachannel connected') || lower.includes('ice state: connected')) {
            setP2pState((prev) => (prev === 'transferring' || prev === 'complete' || prev === 'burned') ? prev : 'connected');
          }
        },
        onConnectionMode: (mode) => setP2pMode(mode || 'detecting'),
        onMeta: (meta) => {
          clearTimeout(timer);
          setP2pState('connected');
          setP2pStatus('Direct P2P sender online. Ready to receive.');
          const clockOffsetMs = computeClockOffsetMs({
            serverNow: latestSync.serverNow || meta.serverNow,
            expiresAt: latestSync.expiresAt || meta.expiresAt,
            remainingSeconds: latestSync.remainingSeconds ?? meta.remainingSeconds
          });
          done({
            ...meta,
            expiresAt: latestSync.expiresAt || meta.expiresAt,
            serverNow: latestSync.serverNow || meta.serverNow,
            remainingSeconds: latestSync.remainingSeconds ?? meta.remainingSeconds,
            clockOffsetMs
          });
        },
        onBurned: (msg) => {
          clearTimeout(timer);
          setP2pState('burned');
          setP2pStatus(msg || 'This file was protected with Burn After Read and has self-destructed.');
          done({ _burned: true, message: msg });
        },
        onExpired: (msg) => {
          clearTimeout(timer);
          setP2pState('expired');
          setP2pStatus(msg || 'This transfer link time limit has expired.');
          done({ _expired: true, message: msg });
        },
        onError: (err) => {
          if (err && typeof err === 'object' && err.burned) {
            clearTimeout(timer);
            setP2pState('burned');
            done({ _burned: true, message: err.message });
            return;
          }
          clearTimeout(timer);
          done(null);
        }
      });

      sessionRef.current = session;
      session.initSignaling().then((joined) => {
        if (joined?.expires_at || joined?.server_now) {
          latestSync = {
            serverNow: joined.server_now,
            expiresAt: joined.expires_at,
            remainingSeconds: joined.remaining_seconds
          };
          const clockOffsetMs = computeClockOffsetMs(latestSync);
          setP2pSync({ expiresAt: latestSync.expiresAt, clockOffsetMs });
        }
        if (joined?.meta) {
          clearTimeout(timer);
          setP2pState('connected');
          setP2pStatus('Direct P2P sender online. Ready to receive.');
          done({
            ...joined.meta,
            expiresAt: latestSync.expiresAt || joined.meta.expiresAt,
            serverNow: latestSync.serverNow || joined.meta.serverNow,
            remainingSeconds: latestSync.remainingSeconds ?? joined.meta.remainingSeconds,
            clockOffsetMs: computeClockOffsetMs(latestSync)
          });
        } else if (!preferP2P && (joined?.peer_count || 1) < 2) {
          setTimeout(() => {
            if (!resolved) {
              clearTimeout(timer);
              stopP2P();
              done(null);
            }
          }, 350);
        }
      }).catch((err) => {
        clearTimeout(timer);
        if (err?.burned) {
          setP2pState('burned');
          done({ _burned: true, message: err.message });
          return;
        }
        stopP2P();
        done(null);
      });
    });
  }, [stopP2P]);

  const receiveP2PFile = useCallback((password, { onProgress, useDirectDisk = false, burnOnComplete = true } = {}) => {
    const session = sessionRef.current;
    if (!session) {
      return Promise.reject(new Error('No active Direct P2P session.'));
    }
    return new Promise((resolve, reject) => {
      session.onProgress = (p) => {
        setP2pState('transferring');
        setP2pProgress(p);
        onProgress?.(p);
      };
      session.onComplete = (res) => {
        setP2pState('complete');
        setP2pStatus('Direct P2P transfer complete!');
        if (burnOnComplete) {
          session.confirmBurn();
          setP2pState('burned');
        }
        resolve(res);
      };
      session.onError = (err) => {
        setP2pState('error');
        const msg = typeof err === 'string' ? err : (err?.message || 'P2P transfer failed.');
        setP2pStatus(msg);
        reject(new Error(msg));
      };
      session.startReceiving(password, { useDirectDisk }).catch(reject);
    });
  }, []);

  const confirmBurn = useCallback(() => {
    sessionRef.current?.confirmBurn();
    setP2pState('burned');
  }, []);

  const startP2P = useCallback(async () => {}, []);

  return {
    p2pStatus,
    p2pState,
    p2pMode,
    p2pProgress,
    p2pSync,
    startP2PSender,
    connectP2PReceiver,
    receiveP2PFile,
    confirmBurn,
    startP2P,
    stopP2P
  };
}
