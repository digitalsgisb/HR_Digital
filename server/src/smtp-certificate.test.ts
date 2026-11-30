import test from "node:test";
import assert from "node:assert/strict";
import { X509Certificate, constants, createHash, verify } from "node:crypto";
import { env } from "./env.js";
import { clientAssertion, createSelfSignedCertificate, loadCertificate } from "./smtp-certificate.js";
import { createMicrosoftTokenSource, smtpAuthIssues, smtpCertificateExpiry } from "./smtp-auth.js";
import { setEnvValues } from "./setup-smtp-certificate.js";

const TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const generated = createSelfSignedCertificate("HR Digital Mailer", 730);
const oauth = { ...env, smtpHost: "smtp.office365.com", smtpUser: "hr@example.test", smtpPassword: "", smtpOauthTenantId: TENANT, smtpOauthClientId: CLIENT, smtpOauthClientSecret: "", smtpOauthCertificate: generated.bundle };

test("generated certificate is a valid self-signed X.509 that Entra can import", () => {
  const cert = new X509Certificate(generated.certPem);
  assert.equal(cert.subject, "CN=HR Digital Mailer");
  assert.equal(cert.issuer, "CN=HR Digital Mailer");
  assert.ok(cert.verify(cert.publicKey), "self-signature verifies");
  assert.equal(cert.publicKey.asymmetricKeyDetails?.modulusLength, 2048);
  const days = (new Date(cert.validTo).getTime() - Date.now()) / 86400000;
  assert.ok(days > 729 && days <= 730, `about 730 days, got ${days}`);
  assert.equal(cert.ca, false);
  assert.match(generated.certPem, /^-----BEGIN CERTIFICATE-----\n/);
  assert.doesNotMatch(generated.certPem, /PRIVATE KEY/, "the file for IT has no private key");
  assert.throws(() => createSelfSignedCertificate("x", 0), /1 to 3650/);
});

test("stored bundle loads, and the client assertion is a PS256 JWT signed by the certificate", () => {
  const loaded = loadCertificate(generated.bundle);
  const cert = new X509Certificate(generated.certPem);
  assert.equal(loaded.x5tS256, createHash("sha256").update(cert.raw).digest("base64url"));
  assert.equal(loaded.thumbprint, generated.thumbprint);
  const now = Date.UTC(2026, 11, 1);
  const jwt = clientAssertion(loaded, TENANT, CLIENT, now);
  const [h, p, s] = jwt.split(".");
  const header = JSON.parse(Buffer.from(h, "base64url").toString());
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  assert.deepEqual(header, { alg: "PS256", typ: "JWT", "x5t#S256": loaded.x5tS256 });
  assert.equal(payload.aud, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  assert.equal(payload.iss, CLIENT);
  assert.equal(payload.sub, CLIENT);
  assert.equal(payload.exp - payload.iat, 600);
  assert.ok(payload.jti);
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: cert.publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(s, "base64url")));
});

test("bad bundles fail with plain messages and never echo key material", () => {
  const other = createSelfSignedCertificate("Other", 30);
  const mismatched = Buffer.from(other.keyPem + generated.certPem).toString("base64");
  assert.throws(() => loadCertificate(mismatched), /does not match/);
  assert.throws(() => loadCertificate(Buffer.from(generated.certPem).toString("base64")), /private key and the certificate/);
  const keyOnly = Buffer.from(generated.keyPem).toString("base64");
  assert.throws(() => loadCertificate(keyOnly), (error: Error) => !error.message.includes(generated.keyPem.slice(40, 80)));
});

test("readiness accepts a certificate instead of a secret and flags expiry and conflicts", () => {
  assert.deepEqual(smtpAuthIssues(oauth), []);
  assert.equal(smtpCertificateExpiry(oauth)?.getTime(), generated.notAfter.getTime() - generated.notAfter.getMilliseconds());
  assert.match(smtpAuthIssues({ ...oauth, smtpOauthClientSecret: "also-set" }).join(), /not both/);
  assert.match(smtpAuthIssues({ ...oauth, smtpOauthCertificate: "" }).join(), /smtp:setup:microsoft-cert/);
  const expired = createSelfSignedCertificate("HR Digital Mailer", 1, new Date(Date.now() - 3 * 86400000));
  assert.match(smtpAuthIssues({ ...oauth, smtpOauthCertificate: expired.bundle }).join(), /expired on/);
  assert.match(smtpAuthIssues({ ...oauth, smtpOauthCertificate: "bm90LWEtcGVt" }).join(), /SMTP_OAUTH_CERTIFICATE/);
});

test("token request uses the certificate assertion, never a client secret", async () => {
  let body = new URLSearchParams();
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = new URLSearchParams(String(init?.body));
    return new Response(JSON.stringify({ access_token: "cert-token", expires_in: 3599 }), { status: 200 });
  }) as typeof fetch;
  const token = await createMicrosoftTokenSource(oauth, fetchImpl)();
  assert.equal(token.token, "cert-token");
  assert.equal(body.get("client_assertion_type"), "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
  assert.equal(body.get("client_assertion")?.split(".").length, 3);
  assert.equal(body.has("client_secret"), false);
  assert.equal(body.get("scope"), "https://outlook.office365.com/.default");
});

test("setup keeps other .env settings and replaces only SMTP keys", () => {
  const before = 'DATABASE_URL="postgres://x"\nSMTP_PASSWORD="old"\nexport SMTP_HOST=smtp.gmail.com\n';
  const after = setEnvValues(before, { SMTP_HOST: "smtp.office365.com", SMTP_PASSWORD: "", SMTP_OAUTH_CERTIFICATE: "abc$1" });
  assert.equal(after, 'DATABASE_URL="postgres://x"\nSMTP_PASSWORD=""\nSMTP_HOST="smtp.office365.com"\nSMTP_OAUTH_CERTIFICATE="abc$1"\n');
});
