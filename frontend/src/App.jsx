import React, { useState, useEffect, Suspense, lazy, useCallback } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';
import { AlertTriangle, WifiOff } from 'lucide-react';
import { PageSkeletonLoader } from './components/Skeletons';
import { HowToUseSection } from './components/HowToUseSection';
import { Navbar } from './components/layout/Navbar';
import { MobileNav } from './components/layout/MobileNav';
import { Footer } from './components/layout/Footer';
import { HeroSection } from './components/home/HeroSection';
import { useTheme } from './context/ThemeContext';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { api } from './services/api';
import './App.css';

const SpeedInsights = import.meta.env.VITE_VERCEL_ANALYTICS
  ? lazy(() => import('@vercel/speed-insights/react').then(m => ({ default: m.SpeedInsights })))
  : () => null;

const UploadPage = lazy(() => import('./pages/Upload'));
const DownloadPage = lazy(() => import('./pages/Download'));
const HistoryPage = lazy(() => import('./pages/History'));

function HomePage() {
  return (
    <div className="home-page animate-in">
      <HeroSection />
      <HowToUseSection />
    </div>
  );
}

function App() {
  const [serverOnline, setServerOnline] = useState(null);
  const [ephemeralStorage, setEphemeralStorage] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  const [bannerDismissed, setBannerDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('fileshare_banner_dismissed') === '1';
    } catch (_) {
      return false;
    }
  });

  const { theme, setTheme } = useTheme();
  const { isOnline } = useNetworkStatus();
  const location = useLocation();

  useEffect(() => {
    let isMounted = true;
    const checkServer = async () => {
      try {
        const health = await api.health();
        if (!isMounted) return;
        if (!health || health.status !== 'healthy') throw new Error('Health check failed');
        setServerOnline(true);
        setEphemeralStorage(health.persistent_storage === false);
      } catch (_) {
        if (isMounted) {
          setServerOnline(false);
          setEphemeralStorage(false);
        }
      }
    };
    checkServer();
    return () => { isMounted = false; };
  }, []);

  // Detect mobile soft keyboard via VisualViewport API so fixed bottom nav never collides with inputs
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return undefined;
    const vv = window.visualViewport;
    const handleResize = () => {
      const isSmallScreen = window.innerWidth <= 768;
      const heightDiff = window.innerHeight - vv.height;
      setKeyboardOpen(isSmallScreen && heightDiff > 140);
    };
    vv.addEventListener('resize', handleResize);
    return () => vv.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (location.hash) {
      const targetId = location.hash.replace('#', '');
      const elem = document.getElementById(targetId);
      if (elem) {
        setTimeout(() => elem.scrollIntoView({ behavior: 'smooth' }), 100);
      }
    }
  }, [location]);

  const handleDismissBanner = useCallback(() => {
    setBannerDismissed(true);
    try { sessionStorage.setItem('fileshare_banner_dismissed', '1'); } catch (_) {}
  }, []);

  const handleCycleTheme = useCallback(() => {
    setTheme((prevTheme) => prevTheme === 'light' ? 'dark' : 'light');
  }, [setTheme]);

  const scrollToSection = useCallback((e, sectionId) => {
    if (location.pathname === '/') {
      e.preventDefault();
      const elem = document.getElementById(sectionId);
      if (elem) {
        elem.scrollIntoView({ behavior: 'smooth' });
        window.history.pushState(null, '', `#${sectionId}`);
      }
    }
  }, [location.pathname]);

  return (
    <div className={`app ${keyboardOpen ? 'keyboard-open' : ''}`}>
      <SpeedInsights />

      {!isOnline && (
        <div className="offline-banner animate-in" role="alert">
          <div className="offline-banner-content">
            <WifiOff size={16} />
            <span>You are offline. Reconnect to send or receive files.</span>
          </div>
        </div>
      )}

      <Navbar
        serverOnline={serverOnline}
        theme={theme}
        onCycleTheme={handleCycleTheme}
        currentPath={location.pathname}
        currentHash={location.hash}
        onScrollToSection={scrollToSection}
      />

      <main className="main-content">
        {ephemeralStorage && !bannerDismissed && (
          <div className="ephemeral-banner animate-in" role="status">
            <div className="ephemeral-banner-content">
              <AlertTriangle size={16} />
              <span>Serverless runtime active: Direct P2P &amp; short-lived Cloud Relay auto-wipe on expiry.</span>
            </div>
            <button
              type="button"
              className="ephemeral-banner-dismiss"
              onClick={handleDismissBanner}
              aria-label="Dismiss notice"
            >
              &times;
            </button>
          </div>
        )}

        <Suspense fallback={<PageSkeletonLoader />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/upload" element={<UploadPage />} />
            <Route path="/download/:fileId?" element={<DownloadPage />} />
            <Route path="/history" element={<HistoryPage />} />
          </Routes>
        </Suspense>
      </main>

      <MobileNav
        currentPath={location.pathname}
        currentHash={location.hash}
        onScrollToSection={scrollToSection}
        hidden={keyboardOpen}
      />

      <Footer onScrollToSection={scrollToSection} />
    </div>
  );
}

export default App;
