import React from 'react';
import {
  Check, Eye, Download, Flame, RotateCcw, FileText, Archive
} from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { FileCategoryIcon } from '../common/FileCategoryIcon';

/**
 * DecryptedFilesList Component
 * Clean decrypted summary with single-file or multi-file ZIP save and Burn-after-read confirmation.
 */
export function DecryptedFilesList({
  decryptedFiles,
  fileInfo,
  isBurned,
  decryptedBlobUrl,
  onDownloadSingleFile,
  onDownloadAllFiles,
  onOpenPreview,
  onNewSearch
}) {
  return (
    <div className="success-section animate-in">
      <div className="success-icon-container">
        <Check size={26} />
      </div>
      <h3>Transfer Decrypted</h3>

      {decryptedFiles.length > 1 ? (
        <div className="unpacked-files-container">
          <div className="unpacked-header">
            <h4 className="unpacked-title">Files ({decryptedFiles.length})</h4>
            <button type="button" className="btn btn-primary btn-sm" onClick={onDownloadAllFiles}>
              <Archive size={14} /> Save All (.zip)
            </button>
          </div>

          <div className="unpacked-files-list">
            {decryptedFiles.map((file, idx) => (
              <div key={idx} className="file-item">
                <div className="file-item-left">
                  <div className="file-icon file-icon--success">
                    <FileCategoryIcon fileName={file.name} mimeType={file.type} size={18} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="file-item-name">{file.name}</div>
                    <div className="file-item-size">{formatBytes(file.size)}</div>
                  </div>
                </div>

                <div className="file-row-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onOpenPreview(file, idx)}
                    aria-label={`Preview ${file.name}`}
                  >
                    <Eye size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onDownloadSingleFile(file)}
                    aria-label={`Save ${file.name}`}
                  >
                    <Download size={13} /> Save
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="success-file-box">
          <div className="success-file-details">
            <div className="file-icon file-icon--success">
              <FileText size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <strong className="success-file-name">
                {decryptedFiles[0]?.name || fileInfo?.original_name}
              </strong>
              <span className="success-file-size">
                {formatBytes(decryptedFiles[0]?.size || fileInfo?.original_size)}
              </span>
            </div>
          </div>
        </div>
      )}

      {isBurned && (
        <div className="burn-banner">
          <Flame size={18} className="burn-icon" />
          <div>
            <strong className="burn-title">Burn After Read Complete</strong>
            <span className="burn-copy">Permanently deleted after transfer completion.</span>
          </div>
        </div>
      )}

      {decryptedFiles.length <= 1 && decryptedBlobUrl && (
        <a
          href={decryptedBlobUrl}
          download={decryptedFiles[0]?.name || fileInfo?.original_name}
          className="btn btn-primary btn-lg full-width success-download-link"
        >
          <Download size={17} /> Save Again
        </a>
      )}

      <button type="button" className="btn btn-secondary button-block" onClick={onNewSearch}>
        <RotateCcw size={15} /> Receive Another File
      </button>
    </div>
  );
}
