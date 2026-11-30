import React from 'react';
import { formatBytes } from '../../utils/format';
import { FileUpload } from '../ui/file-upload';

/**
 * Upload DropZone Component
 * Handles file drag-and-drop area and file input picker triggers (unlimited size & count).
 */
export function DropZone({
  files,
  isDragging,
  totalSelectedSize,
  supportsMultiple,
  fileInputRef,
  onDragOver,
  onDragLeave,
  onDrop,
  onFileSelect
}) {
  return (
    <FileUpload
      fileInputRef={fileInputRef}
      onFileSelect={onFileSelect}
      supportsMultiple={supportsMultiple}
      isDragging={isDragging}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      title={files.length > 0 ? `${files.length} file(s) ready to stream` : 'Drop files to share directly'}
      subtitle={
        files.length > 0
          ? `${formatBytes(totalSelectedSize)} selected • Direct P2P • Zero server storage`
          : 'Any file size • Any file count • End-to-end encrypted P2P'
      }
      buttonText={files.length > 0 ? 'Add more files' : 'Select Files'}
    />
  );
}
