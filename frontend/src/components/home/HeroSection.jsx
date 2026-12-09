import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Upload, Download, ArrowRight, ShieldCheck } from 'lucide-react';

/**
 * Hero Section Component
 * Clean landing hero with unified Send and Receive actions.
 */
export const HeroSection = memo(function HeroSection() {
  return (
    <section className="hero" aria-label="Hero">
      <div className="hero-badge-container">
        <span className="hero-pill">
          <ShieldCheck size={14} /> Zero-Knowledge AES-256-GCM
        </span>
      </div>

      <h1 className="hero-title">
        Send Files Safely with Filenexa.
      </h1>

      <p className="hero-subtitle">
        Fast, private file sharing directly from your browser. Send up to 20 files (1 GB total) with self-destructing links and one-time codes.
      </p>

      <div className="cta-buttons">
        <Link to="/upload" className="btn btn-primary btn-lg">
          <Upload size={18} /> Send Files <ArrowRight size={16} />
        </Link>
        <Link to="/download" className="btn btn-secondary btn-lg">
          <Download size={18} /> Receive Files
        </Link>
      </div>
    </section>
  );
});
