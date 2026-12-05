import { z } from "zod";
import { AgentProfileExecutionFields, CLAUDE_PERMISSION_MODES } from "@soulstream/agent-profile-contract";

const RemoteAtomContextSchema = z.object({
  node_id: z.string(),
  depth: z.number().int().min(0).optional(),
  titles_only: z.boolean().optional(),
  include_ids: z.boolean().optional(),
  mode: z.string().optional(),
  applies_when: z.record(z.string(), z.unknown()).optional(),
});

const RemoteAliasSchema = z.union([
  z.string().min(1),
  z.object({
    id: z.string().min(1),
    default_preset: z.string().min(1).optional(),
  }),
]);

export const RemoteAgentProfileSchema = z.object({
  agent_id: z.string().min(1),
  name: z.string().min(1),
  atom_contexts: z.array(RemoteAtomContextSchema),
  default_preset: z.string().min(1).nullable(),
  aliases: z.array(RemoteAliasSchema),
  allowed_tools: z.array(z.string()).nullable().optional(),
  disallowed_tools: z.array(z.string()).nullable().optional(),
  claude_permission_mode: z.enum(CLAUDE_PERMISSION_MODES).nullable().optional(),
  has_portrait: z.boolean(),
  portrait: z.object({
    mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }).nullable().optional(),
  version: z.number().int().positive(),
  updated_at: z.string(),
});

export type RemoteAgentProfile = z.infer<typeof RemoteAgentProfileSchema>;

export const RuntimeAgentProfileSchema = RemoteAgentProfileSchema.extend({
  ...AgentProfileExecutionFields,
  node_binding: z.object({ workspace_dir: z.string().min(1) }).nullable().optional(),
});
export type RuntimeAgentProfile = z.infer<typeof RuntimeAgentProfileSchema>;
