#!/usr/bin/env bash
# 세션 통계 제어 줄 시각 검수 (카드 #1752).
# 검수 번들을 내보내고, 빈 포트로 서빙해 Playwright로 재고 캡처한 뒤 서버를 닫는다.
# 단언이 하나라도 실패하면 0이 아닌 코드로 끝난다.
#
# 사용: bash scripts/visual-check/usage_stats_controls.sh [출력 폴더]
set -euo pipefail

root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/../..")
out_dir=${1:-"$root/.local/shots"}
mkdir -p "$out_dir"
for old_image in "$out_dir"/*.png; do
  if [ -f "$old_image" ]; then rm -- "$old_image"; fi
done

echo "[usage-stats] 검수 번들 내보내기"
app_status=0
EXPO_NO_TELEMETRY=1 npm --prefix "$root/soul-app" run export:components || app_status=$?
if [ "$app_status" -eq 0 ]; then
  echo "[usage-stats] 측정과 캡처"
  python_exe=python3
  if command -v python3.11 >/dev/null 2>&1; then python_exe=python3.11; fi
  "$python_exe" -P "$root/scripts/visual-check/usage_stats_controls.py" --output "$out_dir" || app_status=$?
fi
web_status=0
browser_cache="$root/.local/playwright-browsers"
web_log="$root/.local/tmp/usage-stats-web.log"
mkdir -p "$(dirname "$web_log")"
run_web() {
  if compgen -G "$browser_cache/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell" >/dev/null; then
    PLAYWRIGHT_BROWSERS_PATH="$browser_cache" corepack pnpm -C "$root/unified-dashboard" exec playwright test --config playwright.components-feedback.config.ts usage-stats-485.production.e2e.ts --grep 'usage statistics mockup'
  else
    corepack pnpm -C "$root/unified-dashboard" exec playwright test --config playwright.components-feedback.config.ts usage-stats-485.production.e2e.ts --grep 'usage statistics mockup'
  fi
}
run_web 2>&1 | tee "$web_log" || web_status=${PIPESTATUS[0]}
if [ "$web_status" -ne 0 ] && rg -q 'Timed out waiting .*config\.webServer' "$web_log"; then
  web_status=0
  run_web 2>&1 | tee "$web_log" || web_status=${PIPESTATUS[0]}
fi
if [ "$app_status" -ne 0 ] || [ "$web_status" -ne 0 ]; then exit 1; fi
