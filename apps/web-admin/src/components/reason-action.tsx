'use client';

import { useState } from 'react';
import { Button, Input } from './ui';

/** A button that asks for a reason inline before an irreversible step (cancel, close, void). */
export function ReasonAction({
  label,
  confirmLabel,
  placeholder = 'Reason',
  busy,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  placeholder?: string;
  busy?: boolean;
  onConfirm: (reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) {
    return (
      <Button variant="danger" onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim()) onConfirm(reason.trim());
      }}
    >
      <Input
        aria-label={`${label}: reason`}
        placeholder={placeholder}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={500}
        required
        autoFocus
        className="w-64"
      />
      <Button type="submit" variant="danger" busy={busy}>
        {confirmLabel}
      </Button>
      <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </form>
  );
}
