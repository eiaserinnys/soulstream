import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import { computeSkillUsage, type ContextOverview, type SkillGuides } from '../../../../../packages/wire-schema/src/skill_guides';
import { translate as appTranslate, translateShared } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { settingsPanelPage } from '../SettingsFormParts';
import { useSettingsWorkspace, type SettingsSkillDestination } from '../SettingsWorkspaceContext';
import { useAdminSetting } from '../useAdminSetting';
import { CatalogDetail } from './CatalogDetail';
import { SkillCatalogList, type GuideKind } from './SkillCatalogList';
import { SkillDetail, type OpenGuide } from './SkillDetail';
import { useSkillVerify } from './useSkillVerify';

interface Props { flattened: boolean; serverUrl: string; active: boolean }
interface Overview { nodeId: string | null; overview: ContextOverview | null }

/** 스킬과 카탈로그: 목록에서 상세로 들어가 읽기만 한다. 머리와 뒤로는 설정 틀이 가진다. */
export function SkillCatalogSettingsSection(props: Props) {
  return <SkillCatalog key={props.serverUrl} {...props} />;
}

function SkillCatalog({ flattened, serverUrl, active }: Props) {
  const { i18n } = useTranslation();
  const t = useTokens();
  const workspace = useSettingsWorkspace();
  const visible = active && (workspace?.screenActive ?? true);
  const destination: SettingsSkillDestination = workspace?.destinations.skills ?? { kind: 'list' };
  const [kind, setKind] = useState<GuideKind>(destination.kind === 'detail' ? destination.target : 'skill');

  const guides = useAdminSetting<SkillGuides, SkillGuides>({
    serverUrl, active: visible,
    read: api => api.getSkillGuides(),
    toDraft: payload => payload,
    describeLoadError: () => appTranslate('agents:skill.loadError'),
  });
  const overview = useAdminSetting<Overview, Overview>({
    serverUrl, active: visible,
    read: async api => {
      const nodeId = (await api.listNodes()).nodes.find(node => node.status === 'connected')?.nodeId ?? null;
      return { nodeId, overview: nodeId ? await api.getContextOverview(nodeId) : null };
    },
    toDraft: payload => payload,
    describeLoadError: () => appTranslate('agents:overview.error'),
  });
  const data = guides.payload;
  const verify = useSkillVerify({ serverUrl, visible, uploadedAt: data?.report?.uploaded_at ?? null, refresh: guides.refresh });
  const found = overview.loadError ? null : overview.payload?.overview ?? null;
  const usage = useMemo(
    () => found && data ? computeSkillUsage(found, data.skills, translateShared) : null,
    [found, data, i18n.language],
  );

  const open: OpenGuide = (target, name) => {
    setKind(target);
    workspace?.setDestination('skills', { kind: 'detail', target, name });
  };

  return <View testID="skill-catalog-panel" style={{ flex: 1, minHeight: 0 }}>
    <ScrollView {...settingsPanelPage(t, destination.kind !== 'list')} testID="settings-skills-list-scroll">
      <SkillCatalogList flattened={flattened} guides={guides} data={data} usage={usage} kind={kind} onKind={setKind}
        onOpen={name => open(kind, name)} verify={verify} />
    </ScrollView>
    {destination.kind === 'detail' ? <ScrollView key={`${destination.target}:${destination.name}`} {...settingsPanelPage(t, false)} testID="settings-skills-detail-scroll">
      {destination.target === 'skill'
        ? <SkillDetail flattened={flattened} serverUrl={serverUrl} active={visible} name={destination.name} data={data}
          usage={{ setting: overview, nodeId: overview.payload?.nodeId ?? null, rows: usage }} onOpen={open} />
        : <CatalogDetail flattened={flattened} name={destination.name} data={data} onOpen={open} />}
    </ScrollView> : null}
  </View>;
}
