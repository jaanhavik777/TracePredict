import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { SignJWT } from "jose";
import { hashPassword, verifyPassword } from "../lib/auth";
import { protectEvidence, revealEvidence } from "../lib/ops/evidence-crypto";
import { webhookKey } from "../lib/ops/webhook";
import { logError } from "../lib/security/logging";
import { markdownText, safeGitHubIssueUrl } from "../lib/security/output";
import { SESSION_MAX_AGE, signSession, verifySession, type SessionUser } from "../lib/session";

function restoreSecret(name: string, oldValue: string | undefined) {
  if (oldValue === undefined) delete process.env[name];
  else process.env[name] = oldValue;
}

test("issue links are limited to canonical HTTPS GitHub issue pages", () => {
  const issue = "https://github.com/Example-Org/my_repo.js/issues/123";
  assert.equal(safeGitHubIssueUrl(issue), issue);
  assert.equal(safeGitHubIssueUrl("http://github.com/Example-Org/my_repo.js/issues/123"), null);
  assert.equal(safeGitHubIssueUrl("https://example.test/Example-Org/my_repo.js/issues/123"), null);
  assert.equal(safeGitHubIssueUrl(issue + "/comments"), null);
  assert.equal(safeGitHubIssueUrl(issue + "\n"), null);
});

test("postmortem fields stay inline and render Markdown syntax as text", () => {
  assert.equal(markdownText("<b>Review</b>\r\n# Deployment"), "\\<b\\>Review\\<\\/b\\> \\# Deployment");
  assert.equal(markdownText("[runbook](guide.md)"), "\\[runbook\\]\\(guide\\.md\\)");
});

test("error logs omit external text and only retain recognized diagnostic codes", (t) => {
  const sink = t.mock.method(console, "error", () => {});
  logError("test_failed", Object.assign(new Error("remote response\r\nadditional line"), {
    code: "ECONNREFUSED", detail: "private fixture",
  }), { incidentId: 3 });
  logError("test_failed", Object.assign(new Error("remote response"), { code: "UNRECOGNIZED" }));
  assert.deepEqual(sink.mock.calls.map(({ arguments: args }) => args), [
    ['{"level":"error","event":"test_failed","code":"ECONNREFUSED","incidentId":3}'],
    ['{"level":"error","event":"test_failed"}'],
  ]);
});

test("passwords are limited to 72 UTF-8 bytes during hashing and verification", async () => {
  const password = "é".repeat(36);
  const hash = await hashPassword(password);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword(password + "x", hash), false);
  await assert.rejects(hashPassword(password + "x"), /72 bytes/);
});

test("sessions require a strong configured key, signed claims, and a bounded lifetime", async (t) => {
  const oldSecret = process.env.AUTH_SECRET;
  t.after(() => restoreSecret("AUTH_SECRET", oldSecret));
  const user: SessionUser = { userId: 1, role: "CUSTOMER", fullName: "Test user", email: "user@example.test" };
  process.env.AUTH_SECRET = "short-key";
  await assert.rejects(signSession(user), /AUTH_SECRET/);

  const secret = randomBytes(32).toString("hex");
  process.env.AUTH_SECRET = secret;
  assert.deepEqual(await verifySession(await signSession(user)), user);
  const key = new TextEncoder().encode(secret);
  const now = Math.floor(Date.now() / 1000);
  const missingExpiry = await new SignJWT({ ...user }).setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now).sign(key);
  const tooOld = await new SignJWT({ ...user }).setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now - SESSION_MAX_AGE - 1).setExpirationTime(now + 60).sign(key);
  assert.equal(await verifySession(missingExpiry), null);
  assert.equal(await verifySession(tooOld), null);
});

test("webhook signing requires a configured key and preserves per-source keys", (t) => {
  const oldSecret = process.env.TRACEPREDICT_WEBHOOK_SECRET;
  t.after(() => restoreSecret("TRACEPREDICT_WEBHOOK_SECRET", oldSecret));
  process.env.TRACEPREDICT_WEBHOOK_SECRET = "x".repeat(64);
  assert.throws(() => webhookKey("source-1"), /TRACEPREDICT_WEBHOOK_SECRET/);
  process.env.TRACEPREDICT_WEBHOOK_SECRET = randomBytes(32).toString("hex");
  assert.equal(webhookKey("source-1"), webhookKey("source-1"));
  assert.notEqual(webhookKey("source-1"), webhookKey("source-2"));
});

test("restricted evidence requires a key and authenticates its workspace and record", (t) => {
  const oldSecret = process.env.TRACEPREDICT_EVIDENCE_KEY;
  t.after(() => restoreSecret("TRACEPREDICT_EVIDENCE_KEY", oldSecret));
  delete process.env.TRACEPREDICT_EVIDENCE_KEY;
  assert.throws(() => protectEvidence("Private note", "team-1", "note-1"), /TRACEPREDICT_EVIDENCE_KEY/);
  process.env.TRACEPREDICT_EVIDENCE_KEY = randomBytes(32).toString("hex");
  const ciphertext = protectEvidence("Private note", "team-1", "note-1");
  assert.match(ciphertext, /^v1:/);
  assert.notEqual(ciphertext, protectEvidence("Private note", "team-1", "note-1"));
  assert.equal(revealEvidence(ciphertext, "team-1", "note-1"), "Private note");
  assert.throws(() => revealEvidence(ciphertext, "team-2", "note-1"), /could not be decrypted/);
  assert.throws(() => revealEvidence(ciphertext, "team-1", "note-2"), /could not be decrypted/);
  assert.throws(() => revealEvidence("Legacy plaintext", "team-1", "note-1"), /could not be decrypted/);
});
