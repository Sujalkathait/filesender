import React from 'react';
import { Copy, Key, QrCode } from 'lucide-react';
import { parseTransferCode } from '../../crypto';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '../ui/input-otp';
import { Spinner } from '../ui/spinner';

/**
 * CodeSearchInput Component
 * 6-digit OTP input with full-URL/prefix paste parsing, clipboard paste, and QR scanner trigger.
 */
export function CodeSearchInput({
  codeInput,
  onChangeCodeInput,
  onSearchCode,
  onPasteClipboard,
  onOpenScanner,
  isLoading,
  isDecrypting
}) {
  const handleOtpPaste = (e) => {
    const pasted = e.clipboardData?.getData('text');
    if (!pasted) return;
    const parsed = parseTransferCode(pasted.trim());
    if (parsed.valid && parsed.fileId) {
      e.preventDefault();
      const displayCode = parsed.fileId.toUpperCase();
      onChangeCodeInput(displayCode);
      onSearchCode(pasted.trim(), parsed.key);
    }
  };

  return (
    <div className="download-input" role="search">
      <div className="download-otp-wrap" onPaste={handleOtpPaste}>
        <InputOTP
          maxLength={6}
          value={codeInput.slice(0, 6)}
          onChange={(val) => onChangeCodeInput(val.toUpperCase())}
          onComplete={(val) => onSearchCode(val)}
          disabled={isLoading || isDecrypting}
          inputMode="numeric"
          autoComplete="one-time-code"
        >
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
            <InputOTPSlot index={3} />
            <InputOTPSlot index={4} />
            <InputOTPSlot index={5} />
          </InputOTPGroup>
        </InputOTP>
      </div>

      <div className="download-input-actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onPasteClipboard}
          disabled={isLoading || isDecrypting}
          aria-label="Paste from clipboard"
        >
          <Copy size={14} /> Paste
        </button>

        {onOpenScanner && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenScanner}
            disabled={isLoading || isDecrypting}
            aria-label="Scan QR code"
          >
            <QrCode size={14} /> Scan QR
          </button>
        )}

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onSearchCode()}
          disabled={isLoading || isDecrypting || !codeInput.trim()}
          aria-busy={isLoading}
          aria-label="Connect and receive files"
        >
          {isLoading ? (
            <>
              <Spinner size={14} /> Connecting...
            </>
          ) : (
            <>
              <Key size={14} /> Connect
            </>
          )}
        </button>
      </div>
    </div>
  );
}
