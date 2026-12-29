import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { CardAssignment } from '../../api/cardTypes';
import { useShallow } from 'zustand/react/shallow';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { RemoteImage } from '../RemoteImage';
import { useSessionStore } from '../../store/sessionStore';
import { useNewSessionSelection } from '../sheets/useNewSessionSelection';
import { formatModelPresetMeta } from '../sheets/newSessionSelection';
import { useTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { GroupedGlassRow, GroupedGlassSheet } from './GroupedGlassSheet';
import { PlannerSectionHeader } from './PlannerSectionHeader';
import { cardStyles } from './Card.styles';

export function ExecutionSelectionSheet({ api, value, onSave, onClose }: {
  api: ApiClient | null; value: CardAssignment; onSave(value: CardAssignment): void; onClose(): void;
}) {
  const { t: translate } = useTranslation();
  const confirmed = useRef(false);
  const t = useTokens();
  const styles = useMemo(() => cardStyles(t), [t]);
  const settings = useSettingsStore(useShallow((state) => ({
    serverUrl: state.serverUrl,
    nodeId: state.nodeId,
  })));
  const jwt = useAuthStore((state) => state.jwt);
  const portraits = useAgentPortraitResolver();
  const folders = useSessionStore((state) => state.catalog.folders);
  const selection = useNewSessionSelection({ visible: true, api, folders, settingsNodeId: settings.nodeId,
    defaultFolderId: value.folderId, defaultNodeId: value.nodeId, defaultAgentId: value.agentId,
    defaultModelPresetId: value.modelPreset, preserveAgentOnNodeChange: true });
  return <AppModalSurface visible modalId="modal_card_assignment" variant="expanded" presentationStyle="pageSheet" onRequestClose={onClose}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.heading}>{translate('app-cards:target.title')}</Text>
      <View testID="execution-agents" style={styles.section}><PlannerSectionHeader title={translate('cards:agent')} />
        <GroupedGlassSheet>{selection.agents.map((agent) => <GroupedGlassRow compact testID={`execution-agent-${agent.id}`} key={agent.id} accessibilityLabel={`${translate('cards:agent')} ${agent.name ?? agent.id}`} selected={selection.agentId === agent.id}
          style={styles.padded} onPress={() => { selection.setAgentId(agent.id); selection.setSelectedModelPresetId(agent.default_preset ?? null); }}>
          <View style={styles.actions}>{portraits.normalize(agent.portraitUrl) ? <RemoteImage source={resolveRemoteImageSource(portraits.normalize(agent.portraitUrl), settings.serverUrl, jwt)}
            style={{ width: t.avatarSize.compact, height: t.avatarSize.compact, borderRadius: t.foundation.radius.capsule }} /> : null}<Text style={styles.body}>{agent.name ?? agent.id}</Text></View>
        </GroupedGlassRow>)}</GroupedGlassSheet>
      </View>
      <View testID="execution-nodes" style={styles.section}><PlannerSectionHeader title={translate('cards:node')} />
        <GroupedGlassSheet>{selection.nodes.map((node) => <GroupedGlassRow compact testID={`execution-node-${node.nodeId}`} key={node.nodeId} accessibilityLabel={`${translate('cards:node')} ${node.nodeId}`} selected={selection.effectiveNodeId === node.nodeId} style={styles.padded}
          onPress={() => selection.setSelectedNodeId(node.nodeId)}><Text style={styles.body}>{node.nodeId}</Text></GroupedGlassRow>)}</GroupedGlassSheet>
      </View>
      <View testID="execution-models" style={styles.section}><PlannerSectionHeader title={translate('cards:model')} />
        <GroupedGlassSheet>{selection.modelPresets.map((model) => <GroupedGlassRow compact testID={`execution-model-${model.id}`} key={model.id} accessibilityLabel={`${translate('cards:model')} ${model.label}`} selected={selection.effectiveModelPresetId === model.id}
          disabled={!model.available} style={styles.padded} onPress={() => selection.setSelectedModelPresetId(model.id)}><Text style={[styles.body, model.reason === 'quota_exhausted' && { color: t.colors.errorText }]}>{model.label}</Text>
          {formatModelPresetMeta(model) ? <Text style={styles.meta}>{formatModelPresetMeta(model)}</Text> : null}</GroupedGlassRow>)}</GroupedGlassSheet>
      </View>
      <View style={styles.actions}><GlassButton onPress={onClose}><Text style={styles.body}>{translate('persistent:close')}</Text></GlassButton>
        <GlassButton accessibilityLabel={translate('app-cards:target.confirm')} disabled={!selection.agentId || !selection.effectiveNodeId || selection.modelPresetSelectionInvalid}
          onPress={() => { if (confirmed.current) return; confirmed.current = true; onSave({ folderId: value.folderId, agentId: selection.agentId, nodeId: selection.effectiveNodeId ?? null, modelPreset: selection.effectiveModelPresetId }); onClose(); }}><Text style={styles.actionText}>{translate('cards:confirm')}</Text></GlassButton>
      </View>
    </ScrollView>
  </AppModalSurface>;
}
