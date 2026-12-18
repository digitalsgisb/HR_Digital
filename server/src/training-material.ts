import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import type { SendMailOptions } from "nodemailer";
import { z } from "zod";
import { env } from "./env.js";
import { prisma } from "./prisma.js";
import { emailLogo, emailLogoCid } from "./email-template.js";
import { recordTrainingEmailEvent, sendSmtpMail, trainingEmailDetails, trainingEmailEnabled, trainingEmailReady, TRAINING_MATERIAL } from "./training-email.js";
import { renderConfiguredTrainingEmail, trainingEmailCopies, trainingEmailTemplate } from "./training-email-templates.js";
import { employeeWithHod } from "./department-hod.js";
import { resolvedHod } from "./training-evaluation.js";
import { trainingPortalUrl } from "./training-portal.js";
import { attendedTraining, eligibleTrainingEmailRecipient } from "./training-email-schedule.js";

// HR attaches files (slides, handouts) to a training and emails them to its participants.
// Every send is a queued job per person, like the other training emails, so it shows in
// the tracker history and a failed send can be retried.

// All files go in one email. Microsoft 365 refuses messages over about 35 MB, and attachments
// grow by a third when encoded for email, so 25 MB of files is the most that reliably arrives.
export const MAX_TOTAL_MATERIAL_BYTES = 25 * 1024 * 1024;
export const MAX_MATERIAL_BYTES = MAX_TOTAL_MATERIAL_BYTES;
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

export type MaterialUpload = { name: string; contentType?: string; data: Buffer };

/** Checks an uploaded file before it is stored. */
export function parseMaterialUpload(input: MaterialUpload) {
  const name = cleanFileName(input.name);
  if (!name) throw new HttpError(400, "The file needs a name.");
  if (blockedExtension.test(name)) throw new HttpError(400, `${name} can't be sent by email. Send documents, slides, spreadsheets, images, videos or a ZIP instead.`);
  if (!input.data.length) throw new HttpError(400, `${name} is empty.`);
  if (input.data.length > MAX_MATERIAL_BYTES) throw new HttpError(413, `${name} is larger than 25 MB, the most an email can carry. Share it by link in the message instead.`);
  return { name, contentType: input.contentType?.trim() || "application/octet-stream", size: input.data.length, data: new Uint8Array(input.data) };
}

const materialMeta = { id: true, name: true, contentType: true, size: true, createdAt: true } as const;

export async function addTrainingMaterial(sessionId: string, input: MaterialUpload, db = prisma) {
  const file = parseMaterialUpload(input);
  const session = await db.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null }, select: { id: true } });
  if (!session) throw new HttpError(404, "Training was not found.");
  const existing = await db.trainingMaterial.findMany({ where: { sessionId }, select: { size: true } });
  if (existing.length >= MAX_MATERIALS) throw new HttpError(409, `A training can have up to ${MAX_MATERIALS} files. Remove one first.`);
  if (existing.reduce((sum, row) => sum + row.size, 0) + file.size > MAX_TOTAL_MATERIAL_BYTES) throw new HttpError(413, "All files together must stay under 25 MB, because they go in one email. Remove a file, or share large files by link in the message.");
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

/** What goes under the template's text: HR's note for this send, then the attached files. */
export function materialEmailText(message: string | null, files: string[]) {
  return [...(message?.trim() ? [message.trim()] : []), `Attached:\n${files.map(file => `• ${file}`).join("\n")}`].join("\n\n");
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
    const job = await db.trainingEmailJob.findUniqueOrThrow({ where: { id: candidate.id }, include: { employee: { include: { ...employeeWithHod } }, session: { include: { course: true } } } });
    const owned = { id: job.id, status: "SENDING", claimToken };
    const cancel = (lastError: string) => db.trainingEmailJob.updateMany({ where: owned, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError } });
    const completion = await db.trainingCompletion.findFirst({ where: { sessionId: job.sessionId, employeeId: job.employeeId }, select: { status: true } });
    if (job.session.archivedAt || !completion || !eligibleTrainingEmailRecipient(job.employee, completion.status)) { await cancel("Training or participant is no longer eligible."); continue; }
    const files = await db.trainingMaterial.findMany({ where: { sessionId: job.sessionId }, orderBy: { createdAt: "asc" } });
    if (!files.length) { await cancel("The training material was removed before it was sent."); continue; }
    const recipient = job.employee.email!.trim().toLowerCase();
    const attempt = { recipient, cc: [] as string[], messageId: `<training-${job.id}-${job.dueAt.getTime()}@hr-digital.local>` };
    try {
      // HR edits this email in Email settings, like the other training emails.
      const settings = trainingEmailTemplate(TRAINING_MATERIAL, await db.trainingEmailTemplate.findUnique({ where: { kind: TRAINING_MATERIAL } }));
      const details = trainingEmailDetails(job.session, job.employee.name || job.employee.employeeId);
      const content = renderConfiguredTrainingEmail(settings, details, trainingPortalUrl(`/training/details/${job.session.detailsToken}`), false, materialEmailText(job.session.materialMessage, files.map(file => file.name)));
      const extraPeople = settings.ccEmployeeIds.length ? await db.employee.findMany({ where: { id: { in: settings.ccEmployeeIds }, status: "ACTIVE" }, select: { email: true } }) : [];
      // job.cc is the trainer's single copy, on one participant's email only.
      const extraEmails = [...(job.cc ?? []), ...extraPeople.flatMap(person => person.email ? [person.email] : []), ...(settings.ccSuperior ? [job.employee.superiorEmail ?? ""] : [])];
      const copies = trainingEmailCopies(settings, recipient, resolvedHod(job.employee), extraEmails);
      attempt.cc = copies.cc ? copies.cc.split(", ") : [];
      const result = await sendMail({
        from: env.smtpFrom, to: recipient, ...copies, replyTo: settings.replyTo || undefined, messageId: attempt.messageId, subject: content.subject, text: content.text, html: content.html,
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

  // The file arrives as multipart form data (field "file"), not base64 JSON, so large files upload reliably.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MATERIAL_BYTES, files: 1 } }).single("file");
  router.post(base, (req, res, next) => upload(req, res, error => {
    if (error instanceof multer.MulterError) return next(new HttpError(413, error.code === "LIMIT_FILE_SIZE" ? "The file is larger than 25 MB, the most an email can carry. Share it by link in the message instead." : "Upload one file at a time."));
    if (error) return next(error);
    if (!req.file) return next(new HttpError(400, "Choose a file to attach."));
    // Browsers send the name as UTF-8 but multer reads it as Latin-1.
    const name = Buffer.from(req.file.originalname, "latin1").toString("utf8");
    addTrainingMaterial(param(req.params.id), { name, contentType: req.file.mimetype, data: req.file.buffer }).then(saved => { res.status(201).json(saved); }, next);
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
