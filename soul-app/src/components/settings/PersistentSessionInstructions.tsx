import { useTranslation } from 'react-i18next';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { PersistentSessionInstruction } from '../../api/persistentSessionEndpoints';
import { ApiHttpError } from '../../api/clientCore';
import { PersistentSessionInstructionsFields } from './PersistentSessionSettingsFields';
import {
  addPersistentSessionInstruction,
  loadPersistentSessionInstructions,
  updatePersistentSessionInstruction,
} from './persistentSessionSettingsActions';
import { describePersistentFailure } from './persistentSessionFailure';
import { usePersistentSessionApiFactory } from './persistentSessionApi';

export interface PersistentSessionInstructionsHandle {
  /** Adds the text left in the new-instruction field. Resolves false when the add failed; the text and the error stay. */
  commitPending(): Promise<boolean>;
}

export function PersistentSessionInstructions({
  ref,
  serverUrl,
  sessionId,
  title,
  discardRequest = 0,
  onEditingChange,
  onPendingTextChange,
}: {
  ref?: Ref<PersistentSessionInstructionsHandle>;
  serverUrl: string;
  sessionId: string;
  title?: string;
  discardRequest?: number;
  onEditingChange?(editing: boolean): void;
  onPendingTextChange?(pending: boolean): void;
}) {
  const { t: translate } = useTranslation();
  const createApi = usePersistentSessionApiFactory();
  const [instructions, setInstructions] = useState<PersistentSessionInstruction[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [addingText, setAddingText] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const mounted = useRef(true);
  const handledDiscardRequest = useRef(0);
  const locked = loading || busy;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    if (discardRequest <= handledDiscardRequest.current) return;
    handledDiscardRequest.current = discardRequest;
    setAddingText('');
    setMutationError(null);
    if (!editingId) return;
    setEditingId(null);
    setEditingText('');
    onEditingChange?.(false);
  }, [discardRequest, editingId, onEditingChange]);

  const pendingText = Boolean(addingText.trim());
  useEffect(() => { onPendingTextChange?.(pendingText); }, [pendingText, onPendingTextChange]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(false);
    void loadPersistentSessionInstructions(createApi(serverUrl), sessionId)
      .then((result) => { if (active) setInstructions(result.instructions); })
      .catch(() => { if (active) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [createApi, serverUrl, sessionId, reload]);

  const failMutation = (cause: unknown) => {
    if (!mounted.current) return;
    if (cause instanceof ApiHttpError && cause.status === 409) {
      try {
        if ((JSON.parse(cause.body) as { error?: unknown }).error === 'cap_reached') {
          setMutationError(translate('jobs:instructions.limit'));
          return;
        }
      } catch { /* Show the standard settings error below. */ }
    }
    setMutationError(describePersistentFailure(cause, 'instruction').text);
  };

  const add = async () => {
    const text = addingText.trim();
    if (!text || locked) return false;
    setBusy(true); setMutationError(null);
    try {
      const result = await addPersistentSessionInstruction(createApi(serverUrl), sessionId, text);
      if (mounted.current) {
        setInstructions((current) => [result.instruction, ...current.filter((item) => item.id !== result.instruction.id)]);
        setAddingText('');
      }
      return true;
    } catch (cause) { failMutation(cause); return false; }
    finally { if (mounted.current) setBusy(false); }
  };
  useImperativeHandle(ref, () => ({ commitPending: async () => !addingText.trim() || add() }));

  const save = async () => {
    if (!editingId || locked) return;
    const id = editingId;
    const text = editingText.trim();
    setBusy(true); setMutationError(null);
    try {
      const result = await updatePersistentSessionInstruction(createApi(serverUrl), sessionId, id, text ? { text } : { status: 'removed' });
      if (!mounted.current) return;
      if (!text || (result.instruction as PersistentSessionInstruction & { status?: string }).status === 'removed') {
        setInstructions((current) => current.filter((item) => item.id !== id));
      } else {
        setInstructions((current) => [result.instruction, ...current.filter((item) => item.id !== id)]);
      }
      setEditingId(null); setEditingText('');
      onEditingChange?.(false);
    } catch (cause) { failMutation(cause); }
    finally { if (mounted.current) setBusy(false); }
  };

  const remove = async (instruction: PersistentSessionInstruction) => {
    if (locked) return;
    setBusy(true); setMutationError(null);
    try {
      await updatePersistentSessionInstruction(createApi(serverUrl), sessionId, instruction.id, { status: 'removed' });
      if (mounted.current) setInstructions((current) => current.filter((item) => item.id !== instruction.id));
    } catch (cause) { failMutation(cause); }
    finally { if (mounted.current) setBusy(false); }
  };

  return <PersistentSessionInstructionsFields
    title={title}
    instructions={instructions}
    loading={loading}
    loadError={loadError}
    mutationError={mutationError}
    editingId={editingId}
    editingText={editingText}
    addingText={addingText}
    busy={locked}
    onRetry={() => { if (!locked) setReload((value) => value + 1); }}
    onEditStart={(instruction) => {
      if (locked) return;
      setMutationError(null); setEditingId(instruction.id); setEditingText(instruction.text);
      onEditingChange?.(true);
    }}
    onEditText={(value) => { if (!locked) setEditingText(value); }}
    onEditSave={() => void save()}
    onEditCancel={() => {
      if (locked) return;
      setEditingId(null); setEditingText(''); setMutationError(null);
      onEditingChange?.(false);
    }}
    onDelete={(instruction) => void remove(instruction)}
    onAddText={(value) => {
      if (!locked) { setAddingText(value); setMutationError(null); }
    }}
    onAdd={() => void add()}
  />;
}
