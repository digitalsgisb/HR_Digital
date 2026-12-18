import { employeeWithHod } from "./department-hod.js";
import { EVALUATION_OPENS_BEFORE_END_MS } from "./training-evaluation.js";
import { trainingEmailTemplate, renderConfiguredTrainingEmail, trainingEmailCopies } from "./training-email-templates.js";
import { answerText, participantFields, resolvedHod, resolvedHodName } from "./training-evaluation.js";
import { evaluationPdf, evaluationPdfName } from "./evaluation-pdf.js";
import { trainingPortalUrl } from "./training-portal.js";
import { attendanceUrl, trainingDayCount } from "./attendance.js";
import { z } from "zod";
import type { SendMailOptions } from "nodemailer";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { env } from "./env.js";
import { createSmtpTransport, smtpAuthIssues } from "./smtp-auth.js";
import { prisma } from "./prisma.js";
import { emailLogo, emailLogoCid } from "./email-template.js";
import { calendarMailPart, isSendingMailbox } from "./training-calendar.js";
import { ABSENCE_NOTICE_AFTER_DAYS, ABSENCE_NOTICE_LOOKBACK_DAYS, ESCALATE_FROM_REMINDER, attendedTraining, attendedWhere, eligibleTrainingEmailRecipient, nextReminderAt, trainingEmailSchedule } from "./training-email-schedule.js";

export const trainingEmailEnabled = () => process.env.EMAIL_AUTOMATION_ENABLED !== "false";
export const trainingEmailReady = () => trainingEmailEnabled() && env.emailTransport === "smtp" && !!env.smtpHost && smtpAuthIssues(env).length === 0;

// `only` limits the invitations to some participants, e.g. people added to an existing plan.
export async function queueTrainingEmails(tx: Prisma.TransactionClient, session: { id: string; dateStart: Date; dateEnd: Date | null }, notify = true, now = new Date(), only?: string[]) {
  const participants = await tx.trainingCompletion.findMany({ where: { sessionId: session.id, ...(only ? { employeeId: { in: only } } : {}) }, include: { employee: true } });
  const recipients = participants.filter(record => eligibleTrainingEmailRecipient(record.employee, record.status));
  const schedule = notify ? trainingEmailSchedule(session.dateStart, now) : [];
  const result = await tx.trainingEmailJob.createMany({ data: recipients.flatMap(record => schedule.map(job => ({ ...job, sessionId: session.id, employeeId: record.employeeId, recipient: record.employee.email!.trim().toLowerCase() }))), skipDuplicates: true });
  return { queued: result.count, recipients: recipients.length, withoutEmail: participants.length - recipients.length, enabled: trainingEmailReady(), historical: session.dateStart <= now, requested: notify };
}

// Everyone invited to an upcoming training also gets the training-day reminder, even
// when the invitation came late: for example their email address was added after the
// plan was saved and HR re-sent the invitation. Run on every worker tick, so people
// invited that way before this existed are caught up too. Once reminder time has
// passed nothing is created, and a reminder that already exists (sent or cancelled) is left alone.
export async function ensureDayReminders(db: Prisma.TransactionClient = prisma, now = new Date(), sessionId?: string) {
  const invitations = await db.trainingEmailJob.findMany({
    where: { kind: "INVITATION", status: { in: ["PENDING", "SENDING", "SENT", "FAILED"] }, ...(sessionId ? { sessionId } : {}), session: { archivedAt: null, dateStart: { gt: now } } },
    select: { sessionId: true, employeeId: true, session: { select: { dateStart: true } } }
  });
  if (!invitations.length) return 0;
  const sessionIds = [...new Set(invitations.map(job => job.sessionId))];
  const reminders = await db.trainingEmailJob.findMany({ where: { kind: "REMINDER", sessionId: { in: sessionIds } }, select: { sessionId: true, employeeId: true } });
  const missing = invitations.filter(job => !reminders.some(reminder => reminder.sessionId === job.sessionId && reminder.employeeId === job.employeeId));
  if (!missing.length) return 0;
  const records = await db.trainingCompletion.findMany({ where: { sessionId: { in: sessionIds }, employeeId: { in: [...new Set(missing.map(job => job.employeeId))] } }, select: { sessionId: true, employeeId: true, status: true, employee: { select: { email: true, status: true } } } });
  const data = missing.flatMap(job => {
    const record = records.find(row => row.sessionId === job.sessionId && row.employeeId === job.employeeId);
    const reminder = trainingEmailSchedule(job.session.dateStart, now).find(item => item.kind === "REMINDER");
    if (!record || !reminder || !eligibleTrainingEmailRecipient(record.employee, record.status)) return [];
    return [{ sessionId: job.sessionId, employeeId: job.employeeId, kind: "REMINDER", dueAt: reminder.dueAt, expiresAt: reminder.expiresAt, recipient: record.employee.email!.trim().toLowerCase() }];
  });
  if (!data.length) return 0;
  return (await db.trainingEmailJob.createMany({ data, skipDuplicates: true })).count;
}

const dateFormat = new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false });
/** The training facts shown in every training email. */
export function trainingEmailDetails(session: { dateStart: Date; dateEnd: Date | null; venue: string | null; trainerName: string | null; course: { name: string } }, name: string) {
  const multiDay = !!session.dateEnd && trainingDayCount(session.dateStart, session.dateEnd) > 1;
  return { name, training: session.course.name, date: multiDay ? `${dateFormat.format(session.dateStart)} to ${dateFormat.format(session.dateEnd!)}` : dateFormat.format(session.dateStart), time: `${timeFormat.format(session.dateStart)}${session.dateEnd ? `–${timeFormat.format(session.dateEnd)}` : ""}${multiDay ? " daily" : ""}, Malaysia time`, venue: session.venue || "Contact HR for the venue", trainer: session.trainerName || "Human Resources" };
}

const FOREVER = new Date("9999-12-31");
const activeJobStatuses = ["PENDING", "SENDING", "FAILED"];

// Participants who attended (checked in, or marked attended by HR) are asked to
// evaluate from 30 minutes before the training ends, whatever the plan's notify
// setting was. Someone who checks in late is picked up on the next tick. Run on
// every worker tick, this also catches up past training and changed end dates.
export async function ensureEvaluationEmails(db = prisma, now = new Date()) {
  const outstanding = await db.trainingCompletion.findMany({
    where: { summarySubmittedAt: null, status: { in: ["REQUIRED", "COMPLETED"] }, ...attendedWhere, employee: { status: "ACTIVE", email: { not: null } }, session: { archivedAt: null, dateEnd: { not: null }, OR: [{ dateEnd: { lte: new Date(now.getTime() + EVALUATION_OPENS_BEFORE_END_MS) } }, { evaluationOpenedAt: { lte: now } }] } },
    select: { sessionId: true, employeeId: true, status: true, checkedInAt: true, employee: { select: { email: true, status: true } } }
  });
  const eligible = outstanding.filter(record => attendedTraining(record) && eligibleTrainingEmailRecipient(record.employee, record.status));
  if (!eligible.length) return 0;
  const jobs = await db.trainingEmailJob.findMany({ where: { kind: { in: ["FOLLOW_UP", "SUMMARY_REMINDER"] }, sessionId: { in: [...new Set(eligible.map(record => record.sessionId))] } }, select: { sessionId: true, employeeId: true, kind: true, status: true } });
  let queued = 0;
  for (const record of eligible) {
    const own = jobs.filter(job => job.sessionId === record.sessionId && job.employeeId === record.employeeId);
    if (own.some(job => activeJobStatuses.includes(job.status))) continue;
    const key = (kind: string) => ({ sessionId_employeeId_kind: { sessionId: record.sessionId, employeeId: record.employeeId, kind } });
    const recipient = record.employee.email!.trim().toLowerCase();
    // Already asked once (reminders were stopped, e.g. marked absent and later restored): resume reminders.
    const kind = own.some(job => job.kind === "FOLLOW_UP" && job.status === "SENT") ? "SUMMARY_REMINDER" : "FOLLOW_UP";
    const dueAt = kind === "FOLLOW_UP" ? now : nextReminderAt(now);
    const reset = { status: "PENDING", dueAt, expiresAt: FOREVER, attempts: 0, claimToken: null, lockedAt: null, lastError: null, recipient };
    await db.trainingEmailJob.upsert({ where: key(kind), create: { sessionId: record.sessionId, employeeId: record.employeeId, kind, recipient, dueAt, expiresAt: FOREVER }, update: reset });
    queued++;
  }
  return queued;
}

const DAY_MS = 86400000;
// One absence notice per person who never checked in, a week after the training
// ends. Trainings that ended long ago are not backfilled.
export async function ensureAbsenceNotices(db = prisma, now = new Date()) {
  const dueBefore = new Date(now.getTime() - ABSENCE_NOTICE_AFTER_DAYS * DAY_MS);
  const absent = await db.trainingCompletion.findMany({
    where: { status: "REQUIRED", checkedInAt: null, summarySubmittedAt: null, employee: { status: "ACTIVE", email: { not: null } }, session: { archivedAt: null, dateEnd: { lte: dueBefore, gte: new Date(dueBefore.getTime() - ABSENCE_NOTICE_LOOKBACK_DAYS * DAY_MS) } } },
    select: { sessionId: true, employeeId: true, status: true, checkedInAt: true, employee: { select: { email: true, status: true } } }
  });
  const eligible = absent.filter(record => !attendedTraining(record) && eligibleTrainingEmailRecipient(record.employee, record.status));
  if (!eligible.length) return 0;
  const result = await db.trainingEmailJob.createMany({ data: eligible.map(record => ({ sessionId: record.sessionId, employeeId: record.employeeId, kind: "ABSENCE_NOTICE", recipient: record.employee.email!.trim().toLowerCase(), dueAt: now, expiresAt: new Date(now.getTime() + ABSENCE_NOTICE_LOOKBACK_DAYS * DAY_MS) })), skipDuplicates: true });
  return result.count;
}

const transport = createSmtpTransport(env);
export const sendSmtpMail = (message: SendMailOptions): Promise<{ rejected?: unknown[] }> => transport.sendMail(message);

// An atomic lease makes overlapping ticks/processes compete for the same job.
// The queue and stable Message-ID survive restarts. SMTP itself cannot provide
// exactly-once delivery if a process stops after SMTP acceptance but before commit.
export async function processTrainingEmails(now = new Date(), db = prisma, sendMail: (message: SendMailOptions) => Promise<{ rejected?: unknown[] }> = message => transport.sendMail(message)) {
  if (!trainingEmailReady()) return;
  const stale = new Date(now.getTime() - 30 * 60000);
  await db.trainingEmailJob.updateMany({ where: { status: "SENDING", lockedAt: { lt: stale }, attempts: { gte: 5 } }, data: { status: "FAILED", claimToken: null, lockedAt: null, lastError: "Delivery was interrupted. Check the provider logs before retrying." } });
  await db.trainingEmailJob.updateMany({ where: { status: "SENDING", lockedAt: { lt: stale }, attempts: { lt: 5 } }, data: { status: "PENDING", claimToken: null, lockedAt: null } });
  await db.trainingEmailJob.updateMany({ where: { status: { in: ["PENDING", "FAILED"] }, expiresAt: { lte: now } }, data: { status: "CANCELLED", lastError: "The delivery window has passed." } });
  const candidates = await db.trainingEmailJob.findMany({ where: { kind: { notIn: [CALENDAR_CANCEL, TRAINING_MATERIAL] }, status: "PENDING", dueAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: 5 }, session: { archivedAt: null } }, orderBy: { dueAt: "asc" }, take: 50, select: { id: true } });
  for (const candidate of candidates) {
    const claimToken = randomUUID();
    const claimed = await db.trainingEmailJob.updateMany({ where: { id: candidate.id, status: "PENDING", dueAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: 5 }, session: { archivedAt: null } }, data: { status: "SENDING", claimToken, lockedAt: new Date(), attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    const job = await db.trainingEmailJob.findUniqueOrThrow({ where: { id: candidate.id }, include: { employee: {include:{...employeeWithHod}}, session: { include: { course: true, completions: true } } } });
    const completion = job.session.completions.find(record => record.employeeId === job.employeeId);
    const hodEmail=resolvedHod(job.employee);
    // The three-month review is completed by the participant's HOD.
    const reviewerEmail=hodEmail;
    const reviewAction=job.kind === "SUPERIOR_REVIEW";
    const owned = { id: job.id, status: "SENDING", claimToken };
    if (job.session.archivedAt || job.expiresAt <= new Date() || !completion || !(job.kind === "HOD_SUMMARY" || reviewAction ? !!completion.summarySubmittedAt && ["REQUIRED","COMPLETED"].includes(completion.status) && job.employee.status === "ACTIVE" : eligibleTrainingEmailRecipient(job.employee, completion.status))) {
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError: "Training or participant is no longer eligible." } }); continue;
    }
    // Evaluation emails need attendance; the absence notice needs its absence still to stand.
    const absenceNotice = job.kind === "ABSENCE_NOTICE";
    if ((["FOLLOW_UP","SUMMARY_REMINDER"].includes(job.kind) && !attendedTraining(completion)) || (absenceNotice && (attendedTraining(completion) || !!completion.summarySubmittedAt))) {
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError: absenceNotice ? "Participant attended, so no absence notice is needed." : "Participant has not checked in, so no evaluation is sent." } }); continue;
    }
    if(reviewAction && completion.reviewSubmittedAt){await db.trainingEmailJob.updateMany({where:owned,data:{status:"CANCELLED",claimToken:null,lockedAt:null}});continue;}
    const summaryAction = ["FOLLOW_UP","SUMMARY_REMINDER"].includes(job.kind);
    const recurring = job.kind === "SUMMARY_REMINDER" || reviewAction;
    if (summaryAction && completion?.summarySubmittedAt) { await db.trainingEmailJob.updateMany({where:owned,data:{status:"CANCELLED",claimToken:null,lockedAt:null}}); continue; }
    if (["HOD_SUMMARY","SUPERIOR_REVIEW"].includes(job.kind) && !z.string().email().safeParse(reviewAction?reviewerEmail:hodEmail).success) {
      await db.trainingEmailJob.updateMany({where:owned,data:{status:"PENDING",attempts:0,dueAt:new Date(now.getTime()+86400000),claimToken:null,lockedAt:null,lastError:"Missing HOD email. Update Department HODs or the employee profile; delivery will retry automatically."}}); continue;
    }
    // Logged even when SMTP fails before the recipient/CC are resolved.
    const attempt = { recipient: job.recipient, cc: [] as string[], messageId: null as string | null };
    try {
      const session = job.session;
      const settings=trainingEmailTemplate(job.kind,await db.trainingEmailTemplate.findUnique({where:{kind:job.kind}}));
      const details=trainingEmailDetails(session,job.employee.name||job.employee.employeeId);
      const actionUrl=job.kind==="INVITATION"||job.kind==="HOD_SUMMARY"||absenceNotice?trainingPortalUrl(`/training/details/${session.detailsToken}`):job.kind==="REMINDER"?attendanceUrl(session.attendanceToken||"closed"):reviewAction?trainingPortalUrl(`/training/review/${completion!.reviewToken}`):trainingPortalUrl(`/training/summary/${completion!.summaryToken}`);
      // Recheck cancellation immediately before handing the message to SMTP.
      if (!(await db.trainingEmailJob.count({ where: { ...owned, session: { archivedAt: null } } }))) continue;
      const recipient = (reviewAction ? reviewerEmail : job.kind === "HOD_SUMMARY" ? hodEmail : job.employee.email!).trim().toLowerCase();
      if (summaryAction && !(await db.trainingEmailJob.count({where:{...owned,session:{archivedAt:null,completions:{some:{employeeId:job.employeeId,summarySubmittedAt:null}}}}}))) continue;
      const hodSummary = job.kind === "HOD_SUMMARY";
      // The HOD gets the form as a PDF, and so does the reviewer three months later so they can
      // reread Section A before completing Section B. The email itself only carries the headline answers.
      const withForm = hodSummary || reviewAction;
      const answers = (completion?.evaluation || {}) as Record<string, string>;
      const answer = (key: string) => answerText(participantFields.find(f => f.key === key)!, answers[key]);
      const headline = [`Relevance to their job: ${answer("relevance")}`, `Confidence applying the skills: ${answer("confidence")}`, `Opportunity to apply the skills: ${answer("opportunity")}`, `Assistance requested from their superior: ${answer("assistance")}`];
      const participantName = job.employee.name || job.employee.employeeId;
      const summaryText = reviewAction ? [`Before you complete Section B, please reread ${participantName}'s own evaluation (Section A), attached as a PDF. It also appears at the top of the review form.`, "", "What they said after the training:", ...headline].join("\n") : hodSummary ? [`${participantName} submitted the training evaluation for ${session.course.name}.`, "", ...headline, "", "The complete evaluation (FR-HR-002, Section A) is attached as a PDF, with any files the participant added."].join("\n") : "";
      const files = withForm && Array.isArray(completion?.summaryAttachments) ? completion.summaryAttachments as Array<{name:string;data:string}> : [];
      const formPdf = withForm && completion ? [{ filename: evaluationPdfName({ ...completion, employee: job.employee, session }), content: await evaluationPdf({ ...completion, review: null, reviewSubmittedAt: null, employee: job.employee, session }), contentType: "application/pdf", contentDisposition: "attachment" as const }] : [];
      const hodName=resolvedHodName(job.employee)||"Head of Department";
      const recipientName=hodSummary?hodName:reviewAction?hodName:details.name;
      const content=renderConfiguredTrainingEmail(settings,details,actionUrl,false,summaryText,recipientName);
      const extraPeople=settings.ccEmployeeIds.length?await db.employee.findMany({where:{id:{in:settings.ccEmployeeIds},status:"ACTIVE"},select:{email:true}}):[];
      // Reminder number for this send. The three-month review's first email is the request itself.
      const previousSends = recurring ? await db.trainingEmailEvent.count({ where: { jobId: job.id, outcome: "SENT" } }).catch(() => 0) : 0;
      const escalate = recurring && (reviewAction ? previousSends : previousSends + 1) >= ESCALATE_FROM_REMINDER;
      const extraEmails=[...(escalate?[hodEmail,job.employee.superiorEmail??""]:[]),...extraPeople.flatMap(person=>person.email?[person.email]:[]),...(settings.ccSuperior?[job.employee.superiorEmail??""]:[]),...(settings.ccParticipant&&job.employee.email?[job.employee.email]:[])];
      if(settings.ccEmployeeIds.length&&!(await db.trainingEmailJob.count({where:{...owned,session:{archivedAt:null}}})))continue;
      const copies = trainingEmailCopies(settings,recipient,hodEmail,extraEmails);
      // An invitation can be re-sent (training changed, or HR resends it), so each queued send gets its own Message-ID.
      const messageId = `<training-${job.id}${(job.kind==="SUMMARY_REMINDER"||reviewAction)?`-${job.sentAt?.getTime()||0}`:job.kind==="INVITATION"?`-${job.dueAt.getTime()}`:""}@hr-digital.local>`;
      // The invitation doubles as an Outlook meeting request for the participant.
      const icalEvent = job.kind === "INVITATION" && !isSendingMailbox(recipient, env.smtpFrom, env.smtpUser) ? calendarMailPart({ sessionId: session.id, employeeId: job.employeeId, title: session.course.name, start: session.dateStart, end: session.dateEnd, venue: session.venue, trainer: session.trainerName, description: `Training details: ${actionUrl}`, organizer: env.smtpFrom, attendee: { email: recipient, name: details.name } }, "REQUEST", now) : undefined;
      Object.assign(attempt, { recipient, cc: copies.cc ? copies.cc.split(", ") : [], messageId });
      const result = await sendMail({ from: env.smtpFrom, to: recipient, ...copies, replyTo:settings.replyTo||undefined, messageId, subject:content.subject, text:content.text, html:content.html, ...(icalEvent ? { icalEvent } : {}), attachments: [...formPdf, ...files.map(file=>({filename:file.name,content:Buffer.from(file.data.split(",")[1],"base64"),contentType:file.data.slice(5,file.data.indexOf(";")),contentDisposition:"attachment" as const})),{ filename: "sugihara-logo.png", content: emailLogo, contentType: "image/png", cid: emailLogoCid, contentDisposition: "inline" }] });
      if (result.rejected?.length) throw new Error("Recipient rejected");
      await recordTrainingEmailEvent(db, job, attempt, "SENT");
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: recurring ? "PENDING" : "SENT", ...(recurring ? {dueAt:nextReminderAt(now),attempts:0} : {}), recipient, sentAt: new Date(), claimToken: null, lockedAt: null, lastError: null } });
      if (job.kind === "FOLLOW_UP") {
        // Never let this fail the delivered email (that would resend it); the sweep re-creates a missing reminder.
        const reminder = { dueAt: nextReminderAt(now), expiresAt: FOREVER, recipient };
        await db.trainingEmailJob.upsert({ where: { sessionId_employeeId_kind: { sessionId: job.sessionId, employeeId: job.employeeId, kind: "SUMMARY_REMINDER" } }, create: { sessionId: job.sessionId, employeeId: job.employeeId, kind: "SUMMARY_REMINDER", ...reminder }, update: { ...reminder, status: "PENDING", attempts: 0, claimToken: null, lockedAt: null, lastError: null } }).catch(() => console.error("Evaluation reminder could not be scheduled; it will be retried."));
      }
    } catch (error) {
      await recordTrainingEmailEvent(db, job, attempt, "FAILED", error instanceof Error ? error.message : "SMTP delivery failed.");
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: job.attempts >= 5 && !["SUMMARY_REMINDER","SUPERIOR_REVIEW"].includes(job.kind) ? "FAILED" : "PENDING", ...(["SUMMARY_REMINDER","SUPERIOR_REVIEW"].includes(job.kind) && job.attempts >= 5 ? {attempts:0} : {}), dueAt: new Date(Date.now() + Math.min(60, 2 ** job.attempts) * 60000), claimToken: null, lockedAt: null, lastError: "SMTP delivery failed. Check connection, sender permissions and provider limits." } });
    }
  }
}

// History must never change delivery state: a logging failure is reported but
// does not turn an accepted message into a retry (which would send a duplicate).
export async function recordTrainingEmailEvent(db: typeof prisma, job: { id: string; sessionId: string; employeeId: string; kind: string }, attempt: { recipient: string; cc: string[]; messageId: string | null }, outcome: "SENT" | "FAILED", error?: string) {
  try {
    await db.trainingEmailEvent.create({ data: { jobId: job.id, sessionId: job.sessionId, employeeId: job.employeeId, kind: job.kind, recipient: attempt.recipient, cc: attempt.cc, outcome, messageId: attempt.messageId, error: error?.slice(0, 500) ?? null } });
  } catch {
    console.error("Training email history could not be recorded. Apply the latest database update.");
  }
}

export const CALENDAR_CANCEL = "CALENDAR_CANCEL";
// Sent by training-material.ts, which has its own worker.
export const TRAINING_MATERIAL = "TRAINING_MATERIAL";
type Db = typeof prisma | Prisma.TransactionClient;

// Takes the training out of the Outlook calendar of everyone who was sent the
// invitation: the training was deleted, or `only` these people were removed from it.
// Training that has already ended is left alone.
export async function queueCalendarCancellations(db: Db, session: { id: string; dateStart: Date; dateEnd: Date | null }, now = new Date(), only?: string[]) {
  const ends = session.dateEnd ?? session.dateStart;
  if (ends <= now) return 0;
  const invited = await db.trainingEmailEvent.findMany({ where: { sessionId: session.id, kind: "INVITATION", outcome: "SENT", ...(only ? { employeeId: { in: only } } : {}) }, select: { employeeId: true, recipient: true }, orderBy: { createdAt: "desc" } });
  const people = [...new Map(invited.map(event => [event.employeeId, event.recipient])).entries()];
  for (const [employeeId, recipient] of people) {
    const job = { status: "PENDING", dueAt: now, expiresAt: ends, attempts: 0, sentAt: null, claimToken: null, lockedAt: null, lastError: null, recipient };
    await db.trainingEmailJob.upsert({ where: { sessionId_employeeId_kind: { sessionId: session.id, employeeId, kind: CALENDAR_CANCEL } }, create: { sessionId: session.id, employeeId, kind: CALENDAR_CANCEL, recipient, dueAt: now, expiresAt: ends }, update: job });
  }
  return people.length;
}

// A participant put back on the training keeps (or gets back) the calendar entry:
// a cancellation not yet sent is dropped, and one already sent is undone by
// sending the invitation again.
export async function reinstateCalendarInvite(db: Db, session: { id: string; dateStart: Date }, employeeId: string, now = new Date()) {
  await db.trainingEmailJob.updateMany({ where: { sessionId: session.id, employeeId, kind: CALENDAR_CANCEL, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError: "Participant was added back to the training." } });
  if (session.dateStart <= now) return;
  await db.trainingEmailJob.updateMany({ where: { sessionId: session.id, employeeId, kind: "INVITATION", status: "SENT" }, data: { status: "PENDING", dueAt: now, expiresAt: session.dateStart, attempts: 0, claimToken: null, lockedAt: null, lastError: null } });
}

// Training details changed (time, venue, title or trainer): everyone already invited
// gets the invitation again, which updates the entry in their calendar.
export async function refreshCalendarInvites(db: Db, session: { id: string; dateStart: Date }, now = new Date()) {
  if (session.dateStart <= now) return 0;
  const result = await db.trainingEmailJob.updateMany({ where: { sessionId: session.id, kind: "INVITATION", status: "SENT" }, data: { status: "PENDING", dueAt: now, expiresAt: session.dateStart, attempts: 0, claimToken: null, lockedAt: null, lastError: null } });
  return result.count;
}

export async function processCalendarCancellations(now = new Date(), db = prisma, sendMail: (message: SendMailOptions) => Promise<{ rejected?: unknown[] }> = message => transport.sendMail(message)) {
  if (!trainingEmailReady()) return;
  await db.trainingEmailJob.updateMany({ where: { kind: CALENDAR_CANCEL, status: { in: ["PENDING", "FAILED"] }, expiresAt: { lte: now } }, data: { status: "CANCELLED", lastError: "The training has already ended." } });
  const candidates = await db.trainingEmailJob.findMany({ where: { kind: CALENDAR_CANCEL, status: "PENDING", dueAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: 5 } }, orderBy: { dueAt: "asc" }, take: 50, select: { id: true } });
  for (const candidate of candidates) {
    const claimToken = randomUUID();
    const claimed = await db.trainingEmailJob.updateMany({ where: { id: candidate.id, kind: CALENDAR_CANCEL, status: "PENDING", dueAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: 5 } }, data: { status: "SENDING", claimToken, lockedAt: new Date(), attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    const job = await db.trainingEmailJob.findUniqueOrThrow({ where: { id: candidate.id }, include: { employee: true, session: { include: { course: true } } } });
    const owned = { id: job.id, status: "SENDING", claimToken };
    const attempt = { recipient: job.recipient, cc: [] as string[], messageId: `<training-${job.id}-${now.getTime()}@hr-digital.local>` };
    try {
      const session = job.session, name = job.employee.name || job.employee.employeeId;
      const reason = session.archivedAt ? "This training has been cancelled." : "You are no longer listed for this training.";
      const text = `Hello ${name},\n\n${reason} It has been removed from your calendar.\n\nTraining: ${session.course.name}\n\nContact Human Resources if you have any questions.`;
      const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
      const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937">${text.split("\n\n").map(part => `<p>${escape(part).replace(/\n/g, "<br>")}</p>`).join("")}</body></html>`;
      const icalEvent = isSendingMailbox(job.recipient, env.smtpFrom, env.smtpUser) ? undefined : calendarMailPart({ sessionId: session.id, employeeId: job.employeeId, title: session.course.name, start: session.dateStart, end: session.dateEnd, venue: session.venue, organizer: env.smtpFrom, attendee: { email: job.recipient, name } }, "CANCEL", now);
      const result = await sendMail({ from: env.smtpFrom, to: job.recipient, messageId: attempt.messageId, subject: `Cancelled: ${session.course.name}`.replace(/[\r\n]/g, " "), text, html, ...(icalEvent ? { icalEvent } : {}) });
      if (result.rejected?.length) throw new Error("Recipient rejected");
      await recordTrainingEmailEvent(db, job, attempt, "SENT");
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: "SENT", sentAt: new Date(), claimToken: null, lockedAt: null, lastError: null } });
    } catch (error) {
      await recordTrainingEmailEvent(db, job, attempt, "FAILED", error instanceof Error ? error.message : "SMTP delivery failed.");
      await db.trainingEmailJob.updateMany({ where: owned, data: { status: job.attempts >= 5 ? "FAILED" : "PENDING", dueAt: new Date(Date.now() + Math.min(60, 2 ** job.attempts) * 60000), claimToken: null, lockedAt: null, lastError: "SMTP delivery failed. Check connection, sender permissions and provider limits." } });
    }
  }
}

export function startTrainingEmailWorker() {
  if (!env.databaseUrl || !trainingEmailEnabled()) return () => {};
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await ensureDayReminders(); await ensureEvaluationEmails(); await ensureAbsenceNotices(); await processTrainingEmails(); await processCalendarCancellations(); } catch { console.error("Training email queue could not be processed. Check database connectivity and schema."); } finally { busy = false; } };
  const timer = setInterval(() => { void tick(); }, 60000); timer.unref(); void tick();
  return () => clearInterval(timer);
}
