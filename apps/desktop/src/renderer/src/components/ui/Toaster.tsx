import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { useAppStore, type Notice } from '../../state/appStore';
import { cn } from '../../lib/cn';

const icons = { info: Info, success: CircleCheck, warn: TriangleAlert, error: CircleAlert } as const;
const tones = { info: 'text-text-2', success: 'text-success', warn: 'text-warning', error: 'text-error' } as const;

/**
 * Notices/toasts from appStore (MuxEvent `notice`, failed actions). Top-right stack, newest last, starting below the title bar, the session
 * header (model pill, Session account chip) and the session toolbar (40 + 52 + ~36 px) (DESIGN §4): at the bottom they covered the
 * composer's account label and Send / Stop (right panel hidden) or the terminal dock, right when a handoff or rename toast appears.
 */
export function Toaster() {
  const notices = useAppStore((s) => s.notices);
  const dismiss = useAppStore((s) => s.dismissNotice);
  if (notices.length === 0) return null;
  return (
    <div
      // Above dialogs (z-50); below the menus, popovers and tooltips the user opened (z-85…95), so a notice never swallows their clicks.
      className="pointer-events-none fixed top-[136px] right-4 z-[80] flex max-h-[calc(100vh-152px)] w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2 overflow-hidden"
      aria-live="polite"
      data-testid="toaster"
    >
      {notices.map((n) => (
        <Toast key={n.id} notice={n} onDismiss={() => dismiss(n.id)} />
      ))}
    </div>
  );
}

function Toast({ notice, onDismiss }: { notice: Notice; onDismiss(): void }) {
  const Icon = icons[notice.level];
  return (
    <div
      role={notice.level === 'error' ? 'alert' : 'status'}
      className="pointer-events-auto flex animate-pop-in items-start gap-2.5 rounded-card border border-border-strong bg-elevated px-3 py-2.5 shadow-popover"
    >
      <Icon size={15} aria-hidden className={cn('mt-[1px] shrink-0', tones[notice.level])} />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium text-text">{notice.message}</div>
        {notice.detail && <div className="selectable mt-0.5 text-[11.5px] break-words text-text-2">{notice.detail}</div>}
        {notice.action && (
          <button
            type="button"
            onClick={() => {
              notice.action!.run();
              onDismiss();
            }}
            className="mt-1.5 text-[12px] font-semibold text-primary hover:underline light:text-primary-text"
          >
            {notice.action.label}
          </button>
        )}
      </div>
      <button type="button" aria-label="Dismiss" onClick={onDismiss} className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-3 hover:bg-surface-3 hover:text-text">
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}
