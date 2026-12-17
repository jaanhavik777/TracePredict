import { loadEnvConfig } from "@next/env";
import { readFile } from "node:fs/promises";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import { withDemo } from "./ops-demo";
import { EvidenceKeyRequired, protectEvidence } from "../lib/ops/evidence-crypto";
import { logError } from "../lib/security/logging";

const migrations = ["10_predictions.sql", "11_security_ops.sql", "12_response_ops.sql", "13_product_workspaces.sql", "14_case_intelligence.sql", "15_encrypted_evidence.sql"];

class SetupError extends Error {}

type LegacyEvidence = { evidence_id: string; team_id: string; detail: string };

async function encryptLegacyEvidence(client: PoolClient) {
  const { rows: [constraint] } = await client.query<{ convalidated: boolean }>(
    `SELECT convalidated FROM pg_constraint WHERE conrelid = 'ops.restricted_evidence'::regclass
       AND conname = 'restricted_evidence_envelope_check'`,
  );
  if (constraint.convalidated) return;

  let cursor: string | null = null;
  for (;;) {
    const { rows }: { rows: LegacyEvidence[] } = await client.query<LegacyEvidence>(
      `SELECT evidence_id, team_id, detail FROM ops.restricted_evidence
       WHERE ($1::uuid IS NULL OR evidence_id > $1)
         AND NOT (detail ~ '^v1:[A-Za-z0-9+/]{38,}={0,2}$' AND (length(detail) - 3) % 4 = 0)
       ORDER BY evidence_id LIMIT 100`, [cursor],
    );
    if (!rows.length) break;
    for (const row of rows) {
      await client.query("UPDATE ops.restricted_evidence SET detail = $1 WHERE evidence_id = $2 AND team_id = $3",
        [protectEvidence(row.detail, row.team_id, row.evidence_id), row.evidence_id, row.team_id]);
    }
    cursor = rows[rows.length - 1].evidence_id;
  }
  await client.query("ALTER TABLE ops.restricted_evidence VALIDATE CONSTRAINT restricted_evidence_envelope_check");
}

async function main() {
  loadEnvConfig(process.cwd());
  const { pool, withTransaction } = await import("../lib/db");
  const deploy = process.argv.includes("--deploy");
  const migrate = process.argv.includes("--migrate");
  const demo = process.argv.includes("--demo-users");
  try {
    await withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('tracepredict-schema', 0))");
      const { rows: [schema] } = await client.query("SELECT to_regclass('incidents') IS NOT NULL AS initialized");
      if (schema.initialized && !migrate && !deploy) throw new SetupError("Database already initialized. Use npm run db:migrate.");
      if (!schema.initialized && migrate) throw new SetupError("Initialize the database before migrating.");
      const base = schema.initialized ? [] : [
        "01_ddl.sql", deploy ? "02_hosted_lookups.sql" : "02_seed_base.sql",
        "03_jaanhavi_triggers_functions.sql", "04_kushi_views.sql",
        ...(deploy ? [] : ["05_jaanhavi_seed_incidents.sql"]),
      ];
      for (const file of [...base, ...migrations]) await client.query(await readFile(`sql/${file}`, "utf8"));
      await encryptLegacyEvidence(client);
      if (!schema.initialized && demo && !deploy) {
        await client.query("UPDATE users SET password_hash = $1", [await bcrypt.hash("Password@123", 10)]);
        await withDemo(client);
      }
    });
    console.log("TracePredict database is ready.");
  } finally {
    await pool.end();
  }
}
main().catch((error) => {
  if (error instanceof SetupError || error instanceof EvidenceKeyRequired) console.error(error.message);
  else logError("database_setup_failed", error);
  process.exitCode = 1;
});
