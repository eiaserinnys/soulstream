import {evaluateFolders} from "../src/board/folder_policy.js";
const useRole=(id:string)=>evaluateFolders("member",[{id,kind: "normal" as const, home_user_id: null, parent_folder_id:null}],[{role_id:"r",resource_id:id,level:"use"}]);
import { describe, expect, it, vi } from "vitest";

import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { ModelPresetAvailabilityError, type ModelPresetAvailability } from "../src/model/model_preset_availability.js";
import { createRecurringJobTargetValidator } from "../src/recurring-jobs/target_validator.js";
import type { RecurringJobActor } from "../src/recurring-jobs/types.js";

const actor: RecurringJobActor = {
  ownerEmail: "member@example.com",
  actorId: "caller-session",
  callerInfo: { source: "agent", email: "member@example.com" },
  source: "agent",
};

describe("recurring job target validator", () => {
  it("validates fallback advertisements when saving and chooses the usable preset for execution", async () => {
    const nodes = registry();
    nodes.registerNode({ type: "node_register", node_id: "node-a", agents: [{ id: "agent-q", backend: "codex" }],
      model_presets: ["codex-default", "fallback"].map(id => ({ id, label: id, backend: "codex", available: true })), supported_backends: ["codex"] });
    const requireAvailable = vi.fn();
    const chooseUsablePreset = vi.fn(() => "fallback");
    const validator = createRecurringJobTargetValidator({ registry: nodes, modelPresetAvailability: { requireAvailable, chooseUsablePreset },
      listFolders: async () => [{ id: "allowed-folder" }],
      findUserByEmail: async () => ({ email: actor.ownerEmail, isAdmin: false, policy:useRole("allowed-folder"), allowedFolderIds: ["allowed-folder"] }) });
    const withFallback = { ...target("allowed-folder"), modelPresetFallbacks: ["fallback"] };
    await validator({ actor, target: withFallback, purpose: "settings" });
    expect(requireAvailable).toHaveBeenCalledWith("node-a", "fallback", { allowLimitRejected: true });
    await validator({ actor, target: withFallback, purpose: "execution" });
    expect(chooseUsablePreset).toHaveBeenCalledWith("node-a", ["codex-default", "fallback"]);
    expect(requireAvailable).toHaveBeenLastCalledWith("node-a", "fallback", undefined);
    await expect(validator({ actor, target: { ...withFallback, modelPresetFallbacks: ["unknown"] }, purpose: "settings" }))
      .rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("not advertised") });
  });

  it("applies connected node/agent/model and the owner's folder access before accepting a folder target", async () => {
    const requireAvailable = vi.fn();
    const validator = createRecurringJobTargetValidator({
      registry: registry(),
      modelPresetAvailability: { requireAvailable, chooseUsablePreset: vi.fn() },
      listFolders: async () => [
        { id: "allowed-folder" },
        { id: "private-folder" },
      ],
      findUserByEmail: async () => ({
        email: "member@example.com",
        isAdmin: false,
        policy:useRole("allowed-folder"), allowedFolderIds: ["allowed-folder"],
      }),
    });

    await expect(validator({ actor, target: target("allowed-folder"), purpose: "settings" })).resolves.toBeUndefined();
    expect(requireAvailable).toHaveBeenCalledWith("node-a", "codex-default", { allowLimitRejected: true });
    await expect(validator({ actor, target: target("private-folder"), purpose: "execution" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("allows a remembered limit rejection while saving settings and keeps execution blocked", async () => {
    const requireAvailable = vi.fn((_nodeId: string, presetId: string, options?: { allowLimitRejected?: boolean }): ModelPresetAvailability => {
      if (options?.allowLimitRejected !== true) {
        throw new ModelPresetAvailabilityError("MODEL_PRESET_UNAVAILABLE", "provider rejected the preset");
      }
      return {
        id: presetId,
        label: presetId,
        backend: "codex",
        available: true,
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: false,
        weekly_headroom: null,
      };
    });
    const validator = createRecurringJobTargetValidator({
      registry: registry(),
      modelPresetAvailability: { requireAvailable, chooseUsablePreset: vi.fn() },
      listFolders: async () => [{ id: "allowed-folder" }],
      findUserByEmail: async () => ({
        email: "member@example.com",
        isAdmin: false,
        policy:useRole("allowed-folder"), allowedFolderIds: ["allowed-folder"],
      }),
    });

    await expect(validator({ actor, target: target("allowed-folder"), purpose: "settings" }))
      .resolves.toBeUndefined();
    await expect(validator({ actor, target: target("allowed-folder"), purpose: "execution" }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    expect(requireAvailable.mock.calls).toEqual([
      ["node-a", "codex-default", { allowLimitRejected: true }],
      ["node-a", "codex-default", undefined],
    ]);
  });

  it("rejects a deleted, archived, or newly inaccessible task target", async () => {
    let folder: { id: string; archived: boolean } | null = { id: "allowed-folder", archived: false };
    let allowed = true;
    const validator = createRecurringJobTargetValidator({
      registry: registry(),
      modelPresetAvailability: { requireAvailable: vi.fn(), chooseUsablePreset: vi.fn() },
      listFolders: async () => folder ? [folder] : [],
      findUserByEmail: async () => ({
        email: "member@example.com",
        isAdmin: false,
        policy:useRole(allowed?"allowed-folder":"other-folder"), allowedFolderIds: allowed ? ["allowed-folder"] : ["other-folder"],
      }),
    });
    const taskTarget = {
      ...target("allowed-folder"),
    };

    folder = null;
    await expect(validator({ actor, target: taskTarget, purpose: "execution" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    folder = { id: "allowed-folder", archived: true };
    await expect(validator({ actor, target: taskTarget, purpose: "execution" })).rejects.toMatchObject({ code: "ARCHIVED" });
    folder = { id: "allowed-folder", archived: false };
    allowed = false;
    await expect(validator({ actor, target: taskTarget, purpose: "execution" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("retains folder authorization when an offline persisted target skips live selection", async () => {
    const requireAvailable = vi.fn();
    const validator = createRecurringJobTargetValidator({
      registry: new InMemoryNodeRegistry(),
      modelPresetAvailability: { requireAvailable, chooseUsablePreset: vi.fn() },
      listFolders: async () => [{ id: "allowed-folder" }, { id: "private-folder" }],
      findUserByEmail: async () => ({
        email: "member@example.com",
        isAdmin: false,
        policy:useRole("allowed-folder"), allowedFolderIds: ["allowed-folder"],
      }),
    });

    await expect(validator({
      actor,
      target: target("allowed-folder"),
      requireAvailableTarget: true,
      purpose: "execution",
    })).rejects.toMatchObject({ code: "NODE_UNAVAILABLE" });
    await expect(validator({
      actor,
      target: target("allowed-folder"),
      requireAvailableTarget: false,
      purpose: "settings",
    })).resolves.toBeUndefined();
    await expect(validator({
      actor,
      target: target("private-folder"),
      requireAvailableTarget: false,
      purpose: "settings",
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(requireAvailable).not.toHaveBeenCalled();
  });
});

function registry(): InMemoryNodeRegistry {
  const result = new InMemoryNodeRegistry();
  result.registerNode({
    type: "node_register",
    node_id: "node-a",
    agents: [{ id: "agent-q", backend: "codex" }],
    model_presets: [{
      id: "codex-default",
      label: "Codex default",
      backend: "codex",
      available: true,
      usage_provider: null,
    }],
    supported_backends: ["codex"],
  });
  return result;
}

function target(folderId: string) {
  return {
    nodeId: "node-a",
    agentId: "agent-q",
    modelPreset: "codex-default",
    modelPresetFallbacks: [],
    container: { kind: "folder" as const, id: folderId },
    folderId,
  };
}
