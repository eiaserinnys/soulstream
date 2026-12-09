import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { AccessLinkDto } from '../../../api/accessLinksEndpoints';
import { useSettingsStore } from '../../../store/settingsStore';
import { useTokens } from '../../../theme';
import { useDuoSideBand } from '../../../navigation/duoSideBand';
import { DisplayText } from '../../chat-ui/DisplayText';
import { FrameLoading } from '../../FrameLoading';
import { GlassButton } from '../../GlassSurface';
import { SettingsLoadState } from '../SettingsAdminStates';
import { SettingsAction, SettingsFormGroup, SettingsListHeader, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import type { AdminSetting } from '../useAdminSetting';
import type { AccessLinksData } from './AccessLinksSettingsSection';
import { PastRow } from '../connections/PastRow';
import { formatStamp, sessionLabel, sessionShortLabel } from '../connections/connectionsText';
import { buttonIn, focusNode, focusSoon } from '../connections/focus';
import { accessLinkState, lastUsedText, permissionsText } from './accessLinksText';

const FIRST_LOAD_ROWS_HEIGHT = 56;

function RevokeButton({ link, busy, registry, onPress }: { link: AccessLinkDto; busy: boolean; registry: Map<string, View | null>; onPress(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const button = useRef<View>(null);
  useEffect(() => {
    registry.set(link.id, button.current);
    return () => { registry.delete(link.id); };
  }, [link.id, registry]);
  return <View ref={button}><GlassButton testID={`access-link-revoke-${link.id}`} iconOnly size="compact" borderRadius={t.foundation.radius.capsule} busy={busy}
    accessibilityLabel={`${translate('webhooks:common.revoke')} ${link.label}`} onPress={onPress}>
    <Ionicons name="trash-outline" size={t.iconSize.compact} color={t.colors.textSecondary} />
  </GlassButton></View>;
}

export function AccessLinkList({ flattened, setting, data, addRef, onAdd }: {
  flattened: boolean; setting: AdminSetting & { refresh(): Promise<AccessLinksData | null> }; data: AccessLinksData | null; addRef: RefObject<View | null>; onAdd(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const duo = useDuoSideBand();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const [showPast, setShowPast] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const buttons = useRef(new Map<string, View | null>());
  const focusAfter = useRef<string | null>(null);
  useEffect(() => {
    if (focusAfter.current === null || !data) return;
    const id = focusAfter.current;
    focusAfter.current = null;
    focusSoon(() => buttonIn(buttons.current.get(id)) ?? addRef.current);
  }, [data, addRef]);
  const names = new Map(data?.sessions?.map(session => [session.session_id, sessionLabel(session)]));
  const now = Date.now();
  const active = data?.links.filter(link => accessLinkState(link, now) === 'active') ?? [];
  const past = data?.links.filter(link => accessLinkState(link, now) !== 'active') ?? [];

  async function revoke(link: AccessLinkDto) {
    if (revoking) return;
    const index = active.findIndex(item => item.id === link.id);
    const next = active[index + 1] ?? active[index - 1];
    setRevoking(link.id); setFailed(null);
    try {
      try { await createApiClient(serverUrl).revokeAccessLink(link.id); } catch (cause) { if (!(cause instanceof ApiHttpError && cause.status === 404)) throw cause; }
      focusAfter.current = next?.id ?? '';
      await setting.refresh();
    } catch { focusAfter.current = null; setFailed(link.id); } finally { setRevoking(null); }
  }
  const confirm = (link: AccessLinkDto) => {
    const back = () => focusNode(buttonIn(buttons.current.get(link.id)));
    Alert.alert(translate('webhooks:access.revokeTitle'), translate('webhooks:access.revokeHelp', { label: link.label }), [
      { text: translate('webhooks:common.cancel'), style: 'cancel', onPress: back },
      { text: translate('webhooks:common.revoke'), style: 'destructive', onPress: () => void revoke(link) },
    ], { onDismiss: back });
  };

  const row = (link: AccessLinkDto, isPast: boolean, last: boolean) => {
    const state = accessLinkState(link, now);
    const until = isPast
      ? translate(state === 'revoked' ? 'webhooks:common.revokedAt' : 'webhooks:common.expiredAt', { date: formatStamp(state === 'revoked' ? link.revoked_at! : link.expires_at) })
      : translate('webhooks:common.expiresAt', { date: formatStamp(link.expires_at, true) });
    return <View key={link.id} testID={`access-link-row-${link.id}`} style={[form.listRow, { flexDirection: 'column', alignItems: 'stretch' }, last && { borderBottomWidth: 0 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
        <View style={form.grow}>
          <Text selectable numberOfLines={1} style={form.body}>{link.label}</Text>
          <Text selectable numberOfLines={1} style={form.meta}>{names.get(link.target_session_id) ?? sessionShortLabel(link.target_session_id)}</Text>
          <DisplayText selectable style={form.meta}>{permissionsText(link.permissions)}</DisplayText>
          <DisplayText selectable style={form.meta}>{until} · {lastUsedText(link.last_used_at, now)}</DisplayText>
        </View>
        {isPast ? null : <RevokeButton link={link} busy={revoking === link.id} registry={buttons.current} onPress={() => revoking ? undefined : confirm(link)} />}
      </View>
      {failed === link.id ? <Text testID={`access-link-revoke-error-${link.id}`} accessibilityRole="alert" style={form.errorHelp}>{translate('webhooks:common.revokeError')}</Text> : null}
    </View>;
  };

  return <SettingsSection id="access-links" title={translate('settings:tabs.access_links.label')} flattened={flattened} fullWidthChildIndexes={[0]}>
    <SettingsFormGroup>
      {setting.loadError ? <SettingsLoadState setting={setting} testID="access-links" retryLabel={translate('webhooks:common.retry')} /> : <>
        <SettingsListHeader title={translate('settings:tabs.access_links.label')} help={translate('settings:tabs.access_links.description')}>
          {duo ? null : <SettingsAction actionRef={addRef} testID="access-link-add" label={translate('webhooks:access.create')} onPress={onAdd} />}
        </SettingsListHeader>
        {!data ? <FrameLoading testID="access-links-loading" inline style={{ minHeight: FIRST_LOAD_ROWS_HEIGHT }} text={translate('webhooks:common.loading')} />
          : !data.links.length ? <SettingsNotice text={translate('webhooks:access.empty')} />
            : <View>
              {active.length ? active.map((link, index) => row(link, false, index === active.length - 1 && !past.length)) : <SettingsNotice text={translate('webhooks:access.noActive')} />}
              {past.length ? <>
                <PastRow testID="access-links-past" title={translate('webhooks:access.past')} count={past.length} expanded={showPast} onPress={() => setShowPast(open => !open)} />
                {showPast ? past.map((link, index) => row(link, true, index === past.length - 1)) : null}
              </> : null}
            </View>}
      </>}
    </SettingsFormGroup>
  </SettingsSection>;
}
