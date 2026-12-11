/**
 * FileNexa Sender Transfer History & Auto-Wipe Service
 * Manages client-side metadata of transfers sent from this device (Cloud Relay + Direct P2P),
 * enforces automatic history & un-deleted data wiping when retention timer expires.
 */

import { getOrCreateClientId } from '../utils/clientId';

const STORAGE_KEY = 'fileshare_sender_history';
const RETENTION_KEY = 'fileshare_history_retention_ms';
const MAX_HISTORY_ITEMS = 30;
export const DEFAULT_RETENTION_MS = 3 * 60 * 1000; // 3 min default retention

export const HISTORY_RETENTION_PRESETS = [
  { value: 60 * 1000, label: '1 min' },
  { value: 2 * 60 * 1000, label: '2 min' },
  { value: 3 * 60 * 1000, label: '3 min' },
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
    const currentClientId = getOrCreateClientId();
    const now = Date.now();
    const updated = items
      .map((item) => {
        if (item.clientId && item.clientId !== currentClientId) return item;
        const createdTs = item.createdAt ? new Date(item.createdAt).getTime() : now;
        return {
          ...item,
          clientId: currentClientId,
          wipeAt: new Date(createdTs + valid).toISOString(),
        };
      })
      .filter((item) => {
        if (item.clientId && item.clientId !== currentClientId) return true;
        return new Date(item.wipeAt).getTime() > now;
      });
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
  const currentClientId = getOrCreateClientId();
  const now = Date.now();
  const valid = [];
  const otherClientItems = [];
  const dueForServerPurge = [];
  let mutated = false;

  for (const item of items) {
    if (item.clientId && item.clientId !== currentClientId) {
      otherClientItems.push(item);
      continue;
    }
    const createdTs = item.createdAt ? new Date(item.createdAt).getTime() : now;
    const cappedWipeTs = Math.min(
      item.wipeAt ? new Date(item.wipeAt).getTime() : createdTs + retentionMs,
      createdTs + retentionMs
    );
    if (cappedWipeTs <= now) {
      mutated = true;
      cleanupSessionToken(item.fileId);
      if (item.status === 'active' && item.ownerToken && item.transferType !== 'p2p') {
        dueForServerPurge.push(item);
      }
    } else {
      const normalizedWipeIso = new Date(cappedWipeTs).toISOString();
      if (!item.clientId || item.wipeAt !== normalizedWipeIso) {
        mutated = true;
      }
      valid.push({
        ...item,
        clientId: currentClientId,
        wipeAt: normalizedWipeIso,
      });
    }
  }

  if (mutated) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...valid, ...otherClientItems]));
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
    sweepExpiredHistoryRecords();
    const currentClientId = getOrCreateClientId();
    const allItems = getSenderHistoryRaw();
    const ownFiltered = allItems.filter(
      (item) => (!item.clientId || item.clientId === currentClientId) && item.fileId !== transfer.fileId
    );
    const otherItems = allItems.filter(
      (item) => item.clientId && item.clientId !== currentClientId
    );
    const retentionMs = getHistoryRetentionMs();

    const createdAt = transfer.createdAt || transfer.created_at || new Date().toISOString();
    const createdTs = new Date(createdAt).getTime() || Date.now();
    const expiresAt = transfer.expiresAt || transfer.expires_at || null;
    const wipeAt = transfer.wipeAt || new Date(createdTs + retentionMs).toISOString();

    const newRecord = {
      clientId: transfer.clientId || currentClientId,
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

    const ownUpdated = [newRecord, ...ownFiltered].slice(0, MAX_HISTORY_ITEMS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...ownUpdated, ...otherItems]));
  } catch (err) {
    console.warn('Could not save transfer to history:', err);
  }
}

export function updateTransferInHistory(fileId, updates) {
  if (typeof localStorage === 'undefined' || !fileId) return;
  try {
    sweepExpiredHistoryRecords();
    const currentClientId = getOrCreateClientId();
    const allItems = getSenderHistoryRaw();
    let changed = false;
    const updated = allItems.map((item) => {
      if (item.fileId === fileId && (!item.clientId || item.clientId === currentClientId)) {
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
    const currentClientId = getOrCreateClientId();
    const allItems = getSenderHistoryRaw();
    const filtered = allItems.filter(
      (item) => !(item.fileId === fileId && (!item.clientId || item.clientId === currentClientId))
    );
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
  } catch (_) {}
}

export function clearAllTransferHistory() {
  if (typeof localStorage === 'undefined') return;
  try {
    const currentClientId = getOrCreateClientId();
    const items = getSenderHistoryRaw();
    const remaining = [];
    for (const item of items) {
      if (!item.clientId || item.clientId === currentClientId) {
        cleanupSessionToken(item.fileId);
      } else {
        remaining.push(item);
      }
    }
    if (remaining.length > 0) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(remaining));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch (_) {}
}

/**
 * Compute aggregate stats for the current user's own transfer history.
 */
export function getHistorySummaryStats(items = [], now = Date.now()) {
  let totalFiles = 0;
  let totalBytes = 0;
  let activeCount = 0;
  for (const item of items) {
    totalFiles += Math.max(1, Number(item.fileCount) || 1);
    totalBytes += Math.max(0, Number(item.fileSize) || 0);
    const isExp = item.status === 'expired' || (item.expiresAt && new Date(item.expiresAt).getTime() <= now);
    if (item.status === 'active' && !isExp) {
      activeCount += 1;
    }
  }
  return {
    totalTransfers: items.length,
    totalFiles,
    totalBytes,
    activeCount,
  };
}
