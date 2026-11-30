import nodemailer from "nodemailer";
import { env } from "./env.js";
import { clientAssertion, loadCertificate, type LoadedCertificate } from "./smtp-certificate.js";

type SmtpConfig = Pick<typeof env, "smtpHost" | "smtpPort" | "smtpSecure" | "smtpRequireTls" | "smtpUser" | "smtpPassword" | "smtpOauthTenantId" | "smtpOauthClientId" | "smtpOauthClientSecret" | "smtpOauthCertificate">;
type Fetch = typeof fetch;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXCHANGE_SCOPE = "https://outlook.office365.com/.default";
const REFRESH_EARLY_MS = 5 * 60000;

export const smtpUsesMicrosoftOAuth = (config: SmtpConfig) => !!(config.smtpOauthTenantId || config.smtpOauthClientId || config.smtpOauthClientSecret || config.smtpOauthCertificate);

const certificateOrError = (config: SmtpConfig): LoadedCertificate | string => {
  try { return loadCertificate(config.smtpOauthCertificate); } catch (error) { return error instanceof Error ? error.message : "SMTP_OAUTH_CERTIFICATE could not be read."; }
};

/** When the Microsoft sign-in certificate expires, if one is configured and readable. */
export function smtpCertificateExpiry(config: SmtpConfig): Date | null {
  if (!config.smtpOauthCertificate) return null;
  const cert = certificateOrError(config);
  return typeof cert === "string" ? null : cert.validTo;
}

/** Configuration problems for SMTP sign-in. Never includes secret values. */
export function smtpAuthIssues(config: SmtpConfig, now = new Date()): string[] {
  if (!smtpUsesMicrosoftOAuth(config)) {
    if (config.smtpUser && !config.smtpPassword) return [config.smtpHost === "smtp.gmail.com" ? "Gmail App Password is missing. Run npm run smtp:setup:gmail in the project terminal to enter it privately." : "Set SMTP_PASSWORD on the server."];
    return [];
  }
  const issues: string[] = [];
  if (!GUID.test(config.smtpOauthTenantId)) issues.push("Set SMTP_OAUTH_TENANT_ID to the Microsoft Entra tenant (directory) ID.");
  if (!GUID.test(config.smtpOauthClientId)) issues.push("Set SMTP_OAUTH_CLIENT_ID to the app registration's application (client) ID.");
  if (config.smtpOauthCertificate && config.smtpOauthClientSecret) issues.push("Use either SMTP_OAUTH_CERTIFICATE or SMTP_OAUTH_CLIENT_SECRET, not both.");
  else if (config.smtpOauthCertificate) {
    const cert = certificateOrError(config);
    if (typeof cert === "string") issues.push(cert);
    else if (cert.validTo <= now) issues.push(`The Microsoft sign-in certificate expired on ${cert.validTo.toISOString().slice(0, 10)}. Run npm run smtp:setup:microsoft-cert to create a new one and send the .crt file to IT.`);
  } else if (!config.smtpOauthClientSecret) issues.push("Microsoft sign-in credential is missing. Run npm run smtp:setup:microsoft-cert (certificate) or npm run smtp:setup:microsoft (client secret).");
  if (!config.smtpUser) issues.push("Set SMTP_USER to the Microsoft 365 mailbox that sends the email.");
  if (config.smtpPassword) issues.push("Remove SMTP_PASSWORD. Microsoft 365 sending uses the app registration, not a mailbox password.");
  return issues;
}

/**
 * Client-credentials token source for Exchange Online SMTP (SMTP.SendAsApp), signing in
 * with a certificate or a client secret. Tokens are cached until shortly before expiry;
 * concurrent callers share one request.
 */
export function createMicrosoftTokenSource(config: SmtpConfig, fetchImpl: Fetch = fetch, clock = () => Date.now()) {
  let cached: { token: string; expiresAt: number } | null = null;
  let pending: Promise<{ token: string; expiresAt: number }> | null = null;
  const credential = (): Record<string, string> => {
    if (!config.smtpOauthCertificate) return { client_secret: config.smtpOauthClientSecret };
    const cert = certificateOrError(config);
    if (typeof cert === "string") throw new Error(`Microsoft sign-in failed (certificate). ${cert}`);
    return { client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: clientAssertion(cert, config.smtpOauthTenantId, config.smtpOauthClientId, clock()) };
  };
  const request = async () => {
    const response = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(config.smtpOauthTenantId)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: config.smtpOauthClientId, scope: EXCHANGE_SCOPE, ...credential() }),
      signal: AbortSignal.timeout(10000)
    });
    const body = await response.json().catch(() => ({})) as { access_token?: unknown; expires_in?: unknown; error?: unknown };
    // Only the Microsoft error code is surfaced; error_description can echo request details.
    if (!response.ok || typeof body.access_token !== "string") throw new Error(`Microsoft sign-in failed (${typeof body.error === "string" ? body.error : `HTTP ${response.status}`}). Check the tenant ID, client ID, ${config.smtpOauthCertificate ? "that IT uploaded this certificate" : "client secret"} and admin consent.`);
    const seconds = Number(body.expires_in);
    return { token: body.access_token, expiresAt: clock() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
  };
  return async (renew = false) => {
    if (!renew && cached && cached.expiresAt - REFRESH_EARLY_MS > clock()) return cached;
    if (renew) cached = null;
    pending ??= request().finally(() => { pending = null; });
    cached = await pending;
    return cached;
  };
}

/** One SMTP transport for every sender, signing in with a password or Microsoft OAuth. */
export function createSmtpTransport(config: SmtpConfig, fetchImpl: Fetch = fetch) {
  const base = { host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure, requireTLS: config.smtpRequireTls, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000, disableFileAccess: true, disableUrlAccess: true };
  if (!smtpUsesMicrosoftOAuth(config)) return nodemailer.createTransport({ ...base, auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPassword } : undefined });
  const token = createMicrosoftTokenSource(config, fetchImpl);
  return nodemailer.createTransport({ ...base, auth: { type: "OAuth2", user: config.smtpUser,
    provisionCallback: (_user: string, renew: boolean, callback: (error: Error | null, accessToken?: string, expires?: number) => void) => {
      token(renew).then(result => callback(null, result.token, result.expiresAt), error => callback(error instanceof Error ? error : new Error("Microsoft sign-in failed.")));
    } } });
}
