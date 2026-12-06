import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Upload, Download, ArrowRight, ShieldCheck, Radio } from 'lucide-react';

/**
 * Hero Section Component
 * Clean, minimal landing hero with three clear workflow actions.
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
        Browser-encrypted transfers up to 1 GB &amp; 20 files with 6-digit OTP, live countdowns, and Burn-After-Read.
      </p>

      <div className="cta-buttons">
        <Link to="/upload" className="btn btn-primary btn-lg">
          <Upload size={18} /> Send Files <ArrowRight size={16} />
        </Link>
        <Link to="/upload?mode=p2p" className="btn btn-secondary btn-lg">
          <Radio size={18} /> Send Nearby (P2P)
        </Link>
        <Link to="/download" className="btn btn-secondary btn-lg">
          <Download size={18} /> Receive Files
        </Link>
      </div>
    </section>
  );
});
