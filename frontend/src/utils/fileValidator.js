/**
 * File Selection & Size Validator
 * Primary Responsibility: Enforce single-file and batch size limits against transfer capacities.
 */

import { SmartTransferOptimizer, MAX_FILE_SIZE_BYTES } from '../services/smartTransferOptimizer.js';

export const MAX_TOTAL_TRANSFER_SIZE = Infinity; // Unlimited for P2P
export const MAX_FILES_PER_TRANSFER = Infinity; // Unlimited file count

/**
 * Validate a selection of files (unlimited size and count for P2P streaming).
 */
export function validateFiles(files, maxTotalLimit = MAX_TOTAL_TRANSFER_SIZE, maxFilesLimit = MAX_FILES_PER_TRANSFER) {
  const fileArray = Array.from(files || []);
  if (fileArray.length === 0) {
    return { valid: false, totalSize: 0, error: 'No files selected', files: [] };
  }

  if (Number.isFinite(maxFilesLimit) && maxFilesLimit > 0 && fileArray.length > maxFilesLimit) {
    return {
      valid: false,
      totalSize: 0,
      error: `Maximum of ${maxFilesLimit} files allowed per transfer (selected ${fileArray.length} files).`,
      files: fileArray
    };
  }

  let totalSize = 0;
  for (const f of fileArray) {
    const size = f.size || 0;
    if (size < 0) {
      return { valid: false, totalSize, error: `Invalid file size for ${f.name}`, files: [] };
    }

    const singleValidation = SmartTransferOptimizer.validateFile(f);
    if (!singleValidation.valid) {
      return {
        valid: false,
        totalSize: totalSize + size,
        error: singleValidation.error,
        code: singleValidation.code,
        rejectedFile: f,
        files: fileArray
      };
    }

    totalSize += size;
  }

  if (Number.isFinite(maxTotalLimit) && maxTotalLimit > 0 && totalSize > maxTotalLimit) {
    const sizeGB = (totalSize / (1024 * 1024 * 1024)).toFixed(2);
    return {
      valid: false,
      totalSize,
      error: `Total file size (${sizeGB} GB) exceeds maximum allowed limit.`,
      files: fileArray
    };
  }

  return {
    valid: true,
    totalSize,
    error: null,
    files: fileArray
  };
}
