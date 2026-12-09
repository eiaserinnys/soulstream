import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { appliesChips, conditionLabeled, contextShape, rowTitle, type Row } from '../../../../../packages/wire-schema/src/agent_profile_context';
import { useTokens } from '../../../theme';
import { ConditionChips } from '../context/ConditionChips';
import { useContextTranslate, WrappedText } from '../context/contextText';
import { SettingsDivider } from '../SettingsSection';
import { useSettingsFormStyles } from '../SettingsFormParts';

const STATUS_TEXT: Record<string, string> = {
  filtered: 'agents:assembly.excluded', error: 'agents:assembly.failed',
  empty: 'agents:assembly.empty', duplicate: 'agents:assembly.duplicate',
};

/** 소스 줄 목록: 제목, 들어감이나 빠짐, 출처와 모양과 조건, 빠짐 까닭. 웹 buildRows 와 같은 순서와 제목이다. */
export function AgentAssemblySources({ nodeId, rows }: { nodeId: string; rows: Row[] }) {
  const { t: translate } = useTranslation();
  const contextText = useContextTranslate();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const reason = (row: Row): string | null => row.status === 'filtered' ? translate('agents:assembly.filteredDetail', { condition: conditionLabeled(row.context.applies_when, contextText) })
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
            {row.status && row.status !== 'ok' ? <Text style={[t.foundation.typography.meta, { color: row.status === 'error' ? t.colors.errorText : t.colors.warningText }]}>{translate(STATUS_TEXT[row.status]!)}</Text> : null}
          </View>
          <ConditionChips style={styles.meta} prefix={[row.origin, contextShape(row.context, contextText)].filter(Boolean).join(' · ')} chips={row.status === 'filtered' ? [] : appliesChips(row.context.applies_when)}/>
          {why ? <WrappedText style={styles.help}>{why}</WrappedText> : null}
        </View>
      </View>;
    })}
  </View>;
}
