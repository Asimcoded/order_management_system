import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

const badgeTones = {
  neutral: 'bg-muted text-muted-foreground',
  success: 'bg-success/15 text-success',
  warning: 'bg-accent/20 text-foreground',
  danger: 'bg-danger/15 text-danger',
  primary: 'bg-primary/10 text-primary',
} as const;

export function Badge({
  tone = 'neutral',
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof badgeTones }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
        badgeTones[tone],
        className,
      )}
      {...props}
    />
  );
}

export function Alert({
  tone = 'danger',
  children,
  className,
}: {
  tone?: 'danger' | 'success' | 'neutral';
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'rounded-xl border px-4 py-3 text-sm',
        tone === 'danger' && 'border-danger/30 bg-danger/10 text-danger',
        tone === 'success' && 'border-success/30 bg-success/10 text-success',
        tone === 'neutral' && 'border-border bg-muted text-muted-foreground',
        className,
      )}
    >
      {children}
    </div>
  );
}
