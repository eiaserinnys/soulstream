import { cpSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function copyCommonFiles(root) {
  cpSync(resolve('install/common-files'), join(root, 'install/common-files'), { recursive: true });
}
