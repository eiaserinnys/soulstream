import { cpSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function copyCommonFiles(root) {
  cpSync(resolve('install/common-files'), join(root, 'install/common-files'), { recursive: true });
  cpSync(resolve('install/agent-workspaces'), join(root, 'install/agent-workspaces'), { recursive: true });
  cpSync(resolve('scripts/check-ui-css.mjs'), join(root, 'scripts/check-ui-css.mjs'));
}
