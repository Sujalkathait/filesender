import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Download, ArrowLeft, Radio, ShieldCheck } from 'lucide-react';
import { parseTransferCode, extractKeyFromUrl } from '../crypto';
import { TransferStateMachine, TransferState } from '../stateMachine';
import { PreviewManager } from '../previewManager';
import { useDownload } from '../hooks/useDownload';
import { useP2PSession } from '../hooks/useP2PSession';
import { FileInfoSkeleton } from '../components/Skeletons';
import { ErrorAlert } from '../components/FeedbackStates';

import { CodeSearchInput } from '../components/download/CodeSearchInput';
import { DownloadFileCard } from '../components/download/DownloadFileCard';
import { ExpiredFileCard } from '../components/download/ExpiredFileCard';
import { DecryptedFilesList } from '../components/download/DecryptedFilesList';
import { FilePreviewModal } from '../components/download/FilePreviewModal';

/**
 * Download Page Orchestrator Component
 * Manages P2P receiving: 6-digit code entry, live peer connection, decryption, preview, and saving.
 */
function DownloadPage() {
  const { fileId: urlFileId } = useParams();
  const navigate = useNavigate();
  const [stateMachine] = useState(() => new TransferStateMachine(TransferState.IDLE));
  const [statusMessage, setStatusMessage] = useState('Ready');
  const [codeInput, setCodeInput] = useState(urlFileId || '');

  // Search guards
  const searchInFlightRef = useRef(false);
  const lastSearchedCodeRef = useRef(null);

  // Preview State
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [activePreviewItem, setActivePreviewItem] = useState(null);
  const [previewBundleFiles, setPreviewBundleFiles] = useState([]);
  const [activePreviewIndex, setActivePreviewIndex] = useState(0);
  const [mediaLoading, setMediaLoading] = useState(true);

  const previewManagerRef = useRef(null);

  const p2pSession = useP2PSession();
  const { p2pStatus, p2pState, stopP2P } = p2pSession;

  const {
    fileInfo,
    isLoading,
    isDecrypting,
    progress,
    error,
    success,
    isExpired,
    expiredReason,
    expiredMessage,
    manualKey,
    needsKey,
    decryptedFiles,
    setManualKey,
    searchCode,
    executeDownload,
    cancelDownload,
    expireTransfer,
    downloadSingleFile,
    downloadAllFiles,
    resetDownloadState
  } = useDownload(stateMachine, p2pSession);

  // Initialize Preview Manager
  useEffect(() => {
    previewManagerRef.current = new PreviewManager({
      onClose: () => {
        setShowPreviewModal(false);
        setActivePreviewItem(null);
      }
    });

    return () => {
      if (previewManagerRef.current) {
        previewManagerRef.current.cleanup();
      }
    };
  }, []);

  useEffect(() => {
    stateMachine.onStateChange = ({ userMessage }) => {
      setStatusMessage(userMessage);
    };
  }, [stateMachine]);

  useEffect(() => {
    return () => stopP2P();
  }, [stopP2P]);

  // Auto-search when arriving with ?code=... in the URL
  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const codeParam = searchParams.get('code');
    const key = extractKeyFromUrl();
    const codeToUse = codeParam || urlFileId;
    if (codeToUse && lastSearchedCodeRef.current !== codeToUse && !searchInFlightRef.current) {
      lastSearchedCodeRef.current = codeToUse;
      setCodeInput(codeToUse);
      searchCode(codeToUse, key);
    }
  }, [urlFileId, searchCode]);

  const closeAndRevokePreview = useCallback(() => {
    setShowPreviewModal(false);
    if (previewManagerRef.current) {
      previewManagerRef.current.close();
    }
    setActivePreviewItem(null);
  }, []);

  const handleSearchCode = (targetCode, targetKey = null) => {
    if (searchInFlightRef.current || isLoading) return;
    const target = (targetCode || codeInput || '').trim();
    if (!target) return;
    const parsed = parseTransferCode(target);
    const keyToUse = targetKey || parsed.key;
    searchInFlightRef.current = true;
    searchCode(target, keyToUse).finally(() => {
      searchInFlightRef.current = false;
    });
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        const val = text.trim();
        const parsed = parseTransferCode(val);
        const codeDisplay = parsed.valid && parsed.fileId
          ? parsed.fileId.toUpperCase()
          : val;
        setCodeInput(codeDisplay);
        handleSearchCode(val, parsed.key);
      }
    } catch (_) {}
  };

  const handleNewSearch = () => {
    closeAndRevokePreview();
    resetDownloadState();
    setCodeInput('');
    stateMachine.transitionTo(TransferState.IDLE);
  };

  const handlePreviewReady = (firstFile, unpacked) => {
    if (!previewManagerRef.current) return;
    const allFiles = unpacked?.files || [firstFile];
    setPreviewBundleFiles(allFiles);
    setActivePreviewIndex(0);
    setMediaLoading(true);

    const prepared = previewManagerRef.current.preparePreview(firstFile);
    setActivePreviewItem(prepared);
    setShowPreviewModal(true);
  };

  const handleSelectPreviewFile = (index) => {
    if (!previewBundleFiles[index] || !previewManagerRef.current) return;
    setActivePreviewIndex(index);
    setMediaLoading(true);
    const prepared = previewManagerRef.current.preparePreview(previewBundleFiles[index]);
    setActivePreviewItem(prepared);
  };

  const handleOpenBundlePreview = (file, index) => {
    if (!previewManagerRef.current) return;
    const prepared = previewManagerRef.current.preparePreview(file);
    setActivePreviewItem(prepared);
    setPreviewBundleFiles(decryptedFiles);
    setActivePreviewIndex(index);
    setShowPreviewModal(true);
  };

  return (
    <div className="page-container animate-in">
      <button className="btn btn-secondary btn-sm back-btn" onClick={() => navigate('/')}>
        <ArrowLeft size={15} /> Back to Home
      </button>

      <div className="page-header">
        <h2><Download size={22} /> Receive Files</h2>
        <p>Enter your 6-digit transfer code below to connect, inspect file details, preview, and download.</p>
      </div>

      <CodeSearchInput
        codeInput={codeInput}
        onChangeCodeInput={setCodeInput}
        onSearchCode={handleSearchCode}
        onPasteClipboard={handlePasteClipboard}
        isLoading={isLoading}
        isDecrypting={isDecrypting}
      />

      {/* Loading Skeletons with live status & cancel */}
      {isLoading && (
        <>
          <div className="status-message info" role="status" style={{ justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Radio size={16} />
              <span>{p2pStatus || 'Connecting to sender peer...'}</span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleNewSearch}>
              Cancel
            </button>
          </div>
          <FileInfoSkeleton />
        </>
      )}

      {/* Expired Transfer State */}
      {isExpired && !isLoading && (
        <ExpiredFileCard
          reason={expiredReason}
          customMessage={expiredMessage}
          onNewSearch={handleNewSearch}
        />
      )}

      {/* General Error state */}
      {error && !isLoading && !isExpired && (
        <ErrorAlert
          message={error}
          onRetry={codeInput ? () => handleSearchCode(codeInput) : null}
        />
      )}

      {/* Subtle security indicators when idle */}
      {!fileInfo && !isLoading && !error && !isExpired && !success && (
        <div className="upload-trust-strip animate-in">
          <div className="trust-strip-item">
            <ShieldCheck size={15} className="text-primary" />
            <span>Browser-Based AES-256 Decryption</span>
          </div>
          <div className="trust-strip-item">
            <Radio size={15} className="text-emerald-500" />
            <span>Direct P2P • Zero Server Storage</span>
          </div>
        </div>
      )}

      {/* Active Download Details Card */}
      {fileInfo && !success && (
        <DownloadFileCard
          fileInfo={fileInfo}
          isBurned={false}
          p2pStatus={p2pStatus}
          p2pState={p2pState}
          needsKey={needsKey}
          manualKey={manualKey}
          setManualKey={setManualKey}
          progress={progress}
          isDecrypting={isDecrypting}
          statusMessage={statusMessage}
          onExecuteDownload={executeDownload}
          onCancelDownload={cancelDownload}
          onExpire={expireTransfer}
          onPreviewReady={handlePreviewReady}
        />
      )}

      {/* Successfully Decrypted Files */}
      {success && fileInfo && (
        <DecryptedFilesList
          decryptedFiles={decryptedFiles}
          fileInfo={fileInfo}
          isBurned={false}
          onDownloadSingleFile={downloadSingleFile}
          onDownloadAllFiles={downloadAllFiles}
          onOpenPreview={handleOpenBundlePreview}
          onNewSearch={handleNewSearch}
        />
      )}

      {/* File Preview Modal */}
      <FilePreviewModal
        isOpen={showPreviewModal}
        activePreviewItem={activePreviewItem}
        previewBundleFiles={previewBundleFiles}
        activePreviewIndex={activePreviewIndex}
        mediaLoading={mediaLoading}
        setMediaLoading={setMediaLoading}
        onSelectPreviewFile={handleSelectPreviewFile}
        onClose={closeAndRevokePreview}
        onDownloadAndClose={() => {
          closeAndRevokePreview();
          executeDownload(true);
        }}
      />
    </div>
  );
}

export default DownloadPage;
