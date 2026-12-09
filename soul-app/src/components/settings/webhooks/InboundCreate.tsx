import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TextInput, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { InboundWebhookIssuedDto, WebhookAuthModeDto } from '../../../api/webhooksEndpoints';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { useTokens } from '../../../theme';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsListRow, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { useSettingsReveal } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { ConnectionTarget } from '../connections/ConnectionTarget';
import { ConnectionValue, connectionValueIds } from '../connections/ConnectionValue';
import { MANUAL_TARGET, SESSION_ID_PATTERN } from '../connections/connectionsText';
import { focusAfterSheet, focusNode, focusSoon } from '../connections/focus';
import { DURATIONS, INBOUND_LABEL_MAX, PREAMBLE_MAX, type DurationId } from './webhooksText';

const outcome = (errors: string[]) => ({ errors, conflict: false, saved: false, reload: () => undefined });

/** 들어오는 웹훅 만들기. 만들면 같은 화면이 1회 값(주소, 키 또는 서명 비밀)으로 바뀌고, 그 값은 이 화면의 지역 상태에만 있다. */
export function InboundCreate({ flattened, serverUrl, sessions, onDone }: {
  flattened: boolean; serverUrl: string; sessions: PersistentSessionResource[] | null; onDone(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const reveal = useSettingsReveal();
  const trigger = useRef<View>(null);
  const manual = useRef<TextInput>(null);
  const label = useRef<TextInput>(null);
  const firstCopy = useRef<View>(null);
  const [target, setTarget] = useState('');
  const [manualId, setManualId] = useState('');
  const [touched, setTouched] = useState(false);
  const [sender, setSender] = useState('');
  const [authMode, setAuthMode] = useState<WebhookAuthModeDto>('key');
  const [duration, setDuration] = useState<DurationId>('none');
  const [preambleOpen, setPreambleOpen] = useState(false);
  const [preamble, setPreamble] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<InboundWebhookIssuedDto | null>(null);

  const id = target === MANUAL_TARGET ? manualId.trim() : target;
  const idValid = target !== MANUAL_TARGET || SESSION_ID_PATTERN.test(id);
  const ready = Boolean(id) && idValid && Boolean(sender.trim());
  useEffect(() => { focusSoon(() => trigger.current); }, []);
  useEffect(() => { if (issued) focusSoon(() => firstCopy.current); }, [issued]);

  const toProblem = (node: unknown) => { focusNode(node); if (node) reveal(node as View); };
  function focusFirstProblem() {
    if (!target) toProblem(trigger.current);
    else if (!idValid) { setTouched(true); toProblem(manual.current); }
    else if (!sender.trim()) toProblem(label.current);
  }
  async function create() {
    if (busy || !ready) return;
    setBusy(true); setErrors([]); setUnavailable(false);
    try {
      setIssued(await createApiClient(serverUrl).issueInboundWebhook({
        target_session_id: id, label: sender.trim(), auth_mode: authMode, preamble: preamble.trim() ? preamble : null,
        expires_in_seconds: DURATIONS.find(item => item.id === duration)?.seconds ?? null,
      }));
    } catch (cause) {
      const status = cause instanceof ApiHttpError ? cause.status : 0;
      if (status === 404) { setUnavailable(true); toProblem(target === MANUAL_TARGET ? manual.current : trigger.current); }
      else setErrors([translate(status === 422 ? 'webhooks:common.checkInput' : 'webhooks:inbound.createError')]);
    } finally { setBusy(false); }
  }

  const title = translate('settings:tabs.webhooks.label');
  if (issued) {
    const key = issued.auth_mode === 'key';
    const copyError = translate('webhooks:common.copyValueError');
    return <View testID="inbound-result">
      <SettingsSection id="inbound-editor" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
        <SettingsFormGroup title={translate('webhooks:inbound.created')}>
          <SettingsNotice text={translate(key ? 'webhooks:inbound.keyOnce' : 'webhooks:common.signingSecretOnce')} />
          <ConnectionValue grouped ids={connectionValueIds('inbound-url')} name={translate('webhooks:common.address')} value={issued.url} primary copyRef={firstCopy}
            copyAccessibilityLabel={translate('webhooks:common.copyAddress')} copyErrorText={copyError} />
          <ConnectionValue grouped ids={connectionValueIds('inbound-secret')} name={translate(key ? 'webhooks:inbound.bearerKey' : 'webhooks:common.signingSecret')} value={issued.secret}
            copyAccessibilityLabel={translate(key ? 'webhooks:inbound.copyKey' : 'webhooks:common.copySigningSecret')} copyErrorText={copyError} />
          {issued.key_url !== undefined ? <ConnectionValue grouped ids={connectionValueIds('inbound-key-url')} name={translate('webhooks:inbound.headerlessUrl')} value={issued.key_url}
            copyAccessibilityLabel={translate('webhooks:inbound.copyHeaderlessUrl')} copyErrorText={copyError} /> : null}
          <View style={form.actions}><SettingsAction testID="inbound-close" label={translate('webhooks:common.close')} onPress={onDone} /></View>
        </SettingsFormGroup>
      </SettingsSection>
    </View>;
  }

  return <View testID="inbound-editor">
    <SettingsSection id="inbound-editor" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={translate('webhooks:inbound.createTitle')}>
        <ConnectionTarget testIDPrefix="inbound" sessions={sessions} target={target} manualId={manualId} touched={touched} unavailable={unavailable} triggerRef={trigger} manualRef={manual}
          onTarget={value => { setTarget(value); setUnavailable(false); setTouched(false); }} onManualId={value => { setManualId(value); setUnavailable(false); }} onTouched={() => setTouched(true)}
          onManualChosen={() => focusAfterSheet(() => manual.current)} />
        <SettingsInput inputRef={label} testID="inbound-label" label={translate('webhooks:common.sender')} maxLength={INBOUND_LABEL_MAX} value={sender} onChangeText={setSender} />
        <SettingsField label={translate('webhooks:inbound.authMode')}>
          <SettingsSegmentedControl<WebhookAuthModeDto> id="inbound-auth" value={authMode} wrap onChange={setAuthMode} options={[
            { value: 'key', label: translate('webhooks:inbound.bearerKey') }, { value: 'signature', label: translate('webhooks:inbound.signature') },
          ]} />
          <Text style={[form.help, { marginTop: t.spacing.xs }]}>{translate(authMode === 'key' ? 'webhooks:inbound.bearerHelp' : 'webhooks:inbound.signatureHelp')}</Text>
        </SettingsField>
        <SettingsField label={translate('webhooks:common.duration')}>
          <SettingsOptionRow label={translate('webhooks:common.duration')} selected={duration} emptyLabel="" options={DURATIONS.map(item => ({ id: item.id, label: translate(item.label) }))} onSelect={value => setDuration(value as DurationId)} />
        </SettingsField>
        <View>
          <SettingsListRow testID="inbound-preamble" title={translate('webhooks:inbound.preamble')} expanded={preambleOpen} divider={preambleOpen}
            trailing={<Text style={form.meta}>{translate(preamble.trim() ? 'webhooks:inbound.customPreamble' : 'webhooks:inbound.defaultPreamble')}</Text>} onPress={() => setPreambleOpen(open => !open)} />
          {preambleOpen ? <View style={{ gap: t.spacing.sm }}>
            <SettingsInput testID="inbound-preamble-input" label="" accessibilityLabel={translate('webhooks:inbound.preamble')} multiline maxLength={PREAMBLE_MAX} value={preamble} onChangeText={setPreamble} />
            <SettingsNotice text={translate('webhooks:inbound.preambleHelp')} />
          </View> : null}
        </View>
        <SettingsSaveResult setting={outcome(errors)} testID="inbound-create" />
        <View style={form.actions}>
          <SettingsAction testID="inbound-create" primary busy={busy} blocked={!ready && !busy} onBlockedPress={focusFirstProblem} label={translate('webhooks:inbound.submit')} onPress={() => void create()} />
        </View>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}
