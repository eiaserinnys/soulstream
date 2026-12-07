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
EXPO_NO_TELEMETRY=1 npm --prefix "$root/soul-app" run export:components
echo "[usage-stats] 측정과 캡처"
python_exe=python3
if command -v python3.11 >/dev/null 2>&1; then python_exe=python3.11; fi
"$python_exe" -P "$root/scripts/visual-check/usage_stats_controls.py" --output "$out_dir"
