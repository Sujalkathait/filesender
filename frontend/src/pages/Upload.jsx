import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Upload, ArrowLeft, Lock, Trash2, Radio, Info } from 'lucide-react';
import { copyToClipboard } from '../crypto';
import { TransferStateMachine, TransferState } from '../stateMachine';
import { detectFileType } from '../utils/fileType';
import { isValidExpirySeconds } from '../utils/expiry';
import { useFileUpload } from '../hooks/useFileUpload';
import { useEncryptAndSend } from '../hooks/useEncryptAndSend';
import { useP2PSession } from '../hooks/useP2PSession';
import { api } from '../services/api';
import { updateTransferInHistory } from '../services/transferHistory';
import { ErrorAlert } from '../components/FeedbackStates';

import { DropZone } from '../components/upload/DropZone';
import { SingleFileCard } from '../components/upload/SingleFileCard';
import { TransferQueueList } from '../components/upload/TransferQueueList';
import { CapacityBar } from '../components/upload/CapacityBar';
import { VaultSettings } from '../components/upload/VaultSettings';
import { TransferProgress } from '../components/upload/TransferProgress';
import { TransferConfirmModal } from '../components/upload/TransferConfirmModal';
import { LocalFilePreviewModal } from '../components/upload/LocalFilePreviewModal';
import { FeatureGuideModal } from '../components/upload/FeatureGuideModal';
import { ShareResultCard } from '../components/upload/ShareResultCard';
import { SenderHistoryDashboard } from '../components/upload/SenderHistoryDashboard';
import { QRCodeModal } from '../components/upload/QRCodeModal';
import { Spinner } from '../components/ui/spinner';

/**
 * Upload Page Orchestrator Component
 * Enforces mandatory expiry selection before sending and orchestrates Cloud Relay / Direct P2P transfers.
 */
function UploadPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [stateMachine] = useState(() => new TransferStateMachine(TransferState.IDLE));
  const [statusMessage, setStatusMessage] = useState('Ready');
  const [copied, setCopied] = useState(false);

  const [showAdvancedDetails, setShowAdvancedDetails] = useState(false);
  const [showCustomOverride, setShowCustomOverride] = useState(false);

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);

  const burnOnRead = true;
  const maxDownloads = 1;
  // Mandatory expiry starts unselected; Send stays disabled until user selects one of 7 valid durations.
  const [expirySeconds, setExpirySeconds] = useState(null);

  const [useP2P, setUseP2P] = useState(() => {
    const mode = searchParams.get('mode');
    return mode === 'p2p' || searchParams.get('nearby') === '1';
  });
  const [p2pResult, setP2pResult] = useState(null);
  const [p2pShareUrl, setP2pShareUrl] = useState('');
  const [p2pError, setP2pError] = useState(null);
  const [signalingTransport, setSignalingTransport] = useState('socketio');
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [qrModalItem, setQrModalItem] = useState(null);

  const [previewFile, setPreviewFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [previewText, setPreviewText] = useState(null);

  const fileInputRef = useRef(null);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const {
    files,
    isDragging,
    error: fileError,
    setError: setFileError,
    totalSelectedSize,
    isOverLimit,
    batchAnalysis,
    singleFileOptimization,
    customSettings,
    isSmartOptimized,
    updateCustomSettings,
    resetToSmartDefaults,
    addFiles,
    removeFile,
    clearFiles,
    handleDragOver,
    handleDragLeave,
    handleDrop
  } = useFileUpload(stateMachine);

  const {
    progress,
    result,
    shareUrl,
    error: sendError,
    sendFiles,
    cancelTransfer,
    resetSendState
  } = useEncryptAndSend(stateMachine);

  const {
    p2pStatus,
    p2pState,
    p2pMode,
    p2pProgress,
    p2pSync,
    startP2PSender,
    stopP2P
  } = useP2PSession(stateMachine);

  const activeResult = p2pResult || result;
  const activeShareUrl = p2pShareUrl || shareUrl;
  const error = fileError || p2pError || sendError;
  const hasValidExpiry = isValidExpirySeconds(expirySeconds);
  const canSend = files.length > 0 && !isOverLimit && !isTransferring && hasValidExpiry;
  const supportsMultiple = typeof document !== 'undefined' && 'multiple' in document.createElement('input');

  useEffect(() => {
    stateMachine.onStateChange = ({ userMessage }) => {
      setStatusMessage(userMessage);
    };
  }, [stateMachine]);

  useEffect(() => {
    const mode = searchParams.get('mode');
    if (mode === 'p2p' || searchParams.get('nearby') === '1') {
      setUseP2P(true);
    }
  }, [searchParams]);

  useEffect(() => {
    let active = true;
    api.networkInfo().then((info) => {
      if (active && info?.signaling_transport) {
        setSignalingTransport(info.signaling_transport);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setP2pError(null);
  }, [useP2P, expirySeconds, files.length]);

  useEffect(() => {
    return () => stopP2P();
  }, [stopP2P]);

  const handleFileSelect = (e) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (selectedFiles.length > 0) {
      addFiles(selectedFiles);
    }
    e.target.value = '';
  };

  const openConfirmation = () => {
    if (!canSend) {
      if (files.length > 0 && !hasValidExpiry) {
        setFileError('Select an expiry duration (15s to 3 min) before sending.');
      }
      return;
    }
    setFileError(null);
    stateMachine.transitionTo(TransferState.VALIDATE);
    setShowConfirmModal(true);
  };

  const handleConfirmedSend = async () => {
    if (!hasValidExpiry) {
      setFileError('Select an expiry duration (15s to 3 min) before sending.');
      setShowConfirmModal(false);
      return;
    }
    const expirySecs = Number(expirySeconds);
    setShowConfirmModal(false);
    setIsTransferring(true);
    setP2pError(null);
    setFileError(null);
    try {
      if (useP2P) {
        try {
          const { resultPayload, shareUrl: p2pUrl } = await startP2PSender({
            files,
            expirySeconds: expirySecs,
            totalSelectedSize
          });
          setP2pResult(resultPayload);
          setP2pShareUrl(p2pUrl);
        } catch (p2pErr) {
          const msg = String(p2pErr?.message || '');
          const isSignalingHostErr =
            msg.toLowerCase().includes('signaling') ||
            msg.toLowerCase().includes('unavailable') ||
            msg.toLowerCase().includes('failed to fetch') ||
            msg.toLowerCase().includes('network');
          if (isSignalingHostErr) {
            // Auto-fallback to Encrypted Cloud Relay so sender is never trapped in a Retry loop
            setUseP2P(false);
            setStatusMessage('Direct P2P signaling unavailable; delivering via Encrypted Cloud Relay...');
            await sendFiles({
              files,
              burnOnRead,
              expirySeconds: expirySecs,
              maxDownloads,
              totalSelectedSize,
              customSettings
            });
          } else {
            throw p2pErr;
          }
        }
      } else {
        await sendFiles({
          files,
          burnOnRead,
          expirySeconds: expirySecs,
          maxDownloads,
          totalSelectedSize,
          customSettings
        });
      }
    } catch (err) {
      setP2pError(err?.message || 'Could not start transfer.');
      stateMachine.transitionTo(TransferState.FAILED);
    } finally {
      setIsTransferring(false);
    }
  };

  const handleCopyCode = async () => {
    if (!activeResult) return;
    await copyToClipboard(activeResult.transferCode);
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleClearAll = () => {
    clearFiles();
    resetSendState();
    stopP2P();
    setP2pResult(null);
    setP2pShareUrl('');
    setP2pError(null);
    setCopied(false);
    setExpirySeconds(null);
    setIsTransferring(false);
    setShowAdvancedDetails(false);
    setShowCustomOverride(false);
    stateMachine.transitionTo(TransferState.IDLE);
  };

  const handleOpenLocalPreview = (fileObj) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewFile(fileObj);
    const detection = detectFileType(fileObj.name, fileObj.type);

    if (
      detection.category === 'image' ||
      detection.category === 'video' ||
      detection.category === 'audio' ||
      detection.category === 'pdf'
    ) {
      const url = URL.createObjectURL(fileObj);
      setPreviewUrl(url);
      setPreviewText(null);
    } else if (detection.category === 'text' || fileObj.size <= 10 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        const textResult = reader.result;
        if (typeof textResult === 'string') {
          const sample = textResult.slice(0, 1000);
          const nonPrintableCount = (sample.match(/[\x00-\x08\x0E-\x1F]/g) || []).length;
          if (detection.category === 'text' || nonPrintableCount / (sample.length || 1) < 0.05) {
            setPreviewText(textResult);
            setPreviewUrl(null);
            return;
          }
        }
        setPreviewUrl(null);
        setPreviewText(null);
      };
      reader.onerror = () => {
        setPreviewUrl(null);
        setPreviewText(null);
      };
      reader.readAsText(fileObj);
    } else {
      setPreviewUrl(null);
      setPreviewText(null);
    }
  };

  const handleCloseLocalPreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewFile(null);
    setPreviewUrl(null);
    setPreviewText(null);
  };

  const currentOpt =
    singleFileOptimization || (batchAnalysis.files.length > 0 ? batchAnalysis.files[0] : null);

  return (
    <div className="page-container upload-page-container animate-in">
      <button type="button" className="btn btn-secondary btn-sm back-btn" onClick={() => navigate('/')}>
        <ArrowLeft size={15} /> Back
      </button>

      <div className="upload-split-layout">
        <div className="upload-main-col">
          <div className="page-header">
            <h2>
              <Upload size={20} />
              <span>Send Files</span>
            </h2>
            <p>Client-side AES-256-GCM encryption up to 1 GB &amp; 20 files.</p>
          </div>

          <div className="wizard-steps" role="navigation" aria-label="Transfer Steps">
            <div className={`step ${files.length === 0 && !activeResult ? 'active' : 'completed'}`}>
              <span className="step-num">1</span>
              <span className="step-label">Select</span>
            </div>
            <div className="step-line" />
            <div className={`step ${files.length > 0 && !activeResult ? 'active' : activeResult ? 'completed' : ''}`}>
              <span className="step-num">2</span>
              <span className="step-label">Expiry &amp; Send</span>
            </div>
            <div className="step-line" />
            <div className={`step ${activeResult ? 'active completed' : ''}`}>
              <span className="step-num">3</span>
              <span className="step-label">Share</span>
            </div>
          </div>

          {!activeResult && (
            <div className="send-instructions-card" role="region" aria-label="Send File Instructions">
              <div className="send-instructions-header">
                <Info size={14} className="text-primary shrink-0" />
                <span>How to Send</span>
              </div>
              <ol className="send-instructions-list">
                <li><strong>Pick files:</strong> Up to 20 files (1 GB max), encrypted locally before upload.</li>
                <li><strong>Set expiry:</strong> Pick Cloud Relay or Direct P2P and choose a 15s–3 min countdown.</li>
                <li><strong>Share &amp; track:</strong> Share the 6-digit code or link; your own history stays visible on the side.</li>
              </ol>
            </div>
          )}

      {!activeResult && (
        <>
          <DropZone
            files={files}
            isDragging={isDragging}
            totalSelectedSize={totalSelectedSize}
            supportsMultiple={supportsMultiple}
            fileInputRef={fileInputRef}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onFileSelect={handleFileSelect}
          />

          {files.length > 0 && (
            <div className="file-info animate-in">
              <div className="file-section-header">
                <div className="file-section-title-wrap">
                  <h4 className="file-section-heading">
                    {files.length === 1 ? 'Selected File' : `Queue (${files.length} files)`}
                  </h4>
                  <span className={`smart-badge-pill ${!isSmartOptimized ? 'badge-custom' : ''}`}>
                    {isSmartOptimized ? 'Smart Optimized' : 'Custom'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearAll}
                  disabled={isTransferring}
                >
                  <Trash2 size={13} /> Clear
                </button>
              </div>

              {files.length === 1 && currentOpt && (
                <SingleFileCard
                  file={files[0]}
                  currentOpt={currentOpt}
                  isTransferring={isTransferring}
                  showAdvancedDetails={showAdvancedDetails}
                  setShowAdvancedDetails={setShowAdvancedDetails}
                  showCustomOverride={showCustomOverride}
                  setShowCustomOverride={setShowCustomOverride}
                  customSettings={customSettings}
                  updateCustomSettings={updateCustomSettings}
                  resetToSmartDefaults={resetToSmartDefaults}
                  onOpenPreview={handleOpenLocalPreview}
                  onRemoveFile={() => removeFile(0)}
                />
              )}

              {files.length > 1 && (
                <TransferQueueList
                  files={files}
                  totalSelectedSize={totalSelectedSize}
                  batchAnalysis={batchAnalysis}
                  isTransferring={isTransferring}
                  showAdvancedDetails={showAdvancedDetails}
                  setShowAdvancedDetails={setShowAdvancedDetails}
                  onOpenPreview={handleOpenLocalPreview}
                  onRemoveFile={removeFile}
                />
              )}

              <CapacityBar
                totalSelectedSize={totalSelectedSize}
                isOverLimit={isOverLimit}
              />

              <VaultSettings
                useP2P={useP2P}
                setUseP2P={(val) => {
                  setUseP2P(val);
                  setP2pError(null);
                }}
                expirySeconds={expirySeconds}
                setExpirySeconds={(val) => {
                  setExpirySeconds(val);
                  if (fileError) setFileError(null);
                }}
                isTransferring={isTransferring}
                onOpenGuide={() => setShowGuideModal(true)}
                signalingTransport={signalingTransport}
              />

              <TransferProgress
                progress={progress}
                files={files}
                totalSelectedSize={totalSelectedSize}
                statusMessage={statusMessage}
              />

              <div className="send-action-wrap">
                <button
                  type="button"
                  onClick={openConfirmation}
                  disabled={!canSend}
                  aria-busy={isTransferring}
                  data-testid="send-submit-btn"
                  className={`btn btn-primary btn-lg full-width ${isTransferring ? 'btn-please-wait' : ''}`}
                >
                  {isTransferring ? (
                    <>
                      <Spinner size={18} className="text-white" /> Encrypting &amp; Sending...
                    </>
                  ) : !hasValidExpiry ? (
                    <>
                      <Lock size={17} /> Select Expiry to Send
                    </>
                  ) : useP2P ? (
                    <>
                      <Radio size={17} /> {files.length > 1 ? `Send Direct P2P (${files.length} files)` : 'Send via Direct P2P'}
                    </>
                  ) : (
                    <>
                      <Lock size={17} /> {files.length > 1 ? `Encrypt & Send (${files.length} files)` : 'Encrypt & Send'}
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {error && !isTransferring && (
        <div style={{ marginBottom: 16 }}>
          <ErrorAlert
            message={error}
            actionText={
              isOverLimit
                ? 'Clear Files'
                : p2pError && useP2P
                ? 'Switch to Cloud Relay'
                : hasValidExpiry && !p2pError
                ? 'Retry'
                : null
            }
            onAction={
              isOverLimit
                ? handleClearAll
                : p2pError && useP2P
                ? () => {
                    setUseP2P(false);
                    setP2pError(null);
                    setFileError(null);
                  }
                : hasValidExpiry && !p2pError
                ? openConfirmation
                : null
            }
          />
        </div>
      )}

      <TransferConfirmModal
        isOpen={showConfirmModal}
        onClose={() => setShowConfirmModal(false)}
        onConfirm={handleConfirmedSend}
        files={files}
        totalSelectedSize={totalSelectedSize}
        isSmartOptimized={isSmartOptimized}
        currentOpt={currentOpt}
        expirySeconds={expirySeconds}
        useP2P={useP2P}
      />

      <LocalFilePreviewModal
        previewFile={previewFile}
        previewUrl={previewUrl}
        previewText={previewText}
        onClose={handleCloseLocalPreview}
      />

      <FeatureGuideModal
        isOpen={showGuideModal}
        onClose={() => setShowGuideModal(false)}
      />

      {activeResult && (
        <ShareResultCard
          result={activeResult}
          shareUrl={activeShareUrl}
          copied={copied}
          onCopy={handleCopyCode}
          onNewUpload={handleClearAll}
          onCancel={async () => {
            if (activeResult.isP2P) {
              stopP2P();
              if (activeResult.fileId) {
                updateTransferInHistory(activeResult.fileId, { status: 'cancelled' });
                try {
                  window.dispatchEvent(new CustomEvent('fs:history-updated'));
                } catch (_) {}
              }
              handleClearAll();
              return;
            }
            setIsCancelling(true);
            try {
              const ok = await cancelTransfer();
              if (ok) handleClearAll();
            } finally {
              setIsCancelling(false);
            }
          }}
          isCancelling={isCancelling}
          onPreviewFile={files.length > 0 ? () => handleOpenLocalPreview(files[0]) : null}
          p2pState={p2pState}
          p2pStatus={p2pStatus}
          p2pMode={p2pMode}
          p2pProgress={p2pProgress}
          p2pSync={p2pSync}
        />
      )}
        </div>

        <aside className="upload-history-col" aria-label="Your Sent History Side Panel">
          <SenderHistoryDashboard
            sidebar={true}
            alwaysShow={true}
            activeTransferId={activeResult?.fileId}
            onSelectTransferForQR={(item) => setQrModalItem(item)}
            onTransferCancelled={(fileId) => {
              if (activeResult?.fileId === fileId) {
                handleClearAll();
              }
            }}
          />
        </aside>
      </div>

      <QRCodeModal
        isOpen={Boolean(qrModalItem)}
        onClose={() => setQrModalItem(null)}
        transferCode={qrModalItem?.transferCode || qrModalItem?.fileId}
        shareUrl={qrModalItem?.shareUrl}
        fileName={qrModalItem?.fileName}
      />
    </div>
  );
}

export default UploadPage;
