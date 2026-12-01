import React from 'react';
import { ShieldCheck, Radio, Infinity as InfinityIcon, HelpCircle, CloudOff, Clock } from 'lucide-react';
import { Badge } from '../ui/badge';

const TTL_OPTIONS = [
  { label: 'No Limit', value: 0 },
  { label: '5 Min', value: 300 },
  { label: '15 Min', value: 900 },
  { label: '30 Min', value: 1800 },
  { label: '1 Hour', value: 3600 },
  { label: '24 Hours', value: 86400 }
];

/**
 * VaultSettings Component
 * Displays Zero-Server-Storage P2P security guarantees and optional session time limit (TTL).
 */
export function VaultSettings({ ttlSeconds = 0, onChangeTtl, onOpenGuide }) {
  return (
    <div
      className="vault-settings rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4"
      role="region"
      aria-label="P2P Security Overview"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck size={16} className="text-[var(--accent)]" />
          <h4 className="m-0 text-sm font-semibold text-[var(--fg-default)]">
            Direct P2P Transfer Policy
          </h4>
        </div>
        {onOpenGuide && (
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={onOpenGuide}
            style={{ fontSize: '0.75rem', gap: 4 }}
            aria-label="Open feature guide"
          >
            <HelpCircle size={13} /> Guide
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2 mb-3">
        <Badge variant="secondary">
          <CloudOff size={13} className="text-[var(--accent)]" />
          Zero Server Storage
        </Badge>
        <Badge variant="secondary">
          <InfinityIcon size={13} className="text-[var(--accent)]" />
          No Size Limit
        </Badge>
        <Badge variant="success">
          <Radio size={13} />
          AES-256-GCM Direct WebRTC
        </Badge>
      </div>

      {onChangeTtl && (
        <div className="pt-2.5 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--fg-muted)]">
              <Clock size={13} /> Link Time Limit
            </span>
            <span className="text-xs text-[var(--fg-subtle)]">
              {ttlSeconds > 0 ? 'Auto-closes when timer ends' : 'Open while sender tab stays active'}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Session time limit">
            {TTL_OPTIONS.map((opt) => {
              const selected = ttlSeconds === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onChangeTtl(opt.value)}
                  className={`btn btn-xs ${selected ? 'btn-primary' : 'btn-secondary'}`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
