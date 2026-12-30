import { defineConfig } from "vitest/config";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// unified-dashboard/vitest.config.ts -> 1단계 상위 = soulstream 루트
const PROJECT_ROOT = path.resolve(__dirname, "..");
const soulUiAliases = {
  "@shared": `${PROJECT_ROOT}/packages/soul-ui/src/shared`,
  "@seosoyoung/soul-ui": `${PROJECT_ROOT}/packages/soul-ui/src`,
  zod: `${PROJECT_ROOT}/packages/soul-ui/node_modules/zod`,
  // Mirror vite.config so components using the `client/*` specifiers can be
  // rendered in tests. Without these, any component importing e.g.
  // `client/lib/session-create` was simply untestable.
  "client/lib": `${__dirname}/client/lib`,
  "client/hooks": `${__dirname}/client/hooks`,
  "client/components": `${__dirname}/client/components`,
  "client/store": `${__dirname}/client/store`,
};

// vite.config.ts는 PWA plugin과 React/Tailwind plugin을 포함한다.
// 테스트는 isTauri 같은 순수 함수만 검증하므로 PWA·React plugin이 불필요하고,
// inherit 시 빌드 사이드 이펙트가 테스트 시작에 영향을 줄 수 있다.
// 본 config는 vite.config와 분리하여 minimal하게 유지한다(design-principles §1·§3).
// Vitest disables dependency discovery. Prebundle these imports explicitly.
const optimizer = {
  enabled: true,
  include: ["lucide-react", "@base-ui/react", "zod", "zustand", "@tanstack/react-query"],
};

export default defineConfig({
  resolve: {
    dedupe: ["zod", "zustand", "react", "react-dom"],
    alias: soulUiAliases,
  },
  test: {
    pool: "forks",
    poolOptions: { forks: { execArgv: ["--max-old-space-size=1536"] } },
    deps: { optimizer: { ssr: optimizer, web: optimizer } },
    // 부하 중 워커 경쟁으로 기본 5초가 걸린다. 앱 jest 설정과 같은 60초를 쓴다.
    testTimeout: 60000,
    maxWorkers: 2,
    hookTimeout: 60000,
    setupFiles: [`${PROJECT_ROOT}/packages/soul-ui/test-i18n-setup.ts`],
    include: ["client/**/*.test.ts", "client/**/*.test.tsx"],
    environment: "node",
    alias: soulUiAliases,
  },
});
