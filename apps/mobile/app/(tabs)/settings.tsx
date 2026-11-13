// Settings — the Mac this phone is paired with, the state of the connection, and what this device is allowed to do.
//
// Three things on this screen are decisions rather than layout, and the copy must never soften them (DESIGN §6.15,
// docs/REMOTE.md §3.4, §6):
//
//  - **The capabilities here are a read-out, not a control.** They are armed at the Mac, per device, behind physical access, and
//    they turn themselves off after eight hours. A switch on this screen would be the whole of §3.4 undone, so there is none.
//  - **The phone's own lock is convenience, not the control.** It is a speed bump against someone holding a found phone. The line
//    about it says so.
//  - **While this app is closed, nothing reaches it at all.** There is no push notification, because there is no server — so a
//    session waiting for an answer simply waits (§6).
//
// Everything that can fail says which of the named states it is in and what would fix it, never a spinner (§9).
//
// On a tablet the cards keep a page's column, centred (src/layout `COLUMN_WIDTH`, DESIGN §6.17 "On a tablet"): a paragraph about
// what this device may do is not easier to read at 1,300 points.

import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';

import { CAP_LABELS, REMOTE_CAPS } from '@protocol/policy';
import { timeAgo } from '@shared/format';

import { CONNECTION_TONE_COLOUR, Card as Surface, Screen, Text } from '../../src/components';
import { COLUMN_WIDTH, useTabBarInset } from '../../src/layout';
import { readTypedAddress } from '../../src/remote/invite';
import type { ConnectionTone } from '../../src/remote/machine';
import { remoteActions, useRemote } from '../../src/state/remote';
import { useTheme, type Theme } from '../../src/theme';

export default function SettingsScreen() {
  const theme = useTheme();
  const bottomInset = useTabBarInset();

  const phase = useRemote((s) => s.machine.phase);
  const copy = useRemote((s) => s.copy);
  const paired = useRemote((s) => s.paired);
  const mac = useRemote((s) => s.mac);
  const lastSyncedAt = useRemote((s) => s.lastSyncedAt);
  const caps = useRemote((s) => s.caps);
  const capsUntil = useRemote((s) => s.capsUntil);
  const protectionNote = useRemote((s) => s.protectionNote);
  const vaultProblem = useRemote((s) => s.vaultProblem);

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: theme.space['3xl'], paddingBottom: bottomInset + theme.space['3xl'], gap: theme.space['4xl'] },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <Text variant="pageTitle">Settings</Text>

        <View style={{ gap: theme.space.md }}>
          <Text variant="section">Your Mac</Text>
          <Card theme={theme}>
            {phase === 'revoked' ? (
              <Revoked theme={theme} />
            ) : !paired ? (
              <Unpaired theme={theme} />
            ) : (
              <Paired
                theme={theme}
                address={mac?.address ?? ''}
                appVersion={mac?.appVersion}
                pairedAt={mac?.pairedAt}
                lastSyncedAt={lastSyncedAt}
                title={copy.title}
                detail={copy.detail}
                tone={copy.tone}
                retrying={copy.retrying}
                connected={phase === 'connected'}
                stalled={phase === 'offline' || phase === 'reconnecting'}
              />
            )}
          </Card>
          {vaultProblem !== undefined ? <VaultProblem theme={theme} problem={vaultProblem} /> : null}
        </View>

        {paired && phase !== 'revoked' ? (
          <>
            <View style={{ gap: theme.space.md }}>
              <Text variant="section">What this phone may do</Text>
              <Card theme={theme}>
                <Text variant="secondary">
                  This phone reads your sessions and watches them stream. Everything below is off until you allow it on your Mac,
                  per device, and it turns itself off again eight hours later.
                </Text>
                <View style={{ gap: theme.space.sm, marginTop: theme.space.md }}>
                  {REMOTE_CAPS.map((cap) => (
                    <View key={cap} style={styles.capRow}>
                      <Text tone={caps[cap] ? 'text' : 'text3'}>{CAP_LABELS[cap]}</Text>
                      <Text variant="meta" tone={caps[cap] ? 'successText' : 'text4'}>
                        {caps[cap] ? armedFor(capsUntil) : 'Off'}
                      </Text>
                    </View>
                  ))}
                </View>
                <Text variant="meta" style={{ marginTop: theme.space.md }}>
                  There is no switch here on purpose. Arming one of these needs someone standing at the Mac.
                </Text>
              </Card>
            </View>

            <View style={{ gap: theme.space.md }}>
              <Text variant="section">This phone</Text>
              <Card theme={theme}>
                <Text variant="secondary">
                  {protectionNote ??
                    'The key that identifies this phone to your Mac is stored on this device only, and never in a backup.'}
                </Text>
                <Text variant="meta">
                  Your Mac decides what this phone may do. The lock on this phone is a speed bump if it is lost, not the control.
                </Text>
              </Card>
            </View>

            {/* The phone's half of ARCHITECTURE §5.8c. It is here rather than on Sessions for the reason the Mac puts it in
                Settings › Storage: an archived session is in no list at all, so the way back is a place you go looking for, not
                a filter on a list that no longer contains it (docs/REMOTE.md §3.3). */}
            <View style={{ gap: theme.space.md }}>
              <Text variant="section">Archived sessions</Text>
              <Card theme={theme}>
                <Text variant="secondary">
                  Archiving takes a session out of the Sessions list and stops it. Nothing on disk is touched, so this is the only
                  list it appears in — and the only way back to one.
                </Text>
                <PrimaryButton theme={theme} label="Archived sessions" onPress={() => router.push('/archived')} />
              </Card>
            </View>

            <View style={{ gap: theme.space.md }}>
              <Text variant="section">Forget this Mac</Text>
              <Card theme={theme}>
                <Text variant="secondary">
                  Deletes the key on this phone and everything it cached. Your Mac keeps its own record until you revoke this
                  device there, and pairing again needs a new code.
                </Text>
                <DangerButton
                  theme={theme}
                  label="Forget this Mac"
                  onPress={() => {
                    Alert.alert(
                      'Forget this Mac?',
                      'This phone deletes its key and its cache. Nothing on your Mac changes, and coming back means pairing again with a new code.',
                      [
                        { text: 'Keep it', style: 'cancel' },
                        { text: 'Forget', style: 'destructive', onPress: () => void remoteActions().forget() },
                      ],
                    );
                  }}
                />
              </Card>
            </View>
          </>
        ) : null}

        <View style={{ gap: theme.space.md }}>
          <Text variant="section">What this phone cannot do</Text>
          <Card theme={theme}>
            <Text variant="secondary">
              The terminal stays at the Mac. Everything else — sending a prompt, answering an approval, switching accounts — works
              here, as far as the capabilities armed for this device allow. A control that needs one you have not armed says which
              it is rather than refusing quietly.
            </Text>
            <Text variant="meta">
              And while this app is closed, nothing reaches it at all: there is no push notification, because there is no server.
              A session waiting for you simply waits.
            </Text>
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------------------------------------------------------------

function Unpaired(props: { theme: Theme }) {
  const { theme } = props;
  return (
    <>
      <Text>No Mac paired</Text>
      <Text variant="secondary">
        On your Mac, open Settings › Remote control, turn it on and press Pair a device. Then scan the code it shows.
      </Text>
      <Text variant="meta">
        Remote control works only while this phone and your Mac are on the same Wi-Fi. There is no access from anywhere else, by
        design.
      </Text>
      <PrimaryButton theme={theme} label="Pair a Mac" onPress={() => router.push('/pair')} />
    </>
  );
}

function Revoked(props: { theme: Theme }) {
  const { theme } = props;
  return (
    <>
      <Text tone="errorText">This phone is no longer paired</Text>
      <Text variant="secondary">
        Your Mac deleted the key that identified it, so this app has deleted its own copy and everything it had cached. Pair again
        at the Mac to come back.
      </Text>
      <PrimaryButton
        theme={theme}
        label="Pair again"
        onPress={() => {
          remoteActions().acknowledgeRevoked();
          router.push('/pair');
        }}
      />
    </>
  );
}

function Paired(props: {
  theme: Theme;
  address: string;
  appVersion?: string;
  pairedAt?: number;
  lastSyncedAt?: number;
  title: string;
  detail?: string;
  tone: ConnectionTone;
  retrying: boolean;
  connected: boolean;
  /**
   * The connection has failed rather than merely not started. Both the retry and the address field are offered only here: a
   * `locked` phone has nothing to retry until it is unlocked, and one three seconds into a connect has nothing to fix.
   */
  stalled: boolean;
}) {
  const { theme } = props;
  return (
    <>
      <View style={styles.stateRow}>
        {/* The status colour lives in one place, so this dot and a session row's cannot drift (components/tones.ts). */}
        <View style={[styles.dot, { backgroundColor: theme.colours[CONNECTION_TONE_COLOUR[props.tone]] }]} />
        <Text>{props.title}</Text>
      </View>
      {props.detail ? <Text variant="secondary">{props.detail}</Text> : null}

      <Text variant="mono">{props.address}</Text>
      <Text variant="meta">
        {[
          props.appVersion ? `MuxCode ${props.appVersion}` : undefined,
          props.pairedAt ? `paired ${timeAgo(props.pairedAt, Date.now(), 'long')}` : undefined,
          // "Last synced" is what the UI shows when nothing is live (§2.5). It is the truthful alternative to a stale screen
          // pretending to be current.
          props.lastSyncedAt ? `last synced ${timeAgo(props.lastSyncedAt, Date.now(), 'long')}` : 'not synced yet',
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>

      {props.stalled && !props.retrying ? (
        <PrimaryButton theme={theme} label="Try again" onPress={() => remoteActions().connectNow()} />
      ) : null}
      {props.stalled ? <AddressField theme={theme} /> : null}
    </>
  );
}

/**
 * The typed `host:port` fallback of §2.2, offered exactly where the contract says: when a connection has failed on a network
 * where the Mac should be. It re-points the address beside the **unchanged** pinned key, so typing the wrong one costs a failed
 * handshake and nothing else.
 */
function AddressField(props: { theme: Theme }) {
  const { theme } = props;
  const [value, setValue] = useState('');
  const parsed = readTypedAddress(value);
  return (
    <View style={{ gap: theme.space.md, marginTop: theme.space.md }}>
      <Text variant="section">Its address has moved</Text>
      <Text variant="secondary">
        Settings › Remote control on your Mac shows the address to type. Giving that Mac a fixed address on your router stops it
        moving in the first place.
      </Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        placeholder="192.168.1.24:7845"
        placeholderTextColor={theme.colours.text4}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        inputMode="url"
        style={[
          styles.input,
          {
            backgroundColor: theme.colours.inset,
            borderColor: theme.colours.inputBorder,
            borderRadius: theme.radii.input,
            color: theme.colours.text,
            fontFamily: theme.fonts.mono.regular,
            paddingHorizontal: theme.space['2xl'],
          },
        ]}
      />
      <PrimaryButton
        theme={theme}
        label="Use this address"
        disabled={parsed === null}
        onPress={() => {
          if (parsed) void remoteActions().useAddress(parsed);
        }}
      />
    </View>
  );
}

function VaultProblem(props: { theme: Theme; problem: 'locked' | 'unreadable' }) {
  const { theme } = props;
  if (props.problem === 'locked') {
    return (
      <Card theme={theme} tone="surface2">
        <Text>This phone did not unlock</Text>
        <Text variant="secondary">
          MuxCode needs Face ID, Touch ID or your passcode before it can use the key that identifies this phone to your Mac.
        </Text>
        <PrimaryButton theme={theme} label="Unlock" onPress={() => void remoteActions().unlock()} />
      </Card>
    );
  }
  return (
    <Card theme={theme} tone="surface2">
      <Text tone="warningText">The key on this phone can no longer be read</Text>
      <Text variant="secondary">
        iOS locks a stored key to the face or fingerprints enrolled at the time. Changing them makes it unreadable for good — and
        so does restoring this phone from a backup. Nothing is wrong at your Mac; this phone has to pair again.
      </Text>
      <PrimaryButton
        theme={theme}
        label="Pair again"
        onPress={() => {
          void remoteActions()
            .forget()
            .then(() => router.push('/pair'));
        }}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------------------------------------------------------------

/** "Turns off in 5h 58m" — the countdown the Mac is also showing, so the two screens agree. */
function armedFor(capsUntil: number | undefined): string {
  if (capsUntil === undefined) return 'On';
  const left = capsUntil - Date.now();
  if (left <= 0) return 'Off';
  const hours = Math.floor(left / 3_600_000);
  const minutes = Math.floor((left % 3_600_000) / 60_000);
  return hours > 0 ? `Turns off in ${hours}h ${minutes}m` : `Turns off in ${minutes}m`;
}

/** The shared `Card`, with this screen's own padding and the gap its stacked sentences need. */
function Card(props: { theme: Theme; tone?: 'surface' | 'surface2'; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const { theme } = props;
  return (
    <Surface fill={props.tone ?? 'surface'} style={[{ padding: theme.space['2xl'], gap: theme.space.md }, props.style]}>
      {props.children}
    </Surface>
  );
}

function PrimaryButton(props: { theme: Theme; label: string; onPress: () => void; disabled?: boolean }) {
  const { theme } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: props.disabled ? theme.colours.surface3 : pressed ? theme.colours.primaryHover : theme.colours.primary,
          borderRadius: theme.radii.control,
          marginTop: theme.space.sm,
        },
      ]}
    >
      <Text tone={props.disabled ? 'text3' : 'onPrimary'}>{props.label}</Text>
    </Pressable>
  );
}

function DangerButton(props: { theme: Theme; label: string; onPress: () => void }) {
  const { theme } = props;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: pressed ? theme.colours.errorSoft : 'transparent',
          borderColor: theme.colours.error,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: theme.radii.control,
          marginTop: theme.space.sm,
        },
      ]}
    >
      <Text tone="errorText">{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // A centred column on a tablet; on a phone the cap is wider than the screen and this is the full width it always was.
  content: { paddingTop: 12, width: '100%', maxWidth: COLUMN_WIDTH, alignSelf: 'center' },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  input: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth },
  stateRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  capRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 28 },
});
