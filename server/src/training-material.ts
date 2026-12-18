import { Router, type Request, type Response, type NextFunction } from "express";
import { randomUUID } from "node:crypto";
import type { SendMailOptions } from "nodemailer";
import { z } from "zod";
import { env } from "./env.js";
import { prisma } from "./prisma.js";
import { emailLogo, emailLogoCid } from "./email-template.js";
import { recordTrainingEmailEvent, sendSmtpMail, trainingEmailEnabled, trainingEmailReady, TRAINING_MATERIAL } from "./training-email.js";
import { attendedTraining, eligibleTrainingEmailRecipient } from "./training-email-schedule.js";

// HR attaches files (slides, handouts) to a training and emails them to its participants.
// Every send is a queued job per person, like the other training emails, so it shows in
// the tracker history and a failed send can be retried.

export const MAX_MATERIAL_BYTES = 5 * 1024 * 1024;
// All files go in one email; mail servers commonly refuse messages much past 20 MB.
export const MAX_TOTAL_MATERIAL_BYTES = 15 * 1024 * 1024;
export const MAX_MATERIALS = 10;
const SEND_WINDOW_MS = 7 * 86400000;
// File types mail servers block and that should never go to staff from HR.
const blockedExtension = /\.(exe|bat|cmd|com|scr|msi|js|jse|vbs|vbe|ps1|jar|lnk|hta|cpl|reg)$/i;

class HttpError extends Error { constructor(public readonly status: number, message: string) { super(message); } }
const asyncHandler = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
const param = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value ?? "");

/** A file name safe for a mail header and a download: no folders, control characters or quotes. */
export function cleanFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f"]/g, "").trim().slice(0, 200);
}

/** Reads a browser data URL ("data:application/pdf;base64,...") into a file. */
export function parseMaterialUpload(input: { name: string; data: string }) {
  const name = cleanFileName(input.name);
  if (!name) throw new HttpError(400, "The file needs a name.");
  if (blockedExtension.test(name)) throw new HttpError(400, `${name} can't be sent by email. Send documents, slides, spreadsheets, images, videos or a ZIP instead.`);
  const match = /^data:([^;,]*)(;[^,]*)?;base64,(.*)$/s.exec(input.data);
  if (!match) throw new HttpError(400, `${name} could not be read. Please choose it again.`);
  const data = Buffer.from(match[3], "base64");
  if (!data.length) throw new HttpError(400, `${name} is empty.`);
  if (data.length > MAX_MATERIAL_BYTES) throw new HttpError(413, `${name} is larger than 5 MB. Share large files by link instead.`);
  return { name, contentType: match[1] || "application/octet-stream", size: data.length, data };
}

const materialMeta = { id: true, name: true, contentType: true, size: true, createdAt: true } as const;

export async function addTrainingMaterial(sessionId: string, input: { name: string; data: string }, db = prisma) {
  const file = parseMaterialUpload(input);
  const session = await db.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null }, select: { id: true } });
  if (!session) throw new HttpError(404, "Training was not found.");
  const existing = await db.trainingMaterial.findMany({ where: { sessionId }, select: { size: true } });
  if (existing.length >= MAX_MATERIALS) throw new HttpError(409, `A training can have up to ${MAX_MATERIALS} files. Remove one first.`);
  if (existing.reduce((sum, row) => sum + row.size, 0) + file.size > MAX_TOTAL_MATERIAL_BYTES) throw new HttpError(413, "All files together must stay under 15 MB, because they go in one email. Remove a file or share large files by link.");
  return db.trainingMaterial.create({ data: { sessionId, ...file }, select: materialMeta });
}

export type MaterialAudience = "all" | "attended";

// Queues the material email to everyone on the training (or only those who attended, or one
// person). Sending again later, e.g. after adding a file, re-sends to the same people.
// `cc` (usually the trainer) is copied on one of the emails only, so they get a single copy rather than one per participant.
export async function queueTrainingMaterial(sessionId: string, input: { message?: string; audience?: MaterialAudience; employeeId?: string; cc?: string[] }, now = new Date(), db = prisma) {
  return db.$transaction(async tx => {
    const session = await tx.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null }, select: { id: true } });
    if (!session) throw new HttpError(404, "Training was not found.");
    if (!(await tx.trainingMaterial.count({ where: { sessionId } }))) throw new HttpError(409, "Attach the training material before sending it.");
    const records = await tx.trainingCompletion.findMany({ where: { sessionId, status: { in: ["REQUIRED", "COMPLETED"] }, ...(input.employeeId ? { employeeId: input.employeeId } : {}) }, include: { employee: true } });
    const audience = input.audience === "attended" ? records.filter(record => attendedTraining(record)) : records;
    const people = audience.filter(record => eligibleTrainingEmailRecipient(record.employee, record.status));
    if (!people.length) throw new HttpError(409, input.employeeId ? "This person has no valid email address or is not on this training." : input.audience === "attended" ? "Nobody who attended has a valid email address." : "Nobody on this training has a valid email address.");
    const cc = [...new Set((input.cc ?? []).map(email => email.trim().toLowerCase()).filter(Boolean))];
    await tx.trainingSession.update({ where: { id: sessionId }, data: { materialMessage: input.message?.trim() || null, materialCc: cc } });
    const expiresAt = new Date(now.getTime() + SEND_WINDOW_MS);
    for (const [index, record] of people.entries()) {
      const recipient = record.employee.email!.trim().toLowerCase();
      const jobCc = index === 0 ? cc.filter(email => email !== recipient) : [];
      // A send already in progress is left to finish.
      await tx.trainingEmailJob.updateMany({ where: { sessionId, employeeId: record.employeeId, kind: TRAINING_MATERIAL, status: { not: "SENDING" } }, data: { status: "PENDING", dueAt: now, expiresAt, attempts: 0, sentAt: null, claimToken: null, lockedAt: null, lastError: null, recipient, cc: jobCc } });
      await tx.trainingEmailJob.createMany({ data: [{ sessionId, employeeId: record.employeeId, kind: TRAINING_MATERIAL, recipient, cc: jobCc, dueAt: now, expiresAt }], skipDuplicates: true });
    }
    return { queued: people.length, skipped: audience.length - people.length, cc };
  });
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const dateFormat = new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });

export function trainingMaterialEmail(input: { name: string; training: string; date: Date; message: string | null; files: string[] }) {
  const intro = `Please find the material for ${input.training} (${dateFormat.format(input.date)}) attached to this email.`;
  const fileList = input.files.map(file => `• ${file}`).join("\n");
  const text = [`Hello ${input.name},`, ...(input.message ? [input.message] : []), intro, `Attached:\n${fileList}`, "Contact Human Resources if you have any questions.", "Human Resources"].join("\n\n");
  const paragraph = (value: string) => `<p style="margin:0 0 14px">${escapeHtml(value).replace(/\n/g, "<br>")}</p>`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f5f4;font-family:Arial,sans-serif;color:#1f2937;font-size:15px;line-height:1.5">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">
<img src="cid:${emailLogoCid}" alt="Sugihara" height="40" style="display:block;margin-bottom:20px">
${paragraph(`Hello ${input.name},`)}${input.message ? paragraph(input.message) : ""}${paragraph(intro)}
<ul style="margin:0 0 14px;padding-left:20px">${input.files.map(file => `<li>${escapeHtml(file)}</li>`).join("")}</ul>
${paragraph("Contact Human Resources if you have any questions.")}${paragraph("Human Resources")}
</div></body></html>`;
  return { subject: `Training material: ${input.training}`.replace(/[\r\n]/g, " "), text, html };
}

type SendMail = (message: SendMailOptions) => Promise<{ rejected?: unknown[] }>;

export async function processMaterialEmails(now = new Date(), db = prisma, sendMail: SendMail = sendSmtpMail) {
  if (!trainingEmailReady()) return;
  const stale = new Date(now.getTime() - 30 * 60000);
  await db.trainingEmailJob.updateMany({ where: { kind: TRAINING_MATERIAL, status: "SENDING", lockedAt: { lt: stale } }, data: { status: "FAILED", claimToken: null, lockedAt: null, lastError: "Delivery was interrupted. Check the provider logs before retrying." } });
  await db.trainingEmailJob.updateMany({ where: { kind: TRAINING_MATERIAL, status: { in: ["PENDING", "FAILED"] }, expiresAt: { lte: now } }, data: { status: "CANCELLED", lastError: "Not sent within a week. Send the material again if it is still needed." } });
  const candidates = await db.trainingEmailJob.findMany({ where: { kind: TRAINING_MATERIAL, status: "PENDING", dueAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: 5 } }, orderBy: { dueAt: "asc" }, take: 20, select: { id: true } });
  for (const candidate of candidates) {
    const claimToken = randomUUID();
    const claimed = await db.trainingEmailJob.updateMany({ where: { id: candidate.id, kind: TRAINING_MATERIAL, status: "PENDING", dueAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: 5 } }, data: { status: "SENDING", claimToken, lockedAt: new Date(), attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    const job = await db.trainingEmailJob.findUniqueOrThrow({ where: { id: candidate.id }, include: { employee: true, session: { include: { course: true } } } });
    const owned = { id: job.id, status: "SENDING", claimToken };
    const cancel = (lastError: string) => db.trainingEmailJob.updateMany({ where: owned, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError } });
    const completion = await db.trainingCompletion.findFirst({ where: { sessionId: job.sessionId, employeeId: job.employeeId }, select: { status: true } });
    if (job.session.archivedAt || !completion || !eligibleTrainingEmailRecipient(job.employee, completion.status)) { await cancel("Training or participant is no longer eligible."); continue; }
    const files = await db.trainingMaterial.findMany({ where: { sessionId: job.sessionId }, orderBy: { createdAt: "asc" } });
    if (!files.length) { await cancel("The training material was removed before it was sent."); continue; }
    const recipient = job.employee.email!.trim().toLowerCase();
    const cc = (job.cc ?? []).filter(email => email !== recipient);
    const attempt = { recipient, cc, messageId: `<training-${job.id}-${job.dueAt.getTime()}@hr-digital.local>` };
    try {
      const content = trainingMaterialEmail({ name: job.employee.name || job.employee.employeeId, training: job.session.course.name, date: job.session.dateStart, message: job.session.materialMessage, files: files.map(file => file.name) });
      const result = await sendMail({
        from: env.smtpFrom, to: recipient, ...(cc.length ? { cc: cc.join(", ") } : {}), messageId: attempt.messageId, ...content,
        attachments: [...files.map(file => ({ filename: file.name, content: Buffer.from(file.data), contentType: file.contentType, contentDisposition: "attachment" as const })), { filename: "sugihara-logo.png", content: emailLogo, contentType: "image/png", cid: emailLogoCid, contentDisposition: "inline" as const }]
      });
      if (result.rejected?.length) throw new Error("Recipient rejected");
      await recordTrainingEmailEvent(db, job, attempt, "SENT");
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: "SENT", recipient, sentAt: new Date(), claimToken: null, lockedAt: null, lastError: null } });
    } catch (error) {
      await recordTrainingEmailEvent(db, job, attempt, "FAILED", error instanceof Error ? error.message : "SMTP delivery failed.");
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: job.attempts >= 5 ? "FAILED" : "PENDING", dueAt: new Date(Date.now() + Math.min(60, 2 ** job.attempts) * 60000), claimToken: null, lockedAt: null, lastError: "SMTP delivery failed. Check connection, sender permissions, provider limits and attachment size." } });
    }
  }
}

export function startTrainingMaterialWorker() {
  if (!env.databaseUrl || !trainingEmailEnabled()) return () => {};
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await processMaterialEmails(); } catch { console.error("Training material emails could not be processed. Check database connectivity and schema."); } finally { busy = false; } };
  const timer = setInterval(() => { void tick(); }, 60000); timer.unref(); void tick();
  return () => clearInterval(timer);
}

// The trainer is recorded by name only; when that name is an active employee with an email, offer it as the CC.
export async function trainerEmailSuggestion(trainerName: string | null, db = prisma) {
  const name = trainerName?.trim();
  if (!name) return [];
  const matches = await db.employee.findMany({ where: { name: { equals: name, mode: "insensitive" }, status: "ACTIVE", email: { not: null } }, select: { email: true }, take: 2 });
  // Two people with the same name: don't guess.
  return matches.length === 1 && matches[0].email?.trim() ? [matches[0].email.trim().toLowerCase()] : [];
}

export function createTrainingMaterialRouter() {
  const router = Router();
  const base = "/training-email/trainings/:id/materials";

  router.get(base, asyncHandler(async (req, res) => {
    const session = await prisma.trainingSession.findFirst({ where: { id: param(req.params.id), archivedAt: null }, select: { materialMessage: true, materialCc: true, trainerName: true, materials: { select: materialMeta, orderBy: { createdAt: "asc" } } } });
    if (!session) throw new HttpError(404, "Training was not found.");
    res.json({ message: session.materialMessage ?? "", cc: session.materialCc.length ? session.materialCc : await trainerEmailSuggestion(session.trainerName), trainer: session.trainerName, materials: session.materials });
  }));

  router.post(base, asyncHandler(async (req, res) => {
    const input = z.object({ name: z.string().max(500), data: z.string().min(1) }).parse(req.body ?? {});
    res.status(201).json(await addTrainingMaterial(param(req.params.id), input));
  }));

  router.post(`${base}/send`, asyncHandler(async (req, res) => {
    const input = z.object({ message: z.string().max(5000).optional(), audience: z.enum(["all", "attended"]).default("all"), employeeId: z.string().trim().min(1).optional(), cc: z.array(z.string().trim().email("Enter a valid CC email address, or leave it empty.")).max(5, "CC up to 5 people.").default([]) }).parse(req.body ?? {});
    if (!trainingEmailReady()) throw new HttpError(503, "Configure SMTP and enable training emails before sending training material.");
    res.json(await queueTrainingMaterial(param(req.params.id), input));
    void processMaterialEmails().catch(() => {});
  }));

  router.get(`${base}/:materialId`, asyncHandler(async (req, res) => {
    const file = await prisma.trainingMaterial.findFirst({ where: { id: param(req.params.materialId), sessionId: param(req.params.id) } });
    if (!file) throw new HttpError(404, "File was not found.");
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    res.send(Buffer.from(file.data));
  }));

  router.delete(`${base}/:materialId`, asyncHandler(async (req, res) => {
    const removed = await prisma.trainingMaterial.deleteMany({ where: { id: param(req.params.materialId), sessionId: param(req.params.id) } });
    if (!removed.count) throw new HttpError(404, "File was not found.");
    res.json({ removed: true });
  }));

  return router;
}
