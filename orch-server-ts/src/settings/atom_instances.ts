import { z } from "zod";

const httpUrl = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === "http:" || url.protocol === "https:";
}, "Expected an HTTP(S) URL");

export const atomInstancesSchema = z.object({
  instances: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    label: z.string().trim().min(1).max(80),
    serverUrl: httpUrl,
    publicUrl: httpUrl.nullable(),
    rootNodeId: z.string().uuid().nullable(),
    apiKey: z.string(),
  }).strict()).min(1),
  defaultId: z.string(),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.instances.map(instance => instance.id.toLowerCase())).size !== value.instances.length)
    ctx.addIssue({ code: "custom", path: ["instances"], message: "Duplicate instance id" });
  if (!value.instances.some(instance => instance.id === value.defaultId))
    ctx.addIssue({ code: "custom", path: ["defaultId"], message: "Default instance is not registered" });
});

export type AtomInstances = z.infer<typeof atomInstancesSchema>;
export type AtomInstallInput = { enabled: boolean; serverUrl: string; publicUrl: string | null; rootNodeId: string | null; apiKey: string };

export function mergeAtomKeys(input: unknown, previous: AtomInstances | null): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value.instances)) return input;
  return { ...value, instances: value.instances.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const { apiKeySet: _ignored, ...instance } = item as Record<string, unknown>;
    const old = previous?.instances.find(entry => entry.id === instance.id);
    const apiKey = instance.apiKey === undefined || instance.apiKey === "" ? old?.apiKey ?? "" : instance.apiKey;
    return { ...instance, apiKey };
  }) };
}

export function publicAtomSettings(value: AtomInstances) {
  return { ...value, instances: value.instances.map(({ apiKey, ...instance }) => ({ ...instance, apiKeySet: Boolean(apiKey) })) };
}
