import type { ApiClient } from '../api/client';
import { ApiHttpError } from '../api/clientCore';

// 공개 예시 값만 쓴다.
const state = () => new URLSearchParams(window.location.search).get('state');
type Snapshot = Awaited<ReturnType<ApiClient['getNodeGit']>>;
type Job = Awaited<ReturnType<ApiClient['getNodeGitClone']>>;

const failure = (status: number, code: string, field?: string) =>
  new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ code, message: '공개 예시', ...(field ? { field } : {}) }));

const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPublicExampleKeyForReviewOnly0000000000 public@public-node';
const longToken = 'public-example-segment-without-any-break-'.repeat(4);
const repos: Snapshot['projects']['repos'] = [
  { name: 'public-app', origin_url: 'git@example.test:public/public-app.git', branch: 'main', dirty: false },
  { name: 'public-docs', origin_url: 'https://example.test/public/public-docs.git', branch: 'feature/public-example', dirty: true },
  { name: 'public-local', origin_url: null, branch: null, dirty: false },
];
const longRepos: Snapshot['projects']['repos'] = [
  { name: `${longToken}repo`, origin_url: `https://example.test/${longToken}.git`, branch: `feature/${longToken}`, dirty: true },
  ...repos,
];

const job = (jobState: Job['state'], url = 'https://example.test/public/next.git'): Job => ({
  clone_id: 'public-clone', repo_name: 'next', url, state: jobState,
  error: jobState === 'failed' ? { code: 'auth_failed', message: '공개 예시', detail: 'fatal: Authentication failed for public example' } : null,
  started_at: '2026-10-06T01:12:00Z', finished_at: jobState === 'running' ? null : '2026-10-06T01:13:00Z',
});

let saved: Snapshot['identity'] | null = null;
let created = false;

function snapshot(): Snapshot {
  const missing = (state() === 'git-key-missing' || state() === 'git-key-create-fail') && !created;
  const root = state() === 'git-root-unset' ? 'root_unset' : state() === 'git-root-missing' ? 'root_missing' : 'ready';
  return {
    identity: saved ?? { name: 'Public Example', email: 'public@example.test' },
    ssh: {
      state: missing ? 'missing' : state() === 'git-key-public-missing' ? 'public_missing' : 'ready',
      key_path: '/home/public/.ssh/id_ed25519',
      public_key: missing ? null : state() === 'git-long' ? `ssh-ed25519 ${longToken}${longToken} public@public-node` : publicKey,
    },
    projects: {
      state: root,
      root: root === 'root_unset' ? null : state() === 'git-long' ? `/srv/${longToken}projects` : '/srv/public-example/projects',
      repos: root !== 'ready' || state() === 'git-empty' ? [] : state() === 'git-long' ? longRepos : repos,
    },
    clone: state() === 'git-cloning' ? job('running') : null,
  };
}

export const nodeGitFixtures = {
  getNodeGit: async () => {
    if (state() === 'git-loading') return new Promise<never>(() => {});
    if (state() === 'git-load-error') throw failure(502, 'node_command_failed');
    if (state() === 'git-slow') await new Promise(resolve => setTimeout(resolve, 2500));
    return snapshot();
  },
  updateNodeGitIdentity: async (_nodeId: string, input: { name: string; email: string }) => {
    if (state() === 'git-field-error') throw failure(422, 'invalid_request', 'email');
    saved = input;
    return snapshot();
  },
  createNodeGitSshKey: async () => {
    if (state() === 'git-key-create-fail') throw failure(500, 'ssh_key_create_failed');
    created = true;
    return snapshot();
  },
  checkNodeGitSsh: async (_nodeId: string, host: string) => state() === 'git-check-fail'
    ? { host, ok: false, reason: 'auth_failed' as const, output: 'git@github.com: Permission denied (publickey).' }
    : { host, ok: true, reason: 'connected' as const, output: 'Hi public-example! You have successfully authenticated, but GitHub does not provide shell access.' },
  startNodeGitClone: async (_nodeId: string, input: { url: string }) => {
    const review = window as Window & { __reviewCloneStarts?: number };
    review.__reviewCloneStarts = (review.__reviewCloneStarts ?? 0) + 1;
    if (state() === 'git-clone-busy') throw failure(409, 'clone_busy');
    return job('running', input.url);
  },
  getNodeGitClone: async () => {
    if (state() === 'git-clone-failed') return job('failed');
    if (state() === 'git-poll-error') throw failure(504, 'node_command_timeout');
    return job(state() === 'git-cloning' ? 'running' : 'done');
  },
};
