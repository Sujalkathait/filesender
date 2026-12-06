/**
 * API client for the Flask backend.
 * Uses native fetch and XMLHttpRequest for upload progress tracking.
 * Includes chunked resumable upload with automatic exponential-backoff retry and AbortSignal support.
 */

import { getOrCreateClientId } from '../utils/clientId';

const API_URL = import.meta.env.VITE_API_URL || '';
const CHUNK_UPLOAD_SIZE = 2.5 * 1024 * 1024; // 2.5 MB safe slices (well within Vercel's 4.5 MB limit)

function isTransientError(err) {
  if (!err || err.name === 'AbortError' || err.aborted) return false;
  const status = err.status;
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return false;
  }
  return !status || status >= 500 || status === 408 || status === 429;
}

async function sleepWithSignal(ms, signal) {
  if (signal?.aborted) {
    const err = new Error('Operation cancelled');
    err.name = 'AbortError';
    throw err;
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Operation cancelled');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function retryAsync(fn, { maxRetries = 3, baseDelayMs = 600, signal = null } = {}) {
  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      const err = new Error('Operation cancelled');
      err.name = 'AbortError';
      throw err;
    }
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= maxRetries || !isTransientError(err)) {
        throw err;
      }
      attempt += 1;
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await sleepWithSignal(delay, signal);
    }
  }
}

async function parseResponse(response) {
  if (!response.ok) {
    let detail = null;
    try {
      const json = await response.json();
      detail = json.detail;
    } catch (_) {}
    const err = new Error(detail || `Request failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function getJson(path, headers = {}, signal = null) {
  const clientId = getOrCreateClientId();
  const response = await fetch(`${API_URL}${path}`, {
    headers: {
      Accept: 'application/json',
      'X-Client-ID': clientId,
      ...headers
    },
    signal: signal || undefined,
  });
  return parseResponse(response);
}

async function postJson(path, data = {}, headers = {}, signal = null) {
  const clientId = getOrCreateClientId();
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Client-ID': clientId,
      ...headers
    },
    body: JSON.stringify(data),
    signal: signal || undefined,
  });
  return parseResponse(response);
}

/**
 * Upload a FormData body with real upload progress via XMLHttpRequest and abort support.
 */
function uploadFormData(path, formData, onProgress, method = 'POST', signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Upload cancelled');
      err.name = 'AbortError';
      reject(err);
      return;
    }

    let currentXhr = null;
    const onAbort = () => {
      try { currentXhr?.abort(); } catch (_) {}
      const err = new Error('Upload cancelled');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    const doUpload = (urlPath, isRetry = false) => {
      const xhr = new XMLHttpRequest();
      currentXhr = xhr;
      xhr.open(method, `${API_URL}${urlPath}`);
      try {
        xhr.setRequestHeader('X-Client-ID', getOrCreateClientId());
      } catch (_) {}

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          onProgress({ loaded: e.loaded, total: e.total, percent: Math.round((e.loaded / e.total) * 100) });
        }
      };

      xhr.onload = () => {
        let body = null;
        try { body = JSON.parse(xhr.responseText || 'null'); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) {
          cleanup();
          resolve(body);
        } else if (!isRetry && (xhr.status === 405 || xhr.status === 404)) {
          const altPath = urlPath.startsWith('/api') ? urlPath.replace(/^\/api/, '') : `/api${urlPath}`;
          doUpload(altPath, true);
        } else {
          cleanup();
          const err = new Error((body && body.detail) || `Upload failed (${xhr.status})`);
          err.status = xhr.status;
          err.body = body;
          reject(err);
        }
      };
      xhr.onerror = () => {
        cleanup();
        reject(new Error('Network error during upload'));
      };
      xhr.onabort = () => {
        cleanup();
        const err = new Error('Upload aborted');
        err.name = 'AbortError';
        reject(err);
      };
      xhr.send(formData);
    };

    doUpload(path);
  });
}

/**
 * Upload an encrypted file blob with automatic retry & chunk-level resumption.
 */
async function uploadFileSmart(fileBlob, metadata, onProgress, { signal = null } = {}) {
  if (fileBlob.size <= 4 * 1024 * 1024) {
    return retryAsync(() => {
      const formData = new FormData();
      formData.append('file', fileBlob, metadata.filename || 'file.encrypted');
      for (const [k, v] of Object.entries(metadata)) {
        if (v !== undefined && v !== null && k !== 'filename') {
          formData.append(k, String(v));
        }
      }
      return uploadFormData('/api/v1/files', formData, onProgress, 'POST', signal);
    }, { maxRetries: 2, signal });
  }

  // Multi-chunk resumable upload pipeline for large files
  const totalSize = fileBlob.size;
  const totalChunks = Math.ceil(totalSize / CHUNK_UPLOAD_SIZE);

  // 1. Initialize session (retried if transient error)
  const initRes = await retryAsync(() => postJson('/api/v1/transfers', {
    ...metadata,
    total_chunks: totalChunks,
    original_size: metadata.original_size || totalSize
  }, {}, signal), { maxRetries: 2, signal });

  const { file_id, transfer_id, owner_token } = initRes;
  let uploadedBytes = 0;

  // 2. Upload chunks with automatic per-chunk retry (resumes at failed chunk without restarting)
  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * CHUNK_UPLOAD_SIZE;
    const end = Math.min(totalSize, start + CHUNK_UPLOAD_SIZE);
    const chunkBlob = fileBlob.slice(start, end);

    await retryAsync(() => {
      const chunkForm = new FormData();
      chunkForm.append('chunk', chunkBlob, `chunk_${idx}.bin`);
      chunkForm.append('file_id', file_id);
      chunkForm.append('total_chunks', String(totalChunks));

      return uploadFormData(
        `/api/v1/transfers/${encodeURIComponent(transfer_id)}/chunks/${idx}`,
        chunkForm,
        (p) => {
          if (onProgress) {
            const currentTotalLoaded = uploadedBytes + p.loaded;
            onProgress({
              loaded: currentTotalLoaded,
              total: totalSize,
              percent: Math.min(99, Math.round((currentTotalLoaded / totalSize) * 100))
            });
          }
        },
        'PUT',
        signal
      );
    }, { maxRetries: 3, baseDelayMs: 700, signal });

    uploadedBytes += (end - start);
  }

  // 3. Complete and assemble
  const completeRes = await retryAsync(() => postJson(
    `/api/v1/transfers/${encodeURIComponent(transfer_id)}/complete`,
    { file_id, total_chunks: totalChunks, owner_token },
    {},
    signal
  ), { maxRetries: 2, signal });

  if (onProgress) {
    onProgress({ loaded: totalSize, total: totalSize, percent: 100 });
  }

  return completeRes;
}

/** Fetch the encrypted blob with progress, automatic retry on transient failure, and abort support. */
async function downloadBlob(fileId, { preview = false, onProgress, proof, signal = null } = {}) {
  return retryAsync(async () => {
    const params = new URLSearchParams();
    if (preview) params.set('preview', '1');
    const qs = params.toString();
    const headers = { Accept: 'application/octet-stream' };
    if (proof) headers['X-Access-Proof'] = proof;
    headers['X-Client-ID'] = getOrCreateClientId();

    const response = await fetch(
      `${API_URL}/api/v1/files/${encodeURIComponent(fileId)}/content${qs ? `?${qs}` : ''}`,
      { headers, signal: signal || undefined }
    );

    if (!response.ok) {
      let detail = null;
      try {
        const json = await response.json();
        detail = json.detail;
      } catch (_) {}
      const err = new Error(detail || `Download failed (${response.status})`);
      err.status = response.status;
      throw err;
    }

    const contentLength = Number(response.headers.get('Content-Length') || 0);
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (onProgress && contentLength > 0) {
        onProgress(received, contentLength);
      }
    }

    if (contentLength > 0 && received < contentLength) {
      throw new Error('Download stream interrupted before completion');
    }

    const rawPrevRemain = response.headers.get('X-Previews-Remaining');
    const rawDownRemain = response.headers.get('X-Downloads-Remaining');

    return {
      blob: new Blob(chunks),
      headers: {
        isBurn: response.headers.get('X-Burn-On-Read') === '1',
        compressed: response.headers.get('X-Compressed'),
        checksum: response.headers.get('X-Checksum') || '',
        iv: response.headers.get('X-IV'),
        salt: response.headers.get('X-Salt'),
        wrappedKey: response.headers.get('X-Wrapped-Key'),
        wrapIV: response.headers.get('X-Wrap-IV'),
        previewCount: Number(response.headers.get('X-Preview-Count') || 0),
        previewsRemaining: rawPrevRemain !== null ? Number(rawPrevRemain) : null,
        downloadCount: Number(response.headers.get('X-Download-Count') || 0),
        downloadsRemaining: rawDownRemain !== null && rawDownRemain !== '' ? Number(rawDownRemain) : null,
      },
    };
  }, { maxRetries: 2, baseDelayMs: 600, signal });
}

export const api = {
  health: () => getJson('/api/v1/system/health'),
  networkInfo: () => getJson('/api/v1/system/network-info'),
  stats: () => getJson('/api/v1/system/stats'),
  p2pRoomStatus: (roomId, signal) => getJson(`/api/v1/p2p/rooms/${encodeURIComponent(roomId)}`, {}, signal),
  fileInfo: (id, proof, signal) => getJson(`/api/v1/files/${encodeURIComponent(id)}`, proof ? { 'X-Access-Proof': proof } : {}, signal),
  refreshToken: (transferId) => postJson(`/api/v1/transfers/${encodeURIComponent(transferId)}/token/refresh`),
  deleteFile: (id, ownerToken) => fetch(`${API_URL}/api/v1/files/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'X-Owner-Token': ownerToken || '', 'X-Client-ID': getOrCreateClientId(), Accept: 'application/json' },
  }).then(async (response) => {
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const err = new Error((body && body.detail) || `Delete failed (${response.status})`);
      err.status = response.status;
      throw err;
    }
    return response.json().catch(() => ({ message: 'File deleted' }));
  }),
  cancel: (id, ownerToken) => api.deleteFile(id, ownerToken),
  upload: (formData, onProgress, signal) => uploadFormData('/api/v1/files', formData, onProgress, 'POST', signal),
  uploadSmart: uploadFileSmart,
  download: downloadBlob,
  getUserStorage: () => getJson('/api/v1/user/storage'),
  clearUserStorage: () => fetch(`${API_URL}/api/v1/user/storage`, {
    method: 'DELETE',
    headers: { 'X-Client-ID': getOrCreateClientId(), Accept: 'application/json' },
  }).then(parseResponse),
};
