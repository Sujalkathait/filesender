import React, { useState, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CheckCircle2, Copy, Trash2, Plus, Flame, Key, Clock,
  Eye, FileText, QrCode, Radio, ShieldCheck, Share2
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { copyToClipboard } from '../../utils/clipboard';
import { getSyncedRemainingMs, formatCountdownClock } from '../../utils/expiry';
import { FileCategoryIcon } from '../common/FileCategoryIcon';
import { QRCodeModal } from './QRCodeModal';

/**
 * ShareResultCard Component
 * Clean, synchronized sender dashboard rendered once a transfer session is active.
 */
export function ShareResultCard({
  result,
  shareUrl,
  copied,
  onCopy,
  onNewUpload,
  onCancel,
  isCancelling,
  onPreviewFile,
  p2pState = 'idle',
  p2pStatus = '',
  p2pMode = 'detecting',
  p2pProgress = null,
  p2pSync = null
}) {
  const [now, setNow] = useState(Date.now());
  const [showQRModal, setShowQRModal] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const isP2PBurnedOrDone = Boolean(result?.isP2P && (p2pState === 'burned' || p2pState === 'complete'));

  useEffect(() => {
    if (isP2PBurnedOrDone) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [isP2PBurnedOrDone]);

  useEffect(() => {
    if (!confirmPurge) return undefined;
    const t = setTimeout(() => setConfirmPurge(false), 4000);
    return () => clearTimeout(t);
  }, [confirmPurge]);

  if (!result) return null;

  const expiresAtVal = (result.isP2P && p2pSync?.expiresAt) || result.expiresAt || result.expires_at;
  const clockOffsetMs = (result.isP2P && typeof p2pSync?.clockOffsetMs === 'number')
    ? p2pSync.clockOffsetMs
    : (result.clockOffsetMs || 0);

  const remainingMs = getSyncedRemainingMs(expiresAtVal, clockOffsetMs, now);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const isExpired = Boolean(
    !isP2PBurnedOrDone && ((result.isP2P && p2pState === 'expired') || (expiresAtVal && remainingMs <= 0))
  );

  const initialDuration = Math.max(
    15,
    Number(result.expirySeconds || result.expiry_seconds) || 60
  );
  const progressPercent = isP2PBurnedOrDone
    ? 0
    : isExpired
    ? 0
    : Math.max(0, Math.min(100, (remainingMs / (initialDuration * 1000)) * 100));

  const qrValue = (shareUrl && shareUrl.startsWith('http'))
    ? shareUrl
    : (typeof window !== 'undefined'
        ? `${window.location.origin}/download?code=${encodeURIComponent(result.transferCode || result.fileId || '')}`
        : (result.transferCode || ''));

  const handleCopyLink = async () => {
    if (!qrValue) return;
    const ok = await copyToClipboard(qrValue);
    if (ok) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  return (
    <div className="upload-result sender-dashboard animate-in" role="region" aria-label="Active Share Dashboard">
      {/* Status Banner */}
      <div className={`result-header-banner ${isExpired ? 'banner-expired' : isP2PBurnedOrDone ? 'banner-burned' : ''}`}>
        <div className="result-success-icon-wrap">
          {result.isP2P ? (
            <Radio size={22} className="result-success-icon" />
          ) : (
            <CheckCircle2 size={22} className="result-success-icon" />
          )}
        </div>
        <div className="result-header-text">
          <div className="result-title-row">
            <h3 className="result-title">
              {isP2PBurnedOrDone
                ? 'Delivered & Burned'
                : isExpired
                ? 'Transfer Expired'
                : result.isP2P
                ? 'Direct P2P Ready'
                : 'Encrypted & Ready'}
            </h3>
            <span className={`badge ${isP2PBurnedOrDone ? 'badge-emerald' : isExpired ? 'badge-slate' : result.isP2P ? 'badge-primary' : 'badge-amber'}`}>
              {isP2PBurnedOrDone ? 'Burned' : isExpired ? 'Expired' : result.isP2P ? (p2pMode !== 'detecting' ? p2pMode.toUpperCase() : 'P2P') : 'Burn-After-Read'}
            </span>
          </div>
          <p className="result-subtitle">
            {isP2PBurnedOrDone
              ? 'Transfer verified on recipient device and session closed.'
              : isExpired
              ? 'Time limit reached. Access disabled and data purged.'
              : result.isP2P
              ? (p2pStatus || 'Keep this tab open until recipient completes transfer.')
              : 'Share the 6-digit OTP or QR code. Auto-deletes after download or expiry.'}
          </p>
        </div>
      </div>

      {/* Live P2P Transfer Progress */}
      {result.isP2P && p2pProgress && !isExpired && (
        <div className="p2p-live-bar">
          <div className="p2p-live-bar-top">
            <span>Streaming to peer</span>
            <span className="tabular-nums">
              {p2pProgress.percent || 0}%
              {p2pProgress.speedBytesPerSec > 0 ? ` • ${formatBytes(p2pProgress.speedBytesPerSec)}/s` : ''}
            </span>
          </div>
          <div className="dashboard-progress-track">
            <div
              className="dashboard-progress-fill"
              style={{ width: `${Math.min(100, Math.max(0, p2pProgress.percent || 0))}%` }}
            />
          </div>
        </div>
      )}

      {/* 3-Card Clean Grid */}
      <div className="sender-dashboard-grid-3">
        {/* Card 1: 6-Digit Code & QR */}
        <div className="dashboard-box">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <Key size={15} className="box-header-icon" />
              <span>Transfer Code</span>
            </div>
            <span className="badge badge-emerald">6-Digit OTP</span>
          </div>

          <div className="dashboard-code-display">
            <span className="dashboard-code-text tabular-nums">{result.transferCode}</span>
          </div>

          <div
            className="sender-qr-inline-card"
            onClick={() => setShowQRModal(true)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setShowQRModal(true);
              }
            }}
            aria-label="Expand QR code"
          >
            <div className="sender-qr-frame">
              <QRCodeSVG
                value={qrValue}
                size={112}
                bgColor="#ffffff"
                fgColor="#0f172a"
                level="M"
                includeMargin={false}
              />
            </div>
            <span className="sender-qr-expand-hint">
              <QrCode size={13} /> Tap to expand QR
            </span>
          </div>

          <div className="dashboard-code-actions-row">
            <button type="button" className="btn btn-primary btn-sm" onClick={onCopy}>
              {copied ? <CheckCircle2 size={14} /> : <Copy size={14} />}
              {copied ? 'Copied' : 'Copy Code'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyLink}>
              {copiedLink ? <CheckCircle2 size={14} /> : <Share2 size={14} />}
              {copiedLink ? 'Copied' : 'Copy Link'}
            </button>
          </div>
        </div>

        {/* Card 2: Synchronized Expiry Countdown */}
        <div className="dashboard-box">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <Clock size={15} className="box-header-icon" />
              <span>Expiry Countdown</span>
            </div>
            <span className={`badge ${isP2PBurnedOrDone ? 'badge-emerald' : isExpired ? 'badge-slate' : totalSeconds <= 15 ? 'badge-amber' : 'badge-primary'}`}>
              {isP2PBurnedOrDone ? 'Delivered' : isExpired ? 'Expired' : 'Synced'}
            </span>
          </div>

          <div className="dashboard-metric-hero tabular-nums">
            <Clock size={20} className={isP2PBurnedOrDone ? 'text-success' : isExpired || totalSeconds <= 15 ? 'text-warning' : 'text-primary'} />
            <span className={`hero-val ${!isP2PBurnedOrDone && totalSeconds <= 15 ? 'text-warning' : ''}`}>
              {isP2PBurnedOrDone
                ? 'Burned'
                : isExpired
                ? '0:00'
                : formatCountdownClock(totalSeconds)}
            </span>
          </div>

          <p className="dashboard-metric-subtext">
            {isP2PBurnedOrDone
              ? 'Delivered and erased from active memory.'
              : isExpired
              ? 'Session closed automatically at 0:00.'
              : 'Synchronized across sender and receiver.'}
          </p>

          <div className="dashboard-progress-track">
            <div
              className="dashboard-progress-fill"
              style={{
                width: `${progressPercent}%`,
                backgroundColor: totalSeconds <= 15 ? 'var(--warning)' : 'var(--accent)'
              }}
            />
          </div>
        </div>

        {/* Card 3: File Details & Security */}
        <div className="dashboard-box">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <FileText size={15} className="box-header-icon" />
              <span>Payload</span>
            </div>
            <span className="badge badge-slate">
              {result.fileCount > 1 ? `${result.fileCount} Files` : '1 File'}
            </span>
          </div>

          <div className="box-preview-content">
            <div className="preview-thumb-wrap">
              <FileCategoryIcon fileName={result.originalName} size={22} />
            </div>
            <div className="preview-info-text">
              <strong className="preview-filename" title={result.originalName}>
                {result.originalName}
              </strong>
              <span className="preview-filesize">{formatBytes(result.originalSize)}</span>
            </div>
          </div>

          <div className="payload-security-tags">
            <span className="payload-tag">
              <ShieldCheck size={13} className="text-success" /> AES-256-GCM
            </span>
            <span className="payload-tag">
              <Flame size={13} className="text-amber-500" /> Burn-After-Read
            </span>
          </div>

          {onPreviewFile && (
            <button
              type="button"
              className="btn btn-secondary btn-sm box-preview-btn"
              onClick={onPreviewFile}
            >
              <Eye size={13} /> Preview File
            </button>
          )}
        </div>
      </div>

      {/* Footer Actions */}
      <div className="result-actions-footer">
        <button
          type="button"
          onClick={() => {
            if (!confirmPurge) {
              setConfirmPurge(true);
              return;
            }
            setConfirmPurge(false);
            onCancel?.();
          }}
          disabled={isCancelling}
          className="btn btn-danger btn-md"
        >
          <Trash2 size={15} />
          {isCancelling ? 'Purging...' : confirmPurge ? 'Tap Again to Purge' : 'Cancel & Purge'}
        </button>

        <button type="button" onClick={onNewUpload} className="btn btn-primary btn-md">
          <Plus size={15} /> Send Another
        </button>
      </div>

      <QRCodeModal
        isOpen={showQRModal}
        onClose={() => setShowQRModal(false)}
        transferCode={result.transferCode}
        shareUrl={shareUrl}
        fileName={result.originalName}
      />
    </div>
  );
}

export default ShareResultCard;
