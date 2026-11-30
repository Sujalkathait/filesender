import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CheckCircle2, Copy, Trash2, Plus, Radio, Key,
  ShieldCheck, Eye, FileText, Check, Shield, QrCode, Maximize2
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { copyToClipboard } from '../../utils/clipboard';
import { FileCategoryIcon } from '../common/FileCategoryIcon';
import { QRCodeModal } from './QRCodeModal';

/**
 * ShareResultCard Component
 * Primary Responsibility: Active Sender Dashboard Card rendered after successful upload.
 * Displays clean, organized telemetry boxes focused on the 6-Digit OTP Transfer Code:
 * 1. File Details & In-Browser Preview
 * 2. 6-Digit Transfer Code (Copy)
 * 3. Expiry Countdown (Live animated timer)
 * 4. Transfer Security & Zero-Knowledge Verification
 * Note: Users never see download counts, download history, or internal transfer statistics.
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

  if (!result) return null;



  return (
    <div className="upload-result sender-dashboard animate-in" role="region" aria-label="Sender Transfer Dashboard">
      {/* Success Banner */}
      <div className="result-header-banner">
        <div className="result-success-icon-wrap">
          <CheckCircle2 size={28} className="result-success-icon" />
        </div>
        <div className="result-header-text">
          <h3 className="result-title">
            {p2pState === 'complete'
              ? 'P2P Transfer Complete!'
              : p2pState === 'transferring'
              ? 'Streaming Directly to Peer...'
              : p2pState === 'connected'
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
            Files stream directly from your device to the receiver with AES-256-GCM encryption. No size limit and no time limit.
          </span>
        </div>
      </div>

      {/* ── ORGANIZED SENDER TELEMETRY BOXES (4 CLEAN CARDS) ── */}
      <div className="sender-dashboard-grid-7 sender-dashboard-grid-4">
        {/* BOX 1: FILE DETAILS & PREVIEW */}
        <div className="dashboard-box box-file-preview">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <FileText size={16} className="box-header-icon" />
              <span>1. File Details</span>
            </div>
            <span className="badge badge-slate">
              {result.fileCount > 1 ? `${result.fileCount} Files Bundle` : 'Single File'}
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

        {/* BOX 2: 10-DIGIT TRANSFER CODE & SENDER QR */}
        <div className="dashboard-box box-transfer-code">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <Key size={16} className="box-header-icon" />
              <span>2. Transfer Code &amp; QR</span>
            </div>
            <span className="badge badge-emerald">6 Digits</span>
          </div>
          <div className="dashboard-code-display">
            <span className="dashboard-code-text">{result.transferCode}</span>
          </div>

          {/* Sender QR Code Display */}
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
            <div
              style={{
                padding: '8px',
                background: '#ffffff',
                borderRadius: '8px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.06)',
                cursor: 'pointer'
              }}
              onClick={() => setShowQRModal(true)}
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
            </div>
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

        {/* BOX 3: LIVE P2P CONNECTION STATUS (NO TIME LIMIT) */}
        <div className="dashboard-box box-expiry-time">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <Radio size={16} className="box-header-icon" />
              <span>3. Peer Connection</span>
            </div>
            <span className={`badge ${p2pState === 'complete' || p2pState === 'connected' ? 'badge-emerald' : 'badge-primary'}`}>
              {p2pState === 'complete'
                ? 'Complete'
                : p2pState === 'transferring'
                ? 'Streaming'
                : p2pState === 'connected'
                ? 'Connected'
                : 'Waiting'}
            </span>
          </div>
          <div className="dashboard-metric-hero">
            <Radio size={20} className={p2pState === 'complete' || p2pState === 'connected' ? 'text-success' : 'text-primary'} />
            <span className="hero-val">
              {p2pState === 'complete'
                ? 'Delivered'
                : p2pState === 'transferring'
                ? 'Live Stream'
                : p2pState === 'connected'
                ? 'Peer Ready'
                : 'No Time Limit'}
            </span>
          </div>
          <p className="dashboard-metric-subtext">
            {p2pState === 'complete'
              ? 'All bytes delivered directly to receiver.'
              : 'Session stays open as long as this tab remains open.'}
          </p>
        </div>

        {/* BOX 4: TRANSFER STATUS & ZERO-KNOWLEDGE SECURITY */}
        <div className="dashboard-box box-transfer-status">
          <div className="dashboard-box-header">
            <div className="box-header-title">
              <ShieldCheck size={16} className="box-header-icon" />
              <span>4. Security &amp; Privacy</span>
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
              <span>Self-destructs on download</span>
            </div>
          </div>
          <span className="dashboard-box-hint">
            State: {isExpired ? 'Expired' : 'Active & Ready for Recipient'}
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
          title="Permanently remove file from server immediately"
        >
          <Trash2 size={16} />
          {isCancelling ? 'Deleting...' : 'Cancel & Purge File Now'}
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
