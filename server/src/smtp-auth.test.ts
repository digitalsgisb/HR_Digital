import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { env } from "./env.js";
import { createEmailTestService } from "./email-test.js";
import { createMicrosoftTokenSource, smtpAuthIssues, smtpUsesMicrosoftOAuth } from "./smtp-auth.js";

const TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SECRET = "test-secret-value-not-real-0000";
const oauth = { ...env, smtpHost: "smtp.office365.com", smtpPort: 587, smtpUser: "hr@example.test", smtpPassword: "", smtpOauthTenantId: TENANT, smtpOauthClientId: CLIENT, smtpOauthClientSecret: SECRET };

function fakeTokenEndpoint(tokens: string[], status = 200) {
  const calls: { url: string; body: URLSearchParams }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: new URLSearchParams(String(init?.body)) });
    const body = status === 200 ? { token_type: "Bearer", expires_in: 3599, access_token: tokens[calls.length - 1] ?? tokens.at(-1) } : { error: "invalid_client", error_description: `AADSTS7000215: Invalid client secret provided. Trace ${SECRET}` };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("Microsoft OAuth settings are validated without exposing the secret", () => {
  assert.equal(smtpUsesMicrosoftOAuth({ ...env, smtpOauthTenantId: "", smtpOauthClientId: "", smtpOauthClientSecret: "" }), false);
  assert.deepEqual(smtpAuthIssues(oauth), []);
  const issues = smtpAuthIssues({ ...oauth, smtpOauthTenantId: "not-a-guid", smtpOauthClientSecret: "", smtpUser: "", smtpPassword: "old-password" }).join(" ");
  assert.match(issues, /SMTP_OAUTH_TENANT_ID/);
  assert.match(issues, /smtp:setup:microsoft/);
  assert.match(issues, /SMTP_USER/);
  assert.match(issues, /Remove SMTP_PASSWORD/);
  assert.doesNotMatch(issues, /old-password/);
  // Password sign-in is unchanged when no OAuth settings exist.
  assert.match(smtpAuthIssues({ ...env, smtpHost: "smtp.gmail.com", smtpUser: "a@example.test", smtpPassword: "", smtpOauthTenantId: "", smtpOauthClientId: "", smtpOauthClientSecret: "" }).join(), /Gmail App Password/);
});

test("token source requests the Exchange scope, caches until near expiry and renews on demand", async () => {
  let now = 1_000_000;
  const { fetchImpl, calls } = fakeTokenEndpoint(["token-1", "token-2", "token-3"]);
  const token = createMicrosoftTokenSource(oauth, fetchImpl, () => now);
  const [first, concurrent] = await Promise.all([token(), token()]);
  assert.equal(first.token, "token-1");
  assert.equal(concurrent.token, "token-1");
  assert.equal(calls.length, 1, "concurrent callers share one request");
  assert.equal(calls[0].url, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  assert.equal(calls[0].body.get("grant_type"), "client_credentials");
  assert.equal(calls[0].body.get("scope"), "https://outlook.office365.com/.default");
  assert.equal(calls[0].body.get("client_id"), CLIENT);
  now += 50 * 60000;
  assert.equal((await token()).token, "token-1", "still cached 50 minutes in");
  now += 6 * 60000;
  assert.equal((await token()).token, "token-2", "refreshed within 5 minutes of expiry");
  assert.equal((await token(true)).token, "token-3", "renew forces a new token");
  assert.equal(calls.length, 3);
});

test("token failures report the Microsoft error code but never the secret or description", async () => {
  const { fetchImpl } = fakeTokenEndpoint([], 401);
  const token = createMicrosoftTokenSource(oauth, fetchImpl);
  await assert.rejects(token(), (error: Error) => {
    assert.match(error.message, /Microsoft sign-in failed \(invalid_client\)/);
    assert.doesNotMatch(error.message, new RegExp(SECRET));
    assert.doesNotMatch(error.message, /AADSTS/);
    return true;
  });
  const service = createEmailTestService({ ...oauth, emailTransport: "smtp", smtpTestRecipients: ["developer@example.test"] }, fetchImpl);
  await assert.rejects(service.verify(), /Microsoft sign-in failed \(invalid_client\)/);
});

test("SMTP signs in with XOAUTH2 using the Microsoft token and sends", async () => {
  const auth: string[] = [];
  let captured = "";
  const server = createServer(socket => {
    socket.setEncoding("utf8"); socket.write("220 localhost test SMTP\r\n");
    let buffer = ""; let data = false;
    socket.on("data", chunk => {
      buffer += chunk;
      while (buffer.includes("\r\n")) {
        const end = buffer.indexOf("\r\n"); const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (data) { if (line === ".") { data = false; socket.write("250 queued\r\n"); } else captured += line + "\r\n"; }
        else if (/^EHLO/.test(line)) socket.write("250-localhost\r\n250 AUTH LOGIN PLAIN XOAUTH2\r\n");
        else if (/^AUTH XOAUTH2 /.test(line)) { auth.push(Buffer.from(line.slice(13), "base64").toString("utf8")); socket.write("235 2.7.0 Authentication successful\r\n"); }
        else if (/^AUTH /.test(line)) socket.write("504 unexpected auth method\r\n");
        else if (line === "DATA") { data = true; socket.write("354 end with dot\r\n"); }
        else if (line === "QUIT") { socket.end("221 bye\r\n"); }
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const { fetchImpl, calls } = fakeTokenEndpoint(["exchange-access-token"]);
    const service = createEmailTestService({ ...oauth, emailTransport: "smtp", smtpHost: "127.0.0.1", smtpPort: address.port, smtpSecure: false, smtpRequireTls: false, smtpFrom: "HR Digital <hr@example.test>", smtpTestRecipients: ["developer@example.test"] }, fetchImpl);
    assert.equal(service.status().ready, true);
    await service.verify();
    const result = await service.send({ templateId: "email-1", recipient: "developer@example.test" });
    assert.equal(result.status, "accepted");
    assert.ok(auth.length >= 1);
    for (const value of auth) assert.equal(value, "user=hr@example.test\x01auth=Bearer exchange-access-token\x01\x01");
    assert.equal(calls.length, 1, "one token covers verify and send");
    assert.match(captured, /From: HR Digital <hr@example.test>/);
    assert.match(captured, /To: developer@example.test/);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
