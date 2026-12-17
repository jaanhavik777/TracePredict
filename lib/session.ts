// Edge-safe session token helpers (jose only, no bcrypt). OWNER: Jaanhavi
// Used by both lib/auth.ts (route handlers) and middleware.ts (Edge runtime).
import { SignJWT, jwtVerify } from "jose";
import { isServiceSecret } from "./security/secrets";

export type Role = "ADMIN" | "ENGINEER" | "CUSTOMER";

export interface SessionUser {
  userId: number;
  role: Role;
  fullName: string;
  email: string;
}

export const SESSION_COOKIE = "tv_session";
export const SESSION_MAX_AGE = 60 * 60 * 8; // 8 hours, in seconds

function secretKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!isServiceSecret(secret)) {
    throw new Error("AUTH_SECRET must be a random secret of at least 32 bytes. Generate one with: openssl rand -base64 32");
  }
  return new TextEncoder().encode(secret);
}

export async function signSession(user: SessionUser): Promise<string> {
  return new SignJWT({ ...user })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE}s`)
    .sign(secretKey());
}

/** Returns the user if the token is valid and unexpired, otherwise null. */
export async function verifySession(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      algorithms: ["HS256"], maxTokenAge: SESSION_MAX_AGE, requiredClaims: ["iat", "exp"],
    });
    const { userId, role, fullName, email } = payload as Record<string, unknown>;
    if (typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
        (role !== "ADMIN" && role !== "ENGINEER" && role !== "CUSTOMER") ||
        typeof fullName !== "string" || typeof email !== "string") return null;
    return { userId, role, fullName, email };
  } catch {
    return null;
  }
}
