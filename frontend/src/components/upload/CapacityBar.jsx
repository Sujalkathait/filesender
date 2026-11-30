import React from 'react';
import { Infinity as InfinityIcon, ShieldCheck } from 'lucide-react';
import { formatBytes } from '../../utils/format';
import { Badge } from '../ui/badge';

/**
 * CapacityBar Component
 * Displays current selection size with unlimited P2P zero-server-storage indicator.
 */
export function CapacityBar({ totalSelectedSize }) {
  return (
    <div className="capacity-bar-container flex items-center justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-sm font-medium text-[var(--fg-default)]">
        <ShieldCheck size={16} className="text-[var(--accent)]" />
        <span>Selected: <strong className="font-mono">{formatBytes(totalSelectedSize)}</strong></span>
      </div>
      <Badge variant="success" className="shrink-0">
        <InfinityIcon size={13} />
        Unlimited P2P • Zero Server Storage
      </Badge>
    </div>
  );
}
