#!/bin/bash
# `npm run install:local`: build the release app and install it over /Applications/MuxCode.app on this Mac, even from a session
# inside MuxCode. The swap itself runs detached (scripts/install-local-apply.sh, in its own session), so it carries on after
# MuxCode quits, and it opens the new app when done. Progress: ~/Library/Logs/muxcode-install.log.
#
#   npm run install:local                      build, then install
#   npm run install:local -- --no-build        install the last build (apps/desktop/dist/mac-arm64/MuxCode.app)
#   npm run install:local -- --delay 15        wait 15 s before quitting MuxCode (the default is 3 s; use more from inside MuxCode)
#   npm run install:local -- --allow-adhoc     install even without a signing identity (computer control is then off)
#
# Every install carries MuxCode Computer Helper and is signed with this Mac's Apple Development or Developer ID identity
# (build/identity.cjs): an ad-hoc build has no team, so the helper cannot verify MuxCode and computer control is off (ARCHITECTURE
# §5.21). Without an identity it stops before touching /Applications, unless --allow-adhoc.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/desktop/dist/mac-arm64/MuxCode.app"
LOG="$HOME/Library/Logs/muxcode-install.log"
BUILD=1
DELAY=3
ALLOW_ADHOC=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) BUILD=0 ;;
    --allow-adhoc) ALLOW_ADHOC=1 ;;
    --delay) DELAY="${2:?--delay needs seconds}"; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

NO_IDENTITY="No code-signing identity on this Mac, so the build would be signed ad hoc and computer control would be off.
Make one (free with any Apple ID): Xcode › Settings › Accounts › add your Apple ID › Manage Certificates › + › Apple Development.
Then run this again. To install anyway without computer control: npm run install:local -- --allow-adhoc"

if [ "$BUILD" = 1 ]; then
  if [ "$ALLOW_ADHOC" = 0 ] && [ -z "${MUXCODE_SIGN_IDENTITY:-}" ] \
    && ! security find-identity -v -p codesigning | grep -qE '"(Developer ID Application|Apple Development):'; then
    echo "$NO_IDENTITY" >&2; exit 1
  fi
  [ "${MUXCODE_SKIP_HELPER:-}" = 1 ] && { echo "MUXCODE_SKIP_HELPER=1 is set: unset it, every install carries the computer helper." >&2; exit 1; }
  echo "Building the release app (npm run dist in apps/desktop)…"
  (cd "$ROOT/apps/desktop" && npm run dist)
fi
[ -d "$APP" ] || { echo "No built app at $APP. Run without --no-build." >&2; exit 1; }
codesign --verify --deep --strict "$APP" || { echo "The built app's signature does not verify." >&2; exit 1; }
# The computer helper, always: its signed payload and the peer-check tool (build/sign.cjs).
for f in "Contents/Resources/computer-helper/MuxCode Computer Helper.app.zip" "Contents/Resources/computer-helper/manifest.json" "Contents/Helpers/muxcode-peercheck"; do
  [ -e "$APP/$f" ] || { echo "The built app has no $f: the computer helper is missing. Rebuild without MUXCODE_SKIP_HELPER." >&2; exit 1; }
done
if [ "$ALLOW_ADHOC" = 0 ] && codesign -dv "$APP" 2>&1 | grep -q '^TeamIdentifier=not set'; then
  echo "$NO_IDENTITY" >&2; exit 1
fi

mkdir -p "$(dirname "$LOG")"
# A new session (setsid) with no terminal: quitting MuxCode, and any terminal it hosts, does not reach the worker.
perl -e 'use POSIX qw(setsid); my $p = fork; exit if $p; setsid();
  open(STDIN, "<", "/dev/null"); open(STDOUT, ">>", $ARGV[0]); open(STDERR, ">&STDOUT");
  exec "/bin/bash", $ARGV[1], $ARGV[2], $ARGV[3]' \
  "$LOG" "$ROOT/scripts/install-local-apply.sh" "$APP" "$DELAY"
if [ -d /Applications/MuxCode.app ]; then
  echo "Installing in the background: MuxCode quits in ${DELAY} s and reopens on the new build. Log: $LOG"
else
  echo "Installing in the background: MuxCode opens from /Applications in a few seconds. Log: $LOG"
fi
