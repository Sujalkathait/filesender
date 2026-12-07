/**
 * FileNexa Sender Transfer History & Auto-Wipe Service
 * Manages client-side metadata of transfers sent from this device (Cloud Relay + Direct P2P),
 * enforces automatic history & un-deleted data wiping when retention timer expires.
 */

const STORAGE_KEY = 'fileshare_sender_history';
const RETENTION_KEY = 'fileshare_history_retention_ms';
const MAX_HISTORY_ITEMS = 30;
export const DEFAULT_RETENTION_MS = 60 * 60 * 1000; // 1 hour

export const HISTORY_RETENTION_PRESETS = [
  { value: 60 * 1000, label: '1 min' },
  { value: 5 * 60 * 1000, label: '5 min' },
  { value: 15 * 60 * 1000, label: '15 min' },
  { value: 60 * 60 * 1000, label: '1 hour' },
  { value: 24 * 60 * 60 * 1000, label: '24 hours' },
];

export function getHistoryRetentionMs() {
  if (typeof localStorage === 'undefined') return DEFAULT_RETENTION_MS;
  try {
    const raw = Number(localStorage.getItem(RETENTION_KEY));
    if (HISTORY_RETENTION_PRESETS.some((p) => p.value === raw)) {
      return raw;
    }
  } catch (_) {}
  return DEFAULT_RETENTION_MS;
}

export function setHistoryRetentionMs(retentionMs) {
  const valid = HISTORY_RETENTION_PRESETS.some((p) => p.value === Number(retentionMs))
    ? Number(retentionMs)
    : DEFAULT_RETENTION_MS;
  if (typeof localStorage === 'undefined') return valid;
  try {
    localStorage.setItem(RETENTION_KEY, String(valid));
    const items = getSenderHistoryRaw();
    const now = Date.now();
    const updated = items
      .map((item) => {
        const createdTs = item.createdAt ? new Date(item.createdAt).getTime() : now;
        return {
          ...item,
          wipeAt: new Date(createdTs + valid).toISOString(),
        };
      })
      .filter((item) => new Date(item.wipeAt).getTime() > now);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('fs:history-updated'));
  } catch (_) {}
  return valid;
}

function getSenderHistoryRaw() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const items = JSON.parse(raw);
    return Array.isArray(items) ? items : [];
  } catch (_) {
    return [];
  }
}

function cleanupSessionToken(fileId) {
  try {
    if (typeof sessionStorage !== 'undefined' && fileId) {
      sessionStorage.removeItem(`fs_owner_${fileId}`);
    }
  } catch (_) {}
}

/**
 * Sweep records past their automatic wipe deadline and return any un-deleted active records
 * so the caller can also purge un-deleted files on the server.
 */
export function sweepExpiredHistoryRecords() {
  if (typeof localStorage === 'undefined') return { valid: [], dueForServerPurge: [] };
  const items = getSenderHistoryRaw();
  const retentionMs = getHistoryRetentionMs();
  const now = Date.now();
  const valid = [];
  const dueForServerPurge = [];

  for (const item of items) {
    const createdTs = item.createdAt ? new Date(item.createdAt).getTime() : now;
    const wipeTs = item.wipeAt ? new Date(item.wipeAt).getTime() : createdTs + retentionMs;
    if (wipeTs <= now) {
      cleanupSessionToken(item.fileId);
      if (item.status === 'active' && item.ownerToken && item.transferType !== 'p2p') {
        dueForServerPurge.push(item);
      }
    } else {
      valid.push(item.wipeAt ? item : { ...item, wipeAt: new Date(wipeTs).toISOString() });
    }
  }

  if (valid.length !== items.length) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(valid));
    } catch (_) {}
  }

  return { valid, dueForServerPurge };
}

/**
 * Get all active/retained transfer history records, automatically pruning wiped items.
 */
export function getSenderHistory() {
  return sweepExpiredHistoryRecords().valid;
}

/**
 * Save a newly created transfer (Cloud Relay or Direct P2P) into sender's local history.
 */
export function saveTransferToHistory(transfer) {
  if (typeof localStorage === 'undefined' || !transfer?.fileId) return;
  try {
    const history = getSenderHistory();
    const filtered = history.filter((item) => item.fileId !== transfer.fileId);
    const retentionMs = getHistoryRetentionMs();

    const createdAt = transfer.createdAt || transfer.created_at || new Date().toISOString();
    const createdTs = new Date(createdAt).getTime() || Date.now();
    const expiresAt = transfer.expiresAt || transfer.expires_at || null;
    const wipeAt = transfer.wipeAt || new Date(createdTs + retentionMs).toISOString();

    const newRecord = {
      fileId: transfer.fileId,
      transferCode: transfer.transferCode,
      shareUrl: transfer.shareUrl || '',
      fileName: transfer.fileName || transfer.original_name || 'Shared File',
      fileSize: transfer.fileSize || transfer.original_size || 0,
      fileCount: transfer.fileCount || 1,
      transferType: transfer.transferType || (transfer.isP2P ? 'p2p' : 'cloud'),
      expirySeconds: Number(transfer.expirySeconds) || null,
      createdAt,
      expiresAt,
      wipeAt,
      burnOnRead: Boolean(transfer.burnOnRead ?? transfer.burn_on_read ?? true),
      ownerToken: transfer.ownerToken || transfer.owner_token || null,
      status: transfer.status || 'active',
    };

    const updated = [newRecord, ...filtered].slice(0, MAX_HISTORY_ITEMS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.warn('Could not save transfer to history:', err);
  }
}

export function updateTransferInHistory(fileId, updates) {
  if (typeof localStorage === 'undefined' || !fileId) return;
  try {
    const history = getSenderHistory();
    let changed = false;
    const updated = history.map((item) => {
      if (item.fileId === fileId) {
        changed = true;
        return { ...item, ...updates };
      }
      return item;
    });
    if (changed) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    }
  } catch (_) {}
}

export function removeTransferFromHistory(fileId) {
  if (typeof localStorage === 'undefined' || !fileId) return;
  try {
    cleanupSessionToken(fileId);
    const history = getSenderHistory();
    const filtered = history.filter((item) => item.fileId !== fileId);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
  } catch (_) {}
}

export function clearAllTransferHistory() {
  if (typeof localStorage === 'undefined') return;
  try {
    const items = getSenderHistoryRaw();
    items.forEach((item) => cleanupSessionToken(item.fileId));
    localStorage.removeItem(STORAGE_KEY);
  } catch (_) {}
}
