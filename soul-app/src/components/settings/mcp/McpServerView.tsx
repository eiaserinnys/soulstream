import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { mcpStringReference, type McpConfig, type McpServer } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { asRecord } from '../../../../../packages/wire-schema/src/json_record';
import { useTokens } from '../../../theme';
import { useIdentifierStyle } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsFormGroup, SettingsReadOnlyField, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';

type ValueKind = 'header' | 'bearer' | 'query' | 'env';
interface ValueRow { kind: ValueKind; name: string; value: unknown }

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const queryRows = (url: string): ValueRow[] => (url.split('#')[0]!.split('?')[1] ?? '').split('&').filter(part => part.includes('='))
  .map(part => ({ kind: 'query', name: decode(part.slice(0, part.indexOf('=')).replace(/\+/g, ' ')), value: decode(part.slice(part.indexOf('=') + 1)) }));

function valueRows({ type, config }: McpServer): ValueRow[] {
  if (type === 'stdio') return Object.entries(asRecord(config.env) ?? {}).map(([name, value]) => ({ kind: 'env', name, value }));
  const headers: ValueRow[] = Object.entries(asRecord(config.headers) ?? {}).map(([name, value]) => ({
    kind: name.toLowerCase() === 'authorization' && String(value).startsWith('Bearer ') ? 'bearer' : 'header', name, value,
  }));
  return [...headers, ...queryRows(String(config.url ?? ''))];
}

/** 서버 정의 보기. 앱에서는 고치지 않는다. */
export function McpServerView({ server, config }: { server: McpServer; config: McpConfig }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const stdio = server.type === 'stdio';
  const args = Array.isArray(server.config.args) ? server.config.args.map(String) : [];
  const address = String((stdio ? server.config.command : server.config.url) ?? '').split(stdio ? '\u0000' : /[?#]/)[0]!;
  const rows = valueRows(server);
  const profiles = config.profiles.filter(profile => profile.mcp_servers.includes(server.id));
  const kinds: Record<ValueKind, string | null> = {
    header: translate('mcp:header'), bearer: 'Bearer', query: translate('mcp:query'), env: null,
  };

  return <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-mcp-server-scroll">
    <View testID="mcp-server-view" style={{ gap: t.spacing.md }}>
      <View style={{ justifyContent: 'center', minHeight: t.hitTarget.min }}>
        <Text accessibilityRole="header" numberOfLines={1} style={[t.foundation.typography.section, identifier, { color: t.colors.textPrimary }]}>{server.id}</Text>
      </View>
      <SettingsSection id="mcp-server" title="" flattened fullWidthChildIndexes={[0, 1, 2]}>
        <SettingsFormGroup>
          <SettingsReadOnlyField label={translate('mcp:serverId')} value={server.id} identifier/>
          {server.name ? <SettingsReadOnlyField label={translate('mcp:transportName')} value={server.name}/> : null}
          <SettingsReadOnlyField label={translate('mcp:transport')} value={server.type}/>
          {address ? <SettingsReadOnlyField label={stdio ? 'command' : 'URL'} value={address} identifier/> : null}
          {args.length ? <SettingsReadOnlyField label="args" value={args.join('\n')} identifier/> : null}
        </SettingsFormGroup>
        {rows.length ? <SettingsFormGroup title={translate('mcp:connectionAndAuth')}>
          {rows.map(row => <ValueLine key={`${row.kind}:${row.name}`} row={row} kind={kinds[row.kind]} config={config}/>)}
        </SettingsFormGroup> : null}
        <SettingsFormGroup>
          <View>
            <Text style={styles.label}>{translate('app-settings:mcpSettings.targetNodes')}</Text>
            <Text selectable style={[styles.body, server.node_scope.length ? identifier : undefined]}>{server.node_scope.join(', ') || translate('mcp:none')}</Text>
          </View>
          <View>
            <Text style={styles.label}>{translate('mcp:usingProfiles')}</Text>
            {profiles.length ? profiles.map(profile => <WrappedText key={profile.id} selectable style={[styles.body, !profile.name && identifier]}>{profile.name || profile.id}</WrappedText>)
              : <WrappedText style={styles.body}>{translate('mcp:none')}</WrappedText>}
          </View>
        </SettingsFormGroup>
      </SettingsSection>
    </View>
  </SettingsPageScroll>;
}

function ValueLine({ row, kind, config }: { row: ValueRow; kind: string | null; config: McpConfig }) {
  const { t: translate } = useTranslation();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const env = asRecord(row.value)?.env;
  const reference = typeof env === 'string' ? { kind: 'env' as const, name: env } : mcpStringReference(String(row.value));
  const pieces: { text: string; code?: boolean }[] = kind ? [{ text: kind }] : [];
  if (!reference) pieces.push({ text: String(row.value), code: true });
  else {
    pieces.push({ text: translate(reference.kind === 'secret' ? 'mcp:secretReference' : 'mcp:environmentVariable') }, { text: reference.name, code: true });
    if (reference.kind === 'secret') pieces.push({ text: translate(config.secrets.some(item => item.name === reference.name) ? 'mcp:storedInDb' : 'mcp:missingFromDb') });
  }
  return <View>
    <Text selectable style={[styles.body, identifier]}>{row.name}</Text>
    <WrappedText selectable style={styles.help}>{pieces.map((piece, index) => <Fragment key={index}>
      {index ? ' · ' : ''}{piece.code ? <Text style={identifier}>{piece.text}</Text> : piece.text}
    </Fragment>)}</WrappedText>
  </View>;
}
