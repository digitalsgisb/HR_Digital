import nodemailer from "nodemailer";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { emailTestTemplates, type EmailTestPreview, type EmailTestMessage, type EmailTestResult, type EmailTestStatus } from "@hr-training/shared";
import { env } from "./env.js";
import { createSmtpTransport, smtpAuthIssues, smtpCertificateExpiry, smtpUsesMicrosoftOAuth } from "./smtp-auth.js";
import { developerTrainingDetails, emailLogo, emailLogoCid, previewEmailHtml, renderTrainingEmail, type TrainingEmailDetails } from "./email-template.js";
import { calendarMailPart } from "./training-calendar.js";

// The calendar invitation test (email-5) can be given a date so it lands where the tester expects.
export const calendarTestTime = z.object({ start: z.string().datetime(), end: z.string().datetime() }).refine(value => new Date(value.end) > new Date(value.start), "End time must be after start time.");
export const emailTestInput = z.object({ templateId: z.enum(emailTestTemplates), recipient: z.string().trim().email().max(254).transform(value => value.toLowerCase()), calendar: calendarTestTime.optional() });
type CalendarTestTime = z.infer<typeof calendarTestTime>;

const MYT = 8 * 3600000;
// Tomorrow 09:00–12:00 Malaysia time.
export function defaultCalendarTestTime(now = new Date()): CalendarTestTime {
  const local = new Date(now.getTime() + MYT);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1, 9) - MYT;
  return { start: new Date(start).toISOString(), end: new Date(start + 3 * 3600000).toISOString() };
}
function calendarTestDetails(time: CalendarTestTime): TrainingEmailDetails {
  const start = new Date(time.start), end = new Date(time.end), zone = { timeZone: "Asia/Kuala_Lumpur" };
  const day = new Intl.DateTimeFormat("en-MY", { ...zone, day: "numeric", month: "long", year: "numeric" }), clock = new Intl.DateTimeFormat("en-MY", { ...zone, hour: "2-digit", minute: "2-digit", hour12: false });
  const sameDay = day.format(start) === day.format(end);
  return { ...developerTrainingDetails, date: sameDay ? day.format(start) : `${day.format(start)} to ${day.format(end)}`, time: `${clock.format(start)}–${clock.format(end)}${sameDay ? "" : " daily"}, Malaysia time` };
}
class EmailTestError extends Error { constructor(public status: number, message: string) { super(message); } }

export function createEmailTestService(config = env, fetchImpl: typeof fetch = fetch) {
  const inbox: EmailTestMessage[] = [];
  const mode = config.emailTransport === "smtp" ? "smtp" : "preview";
  const transporter = mode === "preview" ? nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" }) : createSmtpTransport(config, fetchImpl);
  const status = (): EmailTestStatus => {
    const issues: string[] = [];
    if (!["smtp", "preview"].includes(config.emailTransport)) issues.push("EMAIL_TRANSPORT must be preview or smtp.");
    if (mode === "smtp") {
      if (!config.smtpHost) issues.push("Set SMTP_HOST on the server.");
      if (!Number.isInteger(config.smtpPort) || config.smtpPort < 1 || config.smtpPort > 65535) issues.push("Set a valid SMTP_PORT.");
      issues.push(...smtpAuthIssues(config));
      if (!config.smtpTestRecipients.length || config.smtpTestRecipients.some(value => !z.string().email().safeParse(value).success)) issues.push("Set SMTP_TEST_RECIPIENTS to your permitted test email addresses.");
    }
    return { mode, ready: issues.length === 0, from: config.smtpFrom, allowedRecipients: mode === "smtp" ? config.smtpTestRecipients : [], issues };
  };
  const assertReady = () => { const state = status(); if (!state.ready) throw new EmailTestError(503, state.issues.join(" ")); };
  const render = (templateId: EmailTestPreview["templateId"], calendar?: CalendarTestTime) =>
    renderTrainingEmail(templateId, templateId === "email-5" ? calendarTestDetails(calendar ?? defaultCalendarTestTime()) : developerTrainingDetails, config.clientOrigin);
  const preview = (templateId: EmailTestPreview["templateId"], calendar?: CalendarTestTime): EmailTestPreview => {
    const rendered = render(templateId, calendar);
    return { ...rendered, html: previewEmailHtml(rendered.html) };
  };
  return {
    status, preview, inbox: () => inbox.slice(),
    async verify() {
      assertReady();
      try { if (mode === "smtp") await transporter.verify(); }
      catch (error) {
        if (error instanceof Error && error.message.startsWith("Microsoft sign-in failed")) throw new EmailTestError(502, error.message);
        throw new EmailTestError(502, smtpUsesMicrosoftOAuth(config)
          ? "SMTP connection failed. Check the host and port, that SMTP AUTH is on for the mailbox, and that the app has SMTP.SendAsApp and access to the mailbox."
          : "SMTP connection failed. Check the server host, port, TLS and credentials.");
      }
      const expiry = mode === "smtp" ? smtpCertificateExpiry(config) : null;
      const daysLeft = expiry ? Math.floor((expiry.getTime() - Date.now()) / 86400000) : null;
      const certificate = expiry ? ` The sign-in certificate is valid until ${expiry.toISOString().slice(0, 10)}${daysLeft !== null && daysLeft <= 30 ? ` (${daysLeft} days left: renew it now with npm run smtp:setup:microsoft-cert)` : ""}.` : "";
      return { mode, message: mode === "preview" ? "Local test inbox is ready. No emails leave this server." : `SMTP connection and authentication succeeded. Delivery still depends on the mail provider.${certificate}` };
    },
    async send(input: z.infer<typeof emailTestInput>, custom?: EmailTestPreview): Promise<EmailTestResult> {
      assertReady();
      if (mode === "smtp" && !config.smtpTestRecipients.includes(input.recipient)) throw new EmailTestError(400, "Choose an address listed in SMTP_TEST_RECIPIENTS on the server.");
      const mail = custom ?? render(input.templateId, input.calendar);
      const content = custom ? {...custom,html:previewEmailHtml(custom.html)} : preview(input.templateId, input.calendar);
      // A real Outlook meeting request. One calendar entry per test address, so sending again moves it.
      const time = input.calendar ?? defaultCalendarTestTime();
      const icalEvent = !custom && input.templateId === "email-5" ? calendarMailPart({ sessionId: "developer-test", employeeId: createHash("sha256").update(input.recipient).digest("hex").slice(0, 16), title: `[TEST] ${developerTrainingDetails.training}`, start: new Date(time.start), end: new Date(time.end), venue: developerTrainingDetails.venue, trainer: developerTrainingDetails.trainer, description: "Developer test invitation from HR Digital. No training records were changed.", organizer: config.smtpFrom, attendee: { email: input.recipient } }, "REQUEST") : undefined;
      let messageId: string;
      try {
        const result = await transporter.sendMail({ from: config.smtpFrom, to: input.recipient, subject: content.subject, text: content.text, html: mail.html, ...(icalEvent ? { icalEvent } : {}), attachments: [{ filename: "sugihara-logo.png", content: emailLogo, contentType: "image/png", cid: emailLogoCid, contentDisposition: "inline" }], disableFileAccess: true, disableUrlAccess: true });
        if (mode === "smtp" && result.rejected?.length) throw new Error("Recipient rejected");
        messageId = result.messageId;
      } catch { throw new EmailTestError(502, "Test email was not accepted. Check the SMTP server configuration and recipient, then try again."); }
      const id = randomUUID();
      inbox.unshift({ ...content, id, recipient: input.recipient, mode, messageId, createdAt: new Date().toISOString() });
      inbox.splice(20);
      return { id, recipient: input.recipient, subject: content.subject, mode, status: mode === "preview" ? "captured" : "accepted", messageId };
    }
  };
}

export const emailTestService = createEmailTestService();
