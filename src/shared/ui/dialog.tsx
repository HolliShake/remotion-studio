'use client';

import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/shared/utils';
import { Button } from './button';

/**
 * Small dependency-free dialog: overlay, panel, close button. Used by the
 * new-project and export dialogs.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center p-4'>
      <div
        className='fixed inset-0 bg-black/70 backdrop-blur-sm'
        onClick={onClose}
        aria-hidden='true'
      />
      <div
        role='dialog'
        aria-modal='true'
        aria-label={title}
        className={cn(
          'relative z-10 w-full max-w-md rounded-xl border border-border bg-popover p-6 text-popover-foreground shadow-2xl',
          className,
        )}
      >
        <button
          onClick={onClose}
          className='absolute right-4 top-4 rounded-sm text-muted-foreground transition-colors hover:text-foreground'
          aria-label='Close'
        >
          <X className='h-4 w-4' />
        </button>
        <h2 className='text-lg font-semibold'>{title}</h2>
        {description ? <p className='mt-1 text-sm text-muted-foreground'>{description}</p> : null}
        <div className='mt-4'>{children}</div>
      </div>
    </div>
  );
}

export function DialogFooter({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn('mt-5 flex justify-end gap-2', className)}>{children}</div>;
}

export { Button };
