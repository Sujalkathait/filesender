/**
 * Expiry Countdown Constants, Validation & Clock-Synchronized Timing Utilities
 * Single source of truth for mandatory expiry durations (15s to 3 min).
 */

export const EXPIRY_PRESETS = [
  { value: 15, label: '15s', shortLabel: '15s', fullLabel: '15 seconds' },
  { value: 30, label: '30s', shortLabel: '30s', fullLabel: '30 seconds' },
  { value: 45, label: '45s', shortLabel: '45s', fullLabel: '45 seconds' },
  { value: 54, label: '54s', shortLabel: '54s', fullLabel: '54 seconds' },
  { value: 60, label: '1 min', shortLabel: '1m', fullLabel: '1 minute (60s)' },
  { value: 120, label: '2 min', shortLabel: '2m', fullLabel: '2 minutes (120s)' },
  { value: 180, label: '3 min', shortLabel: '3m', fullLabel: '3 minutes (180s)' },
];

export const ALLOWED_EXPIRY_SECONDS = EXPIRY_PRESETS.map((p) => p.value);

export function isValidExpirySeconds(value) {
  if (value === null || value === undefined || value === '') return false;
  const num = Number(value);
  return Number.isInteger(num) && ALLOWED_EXPIRY_SECONDS.includes(num);
}

export function formatExpiryDuration(seconds) {
  if (!isValidExpirySeconds(seconds)) return 'Select expiry (required)';
  const num = Number(seconds);
  const preset = EXPIRY_PRESETS.find((p) => p.value === num);
  if (preset) return preset.fullLabel;
  if (num < 60) return `${num} seconds`;
  const mins = Math.floor(num / 60);
  const rem = num % 60;
  return rem === 0 ? `${mins} min` : `${mins}m ${rem}s`;
}

/**
 * Compute server-minus-client clock offset (ms) from authoritative server timestamps.
 * Ensures sender and receiver countdowns stay synchronized even across skewed device clocks.
 */
export function computeClockOffsetMs({ serverNow, expiresAt, remainingSeconds } = {}) {
  const localNow = Date.now();
  if (serverNow) {
    const srvMs = Date.parse(serverNow);
    if (Number.isFinite(srvMs)) {
      return srvMs - localNow;
    }
  }
  if (expiresAt && typeof remainingSeconds === 'number' && Number.isFinite(remainingSeconds)) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs)) {
      const estimatedServerNow = expMs - remainingSeconds * 1000;
      return estimatedServerNow - localNow;
    }
  }
  return 0;
}

/**
 * Calculate remaining milliseconds using synchronized server time.
 */
export function getSyncedRemainingMs(expiresAt, clockOffsetMs = 0, localNowMs = Date.now()) {
  if (!expiresAt) return 0;
  const expMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt);
  if (!Number.isFinite(expMs) || expMs <= 0) return 0;
  return Math.max(0, expMs - (localNowMs + (clockOffsetMs || 0)));
}

/**
 * Format remaining seconds cleanly for countdown badges and hero counters.
 */
export function formatCountdownClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  if (mins > 0) {
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }
  return `0:${secs < 10 ? '0' : ''}${secs}`;
}
