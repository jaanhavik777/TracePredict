import test from "node:test";
import assert from "node:assert/strict";
import { deriveCaseIntelligence, type ResolvedCase } from "../lib/ops/case-intelligence";

const target = { title: "Identity session expired", service_id: 1, category: "AUTHENTICATION", environment: "production" };
const hour = 60 * 60 * 1000;
const day = 24 * hour;
const start = Date.UTC(2025, 0, 1);

function history(size: number): ResolvedCase[] {
  return Array.from({ length: size }, (_, i) => {
    const service = i % 2 === 0;
    const hours = service ? 7 : 1;
    return {
      ...target,
      case_id: String(i),
      title: service ? target.title : "Storage volume saturated",
      service_id: service ? 1 : 2,
      opened_at: new Date(start + i * day),
      resolved_at: new Date(start + i * day + hours * hour),
      severity: service ? 4 : 2,
      resolution: service ? "Refreshed the identity configuration" : "Increased storage",
      duration_minutes: hours * 60,
    };
  });
}

test("case intelligence finds relevant history and withholds estimates on sparse workspaces", () => {
  const result = deriveCaseIntelligence(target, history(8), true);
  assert.equal(result.relatedCases.length, 4);
  assert.ok(result.relatedCases[0].reasons.includes("Same service"));
  assert.equal(result.severity, null);
  assert.equal(result.duration, null);
});

test("estimates appear only when the comparable history beats chronological baselines", () => {
  const cases = history(60);
  const result = deriveCaseIntelligence(target, cases, true);
  assert.equal(result.severity?.value, 4);
  assert.equal(result.duration?.value, 420);
  assert.equal(result.severity?.validationCases, 40);
  assert.equal(deriveCaseIntelligence(target, cases.filter((value) => value.service_id === 1), true).duration, null);
});

test("outcomes resolved after the validation case opened cannot train its estimate", () => {
  const cases = history(60).map((value) => ({ ...value, resolved_at: new Date(start + 100 * day) }));
  const result = deriveCaseIntelligence(target, cases, true);
  assert.equal(result.severity, null);
  assert.equal(result.duration, null);
});
