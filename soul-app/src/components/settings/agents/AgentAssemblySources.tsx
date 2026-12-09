import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { conditionSummary, contextShape, rowTitle, type Row } from '../../../../../packages/wire-schema/src/agent_profile_context';
import { useTokens } from '../../../theme';
import { useContextTranslate, WrappedText } from '../context/contextText';
import { SettingsDivider } from '../SettingsSection';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { useIdentifierStyle } from './agentParts';

const STATUS_TEXT: Record<string, string> = {
  ok: 'app-settings:agentInstructions.statusIncluded', filtered: 'agents:assembly.excluded', error: 'agents:assembly.failed',
  empty: 'agents:assembly.empty', duplicate: 'agents:assembly.duplicate',
};

/** 소스 줄 목록: 제목, 들어감이나 빠짐, 출처와 모양과 조건, 빠짐 까닭. 웹 buildRows 와 같은 순서와 제목이다. */
export function AgentAssemblySources({ nodeId, rows }: { nodeId: string; rows: Row[] }) {
  const { t: translate } = useTranslation();
  const contextText = useContextTranslate();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const reason = (row: Row): string | null => row.status === 'filtered' ? translate('agents:assembly.filteredDetail', { condition: conditionSummary(row.context.applies_when) })
    : row.status === 'duplicate' ? translate('agents:assembly.duplicateDetail')
      : row.status === 'error' ? translate('agents:assembly.atomError')
        : row.status === 'empty' ? translate('agents:assembly.noDocuments') : null;
  return <View testID={`agent-assembly-sources-${nodeId}`} style={{ gap: t.spacing.sm }}>
    {rows.map((row, index) => {
      const why = reason(row);
      return <View key={row.key} style={{ gap: t.spacing.sm }}>
        {index > 0 ? <SettingsDivider/> : null}
        <View testID={`agent-assembly-source-${nodeId}-${row.key}`} style={{ gap: t.spacing.xxs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
            <Text numberOfLines={1} style={[styles.body, { flex: 1, minWidth: 0, fontWeight: '600' }]}>{rowTitle(row)}</Text>
            {row.status ? <Text style={[t.foundation.typography.meta, { color: row.status === 'ok' ? t.colors.successText : row.status === 'error' ? t.colors.errorText : t.colors.warningText }]}>{translate(STATUS_TEXT[row.status]!)}</Text> : null}
          </View>
          <WrappedText style={styles.meta}>{[row.origin, contextShape(row.context, contextText)].filter(Boolean).join(' · ')}
            {conditionSummary(row.context.applies_when) ? <>{' · '}<Text style={identifier}>{conditionSummary(row.context.applies_when)}</Text></> : null}</WrappedText>
          {why ? <WrappedText style={styles.help}>{why}</WrappedText> : null}
        </View>
      </View>;
    })}
  </View>;
}
