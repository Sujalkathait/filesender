import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Upload, Download, ArrowRight, ShieldCheck, Infinity as InfinityIcon, CloudOff } from 'lucide-react';
import { Badge } from '../ui/badge';

/**
 * Hero Section Component
 * Minimalist Modern SaaS-level hero highlighting Zero Server Storage & Unlimited P2P streaming.
 */
export const HeroSection = memo(function HeroSection() {
  return (
    <section className="hero" aria-label="Hero">
      <div className="hero-badge-container">
        <div className="hero-pill">
          <ShieldCheck size={14} /> Zero Storage &bull; Unlimited Size &bull; No Time Limit
        </div>
      </div>
      <h1 className="hero-title">
        FileNexa. Zero Storage.
      </h1>
      <p className="hero-subtitle">
        Direct peer-to-peer AES-256-GCM file streaming in your browser. Zero server storage, no size limits, no time limits.
      </p>

      <div className="cta-buttons">
        <Link to="/upload" className="btn btn-primary btn-lg">
          <Upload size={18} /> Send Files <ArrowRight size={16} />
        </Link>
        <Link to="/download" className="btn btn-secondary btn-lg">
          <Download size={18} /> Receive Files
        </Link>
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5" aria-label="Key capabilities">
        <Badge variant="secondary">
          <CloudOff size={13} className="text-[var(--accent)]" />
          Zero Server Storage
        </Badge>
        <Badge variant="secondary">
          <InfinityIcon size={13} className="text-[var(--accent)]" />
          No File Size Limit
        </Badge>
        <Badge variant="secondary">
          <ShieldCheck size={13} className="text-[var(--success)]" />
          E2E WebRTC + 6-Digit PIN
        </Badge>
      </div>
    </section>
  );
});
