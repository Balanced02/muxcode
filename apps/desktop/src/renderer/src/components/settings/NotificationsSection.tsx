// Settings › Notifications (DESIGN §6.16): which of the three events reach the owner, the two sounds, the Dock badge, and one
// sample notification sent the way a real one goes out.
//
// Two rules from the contract shape the copy below.
//   1. **The renderer never notifies.** It edits `AppSettings.notifications` and nothing else; main decides what fires, when a
//      window is focused, what the badge counts and which sound plays. So every line here describes main's behaviour rather than
//      promising its own.
//   2. **Say when each one stays quiet.** Everything but an approval waits for an unfocused window, and background tasks never
//      notify at all. Both read as a bug when they are discovered rather than read.

import { Bell, Play } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { AppSettings, NotificationSettings } from '@shared/models';
import { SYSTEM_SOUNDS } from '@shared/notifications';
import { errorMessage } from '../../lib/api';
import { useAppStore } from '../../state/appStore';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { IconButton } from '../ui/IconButton';
import { SectionLabel } from '../ui/SectionLabel';
import { Select } from '../ui/Select';
import { SILENT, notificationPrefs, playSoundPreview, sendTestNotification } from './notificationsModel';

export function NotificationsSection({ settings }: { settings: AppSettings }) {
  const updateSettings = useAppStore((s) => s.updateSettings);
  const prefs = notificationPrefs(settings);
  const [testing, setTesting] = useState(false);

  // `app.updateSettings` merges one level deep, so a patch replaces the whole object: send every field, resolved, each time.
  const save = (patch: Partial<NotificationSettings>): void => void updateSettings({ notifications: { ...prefs, ...patch } });

  // A test that cannot be shown (notifications refused for MuxCode in System Settings) is the one thing worth saying out loud:
  // a button that appears to do nothing is exactly what the owner came here to rule out.
  const sendTest = async () => {
    setTesting(true);
    try {
      await sendTestNotification();
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't send the test notification", detail: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section aria-labelledby="settings-notifications" data-testid="notifications-section" className="flex flex-col gap-2">
      <SectionLabel as="h2" id="settings-notifications" className="px-0.5">
        Notifications
      </SectionLabel>
      <div className="divide-y divide-border-soft rounded-[11px] border border-border bg-surface">
        <SwitchRow
          testId="notify-approvals"
          label="When a session needs you"
          description="A permission card or a question is waiting, and the session cannot go on until you answer. This one also notifies while MuxCode is open, because a card is easy to miss in a long transcript while you are reading somewhere else."
          checked={prefs.approvals}
          onCheckedChange={(v) => save({ approvals: v })}
        />
        <SwitchRow
          testId="notify-turns"
          label="When a turn finishes"
          description="Claude has stopped and the session is idle, with nothing left to answer."
          checked={prefs.turns}
          onCheckedChange={(v) => save({ turns: v })}
        />
        <SwitchRow
          testId="notify-limits"
          label="When a session hits a limit or an error"
          description="An account has run into its 5-hour or weekly limit, or a session stopped with an error."
          checked={prefs.limits}
          onCheckedChange={(v) => save({ limits: v })}
        />
        <div className="px-4 py-3.5">
          <p className="text-[11.5px] leading-relaxed text-text-3">
            Apart from a session needing you, MuxCode stays quiet about a session while you are in the window that holds it — the main
            window, or the session's own window — because you are already looking.
            Background tasks never notify: a sub-agent finishing is not something to come back for.
          </p>
        </div>
        <SoundRow
          testId="notify-sound-needsyou"
          label="Needs you"
          description="Plays when a session is waiting for you."
          value={prefs.needsYouSound}
          onChange={(v) => save({ needsYouSound: v })}
        />
        <SoundRow
          testId="notify-sound-done"
          label="Finished"
          description="Plays when a turn finishes."
          value={prefs.doneSound}
          onChange={(v) => save({ doneSound: v })}
        />
        <SwitchRow
          testId="notify-badge"
          label="Dock badge"
          description="The Dock icon carries the number of sessions waiting for you, and bounces once when a new one arrives."
          checked={prefs.badge}
          onCheckedChange={(v) => save({ badge: v })}
        />
        <Row label="Test it" description="Sends one the way a real notification goes out — its sound, the Dock badge and all.">
          <Button data-testid="notify-test" variant="secondary" size="sm" icon={Bell} loading={testing} onClick={() => void sendTest()}>
            Send a test notification
          </Button>
        </Row>
      </div>
    </section>
  );
}

// ---- rows ----------------------------------------------------------------------------------------------------------------------

/** SettingsView's Row layout (label and description on the left, the control on the right). */
function Row({ testId, label, description, children }: { testId?: string; label: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
      <div className="min-w-[240px] flex-1">
        <div className="text-[13px] font-medium text-text">{label}</div>
        {description && <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">{description}</p>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

interface SwitchRowProps {
  testId: string;
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange(checked: boolean): void;
}

/** The test id sits on a wrapper because the switch itself is a Radix primitive shared across the app. */
function SwitchRow({ testId, label, description, checked, onCheckedChange }: SwitchRowProps) {
  return (
    <div data-testid={testId} className="px-4 py-3.5">
      <Switch label={label} description={description} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

interface SoundRowProps {
  testId: string;
  label: string;
  description: string;
  /** The resolved sound; `null` is Silent. */
  value: string | null;
  onChange(sound: string | null): void;
}

function SoundRow({ testId, label, description, value, onChange }: SoundRowProps) {
  const failed = (err: unknown) =>
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't play that sound", detail: errorMessage(err) });

  const pick = (v: string) => {
    const sound = v === SILENT ? null : v;
    onChange(sound);
    // macOS's own sound picker plays what you pick, and choosing by name alone is guesswork ("Purr"?), so a pick is also a preview.
    if (sound) void playSoundPreview(sound).catch(failed);
  };

  return (
    <Row testId={testId} label={label} description={description}>
      <Select
        className="w-[180px]"
        aria-label={`${label} sound`}
        value={value ?? SILENT}
        onValueChange={pick}
        options={[{ value: SILENT, label: 'Silent' }, ...SYSTEM_SOUNDS.map((s) => ({ value: s, label: s }))]}
      />
      <IconButton
        icon={Play}
        size="sm"
        variant="outline"
        label={`Play the ${label} sound`}
        disabled={value === null}
        onClick={() => {
          if (value) void playSoundPreview(value).catch(failed);
        }}
      />
    </Row>
  );
}
