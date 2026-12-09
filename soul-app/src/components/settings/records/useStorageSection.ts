import { useCallback, useEffect, useRef, useState } from 'react';

import { createApiClient } from '../../../api/client';
import type { StoragePurpose, StorageSettings } from '../../../api/recordsSettingsEndpoints';
import { translate } from '../../../i18n/appI18n';
import { useAuthStore } from '../../../store/authStore';
import { readAdminFailure } from '../adminSettingsFailure';

export interface StorageDraft { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; deleteSecret: boolean }
export interface StorageOutcome { errors: string[]; message: string | null }

const NONE: StorageOutcome = { errors: [], message: null };
const toDraft = ({ endpoint, bucket, accessKeyId }: StorageSettings): StorageDraft => ({ endpoint, bucket, accessKeyId, secretAccessKey: '', deleteSecret: false });
const ERROR_KEYS: Record<string, string> = { R2_SETTINGS_INVALID: 'admin:storage.invalidSettings', R2_SETTINGS_UNAVAILABLE: 'admin:storage.unavailable' };
const CHECK_KEYS: Record<string, string> = { ok: 'admin:storage.checkOk', not_configured: 'admin:storage.checkNotConfigured', access_failed: 'admin:storage.checkAccessFailed' };

function describeSaveFailure(cause: unknown): string {
  const { code, message, serverMessage, status } = readAdminFailure(cause);
  const key = code ? ERROR_KEYS[code] : undefined;
  return key ? translate(key) : serverMessage ? message : translate('admin:storage.requestFailed', { status });
}

/** One storage purpose with its own version: a 409 reads it again, and an unsaved draft survives re-entry. */
export function useStorageSection(serverUrl: string, purpose: StoragePurpose, visible: boolean) {
  const jwt = useAuthStore(state => state.jwt);
  const [payload, setPayload] = useState<StorageSettings | null>(null);
  const [draft, setDraft] = useState<StorageDraft | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saveOutcome, setSaveOutcome] = useState(NONE);
  const [checkOutcome, setCheckOutcome] = useState(NONE);
  const revision = useRef(0);
  const dirty = payload !== null && draft !== null && JSON.stringify(draft) !== JSON.stringify(toDraft(payload));
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;

  const accept = (next: StorageSettings) => { setPayload(next); setDraft(toDraft(next)); };
  const clearOutcomes = () => { setSaveOutcome(NONE); setCheckOutcome(NONE); };
  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoadFailed(false); clearOutcomes();
    try {
      const next = await createApiClient(serverUrl).getStorageSettings(purpose);
      if (request === revision.current) accept(next);
    } catch {
      if (request === revision.current) { setLoadFailed(true); setPayload(null); setDraft(null); }
    }
  }, [serverUrl, jwt, purpose]);

  useEffect(() => { if (visible && serverUrl && !dirtyNow.current) void load(); }, [visible, serverUrl, load]);
  useEffect(() => () => { ++revision.current; }, []);

  async function save() {
    if (!payload || !draft || !dirty || saving) return;
    setSaving(true); clearOutcomes();
    try {
      accept(await createApiClient(serverUrl).updateStorageSettings(purpose, {
        endpoint: draft.endpoint, bucket: draft.bucket, accessKeyId: draft.accessKeyId, expectedVersion: payload.version,
        ...(draft.deleteSecret ? { secretAccessKey: '' } : draft.secretAccessKey ? { secretAccessKey: draft.secretAccessKey } : {}),
      }));
      setSaveOutcome({ errors: [], message: translate('admin:storage.saved') });
    } catch (cause) {
      if (readAdminFailure(cause).status === 409) {
        await load();
        setSaveOutcome({ errors: [translate('admin:storage.conflict')], message: null });
      } else setSaveOutcome({ errors: [describeSaveFailure(cause)], message: null });
    } finally {
      setSaving(false);
    }
  }

  async function check() {
    setChecking(true); clearOutcomes();
    try {
      const result = await createApiClient(serverUrl).checkStorageSettings(purpose);
      const key = CHECK_KEYS[result.status];
      setCheckOutcome({ errors: [], message: key ? translate(key) : result.message ?? translate('admin:storage.requestFailed', { status: 200 }) });
    } catch {
      setCheckOutcome({ errors: [translate('admin:storage.checkError')], message: null });
    } finally {
      setChecking(false);
    }
  }

  return {
    purpose, payload, draft, loadFailed, saving, checking, saveOutcome, checkOutcome, dirty, save, check,
    reload: () => void load(),
    change(patch: Partial<StorageDraft>) {
      clearOutcomes();
      setDraft(current => current === null ? current : { ...current, ...patch });
    },
    discard() {
      clearOutcomes();
      if (payload) setDraft(toDraft(payload));
    },
  };
}
