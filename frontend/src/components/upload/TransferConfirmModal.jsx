import React, { useEffect, useRef } from 'react';
import { Shield, X } from 'lucide-react';
import { formatBytes } from '../../utils/format';

export const formatExpiryLabel = (seconds) => {
  if (seconds === undefined || seconds === null || seconds === '') {
    return 'No time limit';
  }
  const num = Number(seconds);
  if (!Number.isFinite(num) || num <= 0) {
    return 'No time limit';
  }
  const s = Math.round(num);
  if (s < 60) return `${s} seconds`;
  if (s === 60) return '60 seconds (1 min)';
  if (s === 3600) return '1 hour (3600s)';
  if (s >= 3600 && s % 3600 === 0) {
    const hrs = s / 3600;
    return `${hrs} hour${hrs > 1 ? 's' : ''} (${s}s)`;
  }
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (remSec === 0) return `${mins} minute${mins > 1 ? 's' : ''} (${s}s)`;
  return `${mins}m ${remSec}s (${s}s)`;
};

/**
 * TransferConfirmModal Component
 * Primary Responsibility: Display modal review of file list, total size, optimization tier, and security settings before confirming transfer.
 */
export function TransferConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  files,
  totalSelectedSize,
  isSmartOptimized,
  currentOpt,
  useSteganography,
  ttlSeconds = 0,
  expiryHours
}) {
  const closeBtnRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    closeBtnRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isDirectP2P = expiryHours === undefined || expiryHours === null;
  const effectiveTtl = ttlSeconds > 0 ? ttlSeconds : (!isDirectP2P ? expiryHours : 0);
  const expiryDisplay = effectiveTtl > 0
    ? formatExpiryLabel(effectiveTtl)
    : 'No time limit (open while sender tab stays active)';
  const modeDisplay = isDirectP2P
    ? 'Zero-Storage Direct P2P (AES-256-GCM)'
    : useSteganography
    ? 'Burn-on-Read (Self-Destruct) + Steganography'
    : 'Burn-on-Read (Self-Destruct)';

  return (
    <div className="preview-overlay" role="dialog" aria-modal="true" aria-label="Confirm Transfer Details">
      <div className="preview-modal modal-narrow">
        <div className="preview-header">
          <h3><Shield size={18} /> Confirm Transfer</h3>
          <button
            className="preview-close"
            onClick={onClose}
            aria-label="Close modal"
            ref={closeBtnRef}
          >
            <X size={18} />
          </button>
        </div>
        <div className="preview-body">
          <div className="confirmation-notice">
            {isDirectP2P
              ? 'Review your selected file(s) before opening a zero-storage, end-to-end encrypted P2P room.'
              : 'Please review your selected file(s) and security settings before starting the browser-encrypted upload.'}
          </div>

          <div className="confirmation-row">
            <label>Files</label>
            <span className="word-break">{files.length} file(s) ({files.map(f => f.name).join(', ')})</span>
          </div>
          <div className="confirmation-row">
            <label>Total Size</label>
            <span>{formatBytes(totalSelectedSize)}</span>
          </div>
          <div className="confirmation-row">
            <label>Optimization</label>
            <span>
              {isSmartOptimized ? `✓ Smart Optimized (${currentOpt ? currentOpt.mode : 'Standard'})` : '⚙ Custom Configuration'}
            </span>
          </div>
          <div className="confirmation-row">
            <label>Sharing Mode</label>
            <span>{modeDisplay}</span>
          </div>
          <div className="confirmation-row" style={{ borderBottom: 'none' }}>
            <label>Session Time</label>
            <span>{expiryDisplay}</span>
          </div>
        </div>
        <div className="preview-footer">
          <button className="btn btn-secondary btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary btn-sm" onClick={onConfirm}>
            Start Encrypted Transfer
          </button>
        </div>
      </div>
    </div>
  );
}
