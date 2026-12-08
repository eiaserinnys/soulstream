import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import {
  nodeGitErrorKey,
  type NodeGitCloneJob,
  type NodeGitRepoSummary,
} from '../../../../../packages/wire-schema/src/node_git';
import { createApiClient } from '../../../api/client';
import { nodeGitFailureOf, type NodeGitFailure } from '../../../api/nodeGitEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { makeClaudePoolStyles } from '../claudeAccountPoolStyles';
import { SettingsAction, SettingsFormGroup, SettingsInput, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { GitAlert, GitFieldError, GitRequestFailure, useGitStyles } from './gitParts';
import type { NodeGitSectionProps } from './useNodeGit';

const CLONE_POLL_MS = 2000;
type CloneProps = NodeGitSectionProps & { active: boolean; onCloned(): void };

export function GitRepositoriesSection(props: CloneProps) {
  const { t: translate } = useTranslation();
  const { projects } = props.snapshot;
  return <SettingsFormGroup title={translate('accounts:git.projectRepos')}>
    {projects.state === 'root_unset' ? <SettingsNotice text={translate('accounts:git.noRootConfig')} />
      : projects.state === 'root_missing' ? <GitAlert text={translate('accounts:git.noRoot', { path: projects.root })} />
        : <ReadyProjects {...props} root={projects.root ?? ''} repos={projects.repos} />}
  </SettingsFormGroup>;
}

function RepoRow({ repo }: { repo: NodeGitRepoSummary }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useGitStyles();
  const pool = useMemo(() => makeClaudePoolStyles(t), [t]);
  return <View testID={`git-repo-${repo.name}`} style={styles.repoRow}>
    <View style={styles.repoHead}>
      <Text selectable numberOfLines={1} style={[styles.repoName, repo.branch ? styles.repoNameBesideBranch : null]}>{repo.name}</Text>
      {repo.branch ? <Text selectable numberOfLines={1} style={styles.branch}>{repo.branch}</Text> : null}
      {repo.dirty ? <Text style={pool.blockedBadge}>{translate('accounts:git.dirty')}</Text> : null}
    </View>
    {repo.origin_url ? <Text selectable numberOfLines={1} ellipsizeMode="middle" style={styles.meta}>{repo.origin_url}</Text> : null}
  </View>;
}

function ReadyProjects({ serverUrl, nodeId, snapshot, active, onCloned, root, repos }: CloneProps & { root: string; repos: NodeGitRepoSummary[] }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useGitStyles();
  const [url, setUrl] = useState('');
  const [repoName, setRepoName] = useState('');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<NodeGitFailure | null>(null);
  const [job, setJob] = useState<NodeGitCloneJob | null>(null);
  const [pollError, setPollError] = useState<NodeGitFailure | null>(null);
  const runningCloneId = snapshot.clone?.state === 'running' ? snapshot.clone.clone_id : null;
  const [cloneId, setCloneId] = useState<string | null>(runningCloneId);
  if (cloneId === null && runningCloneId !== null) setCloneId(runningCloneId);

  const pending = cloneId !== null && !pollError && (job === null || job.state === 'running');
  const running = starting || pending;
  const watching = active && pending;

  useEffect(() => {
    if (!watching || cloneId === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      timer = setTimeout(async () => {
        try {
          const next = await createApiClient(serverUrl).getNodeGitClone(nodeId, cloneId);
          if (stopped) return;
          setJob(next);
          if (next.state === 'running') poll();
          else if (next.state === 'done') onCloned();
        } catch (caught) {
          if (!stopped) setPollError(nodeGitFailureOf(caught));
        }
      }, CLONE_POLL_MS);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [watching, cloneId]);

  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const started = await createApiClient(serverUrl).startNodeGitClone(nodeId, { url, ...(repoName.trim() ? { repo_name: repoName.trim() } : {}) });
      setJob(started);
      setPollError(null);
      setCloneId(started.clone_id);
      setUrl('');
      setRepoName('');
    } catch (caught) {
      setStartError(nodeGitFailureOf(caught));
    } finally {
      setStarting(false);
    }
  };

  const failureText = (failed: NodeGitCloneJob) => {
    const base = translate(`accounts:${nodeGitErrorKey({ code: failed.error?.code ?? 'clone_failed' })}`);
    return failed.error?.code === 'auth_failed' && failed.url.startsWith('https://') ? `${base} ${translate('accounts:git.privateHint')}` : base;
  };

  return <>
    <Text selectable style={form.help}>{root}</Text>
    {repos.length === 0 ? <SettingsNotice text={translate('accounts:git.noRepos')} />
      : <View>{repos.map(repo => <RepoRow key={repo.name} repo={repo} />)}</View>}
    <View testID="git-field-url">
      <SettingsInput variant="code" label={translate('accounts:git.remoteUrl')} value={url} onChangeText={setUrl} />
      <GitFieldError error={startError} field="url" />
    </View>
    <View testID="git-field-repo_name">
      <SettingsInput label={translate('accounts:git.folderName')} placeholder={translate('accounts:git.folderPlaceholder')} value={repoName} onChangeText={setRepoName} autoCapitalize="none" autoCorrect={false} spellCheck={false} />
      <GitFieldError error={startError} field="repo_name" />
    </View>
    <View style={[form.actions, { alignItems: 'center' }]}>
      <SettingsAction testID="git-clone" label={translate('accounts:git.clone')} blocked={running} onPress={() => void start()} />
      {running ? <FrameLoading testID="git-cloning" inline style={styles.progress} text={translate('accounts:git.cloning')} /> : null}
    </View>
    {startError && startError.field !== 'url' && startError.field !== 'repo_name' ? <GitRequestFailure error={startError} /> : null}
    {job?.state === 'done' ? <SettingsNotice text={translate('accounts:git.cloned', { name: job.repo_name })} /> : null}
    {job?.state === 'failed' ? <View>
      <GitAlert text={failureText(job)} />
      {job.error?.detail ? <Text selectable style={form.help}>{job.error.detail}</Text> : null}
    </View> : null}
    {pollError ? <>
      <GitRequestFailure error={pollError} message={translate('accounts:git.pollError')} />
      <View style={form.actions}><SettingsAction testID="git-poll-retry" label={translate('accounts:common.checkAgain')} onPress={() => setPollError(null)} /></View>
    </> : null}
  </>;
}
