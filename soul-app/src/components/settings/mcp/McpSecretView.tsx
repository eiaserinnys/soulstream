import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import type { McpSecret } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { formatAppDateTime } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { useIdentifierStyle } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsFormGroup, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { IdentifierSentence } from './IdentifierSentence';

/** 비밀값의 이름과 쓰는 곳만 보인다. 값은 앱이 읽지도 쓰지도 않는다. */
export function McpSecretView({ secret }: { secret: McpSecret }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();

  return <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-mcp-secret-scroll">
    <View testID="mcp-secret-view" style={{ gap: t.spacing.md }}>
      <View style={{ justifyContent: 'center', minHeight: t.hitTarget.min }}>
        <Text accessibilityRole="header" numberOfLines={1} style={[t.foundation.typography.section, identifier, { color: t.colors.textPrimary }]}>{secret.name}</Text>
      </View>
      <SettingsSection id="mcp-secret" title="" flattened fullWidthChildIndexes={[0, 1]}>
        <SettingsFormGroup>
          <Text style={styles.body}>{translate('mcp:storedInDb')}</Text>
          <WrappedText style={styles.help}>{translate('mcp:updatedAt', { date: secret.updated_at ? formatAppDateTime(new Date(secret.updated_at)) : translate('mcp:unknown') })}</WrappedText>
        </SettingsFormGroup>
        <SettingsFormGroup title={translate('mcp:usage')}>
          {secret.servers.length ? <IdentifierSentence textKey="mcp:usageServers" slot="servers" value={secret.servers.join(', ')} style={styles.help}/> : null}
          {secret.profiles.length ? <IdentifierSentence textKey="mcp:usageProfiles" slot="profiles" value={secret.profiles.join(', ')} style={styles.help}/> : null}
          {!secret.servers.length && !secret.profiles.length ? <WrappedText style={styles.help}>{translate('mcp:unused')}</WrappedText> : null}
        </SettingsFormGroup>
      </SettingsSection>
      <WrappedText style={styles.help}>{translate('app-settings:mcpSettings.secretReadOnly')}</WrappedText>
    </View>
  </SettingsPageScroll>;
}
