import React, { useState, useEffect } from 'react';
import {
  Clock, Key, Copy, Trash2, CheckCircle2,
  Flame, HardDrive, Eye
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { copyToClipboard } from '../../utils/clipboard';
import { api } from '../../services/api';
import { getSenderHistory, removeTransferFromHistory, updateTransferInHistory, clearAllTransferHistory } from '../../services/transferHistory';

/**
 * SenderHistoryDashboard Component
 * Primary Responsibility: Display sender's transfer hub, monitoring active countdown timers
 * and providing quick code copy, QR display, and cancellation controls.
 * Note: Users never see download counts, download history, or internal transfer statistics.
 */
export function SenderHistoryDashboard({ onSelectTransferForQR, activeTransferId, onTransferCancelled }) {
  const [history, setHistory] = useState([]);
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

  const reloadHistory = () => {
    setHistory(getSenderHistory());
  };

  const fetchStorage = async () => {
    try {
      const data = await api.getUserStorage();
      setUserStorage(data);
    } catch (_) {}
  };

  useEffect(() => {
    reloadHistory();
    fetchStorage();
    const onUpdate = () => {
      reloadHistory();
      fetchStorage();
    };
    window.addEventListener('fs:history-updated', onUpdate);
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.removeEventListener('fs:history-updated', onUpdate);
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!confirmClearStorage) return;
    const t = setTimeout(() => setConfirmClearStorage(false), 4000);
    return () => clearTimeout(t);
  }, [confirmClearStorage]);

  useEffect(() => {
    if (!confirmClearHistory) return;
    const t = setTimeout(() => setConfirmClearHistory(false), 4000);
    return () => clearTimeout(t);
  }, [confirmClearHistory]);

  useEffect(() => {
    if (!confirmCancelId) return;
    const t = setTimeout(() => setConfirmCancelId(null), 4000);
    return () => clearTimeout(t);
  }, [confirmCancelId]);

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
      if (ownerToken) {
        await api.cancel(item.fileId, ownerToken).catch((err) => {
          if (err.status !== 404) throw err;
        });
      }
      try {
        sessionStorage.removeItem(`fs_owner_${item.fileId}`);
      } catch (_) {}
      updateTransferInHistory(item.fileId, { status: 'cancelled' });
      reloadHistory();
      await fetchStorage();
      onTransferCancelled?.(item.fileId);
      setStorageMessage(`Purged "${item.fileName}" from server.`);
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
      reloadHistory();
      await fetchStorage();
      window.dispatchEvent(new CustomEvent('fs:history-updated'));
      setStorageMessage(`Storage wiped! Freed ${res.freed_mb ?? usedMb} MB. Quota reset to 0 MB / 1024 MB.`);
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
    reloadHistory();
  };

  const handleRemoveRecord = (fileId) => {
    removeTransferFromHistory(fileId);
    reloadHistory();
  };

  if (history.length === 0 && (!userStorage || userStorage.used_bytes === 0)) {
    return null;
  }

  const formatRemainingTime = (expiresAt) => {
    if (!expiresAt) return 'No expiry set';
    const diff = new Date(expiresAt).getTime() - now;
    if (diff <= 0) return 'Expired';
    const totalSecs = Math.floor(diff / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}m ${secs < 10 ? '0' : ''}${secs}s remaining`;
  };

  const usedBytes = userStorage ? Number(userStorage.used_bytes || 0) : 0;
  const usedMb = userStorage ? userStorage.used_mb : 0;
  const maxMb = userStorage ? userStorage.max_mb : 1024;
  const usedLabel = usedBytes > 0 && usedMb === 0 ? '<1' : usedMb;

  return (
    <div className="sender-history-section animate-in" aria-label="Active Transfers Dashboard">
      <div className="sender-history-header">
        <div className="sender-history-title-group">
          <HardDrive size={18} className="sender-history-icon" />
          <h3 className="sender-history-title">My Shared Transfers</h3>
          <span className="badge badge-primary">{history.length}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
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
                ? 'Confirm Wipe 1024 MB?'
                : `Clear My Storage (${usedLabel} MB / ${maxMb} MB)`}
            </span>
          </button>
          <button
            type="button"
            className={`btn ${confirmClearHistory ? 'btn-danger' : 'btn-ghost'} btn-xs`}
            onClick={handleClearHistory}
            disabled={history.length === 0}
            title="Clear local transfer history"
          >
            {confirmClearHistory ? 'Confirm Clear?' : 'Clear History'}
          </button>
        </div>
      </div>

      {storageMessage && (
        <div style={{ padding: '0 8px 12px', fontSize: '0.78rem', color: 'var(--success-fg, #10b981)', fontWeight: 500 }}>
          ✓ {storageMessage}
        </div>
      )}
      {storageError && (
        <div style={{ padding: '0 8px 12px', fontSize: '0.78rem', color: 'var(--danger-fg, #ef4444)', fontWeight: 500 }}>
          {storageError}
        </div>
      )}

      <div className="sender-history-grid">
        {history.map((item) => {
          const isExpired = item.expiresAt && new Date(item.expiresAt).getTime() <= now;
          const isCancelled = item.status === 'cancelled';
          const isBurn = Boolean(item.burnOnRead ?? item.burn_on_read) || item.maxDownloads === 1;
          const isCurrent = item.fileId === activeTransferId;

          return (
            <div
              key={item.fileId}
              className={`sender-history-card ${isCurrent ? 'sender-history-card--current' : ''} ${isExpired || isCancelled ? 'sender-history-card--inactive' : ''}`}
            >
              <div className="history-card-top">
                <div className="history-card-info">
                  <div className="history-card-name-row">
                    <strong className="history-card-name" title={item.fileName}>
                      {item.fileName}
                    </strong>
                    {isCurrent && <span className="badge badge-emerald">Active Now</span>}
                    {isCancelled && <span className="badge badge-danger">Cancelled</span>}
                    {isExpired && !isCancelled && <span className="badge badge-slate">Expired</span>}
                    {!isExpired && !isCancelled && isBurn && (
                      <span className="badge badge-amber">
                        <Flame size={12} /> Burn on Read
                      </span>
                    )}
                  </div>
                  <div className="history-card-meta">
                    <span>{formatBytes(item.fileSize)}</span>
                    <span className="dot-sep">•</span>
                    <span>{item.fileCount} file{item.fileCount > 1 ? 's' : ''}</span>
                    <span className="dot-sep">•</span>
                    <span className="history-time-badge">
                      <Clock size={12} /> {formatRemainingTime(item.expiresAt)}
                    </span>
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
                  ) : isExpired ? (
                    <span className="status-text text-muted">Auto-purged on expiry</span>
                  ) : isBurn ? (
                    <span className="status-text text-warning">Active • Burn on Read</span>
                  ) : (
                    <span className="status-text text-primary">Active &amp; Ready</span>
                  )}
                </div>

                <div className="history-card-actions">
                  {onSelectTransferForQR && !isExpired && !isCancelled && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => onSelectTransferForQR(item)}
                      title="View QR Code and sharing link"
                    >
                      <Eye size={13} /> QR
                    </button>
                  )}

                  {!isExpired && !isCancelled ? (
                    <button
                      type="button"
                      className="btn btn-danger btn-xs"
                      onClick={() => handleCancelTransfer(item)}
                      disabled={cancellingId === item.fileId}
                      title="Cancel and permanently delete file from server"
                    >
                      <Trash2 size={13} />
                      {cancellingId === item.fileId
                        ? 'Purging...'
                        : confirmCancelId === item.fileId
                        ? 'Confirm Purge?'
                        : 'Cancel & Purge'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => handleRemoveRecord(item.fileId)}
                      title="Remove from history list"
                    >
                      <Trash2 size={13} /> Clear
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
