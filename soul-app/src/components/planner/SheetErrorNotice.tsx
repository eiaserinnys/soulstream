import { useMemo, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTokens } from '../../theme';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { makeStyles } from './SessionSuccessionSheet.styles';

/** Shows the original error in initially collapsed technical details. */
export function SheetErrorNotice({ summary, detail }: { summary: string; detail: string }) {
  const { t: translate } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const t = useTokens(); const styles = useMemo(() => makeStyles(t), [t]);
  return <GroupedGlassSheet><View style={styles.formField}>
    <Text accessibilityRole="alert" style={styles.purpose}>{summary}</Text>
    {detail.trim() && detail !== summary ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={translate('ui:common.technicalDetails')} accessibilityState={{ expanded }}
      style={styles.headerButton} onPress={() => setExpanded(current => !current)}>
      <Text style={styles.headerAction}>{`${translate('ui:common.technicalDetails')} ${expanded ? '−' : '+'}`}</Text>
    </TouchableOpacity> : null}
    {expanded && detail.trim() && detail !== summary ? <Text selectable style={styles.purpose}>{detail}</Text> : null}
  </View></GroupedGlassSheet>;
}

export function sheetErrorDetail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
