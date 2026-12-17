export const deliveryStates = ["QUEUED", "RETRYING", "PROCESSED", "GROUPED", "FAILED", "REJECTED"] as const;
export type DeliveryState = typeof deliveryStates[number];
export type DeliveryEntry = {
  id: string;
  outcome: DeliveryState;
  received_at: string;
  processed_at: string | null;
  available_at: string | null;
  attempts: number;
  duplicate_count: number;
  case_id: string | null;
  reason: string | null;
};

export const rejectionMessages: Record<string, string> = {
  INVALID_PAYLOAD: "The signed request did not match the expected payload.",
  WRONG_REPOSITORY: "The signed request came from a different repository.",
  WRONG_SERVICE: "The signed request used a service outside this connection.",
  EVENT_ID_CONFLICT: "This event ID was already used for different content.",
  PROCESSING_ERROR: "The worker could not process the stored delivery.",
};
