import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, Flame, ShieldAlert, RotateCcw, Home } from 'lucide-react';

/**
 * ExpiredFileCard Component
 * Concise status card when a transfer has expired, self-destructed, or hit download limit.
 */
export function ExpiredFileCard({
  reason = 'expired',
  customMessage,
  onNewSearch
}) {
  const navigate = useNavigate();

  const isBurn = reason === 'burned' || (customMessage && customMessage.toLowerCase().includes('burn'));
  const isLimit = reason === 'limit_reached' || (customMessage && customMessage.toLowerCase().includes('limit'));

  let title = 'Transfer Expired';
  let badgeText = 'Expired';
  let badgeClass = 'badge-slate';
  let Icon = Clock;
  let primaryExplanation = 'The countdown reached zero and this transfer was purged.';

  if (isBurn) {
    title = 'File Self-Destructed';
    badgeText = 'Burned';
    badgeClass = 'badge-amber';
    Icon = Flame;
    primaryExplanation = 'Protected with Burn After Read — permanently deleted after download.';
  } else if (isLimit) {
    title = 'Download Limit Reached';
    badgeText = 'Limit Reached';
    badgeClass = 'badge-amber';
    Icon = ShieldAlert;
    primaryExplanation = 'Maximum downloads reached and payload purged.';
  }

  return (
    <div className="expired-card animate-in" role="region" aria-label="Transfer Unavailable">
      <div className="expired-card-header">
        <div className={`expired-card-icon ${isBurn ? 'expired-card-icon--burn' : ''}`}>
          <Icon size={24} />
        </div>
        <div className="expired-card-title-group">
          <div className="expired-card-badge-row">
            <h3 className="expired-card-title">{title}</h3>
            <span className={`badge ${badgeClass}`}>{badgeText}</span>
          </div>
          <p className="expired-card-primary-msg">{customMessage || primaryExplanation}</p>
        </div>
      </div>

      <div className="expired-card-actions">
        {onNewSearch && (
          <button type="button" className="btn btn-primary btn-md" onClick={onNewSearch}>
            <RotateCcw size={15} /> Receive Another
          </button>
        )}
        <button type="button" className="btn btn-secondary btn-md" onClick={() => navigate('/')}>
          <Home size={15} /> Home
        </button>
      </div>
    </div>
  );
}
