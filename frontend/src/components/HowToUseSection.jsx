import React, { useState, useCallback, memo } from 'react';
import {
  ShieldCheck, Zap, Flame, Radio,
  ChevronDown, ChevronUp, FileUp, QrCode, DownloadCloud
} from 'lucide-react';

const FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Zero Storage Architecture',
    desc: 'Nothing is ever uploaded or stored on any server. Your files stream directly from your browser to the recipient.'
  },
  {
    icon: Zap,
    title: 'No Size or File Limits',
    desc: 'Send files of any size and any count with flat ~4 MB browser memory usage and direct-to-disk saving.'
  },
  {
    icon: Flame,
    title: 'No Time Limit',
    desc: 'No forced countdown timers. Your encrypted P2P room stays open as long as your sender tab remains open.'
  },
  {
    icon: Radio,
    title: 'Direct WebRTC + AES-256',
    desc: 'End-to-end encrypted with AES-256-GCM and a 6-digit PIN over direct WebRTC DataChannels.'
  }
];

const HOW_IT_WORKS_STEPS = [
  {
    step: '1',
    icon: FileUp,
    title: 'Select Any Files',
    desc: 'Pick any number of files of any size. FileNexa prepares direct P2P streaming with zero server upload.'
  },
  {
    step: '2',
    icon: QrCode,
    title: 'Share 6-Digit Code or QR',
    desc: 'Share the 6-digit PIN or scan the dynamic QR code to pair directly with your recipient.'
  },
  {
    step: '3',
    icon: DownloadCloud,
    title: 'Stream & Save Directly',
    desc: 'The recipient enters the code to decrypt and stream files directly to their disk in real time.'
  }
];

const MINIMAL_FAQS = [
  {
    q: 'Does FileNexa store my files on any server?',
    a: 'No. FileNexa uses Zero Storage — files are never uploaded to or stored on any server. Data streams directly peer-to-peer between browsers using WebRTC and AES-256-GCM encryption.'
  },
  {
    q: 'Are there any file size or time limits?',
    a: 'No. FileNexa supports unlimited file sizes, unlimited file counts, and no time limits. Your transfer stays active as long as the sender tab is open.'
  },
  {
    q: 'How does Zero Storage stay fast for huge files?',
    a: 'FileNexa streams files in small chunks via File.slice() and writes directly to the receiver’s disk using the File System Access API, keeping memory usage minimal.'
  },
  {
    q: 'Do I or the recipient need an account?',
    a: 'No. FileNexa requires zero registration, zero accounts, and zero app installations. Transfers work directly in any modern web browser.'
  }
];

/**
 * Features Grid Subcomponent (4 core features)
 */
const FeaturesSection = memo(function FeaturesSection() {
  return (
    <section id="features" className="features-section" aria-label="Key Features">
      <div className="section-header">
        <span className="section-tag">SECURITY &amp; PERFORMANCE</span>
        <h2 className="section-title">Built for Secure Sharing</h2>
        <p className="section-subtitle">
          Engineered for privacy, speed, and zero server knowledge.
        </p>
      </div>

      <div className="features-grid">
        {FEATURES.map((item, idx) => {
          const Icon = item.icon;
          return (
            <div key={idx} className="feature-card">
              <div className="feature-icon">
                <Icon size={20} />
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

/**
 * How It Works Subcomponent (3 simple steps)
 */
const HowItWorksSection = memo(function HowItWorksSection() {
  return (
    <section id="how-to-use" className="how-it-works-section" aria-label="How It Works">
      <div className="section-header">
        <span className="section-tag">SIMPLE PROCESS</span>
        <h2 className="section-title">How It Works</h2>
        <p className="section-subtitle">
          Three simple steps from file selection to encrypted transfer.
        </p>
      </div>

      <div className="how-steps-grid">
        {HOW_IT_WORKS_STEPS.map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.step} className="how-step-card">
              <div className="how-step-header">
                <span className="how-step-badge">Step {item.step}</span>
                <div className="how-step-icon">
                  <Icon size={18} />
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

/**
 * Minimal FAQ Accordion Subcomponent (4 questions)
 */
const FaqSection = memo(function FaqSection({ expandedIndex, onToggleFaq }) {
  return (
    <section id="faq" className="faq-section" aria-label="Frequently Asked Questions">
      <div className="section-header">
        <span className="section-tag">COMMON QUESTIONS</span>
        <h2 className="section-title">Frequently Asked Questions</h2>
        <p className="section-subtitle">
          Quick answers to help you understand zero-knowledge security.
        </p>
      </div>

      <div className="faq-accordion-list">
        {MINIMAL_FAQS.map((faq, index) => {
          const isExpanded = expandedIndex === index;
          return (
            <div
              key={index}
              className={`faq-item ${isExpanded ? 'expanded' : ''}`}
            >
              <button
                className="faq-question-btn"
                onClick={() => onToggleFaq(index)}
                aria-expanded={isExpanded}
              >
                <span className="faq-question-text">{faq.q}</span>
                <div className="faq-toggle-icon">
                  {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </div>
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

/**
 * Main HowToUseSection orchestrator component
 * Clean, compact, production-grade guide
 */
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

