
import { loadEnvConfig } from "@next/env";
import { logError } from "../lib/security/logging";

loadEnvConfig(process.cwd());

async function main() {
  const { searchSimilar } = await import("../lib/embeddings");

  const results = await searchSimilar(
    "Payment service failure due to database connection timeout",
    5
  );

  console.log("Similar incidents found:");
  console.table(results.map(({ incident_id, similarity_pct }) => ({ incident_id, similarity_pct })));
}

main().catch((error) => {
  logError("embedding_search_test_failed", error);
  process.exitCode = 1;
});
