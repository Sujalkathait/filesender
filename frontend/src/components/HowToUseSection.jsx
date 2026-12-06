import React, { useState, useCallback, memo } from 'react';
import {
  ShieldCheck, Clock, Flame, Radio,
  ChevronDown, ChevronUp, FileUp, QrCode, DownloadCloud
} from 'lucide-react';

const FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Zero-Knowledge E2EE',
    desc: 'AES-256-GCM encryption runs inside your browser. Keys never leave your device.'
  },
  {
    icon: Radio,
    title: 'Direct P2P Streaming',
    desc: 'WebRTC peer-to-peer delivery with automatic retry and resume on network drops.'
  },
  {
    icon: Clock,
    title: 'Mandatory Expiry',
    desc: 'Every transfer enforces a synchronized 15s to 3 min auto-wipe countdown.'
  },
  {
    icon: Flame,
    title: 'Burn After Read',
    desc: 'Encrypted payloads self-destruct immediately once downloaded by the recipient.'
  }
];

const HOW_IT_WORKS_STEPS = [
  {
    step: '1',
    icon: FileUp,
    title: 'Select Files & Expiry',
    desc: 'Drop up to 20 files (1 GB max) and pick a required 15s–3 min countdown.'
  },
  {
    step: '2',
    icon: QrCode,
    title: 'Share 6-Digit Code or QR',
    desc: 'Send the generated 6-digit OTP or QR code directly to your recipient.'
  },
  {
    step: '3',
    icon: DownloadCloud,
    title: 'Preview, Save & Burn',
    desc: 'Recipient previews safely in memory or saves to disk, triggering permanent purge.'
  }
];

const MINIMAL_FAQS = [
  {
    q: 'Are my files readable by the server?',
    a: 'No. Files are encrypted locally with AES-256-GCM before leaving your browser. Keys stay exclusively in your 6-digit code and link fragment.'
  },
  {
    q: 'How do Expiry Countdown and Burn After Read work together?',
    a: 'You must select an expiry timer (15s, 30s, 45s, 54s, 1m, 2m, or 3m) before sending. Files self-destruct as soon as a download completes or when the countdown hits zero.'
  },
  {
    q: 'Does previewing a file trigger Burn After Read?',
    a: 'No. Recipients can inspect up to 2 in-memory previews safely before clicking Save & Download.'
  },
  {
    q: 'What happens if P2P loses connection mid-transfer?',
    a: 'Filenexa automatically triggers ICE recovery and resumes missing segments without restarting the entire transfer.'
  }
];

const FeaturesSection = memo(function FeaturesSection() {
  return (
    <section id="features" className="features-section" aria-label="Key Features">
      <div className="section-header">
        <span className="section-tag">SECURITY</span>
        <h2 className="section-title">Private by Design</h2>
      </div>

      <div className="features-grid">
        {FEATURES.map((item, idx) => {
          const Icon = item.icon;
          return (
            <div key={idx} className="feature-card">
              <div className="feature-icon">
                <Icon size={18} />
              </div>
              <h3 className="feature-title">{item.title}</h3>
              <p className="feature-desc">{item.desc}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
});

const HowItWorksSection = memo(function HowItWorksSection() {
  return (
    <section id="how-to-use" className="how-it-works-section" aria-label="How It Works">
      <div className="section-header">
        <span className="section-tag">WORKFLOW</span>
        <h2 className="section-title">How It Works</h2>
      </div>

      <div className="how-steps-grid">
        {HOW_IT_WORKS_STEPS.map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.step} className="how-step-card">
              <div className="how-step-header">
                <span className="how-step-badge">Step {item.step}</span>
                <div className="how-step-icon">
                  <Icon size={16} />
                </div>
              </div>
              <h3 className="how-step-title">{item.title}</h3>
              <p className="how-step-desc">{item.desc}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
});

const FaqSection = memo(function FaqSection({ expandedIndex, onToggleFaq }) {
  return (
    <section id="faq" className="faq-section" aria-label="Frequently Asked Questions">
      <div className="section-header">
        <span className="section-tag">FAQ</span>
        <h2 className="section-title">Common Questions</h2>
      </div>

      <div className="faq-accordion-list">
        {MINIMAL_FAQS.map((faq, index) => {
          const isExpanded = expandedIndex === index;
          return (
            <div key={index} className={`faq-item ${isExpanded ? 'expanded' : ''}`}>
              <button
                type="button"
                className="faq-question-btn"
                onClick={() => onToggleFaq(index)}
                aria-expanded={isExpanded}
              >
                <span className="faq-question-text">{faq.q}</span>
                <span className="faq-toggle-icon">
                  {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </span>
              </button>
              {isExpanded && (
                <div className="faq-answer-pane animate-in">
                  <p>{faq.a}</p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
});

export function HowToUseSection() {
  const [expandedFaq, setExpandedFaq] = useState(null);

  const handleToggleFaq = useCallback((index) => {
    setExpandedFaq((prev) => (prev === index ? null : index));
  }, []);

  return (
    <div className="how-to-use-wrapper">
      <FeaturesSection />
      <HowItWorksSection />
      <FaqSection expandedIndex={expandedFaq} onToggleFaq={handleToggleFaq} />
    </div>
  );
}

export default HowToUseSection;
