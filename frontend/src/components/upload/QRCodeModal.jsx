import React, { useState, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { X, Copy, CheckCircle2, QrCode, Share2 } from 'lucide-react';
import { copyToClipboard } from '../../utils/clipboard';

/**
 * QRCodeModal Component
 * Unified modal / Android-iOS bottom sheet for scanning and sharing transfer QR + 6-digit OTP.
 */
export function QRCodeModal({ isOpen, onClose, transferCode, shareUrl, fileName }) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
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

  const fullUrl = (shareUrl && shareUrl.startsWith('http'))
    ? shareUrl
    : (typeof window !== 'undefined'
        ? `${window.location.origin}/download?code=${encodeURIComponent(transferCode || '')}`
        : (transferCode || ''));

  const handleCopyCode = async () => {
    if (!transferCode) return;
    const ok = await copyToClipboard(transferCode);
    if (ok) {
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleCopyLink = async () => {
    if (!fullUrl) return;
    const ok = await copyToClipboard(fullUrl);
    if (ok) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  return (
    <div
      className="preview-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
    >
      <div className="preview-modal modal-narrow" onClick={(e) => e.stopPropagation()}>
        <div className="preview-header">
          <h3 id="qr-modal-title">
            <QrCode size={18} /> Share QR &amp; Code
          </h3>
          <button
            type="button"
            className="preview-close"
            onClick={onClose}
            aria-label="Close QR Modal"
            ref={closeBtnRef}
          >
            <X size={18} />
          </button>
        </div>

        <div className="preview-body qr-modal-body">
          {fileName && <p className="qr-modal-filename">{fileName}</p>}

          <div className="qr-modal-code-box">
            <span className="qr-modal-code-label">6-Digit Transfer Code</span>
            <strong className="qr-modal-code-value tabular-nums">{transferCode}</strong>
          </div>

          <div className="qr-modal-svg-wrap">
            <QRCodeSVG
              value={fullUrl}
              size={184}
              bgColor="#ffffff"
              fgColor="#0f172a"
              level="M"
              includeMargin={false}
            />
          </div>

          <p className="qr-modal-hint">
            Scan on the receiving device to open and decrypt automatically.
          </p>
        </div>

        <div className="preview-footer qr-modal-footer">
          <button type="button" className="btn btn-primary btn-sm" onClick={handleCopyCode}>
            {copiedCode ? <CheckCircle2 size={15} /> : <Copy size={15} />}
            {copiedCode ? 'Copied' : 'Copy Code'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyLink}>
            {copiedLink ? <CheckCircle2 size={15} /> : <Share2 size={15} />}
            {copiedLink ? 'Copied' : 'Copy Link'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default QRCodeModal;
