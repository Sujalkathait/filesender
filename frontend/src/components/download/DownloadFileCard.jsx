import React, { useState, useEffect, useRef } from 'react';
import {
  Flame, Radio, Key, Eye, ShieldCheck, Clock, Download, Archive
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { getSyncedRemainingMs, formatCountdownClock } from '../../utils/expiry';
import { FileCategoryIcon } from '../common/FileCategoryIcon';
import { Spinner } from '../ui/spinner';

/**
 * DownloadFileCard Component
 * Clean receiver overview with synchronized countdown, P2P status,
 * active progress + cancel button, and 2-step Preview / Save actions.
 */
export function DownloadFileCard({
  fileInfo,
  isBurned,
  p2pStatus,
  p2pState,
  p2pMode = 'detecting',
  p2pSync = null,
  needsKey,
  manualKey,
  setManualKey,
  progress,
  isDecrypting,
  onExecuteDownload,
  onCancelDownload,
  onPreviewReady,
  onExpire
}) {
  const [now, setNow] = useState(Date.now());
  const expiredCalledRef = useRef(false);

  useEffect(() => {
    expiredCalledRef.current = false;
  }, [fileInfo?.id]);

  useEffect(() => {
    if (isBurned) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [isBurned]);

  const expiresAtVal = (fileInfo?.isP2P && p2pSync?.expiresAt) || fileInfo?.expiresAt || fileInfo?.expires_at;
  const clockOffsetMs = (fileInfo?.isP2P && typeof p2pSync?.clockOffsetMs === 'number')
    ? p2pSync.clockOffsetMs
    : (fileInfo?.clockOffsetMs || 0);

  const hasExpiry = Boolean(expiresAtVal);
  const remainingMs = hasExpiry ? getSyncedRemainingMs(expiresAtVal, clockOffsetMs, now) : 0;
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const isExpired = Boolean(!isBurned && hasExpiry && remainingMs <= 0);

  useEffect(() => {
    if (hasExpiry && isExpired && !isDecrypting && !isBurned && onExpire && !expiredCalledRef.current) {
      expiredCalledRef.current = true;
      onExpire();
    }
  }, [hasExpiry, isExpired, isDecrypting, isBurned, onExpire]);

  if (!fileInfo) return null;

  const isBurn = Boolean(fileInfo.burnOnRead ?? fileInfo.burn_on_read) || fileInfo.maxDownloads === 1 || fileInfo.max_downloads === 1;
  const fileCount = fileInfo.file_count || fileInfo.fileCount || 1;
  const isBundle = fileCount > 1 || (fileInfo.original_name || '').endsWith('.bundle');

  const maxPreviews = fileInfo.max_previews || fileInfo.maxPreviews || 2;
  const previewCount = fileInfo.preview_count || fileInfo.previewCount || 0;
  const previewsRemaining = fileInfo.previews_remaining !== undefined && fileInfo.previews_remaining !== null
    ? fileInfo.previews_remaining
    : (fileInfo.previewsRemaining !== undefined && fileInfo.previewsRemaining !== null
        ? fileInfo.previewsRemaining
        : Math.max(0, maxPreviews - previewCount));
  const isPrevExhausted = previewsRemaining <= 0;

  const maxDownloads = fileInfo.max_downloads || fileInfo.maxDownloads || 1;
  const downloadCount = fileInfo.download_count || fileInfo.downloadCount || 0;
  const downloadsRemaining = fileInfo.downloads_remaining !== undefined && fileInfo.downloads_remaining !== null
    ? fileInfo.downloads_remaining
    : (fileInfo.downloadsRemaining !== undefined && fileInfo.downloadsRemaining !== null
        ? fileInfo.downloadsRemaining
        : Math.max(0, maxDownloads - downloadCount));
  const isDownExhausted = downloadsRemaining <= 0;

  return (
    <div className="file-info animate-in" role="region" aria-label="Transfer Details">
      {/* Header */}
      <div className="file-info-header">
        <div className="file-icon file-icon--success">
          <FileCategoryIcon fileName={fileInfo.original_name} mimeType={fileInfo.mime_type} size={22} />
        </div>
        <div className="file-details" style={{ minWidth: 0, flex: 1 }}>
          <h4 className="file-details-name">{fileInfo.original_name}</h4>
          <p className="file-details-meta">
            <span className="file-size-badge">{formatBytes(fileInfo.original_size)}</span>
            {isBundle && <span className="badge badge-slate">{fileCount} Files (ZIP)</span>}
            <span className="badge badge-emerald">
              <ShieldCheck size={11} /> AES-256-GCM
            </span>
          </p>
        </div>
      </div>

      {/* Synchronized Countdown & Protection Strip */}
      <div className="transfer-telemetry-grid">
        <div className="telemetry-card">
          <span className="telemetry-label">Time Remaining</span>
          <span className={`telemetry-val tabular-nums ${!hasExpiry ? 'text-success' : totalSeconds <= 15 ? 'text-warning' : 'text-primary'}`}>
            <Clock size={14} />
            {!hasExpiry
              ? 'Active'
              : isExpired
              ? '0:00'
              : formatCountdownClock(totalSeconds)}
          </span>
        </div>

        <div className="telemetry-card">
          <span className="telemetry-label">Protection</span>
          <span className="telemetry-val">
            {fileInfo.isP2P ? (
              <>
                <Radio size={14} className="text-primary" />
                <span>Direct P2P {p2pMode !== 'detecting' ? `(${p2pMode.toUpperCase()})` : ''}</span>
              </>
            ) : isBurn ? (
              <>
                <Flame size={14} className="text-amber-500" />
                <span>Burn After Read</span>
              </>
            ) : (
              <>
                <ShieldCheck size={14} className="text-success" />
                <span>Verified E2E</span>
              </>
            )}
          </span>
        </div>
      </div>

      {/* Bundle Notice */}
      {isBundle && (
        <div className="bundle-notice-strip">
          <Archive size={14} className="text-primary shrink-0" />
          <span>Contains {fileCount} files packaged for download as a single ZIP archive.</span>
        </div>
      )}

      {/* P2P Live Status */}
      {p2pStatus && (fileInfo.isP2P || p2pState === 'waiting' || p2pState === 'connected' || p2pState === 'transferring') && (
        <div className="status-message info" style={{ marginBottom: 14 }}>
          <Radio size={15} className="shrink-0" />
          <span>{p2pStatus}</span>
        </div>
      )}

      {/* Key Input Fallback */}
      {needsKey && !isBurned && (
        <div className="manual-key-section">
          <div className="status-message info">
            <Key size={15} />
            <span>Enter decryption key to unlock transfer</span>
          </div>
          <input
            type="text"
            placeholder="Paste 6-digit code or key..."
            value={manualKey}
            onChange={(e) => setManualKey(e.target.value)}
            className="manual-key-input"
            aria-label="Decryption key input"
          />
        </div>
      )}

      {/* Active Download / Decryption Progress */}
      {progress && isDecrypting && (
        <div className="download-progress-card">
          <div className="download-progress-top">
            <div className="download-progress-left">
              <Spinner size={18} className="download-progress-spinner" />
              <div className="download-progress-info">
                <span className="download-progress-title">
                  {progress.stage === 'decrypting' ? 'Decrypting...' : 'Receiving...'} ({progress.percent || 0}%)
                </span>
                <span className="download-progress-bytes tabular-nums">
                  {formatBytes(progress.transferredBytes || 0)} / {formatBytes(progress.totalBytes || fileInfo.original_size)}
                  {progress.speedBytesPerSec > 0 ? ` • ${formatBytes(progress.speedBytesPerSec)}/s` : ''}
                </span>
              </div>
            </div>
            {onCancelDownload && (
              <button type="button" className="download-progress-cancel-btn" onClick={onCancelDownload}>
                Cancel
              </button>
            )}
          </div>
          <div className="download-progress-track">
            <div
              className="download-progress-fill"
              style={{ width: `${Math.min(100, Math.max(0, progress.percent || 0))}%` }}
            />
          </div>
        </div>
      )}

      {/* 2-Step Action Cards */}
      {!isBurned && (
        <div className="two-step-grid">
          {/* Step 1: Preview */}
          <div className={`action-step-card ${isPrevExhausted ? 'exhausted' : ''}`}>
            <div className="action-step-top">
              <span className="action-step-eyebrow">Step 1 · Preview</span>
              <span className={`badge ${isPrevExhausted ? 'badge-slate' : 'badge-primary'}`}>
                {previewsRemaining}/{maxPreviews} left
              </span>
            </div>
            <h5 className="action-step-title">Preview in Browser</h5>
            <p className="action-step-desc">Inspect safely in memory without burning.</p>
            <button
              type="button"
              className="btn btn-secondary btn-md full-width"
              onClick={() => onExecuteDownload(false, onPreviewReady)}
              disabled={isDecrypting || isPrevExhausted}
              aria-label="Preview files in browser memory"
            >
              {isDecrypting ? <Spinner size={15} /> : <Eye size={15} />}
              <span>{isPrevExhausted ? 'Preview Limit Used' : 'Preview'}</span>
            </button>
          </div>

          {/* Step 2: Save */}
          <div className="action-step-card primary-step">
            <div className="action-step-top">
              <span className="action-step-eyebrow success">Step 2 · Save</span>
              <span className="badge badge-emerald">
                {downloadsRemaining}/{maxDownloads} left
              </span>
            </div>
            <h5 className="action-step-title">Save to Device</h5>
            <p className="action-step-desc">
              {isBurn ? 'Decrypt, save to disk, then auto-burn.' : 'Decrypt and download to device.'}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-md full-width"
              onClick={() => onExecuteDownload(true)}
              disabled={isDecrypting || isDownExhausted}
              aria-busy={isDecrypting}
              aria-label="Save and download file to disk"
            >
              {isDecrypting ? (
                <>
                  <Spinner size={15} /> Decrypting...
                </>
              ) : (
                <>
                  <Download size={15} /> Save &amp; Download
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
