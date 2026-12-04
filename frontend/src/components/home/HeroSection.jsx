import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Upload, Download, ArrowRight, ShieldCheck, Github } from 'lucide-react';

/**
 * Hero Section Component
 * Primary Responsibility: Simple, production-grade landing hero with 2 primary actions.
 */
export const HeroSection = memo(function HeroSection() {
  return (
    <section className="hero" aria-label="Hero">
      <div className="hero-badge-container">
        <div className="hero-pill">
          <ShieldCheck size={14} /> Filenexa &bull; Zero-Knowledge AES-256-GCM
        </div>
      </div>
      <h1 className="hero-title">
        Send Files Safely with Filenexa.
      </h1>
      <p className="hero-subtitle">
        Ultra-fast, zero-knowledge browser encryption up to 1 GB &amp; 20 files per transfer, with 6-digit OTP codes, live expiry timers, and Burn-After-Read.
      </p>

      <div className="cta-buttons">
        <Link to="/upload" className="btn btn-primary btn-lg">
          <Upload size={18} /> Send Files <ArrowRight size={16} />
        </Link>
        <Link to="/download" className="btn btn-secondary btn-lg">
          <Download size={18} /> Receive Files
        </Link>
        <a
          href="https://github.com/Sujalkathait/filesender"
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-ghost btn-lg"
        >
          <Github size={18} /> GitHub
        </a>
      </div>
      <p style={{ marginTop: 14, fontSize: '0.82rem', color: 'var(--fg-muted)' }}>
        Built by <strong>Sujal Kathait</strong> &bull; Open Source on{' '}
        <a
          href="https://github.com/Sujalkathait/filesender"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--accent)', textDecoration: 'underline', textUnderlineOffset: '3px' }}
        >
          GitHub
        </a>
      </p>
    </section>
  );
});

