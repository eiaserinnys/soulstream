#!/usr/bin/env bash
# Start on the populated list on a portrait Android test device.
set -euo pipefail
package=${1:?Android package required}
surface=${2:?chat or board required}
[[ $surface == chat || $surface == board ]] || exit 2
adb shell pidof "$package"
size=$(adb shell wm size | tail -1 | tr -d '\r' | awk '{print $NF}')
x=$((${size%x*}/2))
height=${size#*x}
adb shell dumpsys gfxinfo "$package" reset >/dev/null
for round in {1..5}; do
  adb shell input swipe "$x" "$((height*3/4))" "$x" "$((height/4))" 600
  adb shell input swipe "$x" "$((height/4))" "$x" "$((height*3/4))" 600
done
adb shell dumpsys gfxinfo "$package" framestats > "$surface-$(date +%s).txt"
