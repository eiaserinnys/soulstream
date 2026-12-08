import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAgentPortraitDictionary, useAgentPortraitStore, useAgentPortraitUrlResolver } from "@seosoyoung/soul-ui";

import { useExecNode } from "../../lib/skill-guides";
import { fetchBundles, type ContextBundle } from "../ContextBundleEditor";
import { useConnectedNodeIds } from "../config/ExecNodeSelect";
import { useLeaveGuard, usePublishSettingsDraft, type SettingsDraftNotice } from "../config/settings-draft";
import {
  VersionConflictError, deletePortrait, deleteProfile, putPortrait, putProfile,
  responseJson, responseMessage, withPortrait,
} from "./agent-profile-api";
import {
  AGENT_TABS, changesByTab, newProfileDraft, profileDraft, upsertProfile,
  type AgentProfile, type AgentTab, type ProfileDraft, type TabChanges,
} from "./agent-profile-model";
import { useNodeAgentLists, type NodeOnlyAgent } from "./useNodeAgentLists";

interface Editing {
  draft: ProfileDraft;
  saved: ProfileDraft;
}

const NODE_AGENT_TABS: AgentTab[] = ["overview", "instructions", "mcp"];

export const agentTabLabelKey = (tab: AgentTab) => `agents.editor.tab.${tab}`;

export function useAgentProfileEditor({ request, initialMcpTarget }: {
  request: typeof fetch;
  initialMcpTarget?: { agentId: string; nodeId: string };
}) {
  const { t } = useTranslation();
  const leave = useLeaveGuard();
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [bundles, setBundles] = useState<ContextBundle[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [nodeProfileId, setNodeProfileId] = useState<string | null>(initialMcpTarget?.agentId ?? null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [validateBindings, setValidateBindings] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | VersionConflictError | null>(null);
  const [portraitFile, setPortraitFile] = useState<File | null>(null);
  const [portraitPreviewUrl, setPortraitPreviewUrl] = useState<string | null>(null);
  const [removePortrait, setRemovePortrait] = useState(false);
  const [tab, setTab] = useState<AgentTab>(initialMcpTarget ? "mcp" : "overview");
  const [focusMcpTarget, setFocusMcpTarget] = useState(Boolean(initialMcpTarget));
  const [detailOpen, setDetailOpen] = useState(Boolean(initialMcpTarget));
  const [execNodeId, setExecNodeId] = useExecNode();
  const connectedNodeIds = useConnectedNodeIds();

  const portraitDictionary = useAgentPortraitDictionary();
  const resolvePortrait = useAgentPortraitUrlResolver();
  const savedPortraitUrl = (agentId: string, hinted: boolean) =>
    portraitDictionary === null && !hinted ? "" : resolvePortrait(agentId);

  useLayoutEffect(() => { if (initialMcpTarget?.nodeId) setExecNodeId(initialMcpTarget.nodeId); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!execNodeId || (!connectedNodeIds.includes(execNodeId) && execNodeId !== initialMcpTarget?.nodeId)) {
      setExecNodeId(connectedNodeIds[0] ?? "");
    }
  }, [connectedNodeIds, execNodeId, initialMcpTarget?.nodeId, setExecNodeId]);

  const listedNodeIds = useMemo(
    () => initialMcpTarget && !connectedNodeIds.includes(initialMcpTarget.nodeId)
      ? [...connectedNodeIds, initialMcpTarget.nodeId]
      : connectedNodeIds,
    [connectedNodeIds, initialMcpTarget],
  );
  const { lists, nodeOnlyAgents, allLoaded } = useNodeAgentLists(listedNodeIds, request);

  const nodeAgent: NodeOnlyAgent | null = nodeProfileId === null ? null
    : nodeOnlyAgents.find((agent) => agent.id === nodeProfileId)
      ?? (nodeProfileId === initialMcpTarget?.agentId
        ? { id: nodeProfileId, name: nodeProfileId, source: "yaml", nodeIds: [initialMcpTarget.nodeId] }
        : null);
  const draft = nodeProfileId === null ? editing?.draft ?? null : null;
  const isNew = draft?.version === 0;

  const tabNodeIds = nodeAgent ? nodeAgent.nodeIds : connectedNodeIds;
  const tabNodeId = nodeAgent && !nodeAgent.nodeIds.includes(execNodeId) ? nodeAgent.nodeIds[0] ?? "" : execNodeId;

  const tabEnabled = (candidate: AgentTab) => nodeAgent ? NODE_AGENT_TABS.includes(candidate) : !(isNew && candidate === "mcp");
  const visibleTab = tabEnabled(tab) ? tab : "overview";

  const effectiveContexts = useMemo(() => {
    if (!draft) return [];
    return [
      ...draft.context_bundles.flatMap((bundleId) => {
        const bundle = bundles.find((candidate) => candidate.bundle_id === bundleId);
        return bundle?.atom_contexts.map((context) => ({ context, source: bundleId })) ?? [];
      }),
      ...draft.atom_contexts.map((context) => ({ context, source: t("agents.profile.label") })),
    ];
  }, [draft, bundles, t]);

  useEffect(() => {
    if (!portraitFile) {
      setPortraitPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(portraitFile);
    setPortraitPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [portraitFile]);

  const resetEdits = () => {
    setValidateBindings(false);
    setMessage(null);
    setError(null);
    setPortraitFile(null);
    setRemovePortrait(false);
  };

  const showProfile = (profile: AgentProfile | null) => {
    setEditing(profile ? { draft: profileDraft(profile), saved: profileDraft(profile) } : null);
    setNodeProfileId(null);
    resetEdits();
  };

  const loadProfiles = async (preferredAgentId?: string) => {
    setLoading(true);
    setLoadError(null);
    resetEdits();
    try {
      const [response, nextBundles] = await Promise.all([
        request("/api/agent-profiles", { credentials: "same-origin" }),
        fetchBundles(request, t),
      ]);
      const body = await responseJson(response);
      if (!response.ok) throw new Error(responseMessage(body, t("agents.profile.loadError")));
      const nextProfiles = Array.isArray(body.profiles) ? body.profiles as AgentProfile[] : [];
      setProfiles(nextProfiles);
      setBundles(nextBundles);
      const preferred = nextProfiles.find((profile) => profile.agent_id === preferredAgentId);
      if (!preferred && initialMcpTarget && preferredAgentId === initialMcpTarget.agentId) {
        setEditing(null);
        setNodeProfileId(initialMcpTarget.agentId);
      } else {
        showProfile(preferred ?? nextProfiles[0] ?? null);
      }
    } catch (caught) {
      setLoadError(errorText(caught));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProfiles(initialMcpTarget?.agentId);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (loading || !allLoaded || nodeProfileId === null) return;
    if (nodeOnlyAgents.some((agent) => agent.id === nodeProfileId) || nodeProfileId === initialMcpTarget?.agentId) return;
    showProfile(profiles[0] ?? null);
  }, [loading, allLoaded, nodeOnlyAgents, nodeProfileId]); // eslint-disable-line react-hooks/exhaustive-deps

  const errorText = (caught: unknown) => caught instanceof Error ? caught.message : t("agents.requestError");

  const portraitChanged = Boolean(portraitFile) || removePortrait;
  const changes: TabChanges = nodeAgent
    ? portraitChanged ? { overview: 1 } : {}
    : editing && draft ? changesByTab(draft, editing.saved, portraitChanged) : {};
  const changeCount = Object.values(changes).reduce((total, count) => total + count, 0);
  const summary = AGENT_TABS.filter((candidate) => changes[candidate])
    .map((candidate) => t("agents.editor.tabChanges", { tab: t(agentTabLabelKey(candidate)), count: changes[candidate] }))
    .join(", ");

  const saveNodePortrait = async (agentId: string): Promise<boolean> => {
    setSaving(true);
    try {
      if (portraitFile) await putPortrait(agentId, portraitFile, request, t);
      else if (removePortrait) await deletePortrait(agentId, request, t);
      await useAgentPortraitStore.getState().refresh();
      setPortraitFile(null);
      setRemovePortrait(false);
      setMessage(t("agents.portrait.saved"));
      return true;
    } catch (caught) {
      setError(errorText(caught));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async (): Promise<boolean> => {
    setError(null);
    setMessage(null);
    if (nodeAgent) return saveNodePortrait(nodeAgent.id);
    if (!draft) return false;
    if (!draft.agent_id.trim() || !draft.name.trim()) {
      setTab("overview");
      setDetailOpen(true);
      setError(t("agents.profile.required"));
      return false;
    }
    if (draft.node_bindings.some(({ node_id, workspace_dir }) => !node_id.trim() || !workspace_dir.trim())) {
      setTab("nodes");
      setDetailOpen(true);
      setValidateBindings(true);
      return false;
    }
    setValidateBindings(false);
    setSaving(true);
    try {
      let current = await putProfile(draft, request, t);
      setProfiles((previous) => upsertProfile(previous, current));
      setEditing({ draft: profileDraft(current), saved: profileDraft(current) });

      if (portraitFile) {
        current = withPortrait(current, await putPortrait(current.agent_id, portraitFile, request, t));
        await useAgentPortraitStore.getState().refresh();
      } else if (removePortrait && savedPortraitUrl(current.agent_id, current.has_portrait)) {
        await deletePortrait(current.agent_id, request, t);
        current = withPortrait(current, null);
        await useAgentPortraitStore.getState().refresh();
      }

      setProfiles((previous) => upsertProfile(previous, current));
      setEditing({ draft: profileDraft(current), saved: profileDraft(current) });
      setPortraitFile(null);
      setRemovePortrait(false);
      setMessage(JSON.stringify(current.effective_atom_contexts.map(({ node_id }) => node_id))
        === JSON.stringify(effectiveContexts.map(({ context }) => context.node_id))
        ? t("agents.profile.saved")
        : t("agents.profile.savedOrderChanged"));
      return true;
    } catch (caught) {
      setError(caught instanceof VersionConflictError ? caught : errorText(caught));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setEditing((current) => current && { draft: structuredClone(current.saved), saved: current.saved });
    resetEdits();
  };

  const notice: SettingsDraftNotice | null = error instanceof VersionConflictError
    ? {
      tone: "error",
      text: t("agents.profile.conflict"),
      action: { label: t("agents.reloadLatest"), run: () => void loadProfiles(draft?.agent_id) },
    }
    : error ? { tone: "error", text: error }
      : message ? { tone: "status", text: message } : null;

  usePublishSettingsDraft({ changeCount, summary, busy: saving, notice, save, discard });

  const selectedId = nodeProfileId ?? (editing?.draft.version ? editing.draft.agent_id : null);

  return {
    profiles, bundles, loading, loadError, draft, saved: editing?.saved ?? null, isNew, nodeAgent, nodeOnlyAgents,
    selectedId, lists, connectedNodeIds, tabNodeIds, tabNodeId, setExecNodeId,
    tab: visibleTab, setTab, tabEnabled, changes, effectiveContexts, validateBindings,
    focusMcpTarget, setFocusMcpTarget, detailOpen, setDetailOpen,
    portraitFile, portraitPreviewUrl, removePortrait, savedPortraitUrl,
    choosePortrait(file: File | null) {
      setPortraitFile(file);
      setRemovePortrait(false);
    },
    changeRemovePortrait(remove: boolean) {
      setRemovePortrait(remove);
      if (remove) setPortraitFile(null);
    },
    change(next: Partial<ProfileDraft>) {
      setEditing((current) => current && { draft: { ...current.draft, ...next }, saved: current.saved });
      setMessage(null);
    },
    selectProfile(profile: AgentProfile) {
      if (profile.agent_id === selectedId && nodeProfileId === null) {
        setDetailOpen(true);
        return;
      }
      leave(profile.name, () => {
        showProfile(profile);
        setDetailOpen(true);
      });
    },
    selectNodeAgent(agent: NodeOnlyAgent) {
      if (agent.id === nodeProfileId) {
        setDetailOpen(true);
        return;
      }
      leave(agent.name, () => {
        resetEdits();
        setNodeProfileId(agent.id);
        setDetailOpen(true);
      });
    },
    startProfile() {
      leave(t("agents.editor.newAgent"), () => {
        const empty = newProfileDraft();
        setEditing({ draft: empty, saved: structuredClone(empty) });
        setNodeProfileId(null);
        resetEdits();
        setTab("overview");
        setDetailOpen(true);
      });
    },
    async remove() {
      if (!draft) return;
      const index = profiles.findIndex((profile) => profile.agent_id === draft.agent_id);
      if (draft.version) await deleteProfile(draft.agent_id, draft.version, request, t);
      const remaining = draft.version ? profiles.filter((profile) => profile.agent_id !== draft.agent_id) : profiles;
      setProfiles(remaining);
      showProfile(remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? null);
    },
    reload: loadProfiles,
  };
}

export type AgentProfileEditor = ReturnType<typeof useAgentProfileEditor>;
