export const AGENT_AUDIT_LOG: ".onyx-agent-audit.jsonl";
export const CHANGE_CLASSIFICATIONS: Readonly<Record<string, "maintenance">>;
export const RELATION_NAMES: Readonly<Record<"link" | "broken-link" | "contains", "references" | null>>;

export type ChangeClassification = "substantive" | "maintenance";

export interface RecordedChange {
  timestamp: string;
  caller: string;
  actor: string | null;
  actorSource: "audit.actor" | "legacy-unavailable";
  operation: string;
  path: string;
  targetPath?: string;
  classification: ChangeClassification;
  result?: unknown;
  code?: unknown;
  removedFields?: unknown;
}

export interface ChangeQueryResult {
  ok: true;
  since: { kind: "iso" | "cursor"; value: string };
  changes: RecordedChange[];
  counts: { total: number; substantive: number; maintenance: number };
  nextCursor: string;
}

export interface InboundImpact {
  sourcePath: string;
  sourceKind: "document" | "system";
  targetPath: string;
  relation: string;
  graphEdgeKind: string;
  matchedPath: string;
  label?: string;
  broken?: boolean;
}

export interface ImpactChange extends RecordedChange {
  inbound: InboundImpact[];
}

export interface ImpactQueryResult extends Omit<ChangeQueryResult, "changes"> {
  changes: ImpactChange[];
  impactMode: "current-graph";
}

export function queryRecordedChanges(rootPath: string, since: string): Promise<ChangeQueryResult>;
export function joinCurrentImpact(changeResult: ChangeQueryResult, graph: Record<string, unknown>): ImpactQueryResult;
