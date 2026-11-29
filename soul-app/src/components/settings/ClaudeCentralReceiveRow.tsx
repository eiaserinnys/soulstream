import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Text, View, type TextStyle } from 'react-native';
import type { ClaudeCentralSettings } from '../../../../packages/soul-ui/src/lib/usage-summary';
import type { ApiClient } from '../../api/client';
import { useTokens } from '../../theme';
import { SettingsAction, SettingsToggleRow, useSettingsFormStyles } from './SettingsFormParts';
import { makeClaudePoolStyles } from './claudeAccountPoolStyles';
import { claudeAccountRequestError } from './claudeAccountErrors';

export type ClaudeCentralSettingsApi = Pick<
  ApiClient,
  'getClaudeCentralSettings' | 'putClaudeCentralReceive'
>;

type Props = {
  nodeId: string;
  api: ClaudeCentralSettingsApi;
  onSaved?(): void;
};

/**
 * 노드의 클로드 계정 목록 맨 위에 서는 「중앙 풀 받기」 한 줄.
 *
 * 값은 중앙 설정의 그 노드 `receive`다. 저장하는 동안에는 바뀐 쪽으로 보이되 눌리지 않고,
 * 실패하면 원래 값으로 돌아간 스위치가 제자리에 남는다. 다시 시도는 그 스위치를 다시 누르는
 * 것이고, 오류 글은 이름 아래 줄 안에 서며 다음 저장을 시작할 때 지운다. 설정을 못 읽어 값을 알 수
 * 없을 때만 「중앙 풀 받기」 이름은 남긴 채 스위치 자리가 「다시 시도」로 바뀐다.
 */
export function ClaudeCentralReceiveRow({ nodeId, api, onSaved }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const formStyles = useSettingsFormStyles();
  const mountedRef = useRef(true);
  const [settings, setSettings] = useState<ClaudeCentralSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<{ message?: string } | null>(null);
  const [saving, setSaving] = useState<boolean | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.getClaudeCentralSettings();
      if (mountedRef.current) {
        setSettings(next);
        setLoadFailure(null);
      }
    } catch (cause) {
      if (mountedRef.current) setLoadFailure({ message: claudeAccountRequestError(cause) });
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => { mountedRef.current = false; };
  }, [load]);

  const effective = settings?.effective.find(entry => entry.node_id === nodeId)?.receive;
  const current = saving ?? effective ?? settings?.default_receive ?? false;
  const busy = loading || saving !== null || loadFailure !== null;

  async function save(value: boolean) {
    if (busy) return;
    setSaving(value);
    setSaveError(null);
    try {
      const next = await api.putClaudeCentralReceive(nodeId, value);
      if (!mountedRef.current) return;
      setSettings(next);
      onSaved?.();
    } catch (cause) {
      if (mountedRef.current) setSaveError(claudeAccountRequestError(cause) ?? translate('app-settings:claudeCentralReceiveRow.couldntSaveAccountSettingsTryAgain'));
    } finally {
      if (mountedRef.current) setSaving(null);
    }
  }

  // 값을 모르는 설정 읽기 실패에만 스위치 자리를 「다시 시도」로 바꾼다. 이름은 그대로 남는다.
  if (loadFailure) {
    return <View testID="claude-central-receive" style={styles.centralReceiveRow}>
      <View style={formStyles.listRow}>
        <View style={formStyles.grow}>
          <Text style={formStyles.body}>{translate('accounts:claude.receivePool')}</Text>
          <Text accessibilityRole="alert" lineBreakStrategyIOS="hangul-word"
            style={[styles.errorText, Platform.OS === 'web' ? ({ wordBreak: 'keep-all' } as TextStyle) : undefined]}>{loadFailure.message ?? translate('app-settings:claudeCentralReceiveRow.couldntLoadCentralPoolSettings')}</Text>
        </View>
        <SettingsAction label={translate('ui:common.retry')} testID="claude-central-receive-retry" disabled={loading} onPress={() => void load()} />
      </View>
    </View>;
  }

  return <View testID="claude-central-receive" style={styles.centralReceiveRow}>
    <SettingsToggleRow
      label={translate('accounts:claude.receivePool')}
      value={current}
      disabled={busy}
      error={saveError ?? undefined}
      testID="claude-central-receive-switch"
      onValueChange={value => { if (!busy) void save(value); }}
    />
  </View>;
}
