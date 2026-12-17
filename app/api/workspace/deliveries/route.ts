import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { PoolClient } from "pg";
import { HttpError, handleError } from "@/lib/auth";
import { actor, audit, jsonBody, requireSensitive, teamRole, workspace } from "@/lib/ops/access";
import { deliveryStates, type DeliveryEntry } from "@/lib/ops/delivery-contracts";
import { processInlineDelivery } from "@/lib/ops/inline-worker";

const ids = z.object({ teamId: z.string().uuid(), sourceId: z.string().uuid() });
const list = ids.extend({ status: z.enum(deliveryStates).optional(), offset: z.coerce.number().int().min(0).max(9950).default(0) });
const replay = ids.extend({ deliveryId: z.string().uuid() });
const limit = 25;

async function checkLead(client: PoolClient, teamId: string, sourceId: string) {
  requireSensitive(await teamRole(client, teamId));
  const { rows: [source] } = await client.query<{ enabled: boolean }>(
    "SELECT enabled FROM ops.sources WHERE team_id = $1 AND source_id = $2", [teamId, sourceId],
  );
  if (!source) throw new HttpError(404, "Connection not found");
  return source;
}

export async function GET(req: NextRequest) {
  try {
    const user = await actor(req);
    const { teamId, sourceId, status, offset } = list.parse(Object.fromEntries(req.nextUrl.searchParams));
    const result = await workspace(user.id, async (client) => {
      const source = await checkLead(client, teamId, sourceId);
      const { rows } = await client.query<DeliveryEntry>(
        `SELECT * FROM (
           SELECT delivery_id AS id, received_at, processed_at, available_at, attempts, duplicate_count, case_id,
             failure_code AS reason, CASE WHEN status = 'PROCESSED' AND grouped THEN 'GROUPED'
               WHEN status = 'QUEUED' AND attempts > 0 THEN 'RETRYING' ELSE status END AS outcome
           FROM ops.deliveries WHERE team_id = $1 AND source_id = $2
           UNION ALL
           SELECT rejection_id, received_at, NULL, NULL, 0, 0, NULL, reason, 'REJECTED'
           FROM ops.delivery_rejections WHERE team_id = $1 AND source_id = $2
         ) AS history WHERE ($3::text IS NULL OR outcome = $3)
         ORDER BY received_at DESC, id DESC LIMIT $4 OFFSET $5`,
        [teamId, sourceId, status ?? null, limit + 1, offset],
      );
      return { entries: rows.slice(0, limit), hasMore: rows.length > limit && offset + limit <= 9950, enabled: source.enabled };
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await actor(req);
    const { teamId, sourceId, deliveryId } = replay.parse(await jsonBody(req));
    await workspace(user.id, async (client) => {
      const source = await checkLead(client, teamId, sourceId);
      if (!source.enabled) throw new HttpError(409, "This connection has been revoked");
      const { rows: [result] } = await client.query<{ queued: boolean }>(
        "SELECT ops.replay_failed_delivery($1, $2, $3) AS queued", [teamId, sourceId, deliveryId],
      );
      if (!result.queued) throw new HttpError(409, "Only failed deliveries with a stored payload can be retried");
      await audit(client, teamId, user.id, "DELIVERY_REQUEUED", deliveryId);
    });
    await processInlineDelivery(deliveryId);
    return NextResponse.json({ queued: true });
  } catch (error) {
    return handleError(error);
  }
}
