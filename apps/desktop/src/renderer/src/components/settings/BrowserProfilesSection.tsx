// Settings › Browser › Agent browser (ARCHITECTURE §5.19, DESIGN §6.14): the Google Chrome MuxCode found, the agent browser profiles
// (status, show the window, sign in, done signing in, close, rename, delete), adding a profile, and the profile new sessions use
// (settings.defaultBrowserProfileId). Rendered inside SettingsView's "Browser" section, so each top-level block is one divided row of its card.

import { ExternalLink, LogIn, Pencil, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BROWSER_PROFILE_NAME_MAX, MIN_CHROME_MAJOR, cleanProfileName, type BrowserProfile, type BrowserProfileStatus, type ChromeInstall } from '@shared/browser';
import type { AppSettings } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../state/appStore';
import { statusOf, useBrowserStore } from '../../state/browserStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { IconButton } from '../ui/IconButton';
import { InputField } from '../ui/InputField';
import { Select } from '../ui/Select';
import { Banner, Skeleton } from '../ui/Surfaces';

export const CHROME_DOWNLOAD_URL = 'https://www.google.com/chrome/';
/** The Show window switches' shared description (each switch is described by it). */
const SHOW_WINDOW_HINT_ID = 'browser-show-window-hint';
/** Radix Select items can't use "" as a value; profile ids are [A-Za-z0-9-] only, so this never collides. */
const NO_PROFILE = '__none__';

export function BrowserProfilesSection({ settings }: { settings: AppSettings }) {
  const profiles = useBrowserStore((s) => s.profiles);
  const statuses = useBrowserStore((s) => s.statuses);
  const loadStatus = useBrowserStore((s) => s.status);
  const chrome = useBrowserStore((s) => s.chrome);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [renaming, setRenaming] = useState<string>();
  // The profile stays set while the dialog closes, so its title doesn't change during the exit animation.
  const [deleting, setDeleting] = useState<BrowserProfile>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Until Chrome has been looked for, the buttons stay usable; main reports a missing Chrome itself.
  const chromeUsable = !chrome || (chrome.found && !chrome.tooOld);
  const defaultId = settings.defaultBrowserProfileId && profiles.some((p) => p.id === settings.defaultBrowserProfileId) ? settings.defaultBrowserProfileId : NO_PROFILE;

  return (
    <>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div>
          <div className="text-[13px] font-medium text-text">Agent browser</div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">
            Chrome profiles only agents use. Sign in to your tools once in a profile, and sessions that use it open pages already signed in.
            Claude asks before acting on each site.
          </p>
          {/* §5.19, TF 5.14: measured, not assumed — a visible Chrome is raised by every page that opens a tab and by a page's dialog,
              minimised or not, and it draws nothing of its background tabs. Said once, here, as the description of the switch on each row
              (aria-describedby), because it is the whole trade-off behind it. */}
          <p id={SHOW_WINDOW_HINT_ID} className="mt-1 text-[11.5px] leading-relaxed text-text-3" data-testid="browser-show-window-hint">
            With <span className="text-text-2">Show window</span> on, Chrome runs in a real window whose dialogs and new tabs can bring it to the
            front, and only its front tab shows in MuxCode; with it off (the default), Chrome runs out of sight, never takes the focus, and the
            session's Browser tab (⌘7) or panel (⌘⇧J) shows everything.
          </p>
          {chrome?.found && !chrome.tooOld && <p className="mt-1 text-[11.5px] text-text-3">{chromeLabel(chrome)}</p>}
        </div>
        <ChromeBanner chrome={chrome} />
        {profiles.length === 0 && loadStatus === 'error' ? (
          <LoadError />
        ) : profiles.length === 0 && loadStatus !== 'ready' ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading browser profiles">
            <Skeleton height={44} rounded="md" />
          </div>
        ) : profiles.length === 0 ? (
          <p className="text-[12px] text-text-3">No profiles yet.</p>
        ) : (
          <ul
            role="list"
            aria-label="Browser profiles"
            data-testid="browser-profiles"
            className="flex flex-col divide-y divide-border-soft overflow-hidden rounded-control border border-border"
          >
            {profiles.map((p) => (
              <ProfileRow
                key={p.id}
                profile={p}
                status={statusOf(statuses, p.id)}
                chromeUsable={chromeUsable}
                renaming={renaming === p.id}
                onRename={() => setRenaming(p.id)}
                onRenameDone={() => setRenaming((id) => (id === p.id ? undefined : id))}
                onDelete={() => {
                  setDeleting(p);
                  setConfirmOpen(true);
                }}
              />
            ))}
          </ul>
        )}
        <AddProfile />
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={`Delete “${deleting?.name ?? ''}”?`}
          tone="danger"
          confirmLabel="Delete profile"
          onConfirm={async () => {
            // browserStore.remove shows its own error notice.
            if (deleting) await useBrowserStore.getState().remove(deleting.id);
          }}
        >
          Its Chrome folder and every sign-in in it are deleted. Sessions that use it lose the agent browser.
        </ConfirmDialog>
      </div>
      <RowText
        label="Agent browser for new sessions"
        description="New sessions start with this profile. None starts them without the agent browser."
      >
        <Select
          className="w-[240px]"
          aria-label="Agent browser for new sessions"
          value={defaultId}
          disabled={profiles.length === 0}
          onValueChange={(v) => void updateSettings({ defaultBrowserProfileId: v === NO_PROFILE ? undefined : v })}
          options={[
            { value: NO_PROFILE, label: 'None' },
            ...profiles.map((p) => ({ value: p.id, label: p.name, textValue: p.name, leading: <ProfileDot color={p.color} /> })),
          ]}
        />
      </RowText>
    </>
  );
}

// ---- pieces --------------------------------------------------------------------------------------------------------------------

/** SettingsView's Row layout (label and description on the left, the control on the right). */
function RowText({ label, description, children }: { label: string; description: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
      <div className="min-w-[240px] flex-1">
        <div className="text-[13px] font-medium text-text">{label}</div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function ProfileDot({ color }: { color: string }) {
  return <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

const chromeLabel = (chrome: ChromeInstall) => (chrome.version ? `Google Chrome ${chrome.version}` : 'Google Chrome');

function ChromeBanner({ chrome }: { chrome?: ChromeInstall }) {
  const checkChrome = useBrowserStore((s) => s.checkChrome);
  const [checking, setChecking] = useState(false);
  if (!chrome || (chrome.found && !chrome.tooOld)) return null;

  const checkAgain = (
    <Button
      variant="secondary"
      size="sm"
      icon={RefreshCw}
      loading={checking}
      onClick={async () => {
        setChecking(true);
        await checkChrome();
        setChecking(false);
      }}
    >
      Check again
    </Button>
  );

  if (!chrome.found) {
    return (
      <Banner
        tone="warning"
        icon={TriangleAlert}
        title="Google Chrome isn't installed"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={ExternalLink}
              onClick={async () => {
                try {
                  await api.app.openExternal(CHROME_DOWNLOAD_URL);
                } catch (err) {
                  useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't open the link", detail: errorMessage(err) });
                }
              }}
            >
              Get Chrome
            </Button>
            {checkAgain}
          </>
        }
      >
        The agent browser runs in Google Chrome. Install it, then check again.
      </Banner>
    );
  }
  return (
    <Banner tone="warning" icon={TriangleAlert} title={`${chromeLabel(chrome)} is too old for the agent browser`} actions={checkAgain}>
      Update Chrome to version {MIN_CHROME_MAJOR} or later, then check again.
    </Banner>
  );
}

function LoadError() {
  const load = useBrowserStore((s) => s.load);
  const error = useBrowserStore((s) => s.error);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="min-w-0 flex-1 text-[12px] text-error" title={error}>
        Couldn't load the profiles.
      </p>
      <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => void load()}>
        Try again
      </Button>
    </div>
  );
}

function statusText(status: BrowserProfileStatus, showWindow: boolean): string {
  switch (status.state) {
    case 'running': {
      const open = `Open · ${status.tabs} ${status.tabs === 1 ? 'tab' : 'tabs'}`;
      // Show window changed while a browser tool ran: this Chrome keeps the mode it started with until it next starts (§5.19).
      const windowed = status.windowVisible !== undefined;
      if (windowed === showWindow) return open;
      return `${open} · ${showWindow ? 'shows a window' : 'hidden'} from the next start`;
    }
    case 'starting':
      return 'Opening…';
    case 'signing_in':
      return 'Open for signing in';
    case 'error':
      return status.error || "Chrome couldn't open";
    default:
      return 'Not open';
  }
}

interface ProfileRowProps {
  profile: BrowserProfile;
  status: BrowserProfileStatus;
  chromeUsable: boolean;
  renaming: boolean;
  onRename(): void;
  onRenameDone(): void;
  onDelete(): void;
}

function ProfileRow({ profile: p, status, chromeUsable, renaming, onRename, onRenameDone, onDelete }: ProfileRowProps) {
  const update = useBrowserStore((s) => s.update);
  const openToSignIn = useBrowserStore((s) => s.openToSignIn);
  const stop = useBrowserStore((s) => s.stop);
  const [busy, setBusy] = useState<'sign-in' | 'close'>();
  const open = status.state === 'running' || status.state === 'starting';
  const text = statusText(status, p.showWindow);

  const run = async (kind: 'sign-in' | 'close', action: () => Promise<boolean>) => {
    setBusy(kind);
    await action();   // browserStore shows its own error notice
    setBusy(undefined);
  };

  return (
    <li className="flex min-h-[46px] flex-wrap items-center gap-x-3 gap-y-2 py-1.5 pr-2 pl-3">
      <ProfileDot color={p.color} />
      <div className="flex min-w-[160px] flex-1 flex-col">
        {renaming ? (
          <RenameInput profile={p} onDone={onRenameDone} />
        ) : (
          <span className="truncate text-[13px] font-medium text-text" title={p.name}>
            {p.name}
          </span>
        )}
        <span className={cn('truncate text-[11.5px]', status.state === 'error' ? 'text-error' : 'text-text-3')} title={text}>
          {text}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {/* The visible text toggles the switch too; the switch's own name says which profile. */}
        <label className="mr-1.5 flex items-center gap-2 text-[11.5px] text-text-3">
          Show window
          <Switch
            aria-label={`Show ${p.name}'s window`}
            aria-describedby={SHOW_WINDOW_HINT_ID}
            checked={p.showWindow}
            onCheckedChange={(v) => void update(p.id, { showWindow: v })}
          />
        </label>
        <Button
          variant="secondary"
          size="sm"
          icon={LogIn}
          loading={busy === 'sign-in'}
          disabled={!chromeUsable || !!busy}
          onClick={() => void run('sign-in', () => openToSignIn(p.id))}
        >
          Sign in…
        </Button>
        {open && (
          <Button variant="secondary" size="sm" loading={busy === 'close'} onClick={() => void run('close', () => stop(p.id))}>
            Close
          </Button>
        )}
        {/* Closing the sign-in window leaves that Chrome running on macOS: Done quits it (Sign in… brings a window back). */}
        {status.state === 'signing_in' && (
          <Button variant="secondary" size="sm" loading={busy === 'close'} onClick={() => void run('close', () => stop(p.id))}>
            Done
          </Button>
        )}
        <IconButton icon={Pencil} size="sm" label="Rename" disabled={renaming} onClick={onRename} />
        <IconButton icon={Trash2} size="sm" label="Delete" onClick={onDelete} />
      </div>
    </li>
  );
}

function RenameInput({ profile, onDone }: { profile: BrowserProfile; onDone(): void }) {
  const update = useBrowserStore((s) => s.update);
  const [value, setValue] = useState(profile.name);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const inFlight = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone();
  };
  const save = async () => {
    if (done.current || inFlight.current) return;
    const name = cleanProfileName(value);
    if (!name || name === profile.name) return finish();
    inFlight.current = true;
    setSaving(true);
    const updated = await update(profile.id, { name });
    inFlight.current = false;
    setSaving(false);
    if (updated) finish();
    // browserStore.update already showed the error (e.g. the name is taken); keep editing.
    else requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <input
      ref={ref}
      value={value}
      aria-label={`Rename ${profile.name}`}
      spellCheck={false}
      autoComplete="off"
      maxLength={BROWSER_PROFILE_NAME_MAX}
      disabled={saving}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void save();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish();
        }
      }}
      onBlur={() => {
        if (!inFlight.current) void save();
      }}
      className="selectable h-[22px] w-full max-w-[260px] rounded-[5px] border border-primary bg-bg px-1.5 text-[13px] font-medium text-text outline-none"
    />
  );
}

function AddProfile() {
  const create = useBrowserStore((s) => s.create);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const inFlight = useRef(false);
  const clean = cleanProfileName(name);

  const submit = async () => {
    if (!clean || inFlight.current) return;
    inFlight.current = true;
    setAdding(true);
    const profile = await create({ name: clean });   // browserStore.create shows its own error notice
    inFlight.current = false;
    setAdding(false);
    if (profile) setName('');
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <InputField
        size="sm"
        className="w-[260px]"
        aria-label="New profile name"
        placeholder="Profile name"
        value={name}
        maxLength={BROWSER_PROFILE_NAME_MAX}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <Button variant="secondary" icon={Plus} disabled={!clean} loading={adding} onClick={() => void submit()}>
        Add profile
      </Button>
    </div>
  );
}
