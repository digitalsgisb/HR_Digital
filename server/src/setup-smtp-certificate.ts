// npm run smtp:setup:microsoft-cert [-- --target docker] [--dir <project folder>] [--mailbox hr@company.com]
//   [--recipient you@company.com] [--tenant <tenant id>] [--client <client id>] [--days 730]
// Creates a new sign-in certificate for the Entra app registration "HR Digital Mailer".
// The private key is written only to the ignored .env file; the public .crt goes to IT.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import dotenv from "dotenv";
import { createSelfSignedCertificate } from "./smtp-certificate.js";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@"<>,;]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** Set keys in .env text, replacing existing lines and keeping every other setting. */
export function setEnvValues(text: string, values: Record<string, string>) {
  let out = text;
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}="${value}"`;
    const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, "m");
    out = pattern.test(out) ? out.replace(pattern, () => line) : `${out.trimEnd()}\n${line}\n`;
  }
  return out.trimStart().replace(/\n*$/, "\n");
}

async function main() {
  const args = new Map<string, string>();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) args.set(argv[i].slice(2), argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true");
  const target = args.get("target") ?? "local";
  if (!["local", "docker"].includes(target)) throw new Error("--target must be local or docker.");
  // --dir points at the project checkout when this runs inside the Docker image with the
  // host checkout mounted (the AI PC has Node only inside the container).
  const root = args.has("dir") ? resolve(args.get("dir")!) : resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  if (!existsSync(join(root, "docker-compose.yml"))) throw new Error(`${root} is not the HR Digital project folder (no docker-compose.yml). Check --dir.`);
  const envPath = target === "docker" ? join(root, ".env") : join(root, "server", ".env");
  const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const saved = dotenv.parse(current);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (flag: string, question: string, fallback: string | undefined, valid: RegExp, hint: string) => {
    let value = args.get(flag) ?? "";
    while (!valid.test(value.trim())) {
      if (value) console.log(`  ${hint}`);
      if (!process.stdin.isTTY && args.has(flag)) throw new Error(hint);
      value = (await rl.question(`${question}${fallback ? ` [${fallback}]` : ""}: `)).trim() || fallback || "";
    }
    return value.trim();
  };

  console.log("HR Digital - Microsoft 365 SMTP certificate setup");
  console.log(`Settings will be saved in: ${envPath}\n`);
  try {
    const mailbox = (await ask("mailbox", "Sending mailbox (e.g. hr@company.com)", saved.SMTP_USER || undefined, EMAIL, "Enter one email address.")).toLowerCase();
    const recipient = (await ask("recipient", "Test recipient email address", saved.SMTP_TEST_RECIPIENTS?.split(",")[0] || mailbox, EMAIL, "Enter one email address.")).toLowerCase();
    const tenant = await ask("tenant", "Directory (tenant) ID", saved.SMTP_OAUTH_TENANT_ID || undefined, GUID, "Looks like 00000000-0000-0000-0000-000000000000 (app registration > Overview).");
    const client = await ask("client", "Application (client) ID", saved.SMTP_OAUTH_CLIENT_ID || undefined, GUID, "Looks like 00000000-0000-0000-0000-000000000000 (app registration > Overview).");
    const days = Number(await ask("days", "Certificate lifetime in days (match IT's maximum certificate lifetime)", "730", /^\d{1,4}$/, "Enter a number of days, e.g. 365 or 730."));

    const cert = createSelfSignedCertificate("HR Digital Mailer", days);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const crtPath = join(root, `hr-digital-mailer-${stamp}.crt`);
    writeFileSync(crtPath, cert.certPem);
    writeFileSync(envPath, setEnvValues(current, {
      EMAIL_TRANSPORT: "smtp", SMTP_HOST: "smtp.office365.com", SMTP_PORT: "587", SMTP_SECURE: "false", SMTP_REQUIRE_TLS: "true",
      SMTP_USER: mailbox, SMTP_PASSWORD: "", SMTP_OAUTH_TENANT_ID: tenant, SMTP_OAUTH_CLIENT_ID: client,
      SMTP_OAUTH_CLIENT_SECRET: "", SMTP_OAUTH_CERTIFICATE: cert.bundle,
      SMTP_FROM: `HR Digital <${mailbox}>`, SMTP_TEST_RECIPIENTS: recipient
    }), { encoding: "utf8", mode: 0o600 });
    try { chmodSync(envPath, 0o600); } catch { /* Windows: permissions come from the folder */ }

    console.log(`
Saved. The private key is only in ${envPath} (keep it private, never commit it).

1. Send this file to IT (it is the public part, safe to email):
     ${crtPath}
   IT uploads it at: App registrations > HR Digital Mailer > Certificates & secrets > Certificates > Upload certificate.
   Thumbprint IT will see: ${cert.thumbprint}
   Valid until: ${cert.notAfter.toISOString().slice(0, 10)}  (put a reminder one month before)

2. After IT has uploaded it, ${target === "docker" ? "recreate the app (docker compose up -d app) and run: docker compose exec app npm run smtp:check" : "restart the API and run: npm run smtp:check"}
   Renewing later: run this again, send IT the new .crt, restart only after they upload it, then IT removes the old one.`);
  } finally { rl.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
