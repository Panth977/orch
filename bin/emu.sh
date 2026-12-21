#!/bin/bash
# emu.sh <avd> <port> [extra emulator flags]: boot an Android emulator from its snapshot, wait until it is ready.
# Agents that cold-boot with -no-snapshot / -wipe-data pay a full boot every time. The first boot of an AVD saves its
# Quickboot snapshot; every later boot loads it and saves nothing, so each test starts from the same clean phone.
# Prints the serial (emulator-<port>) when it is ready; exit 1 when it is not ready in 240 s (log: /tmp/emu-<port>.log).
set -u
AVD=${1:?usage: emu.sh <avd> <port> [flags]}; PORT=${2:?usage: emu.sh <avd> <port> [flags]}; shift 2
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
EMU=$SDK/emulator/emulator; ADB=$SDK/platform-tools/adb
S=emulator-$PORT; LOG=/tmp/emu-$PORT.log
if "$ADB" -s "$S" get-state >/dev/null 2>&1; then echo "$S"; exit 0; fi # already up
SNAP=$HOME/.android/avd/$AVD.avd/snapshots/default_boot
if [ -d "$SNAP" ]; then MODE=-no-snapshot-save; else MODE=; echo "first boot of $AVD: saving its snapshot (once)" >&2; fi
nohup "$EMU" -avd "$AVD" -port "$PORT" -no-window -no-audio -no-boot-anim $MODE "$@" > "$LOG" 2>&1 &
for i in $(seq 1 120); do
  [ "$("$ADB" -s "$S" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && { echo "$S"; exit 0; }
  sleep 2
done
echo "$S not ready in 240 s; see $LOG" >&2; exit 1
