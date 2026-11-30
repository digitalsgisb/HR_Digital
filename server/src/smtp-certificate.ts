import { X509Certificate, constants, createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";

// Certificate sign-in for Microsoft Entra client credentials. Tenants can block
// client secrets with an app management policy; a certificate is what they allow.
// SMTP_OAUTH_CERTIFICATE holds base64 of a PEM bundle: the private key and its certificate.

// --- Minimal DER writer, enough for one self-signed X.509 v3 certificate ---
const length = (n: number) => n < 0x80 ? Buffer.from([n]) : (() => { const bytes: number[] = []; for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff); return Buffer.from([0x80 | bytes.length, ...bytes]); })();
const tlv = (tag: number, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), length(body.length), body]); };
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
const oid = (dotted: string) => {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const bytes = [a * 40 + b];
  for (const value of rest) { const chunk = [value & 0x7f]; for (let v = value >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f)); bytes.push(...chunk); }
  return tlv(0x06, Buffer.from(bytes));
};
const utcTime = (date: Date) => tlv(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z", "ascii"));
const name = (commonName: string) => seq(tlv(0x31, seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
const sha256WithRsa = seq(oid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00]));

/** A new 2048-bit RSA key and a self-signed certificate for an Entra app registration. */
export function createSelfSignedCertificate(commonName: string, days: number, now = new Date()) {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Certificate lifetime must be 1 to 3650 days.");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const serial = randomBytes(16); serial[0] &= 0x7f; serial[0] |= 0x01;
  const notBefore = new Date(now.getTime() - 5 * 60000);
  const notAfter = new Date(now.getTime() + days * 86400000);
  if (notAfter.getUTCFullYear() >= 2050) throw new Error("Choose an expiry before 2050.");
  const extensions = tlv(0xa3, seq(
    seq(oid("2.5.29.19"), tlv(0x04, seq())), // basicConstraints: not a CA
    seq(oid("2.5.29.15"), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, tlv(0x03, Buffer.from([0x07, 0x80])))) // keyUsage (critical): digitalSignature
  ));
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), sha256WithRsa, name(commonName), seq(utcTime(notBefore), utcTime(notAfter)), name(commonName),
    publicKey.export({ type: "spki", format: "der" }), extensions);
  const der = seq(tbs, sha256WithRsa, tlv(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  const certPem = `-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { keyPem, certPem, bundle: Buffer.from(keyPem + certPem).toString("base64"), notAfter, thumbprint: new X509Certificate(certPem).fingerprint.replace(/:/g, "") };
}

export type LoadedCertificate = { privateKey: KeyObject; x5tS256: string; validTo: Date; thumbprint: string };

/** Parse SMTP_OAUTH_CERTIFICATE. Errors never include key material. */
export function loadCertificate(encoded: string): LoadedCertificate {
  let pem: string;
  try { pem = Buffer.from(encoded.trim(), "base64").toString("utf8"); } catch { throw new Error("SMTP_OAUTH_CERTIFICATE is not valid base64."); }
  const keyBlock = pem.match(/-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA )?PRIVATE KEY-----/)?.[0];
  const certBlock = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0];
  if (!keyBlock || !certBlock) throw new Error("SMTP_OAUTH_CERTIFICATE must contain the private key and the certificate. Run npm run smtp:setup:microsoft-cert to create it.");
  let privateKey: KeyObject; let cert: X509Certificate;
  try { privateKey = createPrivateKey(keyBlock); cert = new X509Certificate(certBlock); } catch { throw new Error("SMTP_OAUTH_CERTIFICATE could not be read. Run npm run smtp:setup:microsoft-cert to create a new one."); }
  if (privateKey.asymmetricKeyType !== "rsa") throw new Error("SMTP_OAUTH_CERTIFICATE must use an RSA key.");
  if (!cert.checkPrivateKey(privateKey)) throw new Error("The private key in SMTP_OAUTH_CERTIFICATE does not match its certificate.");
  return { privateKey, x5tS256: createHash("sha256").update(cert.raw).digest("base64url"), validTo: new Date(cert.validTo), thumbprint: cert.fingerprint.replace(/:/g, "") };
}

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Signed JWT (PS256) proving the app holds the certificate's private key. */
export function clientAssertion(cert: LoadedCertificate, tenantId: string, clientId: string, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const header = b64url({ alg: "PS256", typ: "JWT", "x5t#S256": cert.x5tS256 });
  const payload = b64url({ aud: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, iss: clientId, sub: clientId, jti: randomUUID(), nbf: seconds - 60, iat: seconds, exp: seconds + 600 });
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), { key: cert.privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
  return `${header}.${payload}.${signature.toString("base64url")}`;
}
