import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Upload, ArrowLeft, Lock, Trash2, ShieldCheck, Flame, Radio } from 'lucide-react';
import { copyToClipboard } from '../crypto';
import { TransferStateMachine, TransferState } from '../stateMachine';
import { detectFileType } from '../utils/fileType';
import { useFileUpload } from '../hooks/useFileUpload';
import { useEncryptAndSend } from '../hooks/useEncryptAndSend';
import { useP2PSession } from '../hooks/useP2PSession';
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
 * Primary Responsibility: Manage state for upload workflows, orchestrating file selection, options, modals, upload progression, and sender history dashboard.
 */
function UploadPage() {
  const navigate = useNavigate();
  const [stateMachine] = useState(() => new TransferStateMachine(TransferState.IDLE));
  const [statusMessage, setStatusMessage] = useState('Ready');
  const [copied, setCopied] = useState(false);
  const [ttlSeconds, setTtlSeconds] = useState(0);

  // Advanced Details & Custom Settings state
  const [showAdvancedDetails, setShowAdvancedDetails] = useState(false);
  const [showCustomOverride, setShowCustomOverride] = useState(false);

  // Modals
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [qrModalItem, setQrModalItem] = useState(null);

  // Sender File Preview State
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

  // Custom Hooks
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

  const p2pSession = useP2PSession();
  const { p2pState, stopP2P } = p2pSession;
  const isTransferring = p2pState === 'transferring';

  const {
    progress,
    result,
    shareUrl,
    error: sendError,
    sendFiles,
    cancelTransfer,
    resetSendState
  } = useEncryptAndSend(stateMachine, p2pSession);

  const error = fileError || sendError;
  const supportsMultiple = typeof document !== 'undefined' && 'multiple' in document.createElement('input');

  useEffect(() => {
    stateMachine.onStateChange = ({ userMessage }) => {
      setStatusMessage(userMessage);
    };
  }, [stateMachine]);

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
    if (files.length === 0 || isOverLimit || isTransferring) return;
    setFileError(null);
    stateMachine.transitionTo(TransferState.VALIDATE);
    setShowConfirmModal(true);
  };

  const handleConfirmedSend = async () => {
    setShowConfirmModal(false);
    await sendFiles({
      files,
      totalSelectedSize,
      customSettings,
      ttlSeconds
    });
  };

  const handleCopyCode = async () => {
    if (!result) return;
    await copyToClipboard(result.transferCode);
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleClearAll = () => {
    clearFiles();
    resetSendState();
    stopP2P();
    setCopied(false);
    setTtlSeconds(0);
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
    <div className="page-container animate-in">
      <button className="btn btn-secondary btn-sm back-btn" onClick={() => navigate('/')}>
        <ArrowLeft size={15} /> Back to Home
      </button>

      <div className="page-header">
        <h2 className="flex items-center gap-2">
          <Upload size={22} />
          <span>Send Files</span>
        </h2>
        <p>Select your file(s) below to open an end-to-end encrypted direct P2P transfer.</p>
      </div>

      <div className="wizard-steps" role="navigation" aria-label="Transfer Steps">
        <div className={`step ${files.length === 0 && !result ? 'active' : 'completed'}`}>
          <span className="step-num">1</span>
          <span className="step-label">Select Files</span>
        </div>
        <div className="step-line"></div>
        <div className={`step ${files.length > 0 && !result ? 'active' : result ? 'completed' : ''}`}>
          <span className="step-num">2</span>
          <span className="step-label">Options &amp; Send</span>
        </div>
        <div className="step-line"></div>
        <div className={`step ${result ? 'active completed' : ''}`}>
          <span className="step-num">3</span>
          <span className="step-label">Share Code</span>
        </div>
      </div>

      {!result && (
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

          {files.length === 0 && (
            <div className="upload-trust-strip animate-in">
              <div className="trust-strip-item">
                <ShieldCheck size={15} className="text-primary" />
                <span>Zero Server Storage</span>
              </div>
              <div className="trust-strip-item">
                <Flame size={15} className="text-amber-500" />
                <span>No Size or Time Limit</span>
              </div>
              <div className="trust-strip-item">
                <Radio size={15} className="text-emerald-500" />
                <span>Direct P2P AES-256</span>
              </div>
            </div>
          )}

          {files.length > 0 && (
            <div className="file-info animate-in">
              <div className="file-section-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <h4 className="file-section-heading" style={{ marginBottom: 0 }}>
                    {files.length === 1 ? 'Selected File' : `Transfer Queue (${files.length} files)`}
                  </h4>
                  {isSmartOptimized ? (
                    <span className="smart-badge-pill">
                      ✓ Smart Optimized
                    </span>
                  ) : (
                    <span className="smart-badge-pill badge-custom">
                      ⚙ Custom Configuration
                    </span>
                  )}
                </div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={handleClearAll}
                  disabled={isTransferring}
                >
                  <Trash2 size={13} className="mr-2" /> Clear All
                </button>
              </div>

              {/* Single File Card */}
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

              {/* Multiple Files Card & Queue Table */}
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
                ttlSeconds={ttlSeconds}
                onChangeTtl={setTtlSeconds}
                onOpenGuide={() => setShowGuideModal(true)}
              />

              <TransferProgress
                progress={progress}
                files={files}
                totalSelectedSize={totalSelectedSize}
                statusMessage={statusMessage}
              />

              <div style={{ marginTop: 20 }}>
                <button
                  onClick={openConfirmation}
                  disabled={isTransferring || isOverLimit || files.length === 0}
                  aria-busy={isTransferring}
                  className={`btn btn-primary btn-lg full-width ${isTransferring ? 'btn-please-wait' : ''}`}
                >
                  {isTransferring ? (
                    <>
                      <Spinner size={18} className="mr-2 text-white" /> Please Wait
                    </>
                  ) : (
                    <>
                      <Lock size={18} className="mr-2" /> {files.length > 1 ? `Send All (${files.length} files)` : 'Send File'}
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
            actionText={isOverLimit ? 'Clear Files' : 'Retry'}
            onAction={isOverLimit ? handleClearAll : openConfirmation}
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
        ttlSeconds={ttlSeconds}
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

      {result && (
        <>
          {progress && (
            <TransferProgress
              progress={progress}
              files={files}
              totalSelectedSize={totalSelectedSize}
              statusMessage={statusMessage}
            />
          )}
          <ShareResultCard
            result={result}
            shareUrl={shareUrl}
            copied={copied}
            onCopy={handleCopyCode}
            onNewUpload={handleClearAll}
            onCancel={async () => {
              const ok = await cancelTransfer();
              if (ok) handleClearAll();
            }}
            isCancelling={false}
            onPreviewFile={files.length > 0 ? () => handleOpenLocalPreview(files[0]) : null}
            p2pState={p2pState}
          />
        </>
      )}

      {/* Sender History Dashboard */}
      <SenderHistoryDashboard
        activeTransferId={result?.fileId}
        onSelectTransferForQR={(item) => setQrModalItem(item)}
      />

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
