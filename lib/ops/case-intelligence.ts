import type { PoolClient } from "pg";
import type { SecurityCase } from "./contracts";

type CaseInput = Pick<SecurityCase, "title" | "service_id" | "category" | "environment">;
export type ResolvedCase = CaseInput & {
  case_id: string;
  severity: number;
  opened_at: string | Date;
  resolved_at: string | Date;
  resolution: string;
  duration_minutes: number;
};

type Match = {
  caseId: string; title: string; resolvedAt: string | Date; resolution: string; reasons: string[];
};
type Estimate = { value: number; validationCases: number; similarCases: number };

export type CaseIntelligence = {
  relatedCases: Match[];
  severity: Estimate | null;
  duration: Estimate | null;
};

const words = /\p{L}[\p{L}\p{N}]*/gu;
const common = new Set(["the", "and", "this", "for", "with", "from", "issue", "problem", "alert", "case"]);
const nearestCount = 12;
const minNeighbors = 5;
const minValidation = 12;

function titleWords(title: string) {
  return new Set((title.toLowerCase().match(words) ?? []).filter((word) => word.length >= 3 && !common.has(word)));
}

function neighbors(target: CaseInput, candidates: ResolvedCase[]) {
  const targetWords = titleWords(target.title);
  return candidates.flatMap((item) => {
    const other = titleWords(item.title);
    const shared = [...other].filter((word) => targetWords.has(word)).length;
    const service = target.service_id === item.service_id;
    const category = target.category === item.category && target.category !== "OTHER";
    const environment = target.environment === item.environment;
    const text = shared > 0 ? shared / (targetWords.size + other.size - shared) : 0;
    if (text < 0.2 && !(service && category)) return [];
    const reasons = [
      ...(service ? ["Same service"] : []), ...(category ? ["Same category"] : []),
      ...(environment ? ["Same environment"] : []), ...(text >= 0.2 ? ["Similar title"] : []),
    ];
    return [{ item, reasons, score: text * 4 + Number(service) * 2 + Number(category) + Number(environment) * 0.5 }];
  }).sort((a, b) => b.score - a.score || +new Date(b.item.resolved_at) - +new Date(a.item.resolved_at))
    .slice(0, nearestCount);
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[i - 1] + sorted[i]) / 2 : sorted[i];
}

function mode(values: number[]) {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const sorted = [...counts].sort(([a, n], [b, m]) => m - n || b - a);
  return sorted[0][0];
}

export function deriveCaseIntelligence(target: CaseInput, history: ResolvedCase[], open: boolean): CaseIntelligence {
  const matches = neighbors(target, history);
  const relatedCases = matches.slice(0, 5).map(({ item, reasons }) => ({
    caseId: item.case_id, title: item.title, resolvedAt: item.resolved_at, resolution: item.resolution, reasons,
  }));
  const result: CaseIntelligence = { relatedCases, severity: null, duration: null };
  if (!open || matches.length < minNeighbors || history.length < minNeighbors + minValidation) return result;

  let samples = 0;
  let severityHits = 0;
  let baselineHits = 0;
  let durationError = 0;
  let baselineError = 0;
  const validation = [...history].sort((a, b) => +new Date(b.opened_at) - +new Date(a.opened_at)).slice(0, 40);
  for (const item of validation) {
    // Only outcomes already resolved at the evaluation case's opening are available.
    const openedAt = +new Date(item.opened_at);
    const earlier = history.filter((entry) => entry.case_id !== item.case_id && +new Date(entry.resolved_at) < openedAt);
    const similar = neighbors(item, earlier).map((candidate) => candidate.item);
    if (similar.length < minNeighbors) continue;
    samples++;
    severityHits += Number(mode(similar.map((entry) => entry.severity)) === item.severity);
    baselineHits += Number(mode(earlier.map((entry) => entry.severity)) === item.severity);
    durationError += Math.abs(median(similar.map((entry) => entry.duration_minutes)) - item.duration_minutes);
    baselineError += Math.abs(median(earlier.map((entry) => entry.duration_minutes)) - item.duration_minutes);
  }

  if (samples < minValidation) return result;
  const support = { validationCases: samples, similarCases: matches.length };
  if (severityHits > baselineHits && severityHits / samples >= 0.5) {
    result.severity = { value: mode(matches.map(({ item }) => item.severity)), ...support };
  }
  if (durationError < baselineError * 0.9) {
    result.duration = { value: Math.round(median(matches.map(({ item }) => item.duration_minutes))), ...support };
  }
  return result;
}

export async function caseIntelligence(client: PoolClient, record: SecurityCase) {
  const { rows } = await client.query<ResolvedCase>(
    `SELECT case_id, title, service_id, category, environment, severity, opened_at, resolved_at, resolution,
       (extract(epoch FROM resolved_at - opened_at) / 60)::double precision AS duration_minutes
     FROM ops.cases WHERE team_id = $1 AND case_id <> $2 AND status = 'RESOLVED'
       AND resolved_at >= opened_at AND resolved_at <= clock_timestamp() AND resolution IS NOT NULL
     ORDER BY resolved_at DESC, case_id LIMIT 250`, [record.team_id, record.case_id],
  );
  return deriveCaseIntelligence(record, rows, record.status !== "RESOLVED");
}
