// Small confirmation dialog (form-style Dialog, DESIGN §4 modal): title, explanation, optional typed confirmation, Cancel + action.
// Used for Remove project, Remove session and account disconnect (DESIGN §6.7: log out + delete needs the alias typed).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../../lib/api';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { InputField } from '../ui/InputField';

/**
 * A preparatory course of action, left of Cancel. It shares the run-once ref, the busy state and the inline error with the confirm
 * action, and — unlike it — does NOT close the dialog on success: it exists for the step that has to happen before the owner can
 * decide, like committing a worktree and then reading the lists again. Without it a dialog with more than one honest answer has to
 * drop to the raw Dialog and re-implement all four.
 */
export interface DialogChoice {
  label: string;
  disabled?: boolean;
  run(): Promise<void> | void;
}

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
  /** Preparatory actions, left of Cancel. They keep the dialog open on success (see DialogChoice). */
  choices?: DialogChoice[];
}

export function ConfirmDialog({ open, onOpenChange, title, children, confirmLabel, tone = 'primary', typedConfirmation, onConfirm, confirmDisabled, choices }: ConfirmDialogProps) {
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

  // A choice runs under the same single-flight guard and shows its failure in the same place; it just does not close the dialog,
  // because the owner still has the decision the dialog was opened for.
  const runChoice = async (choice: DialogChoice) => {
    if (choice.disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await choice.run();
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
          {choices?.map((choice) => (
            <Button key={choice.label} variant="secondary" onClick={() => void runChoice(choice)} disabled={busy || choice.disabled}>
              {choice.label}
            </Button>
          ))}
          {choices && choices.length > 0 && <span className="flex-1" />}
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={() => void run()} disabled={blocked || busy} loading={busy}>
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
