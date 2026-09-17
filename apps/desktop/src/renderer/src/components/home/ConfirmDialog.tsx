// Small confirmation dialog (form-style Dialog, DESIGN §4 modal): title, explanation, optional typed confirmation, Cancel + action.
// Used for Remove project, Remove session and account disconnect (DESIGN §6.7: log out + delete needs the alias typed).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../../lib/api';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { InputField } from '../ui/InputField';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** `danger` for removals. Default primary. */
  tone?: 'primary' | 'danger';
  /** When set, the action stays disabled until this exact text is typed. */
  typedConfirmation?: string;
  /** Runs the action; the dialog shows a spinner while it runs, closes on success and shows the error text on failure. */
  onConfirm(): Promise<void> | void;
  /** Keeps the action disabled, e.g. while the dialog still loads what it asks about. */
  confirmDisabled?: boolean;
}

export function ConfirmDialog({ open, onOpenChange, title, children, confirmLabel, tone = 'primary', typedConfirmation, onConfirm, confirmDisabled }: ConfirmDialogProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Destructive actions must run once even when Enter and a click land before the re-render that disables the button.
  const running = useRef(false);

  useEffect(() => {
    if (open) {
      setTyped('');
      setError(undefined);
      setBusy(false);
    }
  }, [open]);

  const blocked = !!confirmDisabled || (typedConfirmation !== undefined && (typedConfirmation === '' || typed !== typedConfirmation));
  const run = async () => {
    if (blocked || running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title={title}
      showTitle
      width={480}
      placement="center"
      actions={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={() => void run()} disabled={blocked} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="text-[13px] leading-relaxed text-text-2">{children}</div>
        {typedConfirmation !== undefined && (
          <InputField
            label={
              <>
                Type <span className="font-mono text-text">{typedConfirmation}</span> to confirm
              </>
            }
            mono
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label={`Type ${typedConfirmation} to confirm`}
          />
        )}
        {error && (
          <p role="alert" className="selectable text-[12px] text-error">
            {error}
          </p>
        )}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
