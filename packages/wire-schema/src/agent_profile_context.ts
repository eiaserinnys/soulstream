import type { AgentProfileContext } from "./agent_profile";

export type AppliesWhenField = "source" | "node_id" | "folder_id" | "agent" | "backend" | "os" | "card_role";
export type AtomContextMode = NonNullable<AgentProfileContext["mode"]>;
export type AgentAtomContext = AgentProfileContext;

export const ATOM_CONTEXT_MODES: readonly AtomContextMode[] = ["full", "index", "titles"];

export const CONDITION_FIELDS: ReadonlyArray<{ field: AppliesWhenField; label: string }> = [
  { field: "source", label: "agents.context.callerSource" },
  { field: "node_id", label: "agents.context.sessionNode" },
  { field: "folder_id", label: "agents.context.folderId" },
  { field: "agent", label: "agents.agent" },
  { field: "backend", label: "agents.context.backend" },
  { field: "os", label: "agents.context.os" },
  { field: "card_role", label: "agents.context.cardRole" },
];

export function conditionText(value: unknown): string {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join(", ");
  return typeof value === "string" ? value : "";
}

export interface ConditionChip { key: string; labelKey: string | null; field: string; values: string }

export function appliesChips(appliesWhen: AgentAtomContext["applies_when"]): ConditionChip[] {
  return Object.entries(appliesWhen ?? {}).flatMap(([field, value]) => {
    const values = conditionText(value);
    if (!values) return [];
    const labelKey = field === "node_id" ? "agents.assignment.node" : CONDITION_FIELDS.find((item) => item.field === field)?.label ?? null;
    return [{ key: `${field}:${values}`, labelKey, field, values }];
  });
}

export function conditionChips(contexts: readonly AgentAtomContext[]): ConditionChip[] {
  const chips = new Map<string, ConditionChip>();
  for (const context of contexts) {
    for (const chip of appliesChips(context.applies_when)) chips.set(chip.key, chip);
  }
  return Array.from(chips.values());
}

/** 조건을 번역한 칸 이름과 값으로 쓴 한 줄 글. */
export function conditionLabeled(appliesWhen: AgentAtomContext["applies_when"], t: Translate): string {
  return appliesChips(appliesWhen).map((chip) => `${chip.labelKey ? t(chip.labelKey) : chip.field} ${chip.values}`).join(" · ");
}

export function conditionSummary(appliesWhen: AgentAtomContext["applies_when"]): string {
  if (!appliesWhen) return "";
  return Object.entries(appliesWhen)
    .map(([field, value]) => {
      const text = conditionText(value);
      return text ? `${field}: ${text}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}

export function updateCondition(context: AgentAtomContext, field: AppliesWhenField, text: string): AgentAtomContext {
  const appliesWhen = { ...(context.applies_when ?? {}) };
  const values = text.split(",").map((value) => value.trim()).filter(Boolean);
  if (values.length > 0) appliesWhen[field] = values;
  else delete appliesWhen[field];
  if (Object.keys(appliesWhen).length === 0) {
    const { applies_when: _removed, ...withoutCondition } = context;
    return withoutCondition;
  }
  return { ...context, applies_when: appliesWhen };
}

export interface ContextSpec { context: AgentAtomContext; source: string }

/** 번들 순서대로 편 Atom 항목 뒤에 프로필 항목을 잇는다. 목록에 없는 번들은 건너뛴다. */
export function effectiveContexts(
  bundleIds: readonly string[],
  bundles: ReadonlyArray<{ bundle_id: string; atom_contexts: AgentAtomContext[] }>,
  profileContexts: readonly AgentAtomContext[],
  profileLabel: string,
): ContextSpec[] {
  return [
    ...bundleIds.flatMap((bundleId) => {
      const bundle = bundles.find((candidate) => candidate.bundle_id === bundleId);
      return bundle?.atom_contexts.map((context) => ({ context, source: bundleId })) ?? [];
    }),
    ...profileContexts.map((context) => ({ context, source: profileLabel })),
  ];
}

export type AssemblyTarget =
  | { kind: "central"; agentId: string; specs: ContextSpec[] }
  | { kind: "node"; agentId: string };

export const CALLER_SOURCES = ["browser", "agent", "api", "channel_observer", "execute-proxy", "llm", "slack", "soul-app", "system", "trello_watcher"];
export const ASSEMBLY_BACKENDS = ["claude", "codex"];
export const CARD_ROLES: ReadonlyArray<readonly [string, string]> = [["", "agents.assembly.noCard"], ["assignee", "agents.assembly.assignee"], ["member", "agents.assembly.member"]];

export function previewRequestBody(target: AssemblyTarget, session: { source: string; backend: string; cardRole: string }) {
  const body = { source: session.source, backend: session.backend, ...(session.cardRole ? { card_role: session.cardRole } : {}), agent: target.agentId };
  return target.kind === "central"
    ? { atom_contexts: target.specs.map(({ context }) => context), session: body }
    : { agent_id: target.agentId, session: body };
}

/** 소스에 실린 문서 하나. depth는 소스 뿌리에서의 깊이다. */
export interface PreviewDocument { node_id: string; card_id: string | null; title: string; depth: number; chars: number }

/** 서버는 제목, 부모 제목, 실린 문서를 manifest.sources[i]에 싣는다. 문서 칸이 없는 옛 응답은 documents가 비어 있다. */
export interface ManifestSource {
  node_id: string;
  mode?: string;
  depth?: number;
  applies_when?: Record<string, unknown>;
  title?: string | null;
  parent_title?: string | null;
  documents?: PreviewDocument[];
  status: "ok" | "empty" | "error" | "filtered";
  chars: number;
  token_estimate: number | null;
}

/** sections[i]는 spec_index, title, markdown만 가진다. */
export interface PreviewSection { spec_index: number; title: string | null; markdown: string | null }

export interface PreviewResponse {
  manifest: { sources: ManifestSource[]; total_chars?: number; total_token_estimate?: number | null };
  assembled: string | null;
  sections: PreviewSection[];
  atom_base_url: string | null;
}

export type RowStatus = ManifestSource["status"] | "duplicate";

export interface Row {
  key: string;
  nodeId: string;
  context: AgentAtomContext;
  origin: string | null;
  title: string | null;
  parentTitle: string | null;
  /** 서버가 실린 문서를 주지 않은 옛 응답이면 null. 줄을 펼치지 않고 본문으로 바로 들어간다. */
  documents: PreviewDocument[] | null;
  status: RowStatus | null;
  chars: number | null;
  markdown: string | null;
}

export function buildRows(specs: ContextSpec[] | null, data: PreviewResponse | null, nodeSettings: string): Row[] {
  const sections = data?.sections ?? [];
  const sources = data?.manifest.sources ?? [];
  if (specs) {
    return specs.map(({ context, source }, index) => {
      const at = sections.findIndex((section) => section.spec_index === index);
      const manifest = at >= 0 ? sources[at] : null;
      return {
        key: `${index}`,
        nodeId: context.node_id,
        context,
        origin: source,
        title: at >= 0 ? manifest?.title ?? sections[at]!.title : null,
        parentTitle: manifest?.parent_title ?? null,
        documents: manifest?.documents ?? null,
        status: data ? (manifest?.status ?? "duplicate") : null,
        chars: manifest?.chars ?? null,
        markdown: at >= 0 ? sections[at]!.markdown : null,
      };
    });
  }
  return sections.map((section, index) => {
    const manifest = sources[index]!;
    return {
      key: `${section.spec_index}`,
      nodeId: manifest.node_id,
      context: { node_id: manifest.node_id, depth: manifest.depth, mode: manifest.mode as AgentAtomContext["mode"], applies_when: manifest.applies_when },
      origin: nodeSettings,
      title: manifest.title ?? section.title,
      parentTitle: manifest.parent_title ?? null,
      documents: manifest.documents ?? null,
      status: manifest.status,
      chars: manifest.chars,
      markdown: section.markdown,
    };
  });
}

export function rowTitle(row: Row): string {
  return row.title ?? row.nodeId.slice(0, 8);
}

export type Translate = (key: string, options?: Record<string, unknown>) => string;

export function contextShape(context: AgentAtomContext, t: Translate): string {
  const mode = context.mode === "index" ? t("agents.context.index") : context.mode === "titles" ? t("agents.context.titles") : t("agents.context.full");
  return t("agents.context.shape", { mode, depth: context.depth ?? 3 });
}

export function rowMeta(row: Row, t: Translate): string {
  return [row.origin, contextShape(row.context, t), conditionSummary(row.context.applies_when) || null].filter(Boolean).join(" · ");
}

export function countRows(rows: readonly Row[]) {
  const count = (status: RowStatus) => rows.filter((row) => row.status === status).length;
  return { included: count("ok"), excluded: count("filtered"), failed: count("error") };
}
