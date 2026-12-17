import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import nextEnv from "@next/env";
import pg from "pg";

nextEnv.loadEnvConfig(process.cwd());
const app = new URL(process.env.TV_BASE_URL ?? "http://127.0.0.1:3037");
const db = new URL(process.env.DATABASE_URL);
const local = new Set(["localhost", "127.0.0.1", "[::1]"]);
if (!local.has(app.hostname) || !local.has(db.hostname)) throw new Error("Use a disposable local app and database");

async function request(path, body, cookie, headers = {}) {
  const result = await fetch(new URL(path, app), {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: typeof body === "string" ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const json = result.headers.get("content-type")?.includes("json") ? await result.json() : null;
  return { status: result.status, json, cookie: result.headers.get("set-cookie")?.split(";")[0] };
}

test("signup, repository issues, invitation, and workspace isolation", async () => {
  const pool = new pg.Pool({ connectionString: db.href });
  const suffix = randomUUID();
  const email = (name) => `test-${name}-${suffix}@example.test`;
  const payload = (name) => ({ fullName: "Test " + name, email: email(name), password: "local-fixture-password" });
  const teams = [];
  const serviceIds = [];
  const accountIds = [];
  const workspaceName = "Workspace test " + suffix;
  try {
    assert.equal((await request("/")).status, 200);
    assert.equal((await request("/demo")).status, 200);
    const first = await request("/api/auth/signup", { ...payload("lead"), workspace: workspaceName });
    const second = await request("/api/auth/signup", { ...payload("outsider"), workspace: workspaceName });
    for (const account of [first, second]) {
      assert.equal(account.status, 201, JSON.stringify(account.json));
      accountIds.push(account.json.userId);
    }
    const [one, two] = await Promise.all([first, second].map(async ({ cookie }) => {
      const detail = await request("/api/workspace", undefined, cookie);
      assert.equal(detail.status, 200, JSON.stringify(detail.json));
      assert.equal(detail.json.teams.length, 1);
      assert.equal(detail.json.services.length, 1);
      teams.push(detail.json.teams[0].team_id);
      serviceIds.push(detail.json.services[0].service_id);
      return { cookie, teamId: detail.json.teams[0].team_id, serviceId: detail.json.services[0].service_id };
    }));
    assert.notEqual(one.teamId, two.teamId);
    assert.equal((await request("/api/incidents", undefined, one.cookie)).status, 403);
    const deployment = { action: "deployment", teamId: one.teamId, serviceId: one.serviceId,
      version: "v2.3.0", environment: "production", deploymentStatus: "SUCCESS" };
    assert.equal((await request("/api/workspace", { ...deployment, serviceId: two.serviceId }, one.cookie)).status, 400);
    assert.equal((await request("/api/workspace", deployment, one.cookie)).status, 200);
    const credentials = await request("/api/workspace", {
      action: "github", name: "Example repo", teamId: one.teamId, serviceId: one.serviceId, repository: "test-org/example",
    }, one.cookie);
    assert.equal(credentials.status, 200, JSON.stringify({ status: credentials.status, error: credentials.json?.error }));
    assert.equal((await request("/api/workspace", {
      action: "signed", teamId: one.teamId, name: "Foreign service", serviceId: two.serviceId,
    }, one.cookie)).status, 400);
    assert.equal((await request("/api/workspace", {
      action: "signed", teamId: one.teamId, name: "Foreign workspace", serviceId: one.serviceId,
    }, two.cookie)).status, 404);
    function github(number, repository = "test-org/example") {
      const raw = JSON.stringify({ action: "opened", repository: { full_name: repository },
        issue: { number, title: "Example issue " + number, body: "ignored raw body", created_at: "2026-11-23T10:00:00Z" } });
      const signature = createHmac("sha256", credentials.json.key).update(raw).digest("hex");
      return request(credentials.json.path, raw, undefined, { "x-hub-signature-256": "sha256=" + signature, "x-github-event": "issues" });
    }
    assert.equal((await github(1, "other/example")).status, 403);
    assert.equal((await github(1)).status, 202);
    assert.equal((await github(1)).status, 200);
    assert.equal((await github(2)).status, 202);
    let cases = [];
    for (let i = 0; i < 40 && cases.length < 2; i++) {
      const result = await request("/api/ops", undefined, one.cookie);
      assert.equal(result.status, 200, JSON.stringify(result.json));
      cases = result.json.cases;
      if (cases.length < 2) await new Promise((resolve) => setTimeout(resolve, 350));
    }
    assert.equal(cases.length, 2);
    const endpoint = "/api/ops/cases/" + cases[0].case_id;
    const owned = await request(endpoint, undefined, one.cookie);
    assert.equal(owned.status, 200, JSON.stringify(owned.json));
    assert.match(owned.json.signals[0].issue_url, /^https:\/\/github\.com\/test-org\/example\/issues\/[12]$/);
    assert.equal(owned.json.impact.deployments[0]?.version, "v2.3.0");
    assert.doesNotMatch(JSON.stringify(owned.json), /ignored raw body/);
    assert.equal((await request(endpoint, undefined, two.cookie)).status, 404);
    assert.equal((await request("/api/ops/reports?team=" + one.teamId, undefined, two.cookie)).status, 404);
    assert.deepEqual((await request("/api/ops", undefined, two.cookie)).json.cases, []);

    const historical = cases[1].case_id;
    await pool.query(
      "UPDATE ops.cases SET status = 'RESOLVED', resolved_at = clock_timestamp(), resolution = 'Reverted the earlier deployment.' WHERE case_id = $1",
      [historical],
    );
    const foreign = randomUUID();
    await pool.query(
      `INSERT INTO ops.cases (case_id, team_id, service_id, environment, title, category, severity, status, opened_at, resolved_at, resolution)
       VALUES ($1, $2, $3, 'production', 'Example issue', 'OTHER', 2,
         'RESOLVED', now() - interval '2 hours', now() - interval '1 hour', 'Private foreign resolution')`,
      [foreign, two.teamId, two.serviceId],
    );
    const intelligence = (await request(endpoint, undefined, one.cookie)).json.intelligence;
    assert.deepEqual(intelligence.relatedCases.map((match) => match.caseId), [historical]);
    assert.match(intelligence.relatedCases[0].resolution, /Reverted the earlier deployment/);
    assert.doesNotMatch(JSON.stringify(intelligence), /Private foreign resolution/);
    assert.equal(intelligence.severity, null);
    assert.equal(intelligence.duration, null);

    const githubId = credentials.json.path.split("/").at(-1);
    const historyPath = (team, source) => "/api/workspace/deliveries?" + new URLSearchParams({ teamId: team, sourceId: source });
    const githubHistory = historyPath(one.teamId, githubId);
    const deliveries = await request(githubHistory, undefined, one.cookie);
    assert.equal(deliveries.status, 200, JSON.stringify(deliveries.json));
    assert.equal(deliveries.json.entries.filter((entry) => entry.outcome === "PROCESSED").length, 2);
    assert.ok(deliveries.json.entries.some((entry) => entry.reason === "WRONG_REPOSITORY"));
    assert.ok(deliveries.json.entries.some((entry) => entry.duplicate_count === 1));
    assert.doesNotMatch(JSON.stringify(deliveries.json), /payload|ignored raw body/);
    assert.equal((await request(githubHistory, undefined, two.cookie)).status, 404);

    const generic = await request("/api/workspace", {
      action: "signed", teamId: one.teamId, name: "Example alerting tool", serviceId: one.serviceId,
    }, one.cookie);
    assert.equal(generic.status, 200);
    assert.equal(generic.json.serviceId, one.serviceId);
    const body = JSON.stringify({ eventId: suffix, serviceId: one.serviceId, environment: "staging",
      category: "OTHER", severity: 2, title: "Signed connection test", message: "Sample alert", occurredAt: new Date().toISOString() });
    const time = String(Math.floor(Date.now() / 1000));
    const signed = createHmac("sha256", generic.json.key).update(time + "." + body).digest("hex");
    const genericDelivery = await request(generic.json.path, body, undefined, {
      "x-trace-timestamp": time, "x-trace-signature": "sha256=" + signed,
    });
    assert.equal(genericDelivery.status, 202);
    let genericStatus;
    for (let i = 0; i < 25; i++) {
      const { rows: [delivery] } = await pool.query("SELECT status FROM ops.deliveries WHERE delivery_id = $1", [genericDelivery.json.deliveryId]);
      genericStatus = delivery?.status;
      if (genericStatus === "PROCESSED") break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    assert.equal(genericStatus, "PROCESSED");
    const genericId = generic.json.path.split("/").at(-1);
    const target = randomUUID();
    const retryPayload = { ...JSON.parse(body), eventId: suffix + "-retry" };
    await pool.query(
      `INSERT INTO ops.deliveries (delivery_id, team_id, source_id, event_id, payload_hash, payload, status, attempts, failure_code)
       VALUES ($1, $2, $3, $4, 'fixture', $5, 'FAILED', 5, 'PROCESSING_ERROR')`,
      [target, one.teamId, genericId, retryPayload.eventId, retryPayload],
    );
    const replay = { teamId: one.teamId, sourceId: genericId, deliveryId: target };
    assert.equal((await request("/api/workspace/deliveries", replay, two.cookie)).status, 404);
    const retried = await request("/api/workspace/deliveries", replay, one.cookie);
    assert.equal(retried.status, 200, JSON.stringify(retried.json));
    let grouped;
    for (let i = 0; i < 25 && !grouped; i++) {
      const result = await request(historyPath(one.teamId, genericId) + "&status=GROUPED", undefined, one.cookie);
      grouped = result.json.entries.find((entry) => entry.id === target);
      if (!grouped) await new Promise((resolve) => setTimeout(resolve, 300));
    }
    assert.ok(grouped?.case_id);
    assert.equal(grouped.attempts, 1);
    assert.equal((await request("/api/workspace/deliveries", replay, one.cookie)).status, 409);

    const evidence = await request(endpoint + "/evidence", { summary: "Integration evidence", restricted: "Private fixture detail" }, one.cookie);
    assert.equal(evidence.status, 201, JSON.stringify(evidence.json));
    const detailPath = endpoint + "/evidence?id=" + evidence.json.evidenceId;
    assert.equal((await request(detailPath, undefined, one.cookie)).json.detail, "Private fixture detail");
    assert.equal((await request(detailPath, undefined, two.cookie)).status, 404);
    const { rows: [stored] } = await pool.query("SELECT detail FROM ops.restricted_evidence WHERE evidence_id = $1", [evidence.json.evidenceId]);
    assert.match(stored.detail, /^v1:/);
    assert.doesNotMatch(stored.detail, /Private fixture detail/);
    await assert.rejects(
      pool.query("UPDATE ops.restricted_evidence SET detail = $1 WHERE evidence_id = $2", ["Plain fixture", evidence.json.evidenceId]),
      { code: "23514", constraint: "restricted_evidence_envelope_check" },
    );

    const invitation = await request("/api/workspace", { action: "invite", teamId: one.teamId, email: email("invite"), role: "AUDITOR" }, one.cookie);
    assert.equal(invitation.status, 200);
    const invite = new URL(invitation.json.invitePath, app).searchParams.get("invite");
    assert.equal((await request("/api/workspace/join", { invite }, two.cookie)).status, 400);
    const joined = await request("/api/auth/signup", { ...payload("invite"), invite });
    assert.equal(joined.status, 201, JSON.stringify(joined.json));
    accountIds.push(joined.json.userId);
    assert.equal((await request("/api/workspace/join", { invite }, joined.cookie)).status, 400);
    assert.equal((await request(endpoint, undefined, joined.cookie)).status, 200);
    assert.equal((await request(githubHistory, undefined, joined.cookie)).status, 403);
  } finally {
    try {
      await pool.query("DELETE FROM ops.audit WHERE actor_id = ANY($1::int[])", [accountIds]);
      for (const table of ["audit", "restricted_evidence", "evidence", "alerts", "deliveries", "cases", "workspace_invites", "sources", "members", "team_services", "teams"]) {
        await pool.query(`DELETE FROM ops.${table} WHERE team_id = ANY($1::uuid[])`, [teams]);
      }
      await pool.query("DELETE FROM services WHERE service_id = ANY($1::int[]) AND service_name LIKE 'workspace/%'", [serviceIds]);
      await pool.query("DELETE FROM users WHERE user_id = ANY($1::int[])", [accountIds]);
    } finally { await pool.end(); }
  }
});
