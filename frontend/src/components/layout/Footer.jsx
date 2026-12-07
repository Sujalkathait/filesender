import React, { memo } from 'react';
import { Link } from 'react-router-dom';
import { Github } from 'lucide-react';
import brandLogo from '../../image/icons.png';

/**
 * App Footer Component
 * Minimal footer with brand mark, primary links, and source attribution.
 */
export const Footer = memo(function Footer({ onScrollToSection }) {
  return (
    <footer className="footer" aria-label="Footer">
      <div className="footer-container">
        <div className="footer-brand">
          <div className="footer-logo">
            <img src={brandLogo} alt="Filenexa" className="footer-logo-img" />
            <span>Filenexa</span>
          </div>
          <p className="footer-quote-text">Zero-knowledge encrypted file transfer.</p>
        </div>

        <div className="footer-links">
          <Link to="/">Home</Link>
          <Link to="/upload">Send</Link>
          <Link to="/download">Receive</Link>
          <Link to="/history">History</Link>
          <Link to="/#how-to-use" onClick={(e) => onScrollToSection(e, 'how-to-use')}>
            How It Works
          </Link>
          <Link to="/#faq" onClick={(e) => onScrollToSection(e, 'faq')}>
            FAQ
          </Link>
          <a
            href="https://github.com/Sujalkathait/filesender"
            target="_blank"
            rel="noopener noreferrer"
            className="footer-github-link"
          >
            <Github size={13} /> GitHub
          </a>
        </div>
      </div>

      <div className="footer-credits">
        Built by <strong>Sujal Kathait</strong>
      </div>
    </footer>
  );
});
