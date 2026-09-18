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

import { CameraView, useCameraPermissions } from 'expo-camera';
import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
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

import { Card as Surface, Screen, Text } from '../src/components';
import { pairingFailureCopy, readScannedCode, refusalCopy, type RefusalCopy } from '../src/remote/invite';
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

export default function PairScreen() {
  const theme = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [stage, setStage] = useState<Stage>({ name: 'intro' });
  const [typed, setTyped] = useState('');
  // A ref rather than state: `onBarcodeScanned` fires many times a second and a state update would not have landed before the
  // next frame arrived, so the same code would be paired twice.
  const busy = useRef(false);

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

  const restart = useCallback(() => {
    busy.current = false;
    setTyped('');
    setStage({ name: 'intro' });
  }, []);

  const leave = useCallback(() => {
    remoteActions().cancelPairing();
    busy.current = false;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);

  return (
    <Screen>
      <View style={[styles.header, { paddingHorizontal: theme.space['3xl'], paddingVertical: theme.space.xl }]}>
        <Pressable onPress={leave} accessibilityRole="button" hitSlop={12}>
          <Text tone="primaryText">{stage.name === 'confirming' ? 'Stop' : 'Close'}</Text>
        </Pressable>
      </View>
      {stage.name === 'scanning' ? (
        <Scanner theme={theme} onScanned={(data) => void begin(data)} onGiveUp={() => setStage({ name: 'typing' })} />
      ) : (
        <ScrollView
          contentContainerStyle={[styles.body, { paddingHorizontal: theme.space['3xl'], paddingBottom: theme.space['6xl'], gap: theme.space['2xl'] }]}
          keyboardShouldPersistTaps="handled"
        >
          {stage.name === 'intro' ? (
            <Intro
              theme={theme}
              permission={permission}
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
            <Typing theme={theme} value={typed} onChange={setTyped} onSubmit={() => void begin(typed)} onBack={restart} />
          ) : null}

          {stage.name === 'handshaking' ? (
            <View style={{ gap: theme.space.lg }}>
              <Text variant="pageTitle">Talking to your Mac…</Text>
              <Text variant="secondary">
                Checking that the Mac answering at that address is the one whose code you scanned. If it is not, this stops here.
              </Text>
              <ActivityIndicator color={theme.colours.text3} />
            </View>
          ) : null}

          {stage.name === 'confirming' ? <Confirm theme={theme} sas={stage.sas} /> : null}

          {stage.name === 'failed' ? (
            <Failure theme={theme} copy={stage.copy} onRetry={restart} />
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------------------------------------------------------------

function Intro(props: {
  theme: Theme;
  permission: { granted: boolean; canAskAgain: boolean } | null;
  onAsk: () => void;
  onScan: () => void;
  onType: () => void;
}) {
  const { theme, permission } = props;
  const granted = permission?.granted === true;
  const blocked = permission !== null && !permission.granted && !permission.canAskAgain;

  return (
    <View style={{ gap: theme.space['2xl'] }}>
      <Text variant="pageTitle">Pair with your Mac</Text>
      <Text variant="secondary">
        On your Mac, open Settings › Remote control, turn it on and press Pair a device. It shows a square code for ninety
        seconds.
      </Text>

      {granted ? (
        <PrimaryButton theme={theme} label="Scan the code" onPress={props.onScan} />
      ) : blocked ? (
        <Card theme={theme}>
          <Text>The camera is switched off for MuxCode</Text>
          <Text variant="secondary">
            Pairing reads one square code and the camera is used for nothing else. Turn it on for MuxCode in iOS Settings, or pair
            by pasting the code&apos;s link instead.
          </Text>
          <SecondaryButton theme={theme} label="Open iOS Settings" onPress={() => void Linking.openSettings()} />
        </Card>
      ) : (
        <PrimaryButton theme={theme} label="Allow the camera" onPress={props.onAsk} />
      )}

      <Pressable onPress={props.onType} accessibilityRole="button">
        <Text tone="primaryText">Paste the code&apos;s link instead</Text>
      </Pressable>

      <Card theme={theme} tone="surface2">
        <Text variant="section">Before you scan</Text>
        <Text variant="secondary">
          Don&apos;t show that code on a screen share, and don&apos;t pair on a network you don&apos;t control. It only works on
          the network your Mac is on, and only while it is on screen.
        </Text>
      </Card>

      <Text variant="meta">
        This phone will be able to read your sessions and watch them stream. It cannot send, approve anything or open a terminal —
        those stay at the Mac.
      </Text>
    </View>
  );
}

function Scanner(props: { theme: Theme; onScanned: (data: string) => void; onGiveUp: () => void }) {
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
      <View style={[styles.scannerFoot, { padding: theme.space['3xl'], gap: theme.space.lg, backgroundColor: theme.colours.scrim }]}>
        <Text tone="text">Point the camera at the code on your Mac</Text>
        <Pressable onPress={props.onGiveUp} accessibilityRole="button">
          <Text tone="primaryText">It won&apos;t scan — let me paste the link</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Typing(props: { theme: Theme; value: string; onChange: (v: string) => void; onSubmit: () => void; onBack: () => void }) {
  const { theme } = props;
  return (
    <View style={{ gap: theme.space['2xl'] }}>
      <Text variant="pageTitle">Paste the code&apos;s link</Text>
      <Text variant="secondary">
        The code your Mac shows is a short `muxcode://pair` link. Paste the whole line here and this phone will do exactly what
        scanning it would have done.
      </Text>
      <TextInput
        value={props.value}
        onChangeText={props.onChange}
        placeholder="muxcode://pair?v=1&h=…"
        placeholderTextColor={theme.colours.text4}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        multiline
        style={[
          styles.input,
          {
            backgroundColor: theme.colours.inset,
            borderColor: theme.colours.inputBorder,
            borderRadius: theme.radii.input,
            color: theme.colours.text,
            fontFamily: theme.fonts.mono.regular,
            padding: theme.space['2xl'],
          },
        ]}
      />
      <PrimaryButton theme={theme} label="Pair" onPress={props.onSubmit} disabled={props.value.trim() === ''} />
      <Card theme={theme} tone="surface2">
        <Text variant="section">An address on its own is not enough</Text>
        <Text variant="secondary">
          Typing `192.168.1.24:7845` cannot pair: the code also carries the key this phone pins to your Mac, and a one-time secret
          that only exists while the code is on screen. Once this phone is paired, the address is the part you can change by hand —
          that field is in Settings.
        </Text>
      </Card>
      <Pressable onPress={props.onBack} accessibilityRole="button">
        <Text tone="primaryText">Back</Text>
      </Pressable>
    </View>
  );
}

function Confirm(props: { theme: Theme; sas: string }) {
  const { theme, sas } = props;
  return (
    <View style={{ gap: theme.space['2xl'] }}>
      <Text variant="pageTitle">Type these at your Mac</Text>
      <View
        style={[
          styles.sas,
          { backgroundColor: theme.colours.surface2, borderColor: theme.colours.border, borderRadius: theme.radii.card, paddingVertical: theme.space['5xl'] },
        ]}
      >
        {/* Grouped three and three, and never masked: they are not a password (DESIGN §6.15). `accessibilityLabel` spells them
            out, because "four one nine, eight zero two" read as one number is unusable by ear. */}
        <Text
          accessibilityLabel={sas.split('').join(' ')}
          style={[styles.sasDigits, { color: theme.colours.text, fontFamily: theme.fonts.mono.medium }]}
        >
          {`${sas.slice(0, 3)} ${sas.slice(3)}`}
        </Text>
      </View>
      <Text variant="secondary">
        Your Mac is asking for six digits. Type these into it and press Confirm. Nothing is stored on this phone until you do.
      </Text>
      <Card theme={theme} tone="surface2">
        <Text variant="section">If your Mac shows different digits</Text>
        <Text variant="secondary">
          Choose Don&apos;t pair, there. Someone else on this network scanned the code first — nothing will be paired, the code is
          spent, and that is worth knowing for reasons well beyond MuxCode.
        </Text>
      </Card>
      <ActivityIndicator color={theme.colours.text3} />
    </View>
  );
}

function Failure(props: { theme: Theme; copy: RefusalCopy; onRetry: () => void }) {
  const { theme, copy } = props;
  return (
    <View style={{ gap: theme.space['2xl'] }}>
      <Text variant="pageTitle">{copy.title}</Text>
      <Text variant="secondary">{copy.detail}</Text>
      <PrimaryButton theme={theme} label="Try again" onPress={props.onRetry} />
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------------------------------------------------------------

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
        },
      ]}
    >
      <Text tone={props.disabled ? 'text3' : 'onPrimary'}>{props.label}</Text>
    </Pressable>
  );
}

function SecondaryButton(props: { theme: Theme; label: string; onPress: () => void }) {
  const { theme } = props;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface3,
          borderColor: theme.colours.border,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      <Text>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'flex-start' },
  body: { paddingTop: 4 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  input: { minHeight: 88, borderWidth: StyleSheet.hairlineWidth, textAlignVertical: 'top' },
  scanner: { flex: 1, overflow: 'hidden' },
  scannerFoot: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'flex-start' },
  sas: { alignItems: 'center', borderWidth: StyleSheet.hairlineWidth },
  // Big enough to read at arm's length while the other hand is on the Mac's keyboard, which is the whole ergonomics of §4.1.
  sasDigits: { fontSize: Platform.OS === 'ios' ? 52 : 48, lineHeight: 62, letterSpacing: 6 },
});
