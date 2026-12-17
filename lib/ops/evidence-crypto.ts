import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { HttpError } from "@/lib/auth";
import { isServiceSecret } from "@/lib/security/secrets";

export const evidenceKeyConfigured = () => isServiceSecret(process.env.TRACEPREDICT_EVIDENCE_KEY);

export class EvidenceKeyRequired extends HttpError {
  constructor() {
    super(503, "Configure TRACEPREDICT_EVIDENCE_KEY to use restricted evidence");
  }
}

function key() {
  const secret = process.env.TRACEPREDICT_EVIDENCE_KEY;
  if (!isServiceSecret(secret)) throw new EvidenceKeyRequired();
  return createHash("sha256").update(secret).digest();
}

export function protectEvidence(value: string, teamId: string, evidenceId: string) {
  const encryption = key();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryption, nonce);
  cipher.setAAD(Buffer.from(teamId + "/" + evidenceId));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return "v1:" + Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function revealEvidence(value: string, teamId: string, evidenceId: string) {
  const encryption = key();
  try {
    if (!value.startsWith("v1:")) throw new Error();
    const encoded = value.slice(3);
    const stored = Buffer.from(encoded, "base64");
    if (stored.length < 28 || stored.toString("base64") !== encoded) throw new Error();
    const cipher = createDecipheriv("aes-256-gcm", encryption, stored.subarray(0, 12), { authTagLength: 16 });
    cipher.setAAD(Buffer.from(teamId + "/" + evidenceId));
    cipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([cipher.update(stored.subarray(28)), cipher.final()]).toString("utf8");
  } catch {
    throw new HttpError(503, "Restricted evidence could not be decrypted");
  }
}
