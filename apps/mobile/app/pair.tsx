// Pairing: point the camera at the code the Mac is showing, then read six digits off this screen and type them **at the Mac**
// (docs/REMOTE.md §4.1, §4.2).
//
// The order on screen is the order of the trust decision, and it is worth keeping in that order:
//
//   1. The camera reads the QR. What it gets is host, port, the Mac's public key and a one-time psk — no private key and no token.
//   2. XXpsk0 runs, and the phone **aborts** if the Mac's static key is not the one in the code. That is what makes a machine in
//      the middle on the same Wi-Fi pointless, and it happens before this screen shows anything.
//   3. Six digits appear here, big. They are not a password and nothing about them is secret: they only have to match. Typing them
//      at the Mac is what turns "whoever reached the listener first" into "the device the owner is holding" (§4.2).
//   4. Nothing is stored on this phone until the Mac's `welcome` says the owner typed them.
//
// The screen never renders a bare spinner: every way this can fail has its own sentence (`pairingFailureCopy`), because "pairing
// failed" sends the owner to the wrong machine.
//
// The shape is the design canvas's four pairing frames: a welcome that is a hero and one call to action pinned to the foot, a
// viewfinder that is camera and nothing else, six digits in six tiles, and a single field. Every state the canvas does not draw —
// the camera switched off, a code that will not parse, a Mac that never answers — is still here, in the same type.
//
// On a tablet every page but the viewfinder keeps the composition's own narrow column, centred (src/layout `NARROW_COLUMN_WIDTH`,
// DESIGN §6.17 "On a tablet"); the camera still runs edge to edge.

import { CameraView, useCameraPermissions } from 'expo-camera';
import { router } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { Banner, Button, Notice, Screen, Text } from '../src/components';
import { Column, NARROW_COLUMN_WIDTH } from '../src/layout';
import { SasDigits } from '../src/pairing/SasDigits';
import { ScanFrameIcon } from '../src/pairing/ScanFrameIcon';
import { RETICLE_SIZE, SCAN_DIM, ScanReticle } from '../src/pairing/ScanReticle';
import { WaitingDot } from '../src/pairing/WaitingDot';
import { pairingFailureCopy, readScannedCode, readTypedAddress, refusalCopy, type RefusalCopy } from '../src/remote/invite';
import { remoteActions } from '../src/state/remote';
import { useTheme, type Theme } from '../src/theme';

type Stage =
  | { name: 'intro' }
  | { name: 'scanning' }
  | { name: 'typing' }
  /** The socket is up and XXpsk0 is running. Seconds on a LAN. */
  | { name: 'handshaking' }
  /** The six digits are on screen and the Mac is waiting for the owner to type them. */
  | { name: 'confirming'; sas: string }
  | { name: 'failed'; copy: RefusalCopy };

/**
 * The Mac's pairing window (docs/REMOTE.md §4.1): one attempt, ninety seconds, single use. It opens when the owner presses Pair
 * a device **at the Mac**, which is before this phone scanned anything, so counting it from the scan gives an upper bound on
 * what is left and never an over-promise — which is why the line says "at most".
 */
const PAIRING_WINDOW_MS = 90_000;

/** Why a pasted line did not become a pairing attempt. Both keep the owner on the field instead of throwing them to a failure. */
const NOT_A_LINK: RefusalCopy = {
  title: 'That is not a pairing link',
  detail:
    'The line your Mac shows under the code begins muxcode://pair? — paste the whole of it, or scan the code instead.',
};

/** What the owner's own settings app is called. `Linking.openSettings()` opens the right one either way; only the words differ. */
const SETTINGS_APP = Platform.OS === 'ios' ? 'iOS Settings' : 'Settings';

const ADDRESS_ALONE: RefusalCopy = {
  title: 'An address on its own is not enough',
  detail:
    'Pairing also needs the key this phone pins to your Mac and a one-time secret that only exists while the code is on screen, and both of those are in the link. Once this phone is paired, the address is the part you can change by hand — that field is in Settings.',
};

export default function PairScreen() {
  const theme = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [stage, setStage] = useState<Stage>({ name: 'intro' });
  const [typed, setTyped] = useState('');
  const [typedProblem, setTypedProblem] = useState<RefusalCopy | null>(null);
  // A ref rather than state: `onBarcodeScanned` fires many times a second and a state update would not have landed before the
  // next frame arrived, so the same code would be paired twice.
  const busy = useRef(false);
  // When this phone read the code, in epoch ms — the start of the countdown the digits screen shows.
  const scannedAt = useRef(Date.now());

  const begin = useCallback(
    async (scanned: string) => {
      if (busy.current) return;
      const read = readScannedCode(scanned);
      if (!read.ok) {
        // Something that is not ours is the ordinary case while the camera is pointed at a room: keep scanning rather than
        // interrupting with an error the owner did not cause.
        if (read.refusal.kind === 'not-ours') return;
        busy.current = true;
        setStage({ name: 'failed', copy: refusalCopy(read.refusal) });
        return;
      }
      busy.current = true;
      scannedAt.current = Date.now();
      setStage({ name: 'handshaking' });
      const outcome = await remoteActions().pairWith(read.invite, {
        onSas: (sas) => setStage({ name: 'confirming', sas }),
      });
      busy.current = false;
      if (outcome.ok) {
        // Back to the tabs: Sessions is what the app is for, and it is already connected by the time this runs.
        router.replace('/');
        return;
      }
      setStage({ name: 'failed', copy: pairingFailureCopy(outcome.cause) });
    },
    [],
  );

  /**
   * The pasted line. A camera pointed at the room produces `not-ours` constantly and is rightly ignored, but a line the owner
   * deliberately pasted is different: saying nothing at all is the silence docs/REMOTE.md §9 forbids, so the two ways of being
   * not-ours — a Mac address, and anything else — each get their sentence, on the field, without losing what was typed.
   */
  const submitTyped = useCallback(() => {
    const read = readScannedCode(typed);
    if (!read.ok && read.refusal.kind === 'not-ours') {
      setTypedProblem(readTypedAddress(typed) !== null ? ADDRESS_ALONE : NOT_A_LINK);
      return;
    }
    setTypedProblem(null);
    void begin(typed);
  }, [typed, begin]);

  const restart = useCallback(() => {
    busy.current = false;
    setTyped('');
    setTypedProblem(null);
    setStage({ name: 'intro' });
  }, []);

  const leave = useCallback(() => {
    remoteActions().cancelPairing();
    busy.current = false;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);

  // The viewfinder is the one stage that is not a page: the camera runs edge to edge and the chrome floats on it.
  if (stage.name === 'scanning') {
    return (
      <Screen edges={PAGE_EDGES} style={{ backgroundColor: theme.colours.terminal }}>
        <Scanner
          theme={theme}
          onScanned={(data) => void begin(data)}
          onBack={restart}
          onGiveUp={() => setStage({ name: 'typing' })}
        />
      </Screen>
    );
  }

  return (
    <Screen edges={PAGE_EDGES}>
      <Column max={NARROW_COLUMN_WIDTH}>
        {stage.name === 'intro' ? (
          <Intro
            theme={theme}
            permission={permission}
            onBack={leave}
            onAsk={() => {
              void requestPermission().then((next) => {
                if (next.granted) setStage({ name: 'scanning' });
              });
            }}
            onScan={() => setStage({ name: 'scanning' })}
            onType={() => setStage({ name: 'typing' })}
          />
        ) : null}

        {stage.name === 'typing' ? (
          <Typing
            theme={theme}
            value={typed}
            problem={typedProblem}
            onChange={(next) => {
              setTyped(next);
              setTypedProblem(null);
            }}
            onSubmit={submitTyped}
            onBack={restart}
          />
        ) : null}

        {stage.name === 'handshaking' ? <Handshaking theme={theme} onCancel={leave} /> : null}

        {stage.name === 'confirming' ? (
          <Confirm theme={theme} sas={stage.sas} scannedAt={scannedAt.current} onCancel={leave} />
        ) : null}

        {stage.name === 'failed' ? <Failure theme={theme} copy={stage.copy} onRetry={restart} onBack={leave} /> : null}
      </Column>
    </Screen>
  );
}

/** A page insets itself at the foot too: this screen is not inside the tab bar, and its call to action sits on the edge. */
const PAGE_EDGES = ['top', 'left', 'right', 'bottom'] as const;

// ---------------------------------------------------------------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------------------------------------------------------------

function Intro(props: {
  theme: Theme;
  permission: { granted: boolean; canAskAgain: boolean } | null;
  onBack: () => void;
  onAsk: () => void;
  onScan: () => void;
  onType: () => void;
}) {
  const { theme, permission } = props;
  const granted = permission?.granted === true;
  const blocked = permission !== null && !permission.granted && !permission.canAskAgain;

  return (
    <>
      <Header theme={theme} onBack={props.onBack} label="Close pairing" />
      <Centre theme={theme}>
        {/* The mark: a 48 pt tile with the brand's dot in it. The app has no logo on the phone, and a wordmark here would be
            the second time the screen says MuxCode. */}
        <View
          style={[
            styles.mark,
            { backgroundColor: theme.colours.surface2, borderColor: theme.colours.border, borderRadius: theme.radii.card },
          ]}
        >
          <View style={[styles.markDot, { backgroundColor: theme.colours.primary }]} />
        </View>
        <View style={styles.hero}>
          <Text variant="display" style={styles.centred}>
            Control MuxCode from your phone
          </Text>
          <Text variant="body" style={[styles.centred, { marginTop: theme.space.xl }]}>
            Your Mac keeps running everything. This app is a screen and a keyboard for it, on your own Wi-Fi. It cannot reach your
            Mac from anywhere else.
          </Text>
        </View>
        {/* Quieter than the hero and louder than the footnote: what pairing grants, and the two things not to do with the code.
            Neither is on the canvas, and neither is decoration — §4.2 is the reason this screen is worth reading once.
            The grant is REMOTE.md §3.2's "read-plus-prompt and nothing more": reading and prompting come with the pairing, a
            plain allow/deny is free under the `permissionAnswer` guard, and `write` / `bypass` are armed per device at the Mac.
            Keep this sentence honest against that table — it is the first thing a new owner reads about what they are granting. */}
        <View style={[styles.counsel, { gap: theme.space.md }]}>
          <Text variant="meta" style={styles.centred}>
            Pairing lets this phone read your sessions, send prompts and answer a request. Changing files, committing and
            bypassing permissions are each armed separately, per device, on your Mac. The terminal stays there.
          </Text>
          <Text variant="meta" style={styles.centred}>
            Don&apos;t show that code on a screen share, and don&apos;t pair on a network you don&apos;t control. It only works on
            the network your Mac is on, and only while it is on screen.
          </Text>
        </View>
      </Centre>

      <Foot theme={theme}>
        {blocked ? (
          <>
            {/* The camera is off for MuxCode: the one thing this screen is for cannot be done, so the button becomes the way to
                fix that and the link below stays the way round it. */}
            <Notice
              title="The camera is switched off for MuxCode"
              detail={`Pairing reads one square code and the camera is used for nothing else. Turn it on for MuxCode in ${SETTINGS_APP}, or paste the code's link instead.`}
            />
            <Button variant="primary" label={`Open ${SETTINGS_APP}`} onPress={() => void Linking.openSettings()} />
          </>
        ) : (
          <Button
            variant="primary"
            label="Scan the code on your Mac"
            icon={<ScanFrameIcon colour={theme.colours.onPrimaryLabel} />}
            onPress={granted ? props.onScan : props.onAsk}
          />
        )}
        <Button variant="link" label="Enter the code's link instead" onPress={props.onType} />
        <Text variant="meta" tone="text4" style={[styles.centred, { marginTop: theme.space.xs }]}>
          Open MuxCode on your Mac, then Settings › Remote control.
        </Text>
      </Foot>
    </>
  );
}

function Scanner(props: { theme: Theme; onScanned: (data: string) => void; onBack: () => void; onGiveUp: () => void }) {
  const { theme } = props;
  return (
    <View style={styles.scanner}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        // QR only: the code is a QR (§4.1), and every other symbology the scanner could match is one more thing to reject.
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={(result) => props.onScanned(result.data)}
      />
      {/* The veil, the reticle and the sentence all sit above the preview and none of them catches a touch except the chrome. */}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: SCAN_DIM }]} pointerEvents="none" />
      <View style={styles.reticle} pointerEvents="none">
        <ScanReticle size={RETICLE_SIZE} />
      </View>
      <View style={styles.scanHeader}>
        <BackChevron theme={theme} onPress={props.onBack} label="Back" />
      </View>
      <View style={styles.scanSay} pointerEvents="none">
        <Text variant="body" tone="transcript" style={styles.centred}>
          Point at the QR code in Settings › Remote control on your Mac.
        </Text>
      </View>
      <View style={[styles.scanFoot, { padding: theme.layout.gutter }]}>
        <Button variant="link" label="Enter the link manually" onPress={props.onGiveUp} />
      </View>
    </View>
  );
}

function Typing(props: {
  theme: Theme;
  value: string;
  problem: RefusalCopy | null;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onBack: () => void;
}) {
  const { theme } = props;
  return (
    <>
      <Header theme={theme} onBack={props.onBack} label="Back" title="Enter the code's link" />
      <ScrollView
        style={styles.flex}
        contentContainerStyle={{ paddingHorizontal: theme.layout.gutter, paddingTop: theme.space['5xl'], gap: theme.space.md }}
        keyboardShouldPersistTaps="handled"
      >
        <Text variant="ui" tone="text2">
          Pairing link
        </Text>
        <TextInput
          value={props.value}
          onChangeText={props.onChange}
          placeholder="muxcode://pair?v=1&h=…"
          placeholderTextColor={theme.colours.text4}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          // Multiline, against the canvas's single 48 pt line: a pairing link is a hundred and fifty characters, and a field
          // that shows twelve of them at a time cannot be checked by eye before it is sent.
          multiline
          style={[
            styles.input,
            {
              backgroundColor: theme.colours.surface2,
              borderColor: theme.colours.inputBorder,
              borderRadius: theme.radii.control,
              color: theme.colours.text,
              // The `monoInput` role, applied by hand: a TextInput is not our `Text`, and a field the owner reads a link back
              // out of is the one place the mono face has to be the 15 px one.
              fontFamily: theme.type.monoInput.fontFamily,
              fontSize: theme.type.monoInput.fontSize,
              lineHeight: theme.type.monoInput.lineHeight,
            },
          ]}
        />
        <Text variant="secondary" tone="text3">
          Your Mac shows this link under the code, in Settings › Remote control. An address on its own cannot pair.
        </Text>
        {props.problem ? (
          <View style={{ marginTop: theme.space.md }}>
            <Banner tone="warning" title={props.problem.title} detail={props.problem.detail} />
          </View>
        ) : null}
      </ScrollView>
      <Foot theme={theme}>
        <Button
          variant="primary"
          label="Continue"
          disabled={props.value.trim() === ''}
          disabledReason="Paste the link your Mac shows under the code."
          onPress={props.onSubmit}
        />
      </Foot>
    </>
  );
}

function Handshaking(props: { theme: Theme; onCancel: () => void }) {
  const { theme } = props;
  return (
    <>
      <Centre theme={theme}>
        <Text variant="pageTitle" style={styles.centred}>
          Talking to your Mac…
        </Text>
        <Text variant="paragraph" style={[styles.centred, { marginTop: theme.space['2xl'] }]}>
          Checking that the Mac answering at that address is the one whose code you scanned. If it is not, this stops here.
        </Text>
      </Centre>
      <Foot theme={theme} align="center">
        {/* The canvas's breathing dot rather than a spinner, and the same one the digits screen waits under: a handshake on a
            LAN is seconds, and what the owner needs to see is that it is still live. */}
        <View style={[styles.waiting, { gap: theme.space.md }]}>
          <WaitingDot />
          <Text variant="paragraph">Connecting…</Text>
        </View>
        <Button variant="ghost" label="Cancel" onPress={props.onCancel} style={styles.cancel} />
      </Foot>
    </>
  );
}

function Confirm(props: { theme: Theme; sas: string; scannedAt: number; onCancel: () => void }) {
  const { theme, sas } = props;
  const left = useWindowLeft(props.scannedAt);
  return (
    <>
      <Centre theme={theme}>
        <Text variant="pageTitle" style={styles.centred}>
          Type these digits on your Mac
        </Text>
        <View style={{ marginTop: theme.space['5xl'] }}>
          <SasDigits sas={sas} />
        </View>
        <Text variant="paragraph" style={[styles.centred, { marginTop: theme.space['5xl'] }]}>
          Your Mac will ask you to type them. They are compared, not secret — anyone can see them; only your Mac can confirm
          them.
        </Text>
        <Text variant="meta" style={[styles.centred, { marginTop: theme.space['5xl'] }]}>
          {left === null ? 'The code’s ninety seconds are up — show a new one on your Mac.' : `This code works for at most ${left}`}
        </Text>
        {/* §4.2, and the one sentence on this screen that is about someone else: different digits at the Mac means another
            device on this network got there first, and the answer is Don't pair — there, not here. */}
        <Text variant="meta" style={[styles.centred, { marginTop: theme.space['2xl'] }]}>
          If your Mac is showing different digits, choose Don&apos;t pair there. Someone else on this network scanned the code
          first — nothing will be paired, the code is spent, and that is worth knowing.
        </Text>
      </Centre>

      <Foot theme={theme} align="center">
        <View style={[styles.waiting, { gap: theme.space.md }]}>
          <WaitingDot />
          <Text variant="paragraph">Waiting on your Mac…</Text>
        </View>
        <Button variant="ghost" label="Cancel" onPress={props.onCancel} style={styles.cancel} />
      </Foot>
    </>
  );
}

function Failure(props: { theme: Theme; copy: RefusalCopy; onRetry: () => void; onBack: () => void }) {
  const { theme, copy } = props;
  return (
    <>
      <Header theme={theme} onBack={props.onBack} label="Close pairing" />
      <Centre theme={theme}>
        <Text variant="pageTitle" style={styles.centred}>
          {copy.title}
        </Text>
        <Text variant="body" style={[styles.centred, { marginTop: theme.space['2xl'] }]}>
          {copy.detail}
        </Text>
      </Centre>
      <Foot theme={theme}>
        <Button variant="primary" label="Try again" onPress={props.onRetry} />
      </Foot>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * What is left of the Mac's window, as `m:ss`, or null once it has run out. One tick a second, and the interval stops itself at
 * zero rather than counting into negative numbers behind a sentence that no longer changes.
 */
function useWindowLeft(scannedAt: number): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick >= scannedAt + PAIRING_WINDOW_MS) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [scannedAt]);

  const remaining = scannedAt + PAIRING_WINDOW_MS - now;
  if (remaining <= 0) return null;
  const seconds = Math.ceil(remaining / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The screen's body, centred on the frame: the canvas's hero, the digits and every sentence that is not a control. */
function Centre(props: { theme: Theme; children: React.ReactNode }) {
  const { theme } = props;
  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[styles.centre, { paddingHorizontal: theme.space['6xl'] }]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {props.children}
    </ScrollView>
  );
}

/** The call to action, pinned to the foot of the frame, at the canvas's 20 pt gutter. */
function Foot(props: { theme: Theme; align?: 'stretch' | 'center'; children: React.ReactNode }) {
  const { theme } = props;
  return (
    <View
      style={{
        paddingHorizontal: theme.layout.gutter,
        paddingBottom: theme.space['3xl'],
        gap: theme.space.xl,
        alignItems: props.align ?? 'stretch',
      }}
    >
      {props.children}
    </View>
  );
}

function Header(props: { theme: Theme; onBack: () => void; label: string; title?: string }) {
  const { theme } = props;
  return (
    <View style={[styles.header, { paddingHorizontal: theme.space.xl, paddingBottom: theme.space['2xl'], gap: theme.space.lg }]}>
      <BackChevron theme={theme} onPress={props.onBack} label={props.label} />
      {props.title ? <Text variant="screenTitle">{props.title}</Text> : null}
    </View>
  );
}

function BackChevron(props: { theme: Theme; onPress: () => void; label: string; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={12}
      style={[styles.chevron, props.style]}
    >
      <ChevronLeft size={20} color={props.theme.colours.text2} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  chevron: { width: 28, height: 28, alignItems: 'flex-start', justifyContent: 'center' },
  centre: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 24 },
  centred: { textAlign: 'center' },
  mark: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  markDot: { width: 10, height: 10, borderRadius: 5 },
  hero: { marginTop: 20 },
  // The two quiet paragraphs sit a little narrower than the hero, so they read as a footnote to it rather than a third line of it.
  counsel: { marginTop: 24, paddingHorizontal: 4 },
  // 48 pt and 14 pt of horizontal padding are the canvas's field; the vertical padding is what makes it 48 with one line in it.
  input: { minHeight: 48, paddingVertical: 12, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, textAlignVertical: 'top' },
  scanner: { flex: 1, overflow: 'hidden' },
  reticle: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  scanHeader: { position: 'absolute', top: 0, left: 12, right: 12, minHeight: 44, justifyContent: 'center' },
  // 96 pt off the foot of the frame, which is where the canvas puts the one sentence that has to be read while aiming.
  scanSay: { position: 'absolute', left: 0, right: 0, bottom: 96, paddingHorizontal: 40 },
  scanFoot: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  // A bordered button that hugs its own word, rather than the full-width weight of a call to action.
  cancel: { alignSelf: 'center', paddingHorizontal: 20 },
  waiting: { flexDirection: 'row', alignItems: 'center' },
});
