const errorCodes = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN",
  "ENOENT", "EACCES", "EPERM", "ENOSPC", "EADDRINUSE",
  "22P02", "22001", "23502", "23503", "23505", "23514", "42501", "42P01",
  "40001", "40P01", "53300", "57014", "57P01", "57P03",
]);

/** Call with an application-defined event name. Exception text and remote bodies stay out of logs. */
export function logError(
  event: string,
  error?: unknown,
  fields: { incidentId?: number; upstreamStatus?: number } = {},
) {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  console.error(JSON.stringify({
    level: "error",
    event,
    code: typeof code === "string" && errorCodes.has(code) ? code : undefined,
    incidentId: Number.isSafeInteger(fields.incidentId) ? fields.incidentId : undefined,
    upstreamStatus: Number.isInteger(fields.upstreamStatus) ? fields.upstreamStatus : undefined,
  }));
}
