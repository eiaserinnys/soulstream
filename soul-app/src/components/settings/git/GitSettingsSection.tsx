import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionSheetIOS, View } from 'react-native';
import { createApiClient, type ApiClient } from '../../../api/client';
import { useAuthStore } from '../../../store/authStore';
import { FrameLoading } from '../../FrameLoading';
import { buildNodeActionSheet, resolveNodeActionSheetSelection } from '../../sheets/newSessionSelection';
import { SettingsAction, SettingsFormGroup, SettingsListRow, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { useSettingsWorkspace } from '../SettingsWorkspaceContext';
import { GitIdentitySection } from './GitIdentitySection';
import { GitAlert, GitLoadingGroup, GitRequestFailure } from './gitParts';
import { GitRepositoriesSection } from './GitRepositoriesSection';
import { GitSshSection } from './GitSshSection';
import { useNodeGit } from './useNodeGit';

type NodeRow = Awaited<ReturnType<ApiClient['listNodes']>>['nodes'][number];
interface Props { flattened: boolean; serverUrl: string; active: boolean }

export function GitSettingsSection(props: Props) {
  return <GitNodes key={props.serverUrl} {...props} />;
}

const connectedIds = (nodes: NodeRow[]) => nodes.filter(node => node.status === 'connected').map(node => node.nodeId).sort();

function GitNodes({ flattened, serverUrl, active }: Props) {
  const { t: translate } = useTranslation();
  const workspace = useSettingsWorkspace();
  const form = useSettingsFormStyles();
  const jwt = useAuthStore(state => state.jwt);
  const visible = active && (workspace?.screenActive ?? true);
  const revision = useRef(0);
  const [nodes, setNodes] = useState<NodeRow[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const request = ++revision.current;
    setFailed(false);
    try {
      const result = await createApiClient(serverUrl).listNodes();
      if (request !== revision.current) return;
      const ids = connectedIds(result.nodes);
      setNodes(result.nodes);
      setChosen(current => current && ids.includes(current) ? current : ids[0] ?? null);
    } catch {
      if (request === revision.current) setFailed(true);
    }
  }, [serverUrl, jwt]);

  useEffect(() => { if (visible && serverUrl) void load(); }, [visible, serverUrl, load]);
  useEffect(() => () => { ++revision.current; }, []);

  const selected = nodes?.find(node => node.nodeId === chosen);
  const pick = () => {
    const choices = connectedIds(nodes ?? []).map(nodeId => ({ nodeId }));
    const sheet = buildNodeActionSheet(choices, { auto: false });
    ActionSheetIOS.showActionSheetWithOptions(sheet, index => {
      const picked = resolveNodeActionSheetSelection(index, choices, sheet.cancelButtonIndex, { auto: false });
      if (picked.cancelled || !picked.nodeId || picked.nodeId === chosen) return;
      const nodeId = picked.nodeId;
      const change = () => setChosen(nodeId);
      if (workspace) workspace.guard('git-repos', change); else change();
    });
  };

  const gitNodeId = selected?.capabilities?.node_git_setup_v1 === true ? selected.nodeId : null;
  const git = useNodeGit(serverUrl, gitNodeId, visible);
  const frame = gitNodeId && (git.snapshot || !git.failure) ? { serverUrl, nodeId: gitNodeId, onSnapshot: git.apply } : null;
  const section = frame && git.snapshot ? { ...frame, snapshot: git.snapshot } : null;

  const state = () => {
    if (!selected) {
      if (nodes) return <SettingsNotice text={translate('accounts:git.offline')} />;
      if (!failed) return <FrameLoading testID="git-nodes-loading" inline text={translate('accounts:common.loading')} />;
      return <>
        <GitAlert text={translate('app-settings:settingsContent.couldntLoadNodesTryAgain')} />
        <View style={form.actions}><SettingsAction testID="git-nodes-retry" label={translate('accounts:common.retry')} onPress={() => void load()} /></View>
      </>;
    }
    if (!gitNodeId) return <SettingsNotice text={translate('accounts:git.updateNode')} />;
    return git.failure ? <>
      <GitRequestFailure error={git.failure} message={translate('accounts:git.loadError')} />
      <View style={form.actions}><SettingsAction testID="git-reload" label={translate('accounts:git.reload')} onPress={() => void git.load()} /></View>
    </> : null;
  };

  return <View testID="settings-section-git-repos">
    <SettingsSection id="git-groups" title={translate('settings:tabs.git_repos.label')} flattened={flattened} fullWidthChildIndexes={[0, 1, 2, 3]}>
      {selected ? <SettingsFormGroup key="node">
        <SettingsListRow testID="git-node-row" title={translate('settings:tabs.nodes.label')} detail={selected.nodeId}
          accessibilityLabel={`${translate('settings:tabs.nodes.label')}, ${selected.nodeId}`} divider={false} onPress={pick} />
      </SettingsFormGroup> : null}
      {frame ? null : <SettingsFormGroup key="state">{state()}</SettingsFormGroup>}
      {frame ? <GitIdentitySection key={`identity:${frame.nodeId}`} {...frame} snapshot={git.snapshot} /> : null}
      {!frame ? null : section ? <GitSshSection key={`ssh:${frame.nodeId}`} {...section} />
        : <GitLoadingGroup key={`ssh:${frame.nodeId}`} title={translate('accounts:git.sshKey')} testID="git-loading-ssh" />}
      {!frame ? null : section ? <GitRepositoriesSection key={`repos:${frame.nodeId}`} {...section} active={visible} onCloned={() => void git.load()} />
        : <GitLoadingGroup key={`repos:${frame.nodeId}`} title={translate('accounts:git.projectRepos')} testID="git-loading-repos" />}
    </SettingsSection>
  </View>;
}
