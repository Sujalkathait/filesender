import React, { useState, useEffect } from 'react';
import { HelpCircle, X } from 'lucide-react';
import { FEATURE_EXPLANATIONS } from '../../data/guideData';

/**
 * FeatureGuideModal Component
 * Primary Responsibility: Display concise Feature & Privacy Guide for FileNexa P2P transfers.
 */
export function FeatureGuideModal({ isOpen, onClose }) {
  const [activeTab, setActiveTab] = useState('p2p_transfer');

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const currentFeature = FEATURE_EXPLANATIONS.find((f) => f.id === activeTab) || FEATURE_EXPLANATIONS[0];
  const Icon = currentFeature.icon;

  return (
    <div className="preview-overlay" role="dialog" aria-modal="true" aria-label="Complete Feature & Privacy Guide">
      <div className="preview-modal feature-guide-modal animate-in">
        <div className="preview-header">
          <h3><HelpCircle size={18} /> Feature &amp; Privacy Guide</h3>
          <button className="preview-close" onClick={onClose} aria-label="Close guide">
            <X size={18} />
          </button>
        </div>

        {/* Feature Selector Tabs */}
        <div className="guide-modal-tabs" role="tablist">
          {FEATURE_EXPLANATIONS.map((feat) => {
            const FeatIcon = feat.icon;
            const isActive = activeTab === feat.id;
            return (
              <button
                key={feat.id}
                role="tab"
                aria-selected={isActive}
                className={`guide-modal-tab-btn ${isActive ? 'active' : ''}`}
                onClick={() => setActiveTab(feat.id)}
              >
                <FeatIcon size={15} />
                <span>{feat.title.split('(')[0].trim()}</span>
              </button>
            );
          })}
        </div>

        <div className="guide-modal-body">
          {/* Active Feature Detail Card */}
          <div className="guide-modal-card animate-in" key={currentFeature.id}>
            <div className="guide-modal-card-top">
              <div className="guide-modal-icon-badge">
                <Icon size={22} />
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
              <div className="guide-qa-item">
                <span className="qa-tag">WHAT IT DOES</span>
                <p>{currentFeature.whatIsIt}</p>
              </div>

              <div className="guide-qa-item">
                <span className="qa-tag">WHY USE IT</span>
                <p>{currentFeature.whyUseIt}</p>
              </div>

              <div className="guide-qa-item guide-qa-item--full">
                <span className="qa-tag">HOW TO USE IT</span>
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
                <span className="qa-tag">WHAT HAPPENS NEXT</span>
                <p>{currentFeature.whatHappensNext}</p>
              </div>

              <div className="guide-qa-item">
                <span className="qa-tag">IMPORTANT &amp; LIMITS</span>
                <p>{currentFeature.important}</p>
              </div>

              <div className="guide-qa-item">
                <span className="qa-tag">WHERE DATA LIVES</span>
                <p>{currentFeature.whereStored}</p>
              </div>

              <div className="guide-qa-item">
                <span className="qa-tag">LIFETIME &amp; CLEANUP</span>
                <p>{currentFeature.whenDeleted}</p>
              </div>

              {currentFeature.example && (
                <div className="guide-qa-item guide-qa-item--full guide-example-box">
                  <span className="qa-tag">EXAMPLE</span>
                  <p>{currentFeature.example}</p>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="preview-footer">
          <button className="btn btn-primary btn-md" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
