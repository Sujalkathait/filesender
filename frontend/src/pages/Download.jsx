import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Download, ArrowLeft } from 'lucide-react';
import { parseTransferCode, extractKeyFromUrl } from '../crypto';
import { TransferStateMachine, TransferState } from '../stateMachine';
import { PreviewManager } from '../previewManager';
import { useDownload } from '../hooks/useDownload';
import { useP2PSession } from '../hooks/useP2PSession';
import { FileInfoSkeleton } from '../components/Skeletons';
import { ErrorAlert } from '../components/FeedbackStates';

import { CodeSearchInput } from '../components/download/CodeSearchInput';
import { DownloadFileCard } from '../components/download/DownloadFileCard';
import { DecryptedFilesList } from '../components/download/DecryptedFilesList';
import { FilePreviewModal } from '../components/download/FilePreviewModal';
import { ExpiredFileCard } from '../components/download/ExpiredFileCard';
import { QRScannerModal } from '../components/download/QRScannerModal';

/**
 * Download Page Orchestrator Component
 */
function DownloadPage() {
  const { fileId: urlFileId } = useParams();
  const navigate = useNavigate();
  const [stateMachine] = useState(() => new TransferStateMachine(TransferState.IDLE));
  const [codeInput, setCodeInput] = useState(urlFileId || '');

  const searchInFlightRef = useRef(false);
  const lastSearchedCodeRef = useRef(null);

  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [activePreviewItem, setActivePreviewItem] = useState(null);
  const [previewBundleFiles, setPreviewBundleFiles] = useState([]);
  const [activePreviewIndex, setActivePreviewIndex] = useState(0);
  const [mediaLoading, setMediaLoading] = useState(true);

  const previewManagerRef = useRef(null);

  const p2pSession = useP2PSession(stateMachine);
  const { p2pStatus, p2pState, p2pMode, p2pSync, stopP2P } = p2pSession;

  const {
    fileInfo,
    isLoading,
    isDecrypting,
    progress,
    error,
    success,
    isBurned,
    isExpired,
    expiredReason,
    expiredMessage,
    manualKey,
    needsKey,
    decryptedFiles,
    decryptedBlobUrl,
    setManualKey,
    searchCode,
    executeDownload,
    cancelDownload,
    handleTimerExpire,
    downloadSingleFile,
    downloadAllFiles,
    resetDownloadState,
    revokeDecryptedUrl
  } = useDownload(stateMachine, p2pSession);

  useEffect(() => {
    previewManagerRef.current = new PreviewManager({
      onClose: () => {
        setShowPreviewModal(false);
        setActivePreviewItem(null);
      }
    });

    return () => {
      previewManagerRef.current?.cleanup();
    };
  }, []);

  useEffect(() => {
    return () => stopP2P();
  }, [stopP2P]);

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
    previewManagerRef.current?.close();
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

  const handleQrDetected = (rawScanned) => {
    if (!rawScanned) return;
    const val = String(rawScanned).trim();
    const parsed = parseTransferCode(val);
    const codeDisplay = parsed.valid && parsed.fileId
      ? parsed.fileId.toUpperCase()
      : val;
    setCodeInput(codeDisplay);
    handleSearchCode(val, parsed.key);
  };

  const handleNewSearch = () => {
    closeAndRevokePreview();
    revokeDecryptedUrl();
    resetDownloadState();
    stopP2P();
    lastSearchedCodeRef.current = null;
    setCodeInput('');
    stateMachine.transitionTo(TransferState.IDLE);
    if (urlFileId || window.location.search) {
      navigate('/download', { replace: true });
    }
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
      <button type="button" className="btn btn-secondary btn-sm back-btn" onClick={() => navigate('/')}>
        <ArrowLeft size={15} /> Back
      </button>

      <div className="page-header">
        <h2><Download size={20} /> Receive Files</h2>
        <p>Enter the 6-digit code or scan a QR code to decrypt and save.</p>
      </div>

      <CodeSearchInput
        codeInput={codeInput}
        onChangeCodeInput={setCodeInput}
        onSearchCode={handleSearchCode}
        onPasteClipboard={handlePasteClipboard}
        onOpenScanner={() => setShowScannerModal(true)}
        isLoading={isLoading}
        isDecrypting={isDecrypting}
      />

      {isLoading && <FileInfoSkeleton />}

      {isExpired && !isLoading && (
        <ExpiredFileCard
          reason={expiredReason}
          customMessage={expiredMessage}
          onNewSearch={handleNewSearch}
        />
      )}

      {error && !isLoading && !isExpired && (
        <ErrorAlert
          message={error}
          onRetry={codeInput ? () => handleSearchCode(codeInput) : null}
        />
      )}

      {fileInfo && !success && !isExpired && (
        <DownloadFileCard
          fileInfo={fileInfo}
          isBurned={isBurned}
          p2pStatus={p2pStatus}
          p2pState={p2pState}
          p2pMode={p2pMode}
          p2pSync={p2pSync}
          needsKey={needsKey}
          manualKey={manualKey}
          setManualKey={setManualKey}
          progress={progress}
          isDecrypting={isDecrypting}
          onExecuteDownload={executeDownload}
          onCancelDownload={cancelDownload}
          onPreviewReady={handlePreviewReady}
          onExpire={handleTimerExpire}
        />
      )}

      {success && fileInfo && (
        <DecryptedFilesList
          decryptedFiles={decryptedFiles}
          fileInfo={fileInfo}
          isBurned={isBurned}
          decryptedBlobUrl={decryptedBlobUrl}
          onDownloadSingleFile={downloadSingleFile}
          onDownloadAllFiles={downloadAllFiles}
          onOpenPreview={handleOpenBundlePreview}
          onNewSearch={handleNewSearch}
        />
      )}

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

      <QRScannerModal
        isOpen={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onCodeDetected={handleQrDetected}
      />
    </div>
  );
}

export default DownloadPage;
