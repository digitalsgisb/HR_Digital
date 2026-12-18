import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { ensureDayReminders, processCalendarCancellations, processTrainingEmails, queueCalendarCancellations, reinstateCalendarInvite, trainingEmailReady } from "./training-email.js";
import { attendedTraining, eligibleTrainingEmailRecipient, reminderProgress } from "./training-email-schedule.js";
import { processMaterialEmails } from "./training-material.js";

// Emails in the order a participant receives them.
export const trackerKinds = ["INVITATION", "REMINDER", "FOLLOW_UP", "SUMMARY_REMINDER", "HOD_SUMMARY", "SUPERIOR_REVIEW", "ABSENCE_NOTICE"] as const;
export type TrainingPhase = "UPCOMING" | "IN_PROGRESS" | "FOLLOW_UP";
// What HR needs to know about one email for one participant. A recurring
// reminder returns to PENDING after each send, so "sent" is derived from sentAt.
export type EmailState = "SCHEDULED" | "SENDING" | "SENT" | "RECURRING" | "FAILED" | "CANCELLED";

type JobLite = { id: string; employeeId: string; kind: string; status: string; recipient: string; dueAt: Date; sentAt: Date | null; lastError: string | null };
type CompletionLite = { employeeId: string; status: string; checkedInAt?: Date | null; summarySubmittedAt: Date | null; employee: { status: string; email: string | null } };
type SessionLite = { dateStart: Date; dateEnd: Date | null };

const DAY = 86400000;
const activeStatuses = ["PENDING", "SENDING", "FAILED"];

export function trainingPhase(session: SessionLite, now = new Date()): TrainingPhase {
  if (session.dateStart > now) return "UPCOMING";
  return (session.dateEnd ?? session.dateStart) >= now ? "IN_PROGRESS" : "FOLLOW_UP";
}

export function emailState(job: Pick<JobLite, "status" | "sentAt">): EmailState {
  if (job.status === "FAILED" || job.status === "SENDING") return job.status;
  if (job.status === "SENT") return "SENT";
  if (job.status === "PENDING") return job.sentAt ? "RECURRING" : "SCHEDULED";
  // Reminders stop (CANCELLED) once the participant submits; earlier sends still count.
  return job.sentAt ? "SENT" : "CANCELLED";
}

// Only people who attended are asked to evaluate; before the training ends everyone on the list still might.
const evaluationEligible = (record: CompletionLite, ended: boolean) => record.employee.status === "ACTIVE" && ["REQUIRED", "COMPLETED"].includes(record.status) && (!ended || attendedTraining({ checkedInAt: record.checkedInAt ?? null, status: record.status }));

export function summarizeTrainingEmails(session: SessionLite & { completions: CompletionLite[]; emailJobs: JobLite[] }, sends: number, now = new Date()) {
  const byKind = Object.fromEntries(trackerKinds.map(kind => [kind, { sent: 0, scheduled: 0, failed: 0, cancelled: 0 }]));
  for (const job of session.emailJobs) {
    const counts = byKind[job.kind] ??= { sent: 0, scheduled: 0, failed: 0, cancelled: 0 };
    const state = emailState(job);
    if (state === "SENT" || state === "RECURRING") counts.sent++;
    if (state === "SCHEDULED" || state === "SENDING") counts.scheduled++;
    if (state === "FAILED") counts.failed++;
    if (state === "CANCELLED") counts.cancelled++;
  }
  const ended = (session.dateEnd ?? session.dateStart) < now;
  const eligible = session.completions.filter(record => evaluationEligible(record, ended));
  const lastSent = Math.max(0, ...session.emailJobs.map(job => job.sentAt?.getTime() ?? 0));
  return {
    phase: trainingPhase(session, now),
    participants: session.completions.length,
    withoutEmail: session.completions.filter(record => !record.employee.email?.trim()).length,
    evaluations: { eligible: eligible.length, submitted: eligible.filter(record => record.summarySubmittedAt).length, outstanding: ended ? eligible.filter(record => !record.summarySubmittedAt).length : 0 },
    emails: {
      sent: session.emailJobs.filter(job => job.sentAt).length,
      scheduled: session.emailJobs.filter(job => job.status === "PENDING" || job.status === "SENDING").length,
      failed: session.emailJobs.filter(job => job.status === "FAILED").length,
      sends,
      lastSentAt: lastSent ? new Date(lastSent) : null
    },
    byKind
  };
}

// Upcoming, running, or still chasing participants/HODs. A short grace period
// keeps just-finished training visible even when no follow-up is queued.
export function currentTrainingWhere(now = new Date()): Prisma.TrainingSessionWhereInput {
  const recent = new Date(now.getTime() - 7 * DAY);
  return { archivedAt: null, OR: [{ dateStart: { gte: recent } }, { dateEnd: { gte: recent } }, { emailJobs: { some: { status: { in: activeStatuses } } } }] };
}

const phaseOrder: Record<TrainingPhase, number> = { IN_PROGRESS: 0, UPCOMING: 1, FOLLOW_UP: 2 };
export function sortTrainings<T extends { phase: TrainingPhase; dateStart: Date }>(rows: T[]) {
  return [...rows].sort((a, b) => phaseOrder[a.phase] - phaseOrder[b.phase] || (a.phase === "FOLLOW_UP" ? b.dateStart.getTime() - a.dateStart.getTime() : a.dateStart.getTime() - b.dateStart.getTime()));
}

const jobSelect = { id: true, employeeId: true, kind: true, status: true, recipient: true, dueAt: true, sentAt: true, lastError: true } as const;

class HttpError extends Error { constructor(public readonly status: number, message: string) { super(message); } }
const asyncHandler = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
const param = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value ?? "");

export const REMOVED_BY_HR = "Participant removed from this training by HR.";
// Evaluation request / reminders are re-created by ensureEvaluationEmails on restore;
// the rest are only created once, so a restore re-opens them. An invitation whose
// training has started is cancelled again by the worker (its delivery window has passed).
export const restorableKinds = ["INVITATION", "REMINDER", "HOD_SUMMARY", "SUPERIOR_REVIEW", "ABSENCE_NOTICE"];

export async function setParticipantRemoved(sessionId: string, employeeId: string, removed: boolean, db = prisma) {
  return db.$transaction(async tx => {
    const record = await tx.trainingCompletion.findFirst({ where: { sessionId, employeeId, session: { archivedAt: null } }, include: { session: { select: { dateStart: true, dateEnd: true } } } });
    if (!record) throw new HttpError(404, "Participant was not found in this training.");
    if (removed) {
      if (!["REQUIRED", "COMPLETED"].includes(record.status)) throw new HttpError(409, "This participant is already excluded from training emails.");
      await tx.trainingCompletion.update({ where: { id: record.id }, data: { status: "NOT_REQUIRED" } });
      const cancelled = await tx.trainingEmailJob.updateMany({ where: { sessionId, employeeId, status: { in: activeStatuses } }, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError: REMOVED_BY_HR } });
      await queueCalendarCancellations(tx, { id: sessionId, ...record.session }, new Date(), [employeeId]);
      return { removed: true, cancelled: cancelled.count };
    }
    if (record.status !== "NOT_REQUIRED") throw new HttpError(409, "This participant is not removed.");
    await tx.trainingCompletion.update({ where: { id: record.id }, data: { status: record.checkedInAt ? "COMPLETED" : "REQUIRED" } });
    const reopened = await tx.trainingEmailJob.updateMany({ where: { sessionId, employeeId, kind: { in: restorableKinds }, status: "CANCELLED", lastError: REMOVED_BY_HR }, data: { status: "PENDING", attempts: 0, lastError: null } });
    await reinstateCalendarInvite(tx, { id: sessionId, ...record.session }, employeeId);
    return { removed: false, reopened: reopened.count };
  });
}

// HR sends the invitation (with its Outlook calendar invite) again, to everyone on an
// upcoming training or to one person. People never invited before get it too.
export async function resendTrainingInvitations(sessionId: string, employeeId?: string, now = new Date(), db = prisma) {
  return db.$transaction(async tx => {
    const session = await tx.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null }, select: { id: true, dateStart: true } });
    if (!session) throw new HttpError(404, "Training was not found.");
    if (session.dateStart <= now) throw new HttpError(409, "Invitations can only be re-sent before the training starts.");
    const records = await tx.trainingCompletion.findMany({ where: { sessionId, ...(employeeId ? { employeeId } : {}) }, include: { employee: true } });
    const people = records.filter(record => eligibleTrainingEmailRecipient(record.employee, record.status));
    if (employeeId && !people.length) throw new HttpError(409, records.length ? "This person has no valid email address or is not on this training." : "Participant was not found in this training.");
    for (const record of people) {
      const recipient = record.employee.email!.trim().toLowerCase();
      const job = { status: "PENDING", dueAt: now, expiresAt: session.dateStart, attempts: 0, sentAt: null, claimToken: null, lockedAt: null, lastError: null, recipient };
      // A send already in progress is left to finish.
      await tx.trainingEmailJob.updateMany({ where: { sessionId, employeeId: record.employeeId, kind: "INVITATION", status: { not: "SENDING" } }, data: job });
      await tx.trainingEmailJob.createMany({ data: [{ sessionId, employeeId: record.employeeId, kind: "INVITATION", recipient, dueAt: now, expiresAt: session.dateStart }], skipDuplicates: true });
    }
    // People invited for the first time here (e.g. their email was just added) need the day reminder too.
    await ensureDayReminders(tx, now, sessionId);
    return { queued: people.length, skipped: records.filter(record => ["REQUIRED", "COMPLETED"].includes(record.status)).length - people.length };
  });
}

export function createTrainingEmailTrackerRouter() {
  const router = Router();

  router.get("/training-email/trainings", asyncHandler(async (req, res) => {
    const { scope } = z.object({ scope: z.enum(["current", "all"]).default("current") }).parse(req.query);
    const now = new Date();
    const sessions = await prisma.trainingSession.findMany({
      where: scope === "current" ? currentTrainingWhere(now) : { archivedAt: null },
      include: { course: true, completions: { select: { employeeId: true, status: true, checkedInAt: true, summarySubmittedAt: true, employee: { select: { status: true, email: true } } } }, emailJobs: { select: jobSelect } },
      orderBy: { dateStart: "desc" }, take: 200
    });
    const sendCounts = sessions.length ? await prisma.trainingEmailEvent.groupBy({ by: ["sessionId"], where: { sessionId: { in: sessions.map(session => session.id) }, outcome: "SENT" }, _count: true }) : [];
    const rows = sessions.map(session => ({
      id: session.id, title: session.course.name, code: session.course.code, category: session.course.category,
      dateStart: session.dateStart, dateEnd: session.dateEnd, venue: session.venue, trainer: session.trainerName,
      ...summarizeTrainingEmails(session, sendCounts.find(row => row.sessionId === session.id)?._count ?? 0, now)
    }));
    res.json({ ready: trainingEmailReady(), trainings: sortTrainings(rows) });
  }));

  router.get("/training-email/trainings/:id", asyncHandler(async (req, res) => {
    const now = new Date();
    const session = await prisma.trainingSession.findFirst({
      where: { id: param(req.params.id), archivedAt: null },
      include: {
        course: true, emailJobs: { select: jobSelect },
        completions: { select: { id: true, employeeId: true, status: true, checkedInAt: true, summarySubmittedAt: true, reviewSubmittedAt: true, employee: { select: { employeeId: true, name: true, email: true, status: true, department: { select: { name: true } } } } }, orderBy: { employee: { employeeId: "asc" } } }
      }
    });
    if (!session) throw new HttpError(404, "Training was not found.");
    const events = await prisma.trainingEmailEvent.findMany({ where: { sessionId: session.id }, orderBy: { createdAt: "desc" }, take: 500, select: { id: true, jobId: true, employeeId: true, kind: true, recipient: true, cc: true, outcome: true, error: true, createdAt: true } });
    const sends = (jobId: string) => events.filter(event => event.jobId === jobId && event.outcome === "SENT").length;
    res.json({
      id: session.id, title: session.course.name, code: session.course.code, dateStart: session.dateStart, dateEnd: session.dateEnd, venue: session.venue, trainer: session.trainerName,
      ready: trainingEmailReady(),
      ...summarizeTrainingEmails(session, events.filter(event => event.outcome === "SENT").length, now),
      participants: session.completions.map(record => ({
        completionId: record.id, employeeId: record.employeeId, staffId: record.employee.employeeId, name: record.employee.name || record.employee.employeeId,
        department: record.employee.department.name, email: record.employee.email, employeeStatus: record.employee.status,
        attendance: record.status, checkedInAt: record.checkedInAt, summarySubmittedAt: record.summarySubmittedAt, reviewSubmittedAt: record.reviewSubmittedAt,
        emails: Object.fromEntries(session.emailJobs.filter(job => job.employeeId === record.employeeId).map(job => [job.kind, { ...job, state: emailState(job), sends: sends(job.id), ...reminderProgress(job.kind, sends(job.id)) }])),
        history: events.filter(event => event.employeeId === record.employeeId)
      }))
    });
  }));

  // Removes a participant from a training (status NOT_REQUIRED) so no more emails go
  // to them, or brings them back. Their history and sent emails are kept.
  router.post("/training-email/trainings/:id/participants/:employeeId/:action", asyncHandler(async (req, res) => {
    const action = z.enum(["remove", "restore"]).parse(param(req.params.action));
    res.json(await setParticipantRemoved(param(req.params.id), param(req.params.employeeId), action === "remove"));
    void processCalendarCancellations().then(() => processTrainingEmails()).catch(() => {});
  }));

  router.post("/training-email/trainings/:id/invitations/resend", asyncHandler(async (req, res) => {
    const { employeeId } = z.object({ employeeId: z.string().trim().min(1).optional() }).parse(req.body ?? {});
    if (!trainingEmailReady()) throw new HttpError(503, "Configure SMTP and enable training emails before re-sending invitations.");
    res.json(await resendTrainingInvitations(param(req.params.id), employeeId));
    void processTrainingEmails().catch(() => {});
  }));

  // Retries one failed email; the scheduled worker still applies every eligibility check.
  router.post("/training-email/jobs/:id/retry", asyncHandler(async (req, res) => {
    if (!trainingEmailReady()) throw new HttpError(503, "Configure SMTP and enable training emails before retrying.");
    const result = await prisma.trainingEmailJob.updateMany({ where: { id: param(req.params.id), status: "FAILED", expiresAt: { gt: new Date() }, session: { archivedAt: null } }, data: { status: "PENDING", attempts: 0, dueAt: new Date(), lastError: null } });
    if (!result.count) throw new HttpError(409, "This email can no longer be retried. Refresh to see its latest status.");
    res.json({ queued: true });
    void processTrainingEmails().then(() => processMaterialEmails()).catch(() => {});
  }));

  return router;
}
