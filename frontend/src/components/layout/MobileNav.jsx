import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Zap, Upload, Download, BookOpen } from 'lucide-react';

/**
 * Mobile Bottom Navigation Component
 * Responsive bottom navigation bar for Android & iOS touch devices.
 * Automatically hides when the virtual keyboard is open.
 */
export const MobileNav = memo(function MobileNav({
  currentPath,
  currentHash,
  onScrollToSection,
  hidden = false
}) {
  if (hidden) return null;

  const navLinkClass = (path) => currentPath === path && !currentHash ? 'active' : '';

  return (
    <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
      <Link to="/" className={`mobile-nav-item ${navLinkClass('/')}`} aria-label="Home">
        <Zap size={20} />
        <span>Home</span>
      </Link>
      <Link to="/upload" className={`mobile-nav-item ${navLinkClass('/upload')}`} aria-label="Send files">
        <Upload size={20} />
        <span>Send</span>
      </Link>
      <Link to="/download" className={`mobile-nav-item ${navLinkClass('/download')}`} aria-label="Receive files">
        <Download size={20} />
        <span>Receive</span>
      </Link>
      <Link
        to="/#how-to-use"
        onClick={(e) => onScrollToSection(e, 'how-to-use')}
        className={`mobile-nav-item ${currentHash === '#how-to-use' ? 'active' : ''}`}
        aria-label="How it works"
      >
        <BookOpen size={20} />
        <span>Guide</span>
      </Link>
    </nav>
  );
});
