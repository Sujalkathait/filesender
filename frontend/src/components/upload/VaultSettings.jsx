import React from 'react';
import { Flame, Radio, Clock, HelpCircle } from 'lucide-react';
import { EXPIRY_PRESETS, isValidExpirySeconds } from '../../utils/expiry';

/**
 * VaultSettings Component
 * Handles Direct P2P delivery toggle and mandatory Expiry Countdown selection
 * (15s, 30s, 45s, 54s, 1 min, 2 min, 3 min).
 */
export function VaultSettings({
  useP2P,
  setUseP2P,
  expirySeconds,
  setExpirySeconds,
  isTransferring,
  onOpenGuide,
  signalingTransport = 'socketio'
}) {
  const hasValidExpiry = isValidExpirySeconds(expirySeconds);
  const selectedPreset = EXPIRY_PRESETS.find((p) => p.value === Number(expirySeconds));

  return (
    <section className="vault-settings" aria-label="Transfer and Expiry Settings">
      <div className="vault-settings-header">
        <div className="vault-settings-title">
          <Clock size={15} className="text-primary" />
          <span>Expiry &amp; Delivery</span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={onOpenGuide}
          aria-label="Open transfer guide"
        >
          <HelpCircle size={13} /> Guide
        </button>
      </div>

      {/* Direct P2P Toggle */}
      <label className={`vault-toggle-row ${useP2P ? 'active' : ''} ${isTransferring ? 'disabled' : ''}`}>
        <div className="vault-toggle-copy">
          <Radio size={16} className="text-primary shrink-0" />
          <div>
            <div className="vault-toggle-name">Direct P2P (WebRTC)</div>
            <div className="vault-toggle-sub">
              {signalingTransport === 'http'
                ? 'Stream directly peer-to-peer (HTTP signaling on serverless host)'
                : 'Stream device-to-device with zero server storage'}
            </div>
          </div>
        </div>
        <input
          type="checkbox"
          checked={useP2P}
          disabled={isTransferring}
          onChange={(e) => setUseP2P(e.target.checked)}
          className="option-checkbox"
          aria-label="Enable Direct P2P transfer"
        />
      </label>

      {/* Mandatory Expiry Countdown Selector */}
      <div className={`vault-expiry-card ${!hasValidExpiry ? 'needs-selection' : ''}`}>
        <div className="vault-expiry-header">
          <div className="vault-expiry-label">
            <span>Expiry Countdown</span>
            <span className={`badge ${hasValidExpiry ? 'badge-primary' : 'badge-amber'}`}>
              {hasValidExpiry ? selectedPreset?.label : 'Required'}
            </span>
          </div>
          <span className="vault-burn-pill">
            <Flame size={13} className="text-amber-500" /> Burn-After-Read
          </span>
        </div>

        <div className="expiry-presets-grid" role="radiogroup" aria-label="Expiry countdown options" aria-required="true">
          {EXPIRY_PRESETS.map((preset) => {
            const isSelected = Number(expirySeconds) === preset.value;
            return (
              <button
                key={preset.value}
                type="button"
                role="radio"
                aria-checked={isSelected}
                data-expiry={preset.value}
                disabled={isTransferring}
                onClick={() => !isTransferring && setExpirySeconds(preset.value)}
                className={`expiry-pill-btn ${isSelected ? 'expiry-pill-btn--active' : ''}`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <p className="vault-expiry-hint">
          {hasValidExpiry
            ? `Expires in ${selectedPreset?.fullLabel} or immediately after download.`
            : 'Select an expiry duration to enable sending.'}
        </p>
      </div>
    </section>
  );
}

export default VaultSettings;
