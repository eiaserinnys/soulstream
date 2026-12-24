import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const INSTALL_CHOICES_FILE = '.soulstream-install-state.json';

function readDocument(file) {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    throw new Error(`Invalid installer state file: ${file}`);
  }
}

function localStatePath(paths) {
  return join(paths.root, '.local', 'install-state.json');
}

export function installChoicesPath(paths) {
  if (paths.platform !== 'win32') {
    const local = localStatePath(paths);
    if (existsSync(local)) return local;
  }
  return join(paths.installRoot ?? paths.root, INSTALL_CHOICES_FILE);
}

export function readInstallChoices(paths) {
  if (paths.platform !== 'win32') {
    const local = readDocument(localStatePath(paths));
    if (local !== null && local.choices !== null && typeof local.choices === 'object' && !Array.isArray(local.choices)) return local.choices;
  }
  const small = readDocument(installChoicesPath(paths));
  if (small !== null && small.choices !== null && typeof small.choices === 'object' && !Array.isArray(small.choices)) return small.choices;
  return {};
}

function writeAtomic(file, document, windows) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  if (!windows) chmodSync(temp, 0o600);
  renameSync(temp, file);
}

export function writeInstallChoices(paths, choices) {
  const windows = paths.platform === 'win32';
  if (!windows) {
    const local = localStatePath(paths);
    if (existsSync(local)) {
      const document = readDocument(local) ?? {};
      document.choices = choices;
      writeAtomic(local, document, false);
      return;
    }
  }
  const file = installChoicesPath(paths);
  const document = readDocument(file) ?? {};
  document.choices = choices;
  writeAtomic(file, document, windows);
}
