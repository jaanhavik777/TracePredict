import { enforceCasePolicies, workDelivery } from "./worker";
import { logError } from "@/lib/security/logging";

export const usesInlineWorker = () => process.env.TRACEPREDICT_WORKER_MODE === "inline";

export async function processInlineDelivery(deliveryId: string) {
  if (!usesInlineWorker()) return;
  try {
    await workDelivery(deliveryId);
  } catch (error) {
    // The accepted delivery remains durable and can be retried on the next request.
    logError("inline_delivery_failed", error);
  }
}

let lastCheck = 0;

export async function maintainInlineQueue() {
  if (!usesInlineWorker() || Date.now() - lastCheck < 30_000) return;
  lastCheck = Date.now();
  try {
    for (let count = 0; count < 3; count++) {
      if (!await workDelivery()) break;
    }
    await enforceCasePolicies();
  } catch (error) {
    logError("inline_maintenance_failed", error);
  }
}
