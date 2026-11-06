#!/bin/bash
# The worker behind `npm run install:local` (scripts/install-local.sh starts it detached, in its own session, so quitting MuxCode
# does not end it). It waits, asks MuxCode to quit, swaps /Applications/MuxCode.app for the freshly built app and opens it.
# It never force-quits MuxCode itself: if the app does not quit on its own, it stops and changes nothing. One backup of the
# replaced app is kept in ~/Library/Caches/MuxCode-installer/; a failed copy puts it back.
#
#   install-local-apply.sh <path to the built MuxCode.app> [delay seconds]
set -u
NEW="${1:?usage: install-local-apply.sh <MuxCode.app> [delay]}"
DELAY="${2:-3}"
DEST="/Applications/MuxCode.app"
CACHE="$HOME/Library/Caches/MuxCode-installer"
BACKUP="$CACHE/MuxCode-previous.app"
LOG="$HOME/Library/Logs/muxcode-install.log"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }

# ps, not pgrep: macOS pgrep skips its own ancestors, and this worker may start inside MuxCode.
main_running() { ps -axo command= | grep -qxF "$DEST/Contents/MacOS/MuxCode"; }
bundle_procs() { ps -axo pid=,command= | awk -v d="$DEST/" '{ c = $0; sub(/^ *[0-9]+ /, "", c); if (index(c, d) == 1) print }'; }

log "---- install start ($NEW)"
[ -d "$NEW" ] || { log "no built app at $NEW; nothing changed"; exit 1; }
codesign --verify --deep --strict "$NEW" >> "$LOG" 2>&1 || { log "the built app's signature does not verify; nothing changed"; exit 1; }

sleep "$DELAY"
if main_running; then
  log "asking MuxCode to quit"
  # Only a running app is told to quit: telling a closed one can launch it first.
  osascript -e 'if application "MuxCode" is running then tell application "MuxCode" to quit' >> "$LOG" 2>&1
  for _ in $(seq 1 120); do main_running || break; sleep 1; done
  if main_running; then
    log "MuxCode did not quit within 120 s (a confirmation may be waiting); nothing changed"
    exit 1
  fi
  log "MuxCode quit"
fi

# Processes left from the old bundle (helpers, native hosts): ask them to stop, then make sure.
bundle_procs | awk '{print $1}' | xargs -r kill -TERM 2>/dev/null
for _ in $(seq 1 20); do [ -z "$(bundle_procs)" ] && break; sleep 1; done
if [ -n "$(bundle_procs)" ]; then
  log "processes from the old bundle still running:"; bundle_procs | cut -c1-160 >> "$LOG"
  bundle_procs | awk '{print $1}' | xargs -r kill -KILL 2>/dev/null; sleep 1
fi

mkdir -p "$CACHE"
if [ -d "$DEST" ]; then
  rm -rf "$BACKUP.old"; [ -d "$BACKUP" ] && mv "$BACKUP" "$BACKUP.old"
  if ! mv "$DEST" "$BACKUP"; then
    [ -d "$BACKUP.old" ] && mv "$BACKUP.old" "$BACKUP"
    log "could not move the installed app aside; nothing changed"; open "$DEST"; exit 1
  fi
  rm -rf "$BACKUP.old"
  log "previous app kept at $BACKUP"
fi

if ditto "$NEW" "$DEST"; then
  log "installed $DEST ($(defaults read "$DEST/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null))"
else
  log "copy failed; putting the previous app back"
  rm -rf "$DEST"; [ -d "$BACKUP" ] && ditto "$BACKUP" "$DEST"
  open "$DEST"; exit 1
fi

open "$DEST"
log "opened the new MuxCode; done"
