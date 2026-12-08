import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { createApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type { SessionIsolationPayload } from '../../api/nodeSettingsEndpoints';
import { translate as translateNow } from '../../i18n/appI18n';
import { useAuthStore } from '../../store/authStore';
import { FrameLoading } from '../FrameLoading';
import { settingsServerFailure } from './settingsServerFailure';
import { SettingsAction, SettingsFormGroup, SettingsInput, SettingsNotice, useSettingsFormStyles } from './SettingsFormParts';

type Draft = { base: string; text: string; version: number };
const draftOf = (value: unknown, version: number): Draft => {
  const text = JSON.stringify(value, null, 2);
  return { base: text, text, version };
};

const emptyDocument = {
  additionalSensitiveRoots: [],
  writableSensitiveRoots: [],
  readOnlyReexposedPaths: [],
  nodes: {},
  localMcp: [],
  excludedMcpServerNames: [],
};

function jsonSyntaxError(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export function useSessionIsolation(serverUrl: string) {
  const jwt = useAuthStore(state => state.jwt);
  const revision = useRef(0);
  const [payload, setPayload] = useState<SessionIsolationPayload | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [created, setCreated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);

  const changed = Boolean(draft && (payload?.value === null || draft.text !== draft.base));
  const syntax = draft ? jsonSyntaxError(draft.text) : null;
  const sendable = changed && !syntax && !conflict && !loading;
  const clearResult = () => { setError(null); setIssues([]); setSaved(false); };

  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    try {
      const next = await createApiClient(serverUrl).getSessionIsolation();
      if (request !== revision.current) return;
      setPayload(next);
      setDraft(next.value === null ? null : draftOf(next.value, next.version));
      setCreated(false); clearResult(); setLoadFailed(false); setConflict(false);
    } catch (cause) {
      if (request !== revision.current) return;
      setLoadFailed(true);
      setError(settingsServerFailure(cause).message ?? translateNow('admin:nodePlacement.isolation.loadError'));
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [serverUrl, jwt]);

  async function save() {
    if (!draft || !sendable) return;
    clearResult();
    try {
      const result = await createApiClient(serverUrl).updateSessionIsolation({ value: JSON.parse(draft.text), expectedVersion: draft.version });
      setPayload(result);
      setDraft(draftOf(result.value, result.version));
      setCreated(false);
      setSaved(true);
    } catch (cause) {
      if (cause instanceof ApiHttpError && cause.status === 409) { setConflict(true); return; }
      const failure = settingsServerFailure(cause);
      if (failure.issues.length) setIssues(failure.issues);
      else setError(failure.message ?? translateNow('admin:nodePlacement.isolation.saveError'));
    }
  }

  return {
    payload, draft, created, loading, error, issues, loadFailed, conflict, saved, changed, syntax, sendable, load, save,
    create: () => { if (payload) { setDraft(draftOf(emptyDocument, payload.version)); setCreated(true); clearResult(); } },
    edit: (text: string) => { setDraft(current => current && { ...current, text }); clearResult(); },
    discard: () => {
      setDraft(payload && payload.value !== null ? draftOf(payload.value, payload.version) : null);
      setCreated(false);
      clearResult();
    },
  };
}

export function SessionIsolationSection({ setting, disabled }: { setting: ReturnType<typeof useSessionIsolation>; disabled: boolean }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const { payload, draft, created, loading, error, issues, loadFailed, conflict, saved, syntax } = setting;

  return <SettingsFormGroup title={translate('admin:nodePlacement.isolation.title')}>
    <SettingsNotice text={translate('admin:nodePlacement.isolation.description')} />
    {loading && !payload ? <FrameLoading testID="isolation-loading" inline /> : null}
    {payload && !draft ? <>
      <SettingsNotice text={translate('admin:nodePlacement.isolation.empty')} />
      <View style={form.actions}>
        <SettingsAction testID="isolation-create" label={translate('admin:nodePlacement.isolation.create')} disabled={disabled || loading} onPress={setting.create} />
      </View>
    </> : null}
    {draft ? <SettingsInput variant="code" label={translate('admin:nodePlacement.isolation.editor')} multiline autoFocus={created}
      value={draft.text} editable={!disabled && !loading} onChangeText={setting.edit} /> : null}
    {syntax ? <Text accessibilityRole="alert" selectable style={form.errorHelp}>{translate('admin:nodePlacement.isolation.syntaxError', { detail: syntax })}</Text> : null}
    {conflict ? <Text accessibilityRole="alert" style={form.errorHelp}>{translate('jobs:common.conflict')}</Text> : null}
    {issues.length ? <View accessibilityRole="alert">{issues.map((line, index) => <Text key={index} selectable style={form.errorHelp}>{line}</Text>)}</View> : null}
    {error ? <Text accessibilityRole="alert" selectable style={form.errorHelp}>{error}</Text> : null}
    {saved ? <SettingsNotice text={translate('jobs:common.saved')} /> : null}
    {conflict || loadFailed ? <View style={form.actions}>
      <SettingsAction testID="isolation-reload" label={translate('jobs:common.reload')} disabled={loading || disabled} onPress={() => void setting.load()} />
    </View> : null}
  </SettingsFormGroup>;
}
