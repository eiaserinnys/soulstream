import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, TextInput, View, type TextStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { AccessLinkGrant } from '../../../api/accessLinksEndpoints';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { useTokens } from '../../../theme';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { useSettingsReveal } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { useSettingsStore } from '../../../store/settingsStore';
import { AccessLinkQr } from './AccessLinkQr';
import { AccessLinkTarget } from './AccessLinkTarget';
import { DEFAULT_DURATION, DEFAULT_PERMISSIONS, DURATIONS, LABEL_MAX, MANUAL_TARGET, PERMISSIONS, SESSION_ID_PATTERN } from './accessLinksText';
import { focusNode, focusSoon } from './focus';

const outcome = (errors: string[]) => ({ errors, conflict: false, saved: false, reload: () => undefined });

/** 새 접속 링크를 만든다. 만들면 같은 화면이 1회 값(URL, 복사, QR)으로 바뀌고, 그 값은 이 화면의 지역 상태에만 있다. */
export function AccessLinkEditor({ flattened, sessions, onDone }: {
  flattened: boolean; serverUrl: string; sessions: PersistentSessionResource[] | null; onDone(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const reveal = useSettingsReveal();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const trigger = useRef<View>(null);
  const manual = useRef<TextInput>(null);
  const label = useRef<TextInput>(null);
  const permissionsBox = useRef<View>(null);
  const copyButton = useRef<View>(null);
  const [target, setTarget] = useState('');
  const [manualId, setManualId] = useState('');
  const [touched, setTouched] = useState(false);
  const [sender, setSender] = useState('');
  const [duration, setDuration] = useState(DEFAULT_DURATION);
  const [selected, setSelected] = useState<AccessLinkGrant[]>(DEFAULT_PERMISSIONS);
  const [unavailable, setUnavailable] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  const id = target === MANUAL_TARGET ? manualId.trim() : target;
  const idValid = target !== MANUAL_TARGET || SESSION_ID_PATTERN.test(id);
  const ready = Boolean(id) && idValid && Boolean(sender.trim()) && selected.length > 0;
  useEffect(() => { focusSoon(() => trigger.current); }, []);
  useEffect(() => { if (issued) focusSoon(() => copyButton.current); }, [issued]);

  const toProblem = (node: unknown) => { focusNode(node); if (node) reveal(node as View); };
  function focusFirstProblem() {
    if (!target) toProblem(trigger.current);
    else if (!idValid) { setTouched(true); toProblem(manual.current); }
    else if (!sender.trim()) toProblem(label.current);
    else if (!selected.length && permissionsBox.current) reveal(permissionsBox.current);
  }
  async function create() {
    if (busy || !ready) return;
    setBusy(true); setErrors([]); setUnavailable(false);
    try {
      const result = await createApiClient(serverUrl).createAccessLink({ target_session_id: id, label: sender.trim(), permissions: selected, expires_in_seconds: Number(duration) });
      setIssued(result.url); setCopied(false); setCopyError(false);
    } catch (cause) {
      const status = cause instanceof ApiHttpError ? cause.status : 0;
      if (status === 404) { setUnavailable(true); toProblem(target === MANUAL_TARGET ? manual.current : trigger.current); }
      else setErrors([translate(status === 422 ? 'webhooks:common.checkInput' : 'webhooks:access.createError')]);
    } finally { setBusy(false); }
  }
  const copy = () => { if (issued) void Clipboard.setStringAsync(issued).then(ok => { setCopied(ok); setCopyError(!ok); }).catch(() => { setCopied(false); setCopyError(true); }); };
  const toggle = (value: AccessLinkGrant) => setSelected(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value]);
  const wrap = Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as TextStyle) : undefined;

  const title = translate('settings:tabs.access_links.label');
  if (issued) return <View testID="access-link-result">
    <SettingsSection id="access-link-editor" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={translate('webhooks:access.created')}>
        <SettingsNotice text={translate('webhooks:access.urlOnce')} />
        <Text selectable testID="access-link-url" style={[form.body, form.identifier, wrap]}>{issued}</Text>
        <View style={form.actions}>
          <SettingsAction actionRef={copyButton} testID="access-link-copy" primary label={translate(copied ? 'webhooks:common.copied' : 'webhooks:common.copy')} onPress={copy} />
        </View>
        {copyError ? <Text testID="access-link-copy-error" accessibilityRole="alert" style={form.errorHelp}>{translate('webhooks:access.copyError')}</Text> : null}
        <SettingsNotice text={translate('webhooks:access.shareHelp')} />
        <AccessLinkQr testID="access-link-qr" value={issued} label={translate('app-settings:accessLinksSettings.qrLabel')} />
        <View style={form.actions}><SettingsAction testID="access-link-close" label={translate('webhooks:common.close')} onPress={onDone} /></View>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;

  return <View testID="access-link-editor">
    <SettingsSection id="access-link-editor" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={translate('webhooks:access.createTitle')}>
        <AccessLinkTarget sessions={sessions} target={target} manualId={manualId} touched={touched} unavailable={unavailable} triggerRef={trigger} manualRef={manual}
          onTarget={value => { setTarget(value); setUnavailable(false); setTouched(false); }} onManualId={value => { setManualId(value); setUnavailable(false); }} onTouched={() => setTouched(true)}
          onClosed={chosen => focusSoon(() => chosen === MANUAL_TARGET ? manual.current : trigger.current)} />
        <SettingsInput inputRef={label} testID="access-link-label" label={translate('webhooks:common.sender')} maxLength={LABEL_MAX} value={sender} onChangeText={setSender} />
        <SettingsField label={translate('webhooks:common.duration')}>
          <SettingsOptionRow label={translate('webhooks:common.duration')} selected={duration} emptyLabel="" options={DURATIONS.map(item => ({ id: item.id, label: translate(item.label) }))} onSelect={setDuration} />
        </SettingsField>
        <SettingsField label={translate('webhooks:access.permissions')}>
          <View ref={permissionsBox}>
            {PERMISSIONS.map((item, index) => <SettingsCheckRow key={item.value} testID={`access-link-permission-${item.value}`} label={translate(item.label)}
              help={item.help ? translate(item.help) : undefined} checked={selected.includes(item.value)} divider={index < PERMISSIONS.length - 1} onPress={() => toggle(item.value)} />)}
          </View>
          {selected.length ? null : <Text testID="access-link-permissions-error" accessibilityRole="alert" style={[form.errorHelp, { marginTop: t.spacing.xs }]}>{translate('webhooks:common.selectAtLeastOne')}</Text>}
        </SettingsField>
        <SettingsSaveResult setting={outcome(errors)} testID="access-link-create" />
        <View style={form.actions}>
          <SettingsAction testID="access-link-create" primary busy={busy} blocked={!ready && !busy} onBlockedPress={focusFirstProblem} label={translate('webhooks:access.create')} onPress={() => void create()} />
        </View>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}
