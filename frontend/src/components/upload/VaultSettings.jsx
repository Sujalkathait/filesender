import React from 'react';
import { ShieldCheck, Radio, Infinity as InfinityIcon, HelpCircle, CloudOff } from 'lucide-react';
import { Badge } from '../ui/badge';

/**
 * VaultSettings Component
 * Displays active Zero-Server-Storage P2P security guarantees (no time limit, no size limit).
 */
export function VaultSettings({ onOpenGuide }) {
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

      <div className="flex flex-wrap gap-2">
        <Badge variant="secondary">
          <CloudOff size={13} className="text-[var(--accent)]" />
          Zero Server Storage
        </Badge>
        <Badge variant="secondary">
          <InfinityIcon size={13} className="text-[var(--accent)]" />
          No Size Limit &bull; No Time Limit
        </Badge>
        <Badge variant="success">
          <Radio size={13} />
          AES-256-GCM Direct WebRTC
        </Badge>
      </div>
    </div>
  );
}
