import { useCallback, useEffect, useRef, useState } from 'react';

import { createApiClient, type ApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import { useAuthStore } from '../../store/authStore';
import { readAdminFailure } from './adminSettingsFailure';

/**
 * One versioned admin setting: read on every entry, saved explicitly. An unsaved
 * draft survives leaving and re-entering, and a 409 blocks saving until reload.
 */
export function useAdminSetting<Payload, Draft>({ serverUrl, active, read, write, toDraft, validate, describeLoadError, describeSaveError }: {
  serverUrl: string;
  active: boolean;
  read(api: ApiClient): Promise<Payload>;
  /** 없으면 읽기 전용이다. */
  write?(api: ApiClient, payload: Payload, draft: Draft): Promise<Payload>;
  toDraft(payload: Payload): Draft;
  validate?(draft: Draft): string | null;
  describeLoadError?(cause: unknown): string;
  describeSaveError?(cause: unknown): string[];
}) {
  const jwt = useAuthStore(state => state.jwt);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const revision = useRef(0);
  const savingNow = useRef(false);
  const dirty = payload !== null && draft !== null && JSON.stringify(draft) !== JSON.stringify(toDraft(payload));
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;

  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true); setLoadError(null); setErrors([]); setSaved(false);
    try {
      const next = await read(createApiClient(serverUrl));
      if (request !== revision.current) return;
      setPayload(next); setDraft(toDraft(next)); setConflict(false);
    } catch (cause) {
      if (request === revision.current) setLoadError(describeLoadError?.(cause) ?? readAdminFailure(cause).message);
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [serverUrl, jwt]);

  useEffect(() => {
    dirtyNow.current = false;
    setPayload(null); setDraft(null); setConflict(false);
    return () => { ++revision.current; };
  }, [serverUrl, jwt]);
  useEffect(() => {
    if (active && !dirtyNow.current && !savingNow.current) void load();
  }, [active, load]);

  /** 화면은 그대로 두고 다시 읽는다. 못 읽었거나 그 사이 대상이 바뀌었으면 null. */
  async function refresh(): Promise<Payload | null> {
    const request = revision.current;
    try {
      const next = await read(createApiClient(serverUrl));
      if (request !== revision.current) return null;
      setPayload(next); setDraft(toDraft(next)); setLoadError(null);
      return next;
    } catch {
      return null;
    }
  }

  const canSave = dirty && !conflict && !loading;

  async function save() {
    if (!write || !canSave || !payload || draft === null || savingNow.current) return;
    setSaved(false);
    const problem = validate?.(draft);
    if (problem) { setErrors([problem]); return; }
    const request = revision.current;
    savingNow.current = true;
    setSaving(true); setErrors([]);
    try {
      const next = await write(createApiClient(serverUrl), payload, draft);
      if (request !== revision.current) return;
      setPayload(next); setDraft(toDraft(next)); setSaved(true);
    } catch (cause) {
      if (request !== revision.current) return;
      if (cause instanceof ApiHttpError && cause.status === 409) setConflict(true);
      else setErrors(describeSaveError?.(cause) ?? [readAdminFailure(cause).message]);
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  }

  return {
    payload, draft, loading, saving, loadError, errors, conflict, saved, dirty, canSave, save, refresh,
    reload: () => { dirtyNow.current = false; void load(); },
    change(update: (current: Draft) => Draft) {
      setErrors([]); setSaved(false);
      setDraft(current => current === null ? current : update(current));
    },
    discard() {
      setErrors([]); setSaved(false);
      if (conflict) { dirtyNow.current = false; void load(); }
      else if (payload) setDraft(toDraft(payload));
    },
  };
}

export type AdminSetting = Pick<ReturnType<typeof useAdminSetting>, 'payload' | 'loadError' | 'errors' | 'conflict' | 'saved' | 'reload'>;
