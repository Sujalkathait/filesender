import * as React from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-ring',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-[var(--accent)] text-[var(--accent-fg)]',
        secondary: 'border-[var(--border-default)] bg-[var(--bg-surface-elevated)] text-[var(--fg-default)]',
        success: 'border-[var(--success-border)] bg-[var(--success-subtle)] text-[var(--success-fg)]',
        warning: 'border-[var(--warning-border)] bg-[var(--warning-subtle)] text-[var(--warning-fg)]',
        destructive: 'border-[var(--danger-border)] bg-[var(--danger-subtle)] text-[var(--danger-fg)]',
        outline: 'border-[var(--border-default)] text-[var(--fg-muted)]'
      }
    },
    defaultVariants: {
      variant: 'default'
    }
  }
);

function Badge({ className, variant, ...props }) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
