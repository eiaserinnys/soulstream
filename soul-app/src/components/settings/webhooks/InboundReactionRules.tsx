import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, TextInput, View, useWindowDimensions, type TextStyle } from 'react-native';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { ReactionChangeDto, ReactionRowDto, ReactionRulesDto } from '../../../api/webhooksEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsAction, SettingsInput, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { formatStamp } from '../connections/connectionsText';
import { focusSoon } from '../connections/focus';

const FIELD_MAX = 256;
const NEW_ROWS = 'new-rows';
const FIELDS = 'fields';
const ADD = 'add';
const words: TextStyle | undefined = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as TextStyle) : undefined;

function manualValue(value: string): unknown {
  try { return JSON.parse(value); }
  catch { return value; }
}

const draftKeys = (keys: string[]) => [keys[0] ?? '', keys[1] ?? ''];
const rowKey = (row: ReactionRowDto) => JSON.stringify(row.values);
const rowLabel = (row: ReactionRowDto) => row.values.map(value => typeof value === 'string' && value ? value : JSON.stringify(value)).join('\u00a0· ');
const isGone = (cause: unknown) => cause instanceof ApiHttpError && cause.status === 404;
function isRowLimit(cause: unknown) {
  if (!(cause instanceof ApiHttpError) || cause.status !== 409) return false;
  try { return (JSON.parse(cause.body) as { error?: unknown } | null)?.error === 'reaction_rule_limit'; }
  catch { return false; }
}

export function InboundReactionRules({ serverUrl, id, onGone }: { serverUrl: string; id: string; onGone(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const { fontScale } = useWindowDimensions();
  const [rules, setRules] = useState<ReactionRulesDto | null>(null);
  const [keys, setKeys] = useState(['', '']);
  const [values, setValues] = useState<string[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveError, setSaveError] = useState<'rulesLimit' | 'rulesSaveError' | null>(null);
  const [writing, setWriting] = useState<{ target: string; enabled?: boolean } | null>(null);
  const pending = useRef(false);
  const alive = useRef(true);
  const firstField = useRef<TextInput>(null);
  const firstValue = useRef<TextInput>(null);
  const addButton = useRef<View>(null);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const next = await createApiClient(serverUrl).getReactionRules(id);
      if (!alive.current) return;
      setKeys(draftKeys(next.keys));
      setRules(next);
    } catch (cause) {
      if (!alive.current) return;
      if (isGone(cause)) onGone(); else setLoadFailed(true);
    }
  }, [serverUrl, id]);
  useEffect(() => { void load(); }, [load]);

  async function save(target: string, change: ReactionChangeDto) {
    if (pending.current) return false;
    pending.current = true;
    setWriting({ target, enabled: 'values' in change ? change.enabled : change.new_rows_enabled });
    setSaveError(null);
    try {
      const next = await createApiClient(serverUrl).changeReactionRules(id, change);
      if (!alive.current) return false;
      setRules(next);
      if (target === FIELDS) {
        setValues(null);
        setKeys(draftKeys(next.keys));
        focusSoon(() => firstField.current);
      }
      return true;
    } catch (cause) {
      if (!alive.current) return false;
      if (isGone(cause)) { onGone(); return false; }
      const atLimit = isRowLimit(cause);
      if (!atLimit && cause instanceof ApiHttpError && cause.status === 409) await load();
      if (alive.current) setSaveError(atLimit ? 'rulesLimit' : 'rulesSaveError');
      return false;
    } finally {
      pending.current = false;
      if (alive.current) setWriting(null);
    }
  }

  const closeAdd = () => { setValues(null); focusSoon(() => addButton.current); };
  const openAdd = () => { if (!rules) return; setValues(rules.keys.map(() => '')); focusSoon(() => firstValue.current); };
  const submitAdd = () => {
    if (!rules || !values) return;
    const typed = rules.keys.map((_, index) => manualValue(values[index] ?? ''));
    void save(ADD, { keys: rules.keys, values: typed, enabled: rules.new_rows_enabled, create_only: true }).then(ok => { if (ok) closeAdd(); });
  };

  const text = (value: string) => <Text lineBreakStrategyIOS="hangul-word" style={[form.help, words]}>{value}</Text>;
  const busy = writing !== null;
  const nextKeys = keys.filter(key => key.trim() !== '');
  const keysChanged = rules !== null && JSON.stringify(nextKeys) !== JSON.stringify(rules.keys);
  const shown = (target: string, saved: boolean) => writing?.target === target && writing.enabled !== undefined ? writing.enabled : saved;
  const fieldHeight = t.foundation.typography.body.lineHeight * fontScale + t.spacing.xs + t.hitTarget.min;
  const emptyHeight = 2 * fieldHeight + t.hitTarget.min + t.foundation.typography.body.lineHeight * fontScale + 3 * t.spacing.sm;

  return <View testID="inbound-rules" style={{ gap: t.spacing.sm }}>
    <View style={[form.headerRow, { flexWrap: 'nowrap', minHeight: t.hitTarget.min }]}>
      <Text testID="inbound-rules-title" style={form.heading}>{translate('webhooks:inbound.rulesTitle')}</Text>
    </View>
    {loadFailed ? <View style={{ gap: t.spacing.sm }}>
      <Text testID="inbound-rules-load-error" accessibilityRole="alert" lineBreakStrategyIOS="hangul-word" style={[form.errorHelp, words]}>{translate('webhooks:inbound.rulesLoadError')}</Text>
      <View style={form.actions}><SettingsAction testID="inbound-rules-retry" label={translate('webhooks:common.retry')} onPress={() => void load()} /></View>
    </View> : !rules ? <View style={{ minHeight: emptyHeight }}>
      <FrameLoading testID="inbound-rules-loading" inline text={translate('webhooks:common.loading')} />
    </View> : <>
      {keys.map((key, index) => <SettingsInput key={index} testID={`inbound-rules-field-${index}`} inputRef={index === 0 ? firstField : undefined}
        label={translate('webhooks:inbound.ruleField', { number: index + 1 })} variant="code" keyboardType="default" maxLength={FIELD_MAX} value={key}
        onChangeText={next => setKeys(current => current.map((name, at) => at === index ? next : name))} />)}
      {keysChanged ? <View style={{ gap: t.spacing.sm }}>
        {rules.rows.length ? text(translate('webhooks:inbound.rulesReset')) : null}
        <View style={form.actions}><SettingsAction testID="inbound-rules-save-fields" label={translate('webhooks:inbound.rulesSaveFields')}
          busy={writing?.target === FIELDS} blocked={busy && writing.target !== FIELDS} disabled={new Set(nextKeys).size !== nextKeys.length ? true : undefined}
          onPress={() => void save(FIELDS, { keys: nextKeys, previous_keys: rules.keys, new_rows_enabled: rules.new_rows_enabled })} /></View>
      </View> : null}
      <View>
        <SettingsToggleRow testID="inbound-rules-new-rows" firstLine blocked={busy} divider={rules.rows.length > 0}
          label={translate('webhooks:inbound.rulesNewRows')} value={shown(NEW_ROWS, rules.new_rows_enabled)}
          onValueChange={enabled => void save(NEW_ROWS, { keys: rules.keys, new_rows_enabled: enabled })} />
        {rules.rows.map((row, index) => <SettingsToggleRow key={rowKey(row)} testID={`inbound-rules-row-${index}`} firstLine identifierLabel blocked={busy}
          divider={index < rules.rows.length - 1} label={rowLabel(row)} value={shown(rowKey(row), row.enabled)}
          meta={row.last_seen_at ? translate('webhooks:inbound.rulesLastSeen', { date: formatStamp(row.last_seen_at, true) }) : translate('webhooks:inbound.rulesNeverSeen')}
          onValueChange={enabled => void save(rowKey(row), { keys: rules.keys, values: row.values, enabled })} />)}
      </View>
      {rules.rows.length ? null : text(translate('webhooks:inbound.rulesEmpty'))}
      {!rules.keys.length ? null : values === null
        ? <View style={form.actions}><SettingsAction actionRef={addButton} testID="inbound-rules-add" label={translate('webhooks:inbound.rulesAdd')} blocked={busy} onPress={openAdd} /></View>
        : <View style={{ gap: t.spacing.sm }}>
          {text(translate('webhooks:inbound.rulesValueHint'))}
          {rules.keys.map((key, index) => <SettingsInput key={key} testID={`inbound-rules-value-${index}`} inputRef={index === 0 ? firstValue : undefined}
            label={key} labelStyle={form.identifier} variant="code" keyboardType="default" value={values[index] ?? ''} onSubmitEditing={submitAdd}
            onChangeText={next => setValues(current => current?.map((value, at) => at === index ? next : value) ?? null)} />)}
          <View style={form.actions}>
            <SettingsAction testID="inbound-rules-submit" primary label={translate('webhooks:inbound.rulesAdd')} busy={writing?.target === ADD} blocked={busy && writing.target !== ADD} onPress={submitAdd} />
            <SettingsAction testID="inbound-rules-cancel" label={translate('webhooks:common.cancel')} blocked={busy} onPress={closeAdd} />
          </View>
        </View>}
      {saveError ? <Text testID="inbound-rules-save-error" accessibilityRole="alert" lineBreakStrategyIOS="hangul-word" style={[form.errorHelp, words]}>{translate(`webhooks:inbound.${saveError}`)}</Text> : null}
    </>}
  </View>;
}
