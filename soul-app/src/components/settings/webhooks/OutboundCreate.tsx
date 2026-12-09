import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TextInput, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { OutboundEventDto, OutboundWebhookCreatedDto } from '../../../api/webhooksEndpoints';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { useTokens } from '../../../theme';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { useSettingsReveal } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { ConnectionTarget } from '../connections/ConnectionTarget';
import { ConnectionValue, connectionValueIds } from '../connections/ConnectionValue';
import { MANUAL_TARGET, SESSION_ID_PATTERN } from '../connections/connectionsText';
import { focusAfterSheet, focusNode, focusSoon } from '../connections/focus';
import { DEFAULT_EVENTS, EVENTS, OUTBOUND_LABEL_MAX, URL_MAX, challengeReasonText, validHttps } from './webhooksText';

const outcome = (errors: string[]) => ({ errors, conflict: false, saved: false, reload: () => undefined });

/** 서버가 확인에 실패했다고 답한 이유. 응답 본문의 최상위 `reason`이다. */
function challengeFailure(cause: ApiHttpError) {
  try {
    const body = JSON.parse(cause.body) as { error?: unknown; reason?: unknown } | null;
    return body?.error === 'challenge_failed' ? { reason: body.reason } : null;
  } catch { return null; }
}

/** 나가는 웹훅 등록. 등록하면 같은 화면이 서명 비밀 1회 값으로 바뀌고, 그 값은 이 화면의 지역 상태에만 있다. */
export function OutboundCreate({ flattened, serverUrl, sessions, onDone }: {
  flattened: boolean; serverUrl: string; sessions: PersistentSessionResource[] | null; onDone(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const reveal = useSettingsReveal();
  const trigger = useRef<View>(null);
  const manual = useRef<TextInput>(null);
  const label = useRef<TextInput>(null);
  const address = useRef<TextInput>(null);
  const eventsBox = useRef<View>(null);
  const copyButton = useRef<View>(null);
  const [target, setTarget] = useState('');
  const [manualId, setManualId] = useState('');
  const [touched, setTouched] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [urlTouched, setUrlTouched] = useState(false);
  const [events, setEvents] = useState<OutboundEventDto[]>(DEFAULT_EVENTS);
  const [unavailable, setUnavailable] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<OutboundWebhookCreatedDto | null>(null);

  const id = target === MANUAL_TARGET ? manualId.trim() : target;
  const idValid = target !== MANUAL_TARGET || SESSION_ID_PATTERN.test(id);
  const urlValid = validHttps(url.trim());
  const ready = Boolean(id) && idValid && Boolean(name.trim()) && urlValid && events.length > 0;
  useEffect(() => { focusSoon(() => trigger.current); }, []);
  useEffect(() => { if (created) focusSoon(() => copyButton.current); }, [created]);

  const toProblem = (node: unknown) => { focusNode(node); if (node) reveal(node as View); };
  function focusFirstProblem() {
    if (!target) toProblem(trigger.current);
    else if (!idValid) { setTouched(true); toProblem(manual.current); }
    else if (!name.trim()) toProblem(label.current);
    else if (!urlValid) { setUrlTouched(true); toProblem(address.current); }
    else if (!events.length && eventsBox.current) reveal(eventsBox.current);
  }
  async function create() {
    if (busy || !ready) return;
    setBusy(true); setErrors([]); setUnavailable(false); setChallenge(null);
    try {
      setCreated(await createApiClient(serverUrl).createOutboundWebhook({ target_session_id: id, label: name.trim(), url: url.trim(), event_types: events }));
    } catch (cause) {
      const status = cause instanceof ApiHttpError ? cause.status : 0;
      const failure = cause instanceof ApiHttpError && status === 422 ? challengeFailure(cause) : null;
      if (status === 404 || status === 403) { setUnavailable(true); toProblem(target === MANUAL_TARGET ? manual.current : trigger.current); }
      else if (failure) { setChallenge(challengeReasonText(failure.reason)); toProblem(address.current); }
      else setErrors([translate(status === 422 ? 'webhooks:common.checkInput' : 'webhooks:outbound.createError')]);
    } finally { setBusy(false); }
  }
  const toggle = (value: OutboundEventDto) => setEvents(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value]);

  const title = translate('settings:tabs.webhooks.label');
  if (created) return <View testID="outbound-result">
    <SettingsSection id="outbound-editor" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={translate('webhooks:outbound.created')}>
        <SettingsNotice text={translate('webhooks:common.signingSecretOnce')} />
        <ConnectionValue grouped ids={connectionValueIds('outbound-secret')} name={translate('webhooks:common.signingSecret')} value={created.signing_secret} primary copyRef={copyButton}
          copyAccessibilityLabel={translate('webhooks:common.copySigningSecret')} copyErrorText={translate('webhooks:common.copyValueError')} />
        <View style={form.actions}><SettingsAction testID="outbound-close" label={translate('webhooks:common.close')} onPress={onDone} /></View>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;

  const urlError = challenge ?? (urlTouched && !urlValid ? translate('webhooks:outbound.httpsRequired') : null);
  return <View testID="outbound-editor">
    <SettingsSection id="outbound-editor" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={translate('webhooks:outbound.createTitle')}>
        <ConnectionTarget testIDPrefix="outbound" sessions={sessions} target={target} manualId={manualId} touched={touched} unavailable={unavailable} triggerRef={trigger} manualRef={manual}
          onTarget={value => { setTarget(value); setUnavailable(false); setTouched(false); }} onManualId={value => { setManualId(value); setUnavailable(false); }} onTouched={() => setTouched(true)}
          onManualChosen={() => focusAfterSheet(() => manual.current)} />
        <SettingsInput inputRef={label} testID="outbound-label" label={translate('webhooks:outbound.name')} maxLength={OUTBOUND_LABEL_MAX} value={name} onChangeText={setName} />
        <View style={{ gap: t.spacing.xs }}>
          <SettingsInput inputRef={address} testID="outbound-url" variant="code" keyboardType="url" label={translate('webhooks:outbound.callback')} maxLength={URL_MAX} value={url}
            onChangeText={value => { setUrl(value); setChallenge(null); }} onBlur={() => setUrlTouched(true)} />
          {urlError ? <Text testID="outbound-url-error" accessibilityRole="alert" style={form.errorHelp}>{urlError}</Text> : null}
          <SettingsNotice text={translate('webhooks:outbound.challengeHelp')} />
        </View>
        <SettingsField label={translate('webhooks:outbound.events')}>
          <View ref={eventsBox}>
            {EVENTS.map((item, index) => <SettingsCheckRow key={item.value} testID={`outbound-event-${item.id}`} label={translate(item.label)} help={item.help ? translate(item.help) : undefined}
              checked={events.includes(item.value)} divider={index < EVENTS.length - 1} onPress={() => toggle(item.value)} />)}
          </View>
          {events.length ? null : <Text testID="outbound-events-error" accessibilityRole="alert" style={[form.errorHelp, { marginTop: t.spacing.xs }]}>{translate('webhooks:common.selectAtLeastOne')}</Text>}
        </SettingsField>
        <SettingsSaveResult setting={outcome(errors)} testID="outbound-create" />
        <View style={form.actions}>
          <SettingsAction testID="outbound-create" primary busy={busy} blocked={!ready && !busy} onBlockedPress={focusFirstProblem}
            label={translate(busy ? 'webhooks:outbound.verifying' : 'webhooks:outbound.submit')} onPress={() => void create()} />
        </View>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}
