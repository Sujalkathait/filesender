import React, { useState, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CheckCircle2, Copy, Trash2, Plus, Radio, Key,
  ShieldCheck, Eye, FileText, Check, QrCode, Clock
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { FileCategoryIcon } from '../common/FileCategoryIcon';
import { QRCodeModal } from './QRCodeModal';

/**
 * ShareResultCard Component
 * Active Sender Dashboard Card rendered after P2P room initialization.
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
  p2pState = 'idle'
}) {
  const [showQRModal, setShowQRModal] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const expiresAtMs = result?.expiresAt ? new Date(result.expiresAt).getTime() : 0;

  useEffect(() => {
    if (!expiresAtMs) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAtMs]);

  if (!result) return null;

  const isTimed = expiresAtMs > 0;
  const remainingSec = isTimed ? Math.max(0, Math.floor((expiresAtMs - now) / 1000)) : 0;
  const isTimeExpired = (isTimed && remainingSec <= 0) || p2pState === 'expired';
  const formatCountdown = (totalSec) => {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  };

  const isError = p2pState === 'error' || isTimeExpired;
  const isComplete = p2pState === 'complete';
  const isStreaming = p2pState === 'transferring';
  const isConnected = p2pState === 'connected';

  const stateBadgeClass = isError
    ? 'badge-amber'
    : isComplete || isConnected
    ? 'badge-emerald'
    : 'badge-primary';

  const stateBadgeLabel = isTimeExpired
    ? 'Expired'
    : isError
    ? 'Error'
    : isComplete
    ? 'Complete'
    : isStreaming
    ? 'Streaming'
    : isConnected
    ? 'Connected'
    : 'Waiting';

  const stateHintText = isTimeExpired
    ? 'Time limit expired — room closed automatically'
    : isError
    ? 'Connection error — retry or start a new transfer'
    : isComplete
    ? 'Transfer completed directly to recipient'
    : isStreaming
    ? 'Streaming encrypted chunks directly to peer'
    : isConnected
    ? 'Peer connected and ready'
    : 'Active & Waiting for Recipient';

  return (
    <div className="upload-result sender-dashboard animate-in" role="region" aria-label="Sender Transfer Dashboard">
      {/* Status Banner */}
      <div className="result-header-banner">
        <div className="result-success-icon-wrap">
          <CheckCircle2 size={28} className="result-success-icon" />
        </div>
        <div className="result-header-text">
          <h3 className="result-title">
            {isError
              ? 'P2P Connection Interrupted'
              : isComplete
              ? 'P2P Transfer Complete!'
              : isStreaming
              ? 'Streaming Directly to Peer...'
              : isConnected
              ? 'Peer Connected — Ready to Stream'
              : 'Ready for Direct P2P Transfer!'}
          </h3>
          <p className="result-subtitle">
            Zero server storage — keep this tab open while your receiver enters the 6-digit code below.
          </p>
        </div>
      </div>

      {/* Zero Server Storage Banner */}
      <div className="burn-banner">
        <Radio size={20} className="burn-icon" />
        <div>
          <strong className="burn-title">Zero Server Storage • Direct P2P Stream</strong>
          <span className="burn-copy">
            Files stream directly from your device to the receiver with AES-256-GCM encryption.
          </span>
        </div>
      </div>

      {/* Sender Cards */}
      <div className="sender-dashboard-grid-7 sender-dashboard-grid-4">
        {/* File Details & Preview */}
        <div className="dashboard-box box-file-preview">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <FileText size={16} className="box-header-icon" />
              <span>File Details</span>
            </div>
            <span className="badge badge-slate">
              {result.fileCount > 1 ? `${result.fileCount} Files` : 'Single File'}
            </span>
          </div>
          <div className="box-preview-content">
            <div className="preview-thumb-wrap">
              <FileCategoryIcon fileName={result.originalName} size={28} />
            </div>
            <div className="preview-info-text">
              <strong className="preview-filename" title={result.originalName}>
                {result.originalName}
              </strong>
              <span className="preview-filesize">
                {formatBytes(result.originalSize)} • AES-256 Encrypted
              </span>
            </div>
          </div>
          {onPreviewFile && (
            <button
              type="button"
              className="btn btn-secondary btn-sm box-preview-btn"
              onClick={onPreviewFile}
              title="Inspect file contents in browser"
            >
              <Eye size={13} /> View File Preview
            </button>
          )}
        </div>

        {/* 6-Digit Transfer Code & QR */}
        <div className="dashboard-box box-transfer-code">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <Key size={16} className="box-header-icon" />
              <span>Transfer Code &amp; QR</span>
            </div>
            <span className="badge badge-emerald">6 Digits</span>
          </div>
          <div className="dashboard-code-display">
            <span className="dashboard-code-text">{result.transferCode}</span>
          </div>

          <div
            className="sender-qr-inline-card"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '12px',
              margin: '10px 0',
              background: 'var(--bg-subtle, #f8fafc)',
              borderRadius: '12px',
              border: '1px solid var(--border-default, #e2e8f0)',
              position: 'relative'
            }}
          >
            <button
              type="button"
              style={{
                padding: '8px',
                background: '#ffffff',
                borderRadius: '8px',
                border: 'none',
                boxShadow: '0 2px 8px rgba(0,0,0,0.06)',
                cursor: 'pointer'
              }}
              onClick={() => setShowQRModal(true)}
              aria-label="Expand QR Code"
              title="Click to expand QR Code"
            >
              <QRCodeSVG
                value={
                  (shareUrl && shareUrl.startsWith('http'))
                    ? shareUrl
                    : (typeof window !== 'undefined'
                        ? `${window.location.origin}/download?code=${encodeURIComponent(result.transferCode || result.fileId || '')}`
                        : (result.transferCode || ''))
                }
                size={130}
                bgColor="#ffffff"
                fgColor="#0f172a"
                level="H"
                includeMargin={false}
              />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setShowQRModal(true)}
              style={{ marginTop: 6, fontSize: '0.78rem', color: 'var(--accent, #0066ff)' }}
              title="Expand QR Code full screen"
            >
              <QrCode size={13} /> View / Expand QR
            </button>
          </div>

          <div className="dashboard-code-actions-row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary btn-md box-copy-btn"
              onClick={onCopy}
              style={{ flex: 1 }}
              title="Copy 6-digit code to clipboard"
            >
              {copied ? (
                <>
                  <CheckCircle2 size={16} /> Copied!
                </>
              ) : (
                <>
                  <Copy size={16} /> Copy Code
                </>
              )}
            </button>
          </div>
          <span className="dashboard-box-hint">
            Scan QR code or enter this 6-digit code on recipient device to receive file.
          </span>
        </div>

        {/* Live P2P Connection Status */}
        <div className="dashboard-box box-expiry-time">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <Radio size={16} className="box-header-icon" />
              <span>Peer Connection</span>
            </div>
            <span className={`badge ${stateBadgeClass}`}>
              {stateBadgeLabel}
            </span>
          </div>
          <div className="dashboard-metric-hero">
            {isTimed ? (
              <Clock size={20} className={isTimeExpired ? 'text-warning' : 'text-primary'} />
            ) : (
              <Radio size={20} className={isComplete || isConnected ? 'text-success' : 'text-primary'} />
            )}
            <span className="hero-val">
              {isTimeExpired
                ? 'Expired'
                : isTimed
                ? formatCountdown(remainingSec)
                : isError
                ? 'Disconnected'
                : isComplete
                ? 'Delivered'
                : isStreaming
                ? 'Live Stream'
                : isConnected
                ? 'Peer Ready'
                : 'No Time Limit'}
            </span>
          </div>
          <p className="dashboard-metric-subtext">
            {isTimeExpired
              ? 'The link time limit elapsed. Start a new transfer to share again.'
              : isComplete
              ? 'All bytes delivered directly to receiver.'
              : isTimed
              ? 'P2P room closes automatically when countdown reaches zero.'
              : 'Session stays open as long as this tab remains open.'}
          </p>
        </div>

        {/* Transfer Status & Zero-Knowledge Security */}
        <div className="dashboard-box box-transfer-status">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <ShieldCheck size={16} className="box-header-icon" />
              <span>Security &amp; Privacy</span>
            </div>
            <span className="badge badge-emerald">Protected</span>
          </div>
          <div className="dashboard-status-list">
            <div className="status-item-row">
              <Check size={14} className="text-success" />
              <span>AES-256-GCM Zero-Knowledge</span>
            </div>
            <div className="status-item-row">
              <Check size={14} className="text-success" />
              <span>Keys never leave your device</span>
            </div>
            <div className="status-item-row">
              <Check size={14} className="text-success" />
              <span>Zero server storage</span>
            </div>
          </div>
          <span className="dashboard-box-hint">
            State: {stateHintText}
          </span>
        </div>
      </div>

      {/* Sender Actions Footer */}
      <div className="result-actions-footer">
        <button
          type="button"
          onClick={onCancel}
          disabled={isCancelling}
          className="btn btn-danger btn-md"
          title="Close P2P transfer session"
        >
          <Trash2 size={16} />
          {isCancelling ? 'Closing...' : 'Close Transfer Session'}
        </button>

        <button
          type="button"
          onClick={onNewUpload}
          className="btn btn-primary btn-md"
          title="Start sending another file"
        >
          <Plus size={16} /> Send Another File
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
