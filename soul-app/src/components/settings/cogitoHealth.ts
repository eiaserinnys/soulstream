import { isRecord } from '../../../../packages/wire-schema/src/json_record';

export type CogitoNodeStatus = 'ok' | 'timeout' | 'unavailable' | 'error';

export interface CogitoNodeHealth {
  nodeId: string;
  status: CogitoNodeStatus;
  serviceStatus: string;
  checkedAt?: string;
  runtimeItems: string[];
  dependencies: string;
  warning?: string;
}

const MAX_DEPENDENCIES = 4;
const MAX_WARNING_LENGTH = 140;

export function summarizeCogitoNodes(aggregate: unknown): Map<string, CogitoNodeHealth> {
  const nodes = isRecord(aggregate) ? records(aggregate.nodes) : [];
  return new Map(nodes.map(summarizeNode).map((node) => [node.nodeId, node]));
}

function summarizeNode(node: Record<string, unknown>): CogitoNodeHealth {
  const data = record(node.data);
  const brief = isRecord(data.sections)
    ? data
    : records(data.services).map((service) => service.data).find(isRecord) ?? data;
  const runtime = record(record(brief.sections).runtime);
  const runtimeData = record(runtime.data);
  const processData = record(runtimeData.process);
  const memory = record(processData.memory);
  const counts = record(runtimeData.counts);
  const agents = numberOf(counts.agent_count);
  const tasks = numberOf(counts.active_task_count);
  const uptime = formatDuration(numberOf(processData.uptime_seconds));
  const warning = records(node.errors)[0];
  return {
    nodeId: textOf(node.node_id) ?? textOf(node.nodeId) ?? 'unknown',
    status: normalizeStatus(textOf(node.status)),
    serviceStatus: textOf(brief.status) ?? textOf(data.status) ?? textOf(node.status) ?? 'unavailable',
    checkedAt: textOf(node.checked_at),
    runtimeItems: [
      `runtime ${textOf(runtime.status) ?? 'unavailable'}`,
      agents !== undefined ? `${agents} agents` : null,
      tasks !== undefined ? `${tasks} tasks` : null,
      uptime ? `up ${uptime}` : null,
      ...memoryItems(memory),
    ].filter((item): item is string => Boolean(item)),
    dependencies: dependencyText(runtimeData),
    warning: warning
      ? `${textOf(warning.code) ?? 'node_warning'}: ${(textOf(warning.message) ?? 'node cogito brief unavailable').slice(0, MAX_WARNING_LENGTH)}`
      : undefined,
  };
}

function dependencyText(data: Record<string, unknown>): string {
  const statuses = new Map<string, string>();
  for (const [name, value] of Object.entries(record(data.dependencies))) {
    const status = textOf(record(value).status);
    if (status) statuses.set(name, status);
  }
  for (const [name, value] of Object.entries(record(data.dependency_statuses))) {
    const status = textOf(value);
    if (status) statuses.set(name, status);
  }
  return [...statuses].slice(0, MAX_DEPENDENCIES).map(([name, status]) => `${name}:${status}`).join(', ');
}

function memoryItems(memory: Record<string, unknown>): string[] {
  const megabytes = (value: unknown) => {
    const bytes = numberOf(value);
    return bytes === undefined ? undefined : `${Math.round(bytes / 1024 / 1024)}MB`;
  };
  const rss = megabytes(memory.rss);
  const heap = megabytes(memory.heap_used);
  return [rss ? `rss ${rss}` : '', heap ? `heap ${heap}` : ''].filter(Boolean);
}

function formatDuration(seconds: number | undefined): string | undefined {
  if (seconds === undefined) return undefined;
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 > 0 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

function normalizeStatus(status: string | undefined): CogitoNodeStatus {
  return status === 'ok' || status === 'timeout' || status === 'unavailable' ? status : 'error';
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
const textOf = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
const numberOf = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
