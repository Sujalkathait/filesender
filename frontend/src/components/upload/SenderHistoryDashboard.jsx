import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Clock, Key, Copy, Trash2, CheckCircle2,
  Flame, HardDrive, Eye, Radio, ShieldCheck, Timer, Send
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { copyToClipboard } from '../../utils/clipboard';
import { formatCountdownClock } from '../../utils/expiry';
import { api } from '../../services/api';
import {
  HISTORY_RETENTION_PRESETS,
  getHistoryRetentionMs,
  setHistoryRetentionMs,
  sweepExpiredHistoryRecords,
  removeTransferFromHistory,
  updateTransferInHistory,
  clearAllTransferHistory,
  getHistorySummaryStats
} from '../../services/transferHistory';
import { EmptyState } from '../FeedbackStates';

function formatAutoWipeRemaining(wipeAt, now) {
  if (!wipeAt) return null;
  const diffMs = Math.max(0, new Date(wipeAt).getTime() - now);
  const totalSecs = Math.ceil(diffMs / 1000);
  if (totalSecs <= 0) return 'Wiping...';
  if (totalSecs >= 3600) {
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  return formatCountdownClock(totalSecs);
}

/**
 * SenderHistoryDashboard Component
 * Shows all transfers sent from this device (Cloud Relay & Direct P2P),
 * reconciles live burn/expiry status, and enforces automatic timed wiping when not manually deleted.
 */
export function SenderHistoryDashboard({
  onSelectTransferForQR,
  activeTransferId,
  onTransferCancelled,
  alwaysShow = false,
  sidebar = false
}) {
  const navigate = useNavigate();
  const [history, setHistory] = useState([]);
  const [retentionMs, setRetentionMs] = useState(() => getHistoryRetentionMs());
  const [copiedId, setCopiedId] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);
  const [confirmCancelId, setConfirmCancelId] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [userStorage, setUserStorage] = useState(null);
  const [isClearingStorage, setIsClearingStorage] = useState(false);
  const [confirmClearStorage, setConfirmClearStorage] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [storageMessage, setStorageMessage] = useState(null);
  const [storageError, setStorageError] = useState(null);
  const purgingDueRef = useRef(false);

  const runHistorySweepAndReload = useCallback(async () => {
    const { valid, dueForServerPurge } = sweepExpiredHistoryRecords();
    setHistory(valid);

    if (dueForServerPurge.length > 0 && !purgingDueRef.current) {
      purgingDueRef.current = true;
      try {
        for (const item of dueForServerPurge) {
          if (item.ownerToken) {
            await api.cancel(item.fileId, item.ownerToken).catch(() => {});
          }
        }
        const refreshed = await api.getUserStorage().catch(() => null);
        if (refreshed) setUserStorage(refreshed);
      } finally {
        purgingDueRef.current = false;
      }
    }
  }, []);

  const fetchStorage = useCallback(async () => {
    try {
      const data = await api.getUserStorage();
      setUserStorage(data);
      const currentItems = sweepExpiredHistoryRecords().valid;
      let updatedAny = false;
      const ts = Date.now();
      if (Array.isArray(data?.active_file_ids)) {
        const activeSet = new Set(data.active_file_ids);
        for (const item of currentItems) {
          if (item.transferType !== 'p2p' && item.status === 'active' && !activeSet.has(item.fileId)) {
            const expTs = item.expiresAt ? new Date(item.expiresAt).getTime() : 0;
            const nextStatus = expTs && ts >= expTs ? 'expired' : 'burned';
            updateTransferInHistory(item.fileId, { status: nextStatus });
            updatedAny = true;
          }
        }
      }
      for (const item of currentItems) {
        if (item.transferType === 'p2p' && item.status === 'active') {
          const probe = await api.p2pRoomStatus(item.fileId).catch(() => null);
          if (probe?.burned) {
            updateTransferInHistory(item.fileId, { status: 'burned' });
            updatedAny = true;
          } else if (probe?.expired || (item.expiresAt && new Date(item.expiresAt).getTime() <= ts && probe && !probe.active)) {
            updateTransferInHistory(item.fileId, { status: 'expired' });
            updatedAny = true;
          }
        }
      }
      if (updatedAny) {
        setHistory(sweepExpiredHistoryRecords().valid);
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    runHistorySweepAndReload();
    fetchStorage();
    const onUpdate = () => {
      setRetentionMs(getHistoryRetentionMs());
      runHistorySweepAndReload();
      fetchStorage();
    };
    window.addEventListener('fs:history-updated', onUpdate);
    let tickCount = 0;
    const timer = setInterval(() => {
      setNow(Date.now());
      runHistorySweepAndReload();
      tickCount += 1;
      if (tickCount % 5 === 0) {
        fetchStorage();
      }
    }, 1000);
    return () => {
      window.removeEventListener('fs:history-updated', onUpdate);
      clearInterval(timer);
    };
  }, [runHistorySweepAndReload, fetchStorage]);

  useEffect(() => {
    if (!confirmClearStorage) return undefined;
    const t = setTimeout(() => setConfirmClearStorage(false), 4000);
    return () => clearTimeout(t);
  }, [confirmClearStorage]);

  useEffect(() => {
    if (!confirmClearHistory) return undefined;
    const t = setTimeout(() => setConfirmClearHistory(false), 4000);
    return () => clearTimeout(t);
  }, [confirmClearHistory]);

  useEffect(() => {
    if (!confirmCancelId) return undefined;
    const t = setTimeout(() => setConfirmCancelId(null), 4000);
    return () => clearTimeout(t);
  }, [confirmCancelId]);

  const handleChangeRetention = (nextMs) => {
    const applied = setHistoryRetentionMs(nextMs);
    setRetentionMs(applied);
    runHistorySweepAndReload();
    setStorageMessage(`Auto-wipe timer updated to ${HISTORY_RETENTION_PRESETS.find((p) => p.value === applied)?.label || '3 min'}.`);
    setTimeout(() => setStorageMessage(null), 3500);
  };

  const handleCopyCode = async (code, fileId) => {
    if (!code) return;
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopiedId(fileId);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleCancelTransfer = async (item) => {
    if (!item?.fileId) return;
    if (confirmCancelId !== item.fileId) {
      setConfirmCancelId(item.fileId);
      return;
    }

    setConfirmCancelId(null);
    setCancellingId(item.fileId);
    setStorageError(null);
    try {
      let ownerToken = item.ownerToken;
      if (!ownerToken) {
        try {
          ownerToken = sessionStorage.getItem(`fs_owner_${item.fileId}`);
        } catch (_) {}
      }
      if (ownerToken && item.transferType !== 'p2p') {
        await api.cancel(item.fileId, ownerToken).catch((err) => {
          if (err.status !== 404) throw err;
        });
      }
      try {
        sessionStorage.removeItem(`fs_owner_${item.fileId}`);
      } catch (_) {}
      updateTransferInHistory(item.fileId, { status: 'cancelled' });
      runHistorySweepAndReload();
      await fetchStorage();
      onTransferCancelled?.(item.fileId);
      setStorageMessage(`Purged "${item.fileName}".`);
      setTimeout(() => setStorageMessage(null), 4000);
    } catch (err) {
      setStorageError(err.message || 'Could not cancel server transfer.');
      setTimeout(() => setStorageError(null), 5000);
    } finally {
      setCancellingId(null);
    }
  };

  const handleClearStorage = async () => {
    if (!confirmClearStorage) {
      setConfirmClearStorage(true);
      return;
    }

    const usedMb = userStorage?.used_mb || 0;
    setConfirmClearStorage(false);
    setIsClearingStorage(true);
    setStorageMessage(null);
    setStorageError(null);
    try {
      const res = await api.clearUserStorage();
      clearAllTransferHistory();
      runHistorySweepAndReload();
      await fetchStorage();
      window.dispatchEvent(new CustomEvent('fs:history-updated'));
      setStorageMessage(`Data wiped! Freed ${res.freed_mb ?? usedMb} MB. Storage reset to 0 MB / 1024 MB.`);
      setTimeout(() => setStorageMessage(null), 4000);
    } catch (err) {
      setStorageError(err.message || 'Could not clear storage');
      setTimeout(() => setStorageError(null), 5000);
    } finally {
      setIsClearingStorage(false);
    }
  };

  const handleClearHistory = () => {
    if (!confirmClearHistory) {
      setConfirmClearHistory(true);
      return;
    }
    setConfirmClearHistory(false);
    clearAllTransferHistory();
    runHistorySweepAndReload();
  };

  const handleRemoveRecord = (fileId) => {
    removeTransferFromHistory(fileId);
    runHistorySweepAndReload();
  };

  if (!alwaysShow && history.length === 0 && (!userStorage || userStorage.used_bytes === 0)) {
    return null;
  }

  const formatRemainingTime = (expiresAt, status) => {
    if (status === 'burned') return 'Burned';
    if (status === 'cancelled') return 'Cancelled';
    if (!expiresAt) return 'Expired';
    const diff = new Date(expiresAt).getTime() - now;
    if (diff <= 0) return 'Expired';
    const totalSecs = Math.ceil(diff / 1000);
    return `${formatCountdownClock(totalSecs)} left`;
  };

  const usedBytes = userStorage ? Number(userStorage.used_bytes || 0) : 0;
  const usedMb = userStorage ? userStorage.used_mb : 0;
  const maxMb = userStorage ? userStorage.max_mb : 1024;
  const usedLabel = usedBytes > 0 && usedMb === 0 ? '<1' : usedMb;
  const stats = getHistorySummaryStats(history, now);

  return (
    <div
      className={`sender-history-section animate-in ${alwaysShow && !sidebar ? 'sender-history-section--standalone' : ''} ${sidebar ? 'sender-history-section--sidebar' : ''}`}
      aria-label="Sent History Dashboard"
    >
      <div className="sender-history-header">
        <div className="sender-history-title-group">
          <HardDrive size={18} className="sender-history-icon" />
          <h3 className="sender-history-title">Your Sent History</h3>
          <span className="badge badge-primary">{stats.totalTransfers}</span>
        </div>
        <div className="sender-history-bulk-actions">
          <button
            type="button"
            className={`btn ${confirmClearStorage ? 'btn-danger' : 'btn-secondary'} btn-xs`}
            onClick={handleClearStorage}
            disabled={isClearingStorage || (usedBytes === 0 && history.length === 0)}
            title="Wipe your 1024 MB personal storage and delete all your active uploads"
            style={!confirmClearStorage ? { color: 'var(--danger-fg, #ef4444)', borderColor: 'var(--border-default)' } : undefined}
          >
            <Trash2 size={12} className="mr-1" />
            <span>
              {isClearingStorage
                ? 'Wiping...'
                : confirmClearStorage
                ? 'Confirm Wipe Data?'
                : `Wipe Storage (${usedLabel} / ${maxMb} MB)`}
            </span>
          </button>
          <button
            type="button"
            className={`btn ${confirmClearHistory ? 'btn-danger' : 'btn-ghost'} btn-xs`}
            onClick={handleClearHistory}
            disabled={history.length === 0}
            title="Clear local sent history"
          >
            {confirmClearHistory ? 'Confirm Clear?' : 'Clear History'}
          </button>
        </div>
      </div>

      {/* Share Summary Strip */}
      <div className="history-stats-strip" role="region" aria-label="Share Summary">
        <div className="history-stat-item">
          <span className="history-stat-label">Transfers</span>
          <strong className="history-stat-value">{stats.totalTransfers}</strong>
        </div>
        <div className="history-stat-item">
          <span className="history-stat-label">Files Shared</span>
          <strong className="history-stat-value">{stats.totalFiles}</strong>
        </div>
        <div className="history-stat-item">
          <span className="history-stat-label">Total Data</span>
          <strong className="history-stat-value">{formatBytes(stats.totalBytes)}</strong>
        </div>
        <div className="history-stat-item">
          <span className="history-stat-label">Active Now</span>
          <strong className="history-stat-value">{stats.activeCount}</strong>
        </div>
      </div>

      {/* Timed Auto-Wipe Policy Bar (1 min / 2 min / 3 min) */}
      <div className="history-retention-bar" role="region" aria-label="History Auto-Wipe Policy">
        <div className="history-retention-label">
          <Timer size={14} className="text-primary shrink-0" />
          <span>Auto-wipe after:</span>
        </div>
        <div className="history-retention-pills" role="radiogroup" aria-label="Auto-wipe timer">
          {HISTORY_RETENTION_PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              role="radio"
              aria-checked={retentionMs === preset.value}
              onClick={() => handleChangeRetention(preset.value)}
              className={`history-wipe-pill ${retentionMs === preset.value ? 'active' : ''}`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {storageMessage && (
        <div className="history-feedback-ok">
          ✓ {storageMessage}
        </div>
      )}
      {storageError && (
        <div className="history-feedback-err">
          {storageError}
        </div>
      )}

      {history.length === 0 ? (
        <EmptyState
          icon={Send}
          title="No sent transfers yet"
          description="Your own shared files stay listed here across page refreshes with file counts, delete controls, and 1–3 min auto-wipe."
          actionText={sidebar ? undefined : 'Send Files'}
          onAction={sidebar ? undefined : () => navigate('/upload')}
        />
      ) : (
        <div className="sender-history-grid">
          {history.map((item) => {
            const isExpired = item.status === 'expired' || (item.expiresAt && new Date(item.expiresAt).getTime() <= now);
            const isBurned = item.status === 'burned';
            const isCancelled = item.status === 'cancelled';
            const isInactive = isExpired || isBurned || isCancelled;
            const isBurn = Boolean(item.burnOnRead ?? item.burn_on_read) || item.maxDownloads === 1;
            const isP2P = item.transferType === 'p2p';
            const isCurrent = item.fileId === activeTransferId;
            const wipeLabel = formatAutoWipeRemaining(item.wipeAt, now);

            return (
              <div
                key={item.fileId}
                className={`sender-history-card ${isCurrent ? 'sender-history-card--current' : ''} ${isInactive ? 'sender-history-card--inactive' : ''}`}
              >
                <div className="history-card-top">
                  <div className="history-card-info">
                    <div className="history-card-name-row">
                      <strong className="history-card-name" title={item.fileName}>
                        {item.fileName}
                      </strong>
                      {isCurrent && !isInactive && <span className="badge badge-emerald">Active</span>}
                      {isP2P ? (
                        <span className="badge badge-primary"><Radio size={11} /> P2P</span>
                      ) : (
                        <span className="badge badge-slate"><ShieldCheck size={11} /> Cloud</span>
                      )}
                      {isCancelled && <span className="badge badge-danger">Cancelled</span>}
                      {isBurned && (
                        <span className="badge badge-emerald">
                          <Flame size={11} /> Burned
                        </span>
                      )}
                      {isExpired && !isCancelled && !isBurned && <span className="badge badge-slate">Expired</span>}
                    </div>
                    <div className="history-card-meta">
                      <span>{formatBytes(item.fileSize)}</span>
                      <span className="dot-sep">•</span>
                      <span>{item.fileCount} file{item.fileCount > 1 ? 's' : ''}</span>
                      <span className="dot-sep">•</span>
                      <span className="history-time-badge">
                        <Clock size={12} /> {formatRemainingTime(item.expiresAt, item.status)}
                      </span>
                      {wipeLabel && (
                        <>
                          <span className="dot-sep">•</span>
                          <span className="history-wipe-badge" title="History record auto-wipe countdown">
                            Wipes in {wipeLabel}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="history-code-strip">
                  <span className="history-code-val">
                    <Key size={13} /> {item.transferCode || item.fileId}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => handleCopyCode(item.transferCode || item.fileId, item.fileId)}
                    title="Copy 6-digit transfer code"
                  >
                    {copiedId === item.fileId ? (
                      <>
                        <CheckCircle2 size={12} style={{ color: 'var(--success-fg)' }} /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={12} /> Copy
                      </>
                    )}
                  </button>
                </div>

                <div className="history-card-footer">
                  <div className="history-status-pill">
                    {isCancelled ? (
                      <span className="status-text text-muted">Deleted from server</span>
                    ) : isBurned ? (
                      <span className="status-text text-muted">Delivered &amp; burned</span>
                    ) : isExpired ? (
                      <span className="status-text text-muted">Auto-purged on expiry</span>
                    ) : isBurn ? (
                      <span className="status-text text-warning">Active • Burn on Read</span>
                    ) : (
                      <span className="status-text text-primary">Active &amp; Ready</span>
                    )}
                  </div>

                  <div className="history-card-actions">
                    {onSelectTransferForQR && !isInactive && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => onSelectTransferForQR(item)}
                        title="View QR Code and sharing link"
                      >
                        <Eye size={13} /> QR
                      </button>
                    )}

                    {!isInactive ? (
                      <button
                        type="button"
                        className="btn btn-danger btn-xs"
                        onClick={() => handleCancelTransfer(item)}
                        disabled={cancellingId === item.fileId}
                        title="Cancel and permanently delete file"
                      >
                        <Trash2 size={13} />
                        {cancellingId === item.fileId
                          ? 'Purging...'
                          : confirmCancelId === item.fileId
                          ? 'Confirm Purge?'
                          : 'Delete'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => handleRemoveRecord(item.fileId)}
                        title="Remove from history list"
                      >
                        <Trash2 size={13} /> Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
