import React, { useEffect, useRef } from 'react';
import { Shield, X } from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { formatExpiryDuration, isValidExpirySeconds } from '../../utils/expiry';

/**
 * TransferConfirmModal Component
 * Concise pre-transfer verification modal / mobile bottom sheet.
 */
export function TransferConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  files,
  totalSelectedSize,
  isSmartOptimized,
  currentOpt,
  expirySeconds,
  useP2P = false
}) {
  const closeBtnRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    document.body.classList.add('body-scroll-locked');
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    closeBtnRef.current?.focus();
    return () => {
      document.body.classList.remove('body-scroll-locked');
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const validExpiry = isValidExpirySeconds(expirySeconds);

  return (
    <div
      className="preview-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Transfer"
      onClick={onClose}
    >
      <div className="preview-modal modal-narrow" onClick={(e) => e.stopPropagation()}>
        <div className="preview-header">
          <h3><Shield size={17} /> Confirm Transfer</h3>
          <button
            type="button"
            className="preview-close"
            onClick={onClose}
            aria-label="Close modal"
            ref={closeBtnRef}
          >
            <X size={18} />
          </button>
        </div>

        <div className="preview-body">
          <div className="confirmation-row">
            <label>Files</label>
            <span className="word-break">
              {files.length === 1 ? files[0].name : `${files.length} files`}
            </span>
          </div>
          <div className="confirmation-row">
            <label>Total Size</label>
            <span>{formatBytes(totalSelectedSize)}</span>
          </div>
          <div className="confirmation-row">
            <label>Delivery</label>
            <span>{useP2P ? 'Direct P2P (WebRTC)' : 'Encrypted Cloud Relay'}</span>
          </div>
          <div className="confirmation-row">
            <label>Protection</label>
            <span>AES-256-GCM • Burn-After-Read</span>
          </div>
          <div className="confirmation-row">
            <label>Optimization</label>
            <span>{isSmartOptimized ? `Smart (${currentOpt?.mode || 'Auto'})` : `Custom (${currentOpt?.mode || 'Manual'})`}</span>
          </div>
          <div className="confirmation-row" style={{ borderBottom: 'none' }}>
            <label>Expiry</label>
            <span className={validExpiry ? 'text-primary' : 'text-danger'}>
              {formatExpiryDuration(expirySeconds)}
            </span>
          </div>
        </div>

        <div className="preview-footer">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onConfirm}
            disabled={!validExpiry}
          >
            Start Transfer
          </button>
        </div>
      </div>
    </div>
  );
}
