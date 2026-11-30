#!/usr/bin/env bash
set -uo pipefail
root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/../..")
status=0
run_step() {
  printf '\n[config-dialog] %s\n' "$1"
  shift
  "$@" || status=1
}
if ! corepack pnpm -C "$root/unified-dashboard" exec node -e 'const fs = require("fs"), path = require("path"); const base = path.dirname(require.resolve("playwright-core/package.json", { paths: [require.resolve("@playwright/test")] })); const revision = require(path.join(base, "browsers.json")).browsers.find(browser => browser.name === "chromium-headless-shell").revision; const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(require("os").homedir(), ".cache", "ms-playwright"); process.exit(fs.existsSync(path.join(cache, `chromium_headless_shell-${revision}`, "INSTALLATION_COMPLETE")) ? 0 : 1);'; then
  run_step 'Chromium 설치' corepack pnpm -C "$root/unified-dashboard" exec playwright install --only-shell chromium
fi
run_step '운영 빌드' corepack pnpm -C "$root/unified-dashboard" run build
run_step '운영 설정 통계 3회' env COMPONENTS_REVIEW_BUILD=1 corepack pnpm -C "$root/unified-dashboard" exec playwright test --config playwright.components-feedback.config.ts usage-stats-485.production.e2e.ts --grep '485 E1 production' --repeat-each=3 --output "$root/.local/artifacts/config-dialog-production"
run_step '설정 창 활성화 회귀' corepack pnpm -C "$root/unified-dashboard" exec playwright test --config playwright.config-dialog-sw.config.ts --output "$root/.local/artifacts/config-dialog-regression"
run_step '서비스 워커 활성화' corepack pnpm -C "$root/unified-dashboard" exec playwright test --config playwright.sw-activation.config.ts --repeat-each=3 --output "$root/.local/artifacts/config-dialog-sw-activation"
run_step '개발 설정 통계' corepack pnpm -C "$root/unified-dashboard" exec playwright test --config playwright.components-feedback.config.ts usage-stats-485.production.e2e.ts --grep '485 E1 production' --output "$root/.local/artifacts/config-dialog-development"
printf '\n[config-dialog] 실패 trace: '
rg --files --hidden --no-ignore "$root/.local/artifacts" -g trace.zip 2>/dev/null || true
exit "$status"
