import React, { useState, useEffect } from 'react';
import { HelpCircle, X } from 'lucide-react';
import { FEATURE_EXPLANATIONS } from '../../data/guideData';

/**
 * FeatureGuideModal Component
 * Concise, point-wise guide aligned with current Filenexa capabilities.
 */
export function FeatureGuideModal({ isOpen, onClose }) {
  const [activeTab, setActiveTab] = useState('auto_expiry');

  useEffect(() => {
    if (!isOpen) return undefined;
    document.body.classList.add('body-scroll-locked');
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('body-scroll-locked');
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const currentFeature = FEATURE_EXPLANATIONS.find((f) => f.id === activeTab) || FEATURE_EXPLANATIONS[0];
  const Icon = currentFeature.icon;

  return (
    <div className="preview-overlay" role="dialog" aria-modal="true" aria-label="Feature Guide" onClick={onClose}>
      <div className="preview-modal feature-guide-modal" onClick={(e) => e.stopPropagation()}>
        <div className="preview-header">
          <h3><HelpCircle size={18} /> Transfer &amp; Privacy Guide</h3>
          <button type="button" className="preview-close" onClick={onClose} aria-label="Close guide">
            <X size={18} />
          </button>
        </div>

        <div className="guide-modal-tabs" role="tablist">
          {FEATURE_EXPLANATIONS.map((feat) => {
            const FeatIcon = feat.icon;
            const isActive = activeTab === feat.id;
            return (
              <button
                key={feat.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`guide-modal-tab-btn ${isActive ? 'active' : ''}`}
                onClick={() => setActiveTab(feat.id)}
              >
                <FeatIcon size={14} />
                <span>{feat.title.split('(')[0].trim()}</span>
              </button>
            );
          })}
        </div>

        <div className="guide-modal-body">
          <div className="guide-modal-card animate-in" key={currentFeature.id}>
            <div className="guide-modal-card-top">
              <div className="guide-modal-icon-badge">
                <Icon size={20} />
              </div>
              <div>
                <div className="guide-modal-title-row">
                  <h4>{currentFeature.title}</h4>
                  <span className={`badge ${currentFeature.badgeColor}`}>{currentFeature.badge}</span>
                </div>
                <p className="guide-modal-summary">{currentFeature.whatIsIt}</p>
              </div>
            </div>

            <div className="guide-qa-grid">
              <div className="guide-qa-item guide-qa-item--full">
                <span className="qa-tag">HOW IT WORKS</span>
                <ol className="qa-steps-list">
                  {currentFeature.howToUse.map((step, idx) => (
                    <li key={idx}>
                      <span className="step-badge">{idx + 1}</span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="guide-qa-item">
                <span className="qa-tag">STORAGE</span>
                <p>{currentFeature.whereStored}</p>
              </div>

              <div className="guide-qa-item">
                <span className="qa-tag">AUTO-DELETION</span>
                <p>{currentFeature.whenDeleted}</p>
              </div>
            </div>
          </div>
        </div>

        <div className="preview-footer">
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
