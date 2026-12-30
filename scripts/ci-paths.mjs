import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Narrow only known leaf changes. Shared packages (and their transitive
// consumers), docs, configuration and unfamiliar paths always run both lanes.
export function lanes(entries) {
  const only = pattern => entries.length > 0 && entries.every(([status, file]) =>
    ['A', 'M'].includes(status) && pattern.test(file));
  return {
    dashboard: !only(/^(orch-server-ts|soul-server-ts)\/(src|tests)\/.+\.ts$/),
    postgres: !only(/^(unified-dashboard\/(client|e2e)\/|soul-app\/src\/component-review\/).+/),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const entries = [];
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    // Checkout is GitHub's test merge. A rename includes a deletion.
    const fields = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', 'HEAD^1', 'HEAD'],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0');
    for (let i = 0; i < fields.length - 1; i += 2) entries.push(fields.slice(i, i + 2));
  }
  for (const [name, run] of Object.entries(lanes(entries))) console.log(name + '=' + run);
}
