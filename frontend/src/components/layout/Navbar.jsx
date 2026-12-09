import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Zap, Upload, Download, History, BookOpen, Sun, Moon } from 'lucide-react';
import brandLogo from '../../image/icons.png';

/**
 * App Navbar Component
 * Clean top header with brand identity, desktop segmented nav, connection indicator, and theme switcher.
 */
export const Navbar = memo(function Navbar({
  serverOnline,
  theme,
  onCycleTheme,
  currentPath,
  currentHash,
  onScrollToSection
}) {
  const navLinkClass = (path) => currentPath === path && !currentHash ? 'active' : '';

  return (
    <nav className="navbar" aria-label="Main Navigation">
      <div className="navbar-container">
        <Link to="/" className="nav-brand" aria-label="Filenexa Home">
          <div className="nav-brand-icon">
            <img src={brandLogo} alt="Filenexa" className="brand-logo-img" />
          </div>
          <span className="brand-text">Filenexa</span>
        </Link>

        <div className="nav-segmented" role="navigation" aria-label="Desktop Navigation">
          <Link to="/" className={`nav-segmented-link ${navLinkClass('/')}`}>
            <Zap size={14} /> Home
          </Link>
          <Link to="/upload" className={`nav-segmented-link ${navLinkClass('/upload')}`}>
            <Upload size={14} /> Send
          </Link>
          <Link to="/download" className={`nav-segmented-link ${navLinkClass('/download')}`}>
            <Download size={14} /> Receive
          </Link>
          <Link to="/history" className={`nav-segmented-link ${navLinkClass('/history')}`}>
            <History size={14} /> History
          </Link>
          <Link
            to="/#how-to-use"
            onClick={(e) => onScrollToSection(e, 'how-to-use')}
            className={`nav-segmented-link ${currentHash === '#how-to-use' ? 'active' : ''}`}
          >
            <BookOpen size={14} /> How It Works
          </Link>
        </div>

        <div className="nav-right">
          <div
            className="network-badge"
            data-type={serverOnline === null ? 'checking' : serverOnline ? 'online' : 'offline'}
            aria-live="polite"
            title={serverOnline ? 'Connected' : 'Connecting...'}
          >
            <span className="network-dot" />
            <span>{serverOnline === null ? 'Syncing' : serverOnline ? 'Online' : 'Offline'}</span>
          </div>

          <button
            type="button"
            className="theme-toggle-btn"
            onClick={onCycleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
        </div>
      </div>
    </nav>
  );
});
