import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { evaluationOpensAt } from "./training-evaluation.js";

export class AttendanceError extends Error { constructor(public status: number, message: string) { super(message); } }
export const attendanceTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/, "Attendance link is invalid.");
export const checkInSchema = z.object({ employeeId: z.string().trim().min(1).max(100), name: z.string().trim().min(2).max(200), confirmed: z.literal(true) });
export const normalizeAttendanceName = (name: string) => name.normalize("NFKC").toLocaleUpperCase("en").replace(/[\p{P}\p{Z}\s]+/gu, " ").trim();
export function attendanceWindow(session: { dateStart: Date; dateEnd: Date | null }) {
  if (!session.dateEnd || session.dateEnd <= session.dateStart) throw new AttendanceError(400, "Set a valid training end time before enabling QR attendance.");
  return { opensAt: new Date(session.dateStart.getTime() - 30 * 60000), closesAt: new Date(session.dateEnd.getTime() + 2 * 3600000) };
}
const MALAYSIA_OFFSET = 8 * 3600000, DAY = 86400000;
/** Calendar days a training covers in Malaysia time: 1 for a same-day session. */
export const trainingDayCount = (start: Date, end: Date) => Math.max(1, Math.floor((end.getTime() + MALAYSIA_OFFSET) / DAY) - Math.floor((start.getTime() + MALAYSIA_OFFSET) / DAY) + 1);
/** Training hours: a multi-day session counts its daily start-to-end time once per day, not the overnight gaps. */
export const sessionHours = (start: Date, end: Date) => {
  const days = trainingDayCount(start, end);
  const daily = (end.getTime() + MALAYSIA_OFFSET) % DAY - (start.getTime() + MALAYSIA_OFFSET) % DAY;
  const ms = days > 1 && daily > 0 ? daily * days : end.getTime() - start.getTime();
  return Math.round(ms / 36000) / 100;
};
const publicBase = () => process.env.ATTENDANCE_BASE_URL?.trim() || (env.nodeEnv === "production" ? env.clientOrigin : `http://localhost:${env.port}`);
export const attendanceUrl = (token: string) => new URL(`/attendance/${token}`, publicBase()).toString();
export const evaluationEntryUrl = (detailsToken: string) => new URL(`/training/evaluate/${detailsToken}`, publicBase()).toString();
export const isInternalTraining = (method: string) => /internal|ojt|on.the.job/i.test(method);

export async function getAttendance(sessionId: string) {
  const session = await prisma.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null }, include: { course: true, completions: { include: { employee: { include: { department: true } } }, orderBy: { employee: { employeeId: "asc" } } } } });
  if (!session) throw new AttendanceError(404, "Training was not found.");
  const window = session.dateEnd ? attendanceWindow(session) : null;
  return { id: session.id, title: session.course.name, dateStart: session.dateStart, dateEnd: session.dateEnd, enabled: session.attendanceEnabled,
    url: session.attendanceEnabled && session.attendanceToken ? attendanceUrl(session.attendanceToken) : null, ...window,
    evaluationUrl: session.dateEnd ? evaluationEntryUrl(session.detailsToken) : null, evaluationOpensAt: session.dateEnd ? evaluationOpensAt(session.dateEnd, session.evaluationOpenedAt) : null, evaluationOpenedEarly: !!session.evaluationOpenedAt,
    participants: session.completions.map(record => ({ id: record.id, employeeId: record.employee.employeeId, name: record.employee.name || record.employee.employeeId, department: record.employee.department.name, checkedInAt: record.checkedInAt, source: record.attendanceSource, status: record.status, hours: record.hours,
      hasEmail: !!record.employee.email?.trim(), evaluationSubmittedAt: record.summarySubmittedAt ?? null, evaluationStarted: !record.summarySubmittedAt && evaluationStarted(record) })) };
}

/** Saved a draft of their evaluation but not sent it yet. */
const evaluationStarted = (record: { summaryLearning: string | null; summaryApplication: string | null; summaryNotes: string | null; evaluation: unknown }) =>
  !!(record.summaryLearning?.trim() || record.summaryApplication?.trim() || record.summaryNotes?.trim()
    || (record.evaluation && typeof record.evaluation === "object" && Object.values(record.evaluation as Record<string, unknown>).some(value => typeof value === "string" ? value.trim() : value != null)));

/** HR's "Open evaluation now": opens the form, the evaluation QR and the emails straight away. Repeat calls keep the first time. */
export async function openEvaluationNow(sessionId: string, now = new Date()) {
  const session = await prisma.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null } });
  if (!session) throw new AttendanceError(404, "Training was not found.");
  if (!session.dateEnd) throw new AttendanceError(400, "Set an end time for this training before opening its evaluation.");
  if (!session.evaluationOpenedAt && evaluationOpensAt(session.dateEnd) > now)
    await prisma.trainingSession.updateMany({ where: { id: sessionId, archivedAt: null, evaluationOpenedAt: null }, data: { evaluationOpenedAt: now } });
  return getAttendance(sessionId);
}

export async function enableAttendance(sessionId: string, rotate = false) {
  await prisma.$transaction(async tx => {
    const session = await tx.trainingSession.findFirst({ where: { id: sessionId, archivedAt: null } });
    if (!session) throw new AttendanceError(404, "Training was not found.");
    attendanceWindow(session);
    if (!session.attendanceEnabled || !session.attendanceToken || rotate) await tx.trainingSession.update({ where: { id: sessionId, archivedAt: null }, data: { attendanceEnabled: true, attendanceToken: randomBytes(24).toString("base64url") } });
  });
  return getAttendance(sessionId);
}

export async function publicAttendanceSession(token: string, now = new Date()) {
  if (!attendanceTokenSchema.safeParse(token).success) throw new AttendanceError(404, "Attendance link is invalid or closed. Please ask HR for the current QR code.");
  const session = await prisma.trainingSession.findFirst({ where: { attendanceToken: token, attendanceEnabled: true, archivedAt: null }, include: { course: true } });
  if (!session) throw new AttendanceError(404, "Attendance link is invalid or closed. Please ask HR for the current QR code.");
  const window = attendanceWindow(session);
  if (now > window.closesAt) throw new AttendanceError(410, "Attendance has closed for this training. Please contact HR if your attendance is missing.");
  return { session, ...window };
}

export async function registerAttendance(token: string, input: z.infer<typeof checkInSchema>, now = new Date()) {
  const { session, opensAt } = await publicAttendanceSession(token, now);
  if (now < opensAt) throw new AttendanceError(409, "Check-in opens 30 minutes before training starts. Please scan again then.");
  return prisma.$transaction(async tx => {
    const record = await tx.trainingCompletion.findFirst({ where: { sessionId: session.id, employee: { employeeId: { equals: input.employeeId, mode: "insensitive" }, status: "ACTIVE" } }, include: { employee: true } });
    if (!record || !record.employee.name || normalizeAttendanceName(record.employee.name) !== normalizeAttendanceName(input.name)) throw new AttendanceError(400, "Employee ID and name must match a participant selected for this training. Please check your details or contact HR.");
    if (!["REQUIRED", "COMPLETED"].includes(record.status)) throw new AttendanceError(409, "Please ask HR to review your attendance status for this training.");
    if (record.checkedInAt) return { message: "Your attendance is already received.", checkedInAt: record.checkedInAt, name: record.employee.name, training: session.course.name };
    const ended = session.dateEnd! <= now && record.status === "REQUIRED";
    const result = await tx.trainingCompletion.updateMany({ where: { id: record.id, checkedInAt: null, status: { in: ["REQUIRED", "COMPLETED"] }, employee: { status: "ACTIVE" }, session: { archivedAt: null, attendanceEnabled: true, attendanceToken: token, dateStart: { lte: new Date(now.getTime() + 30 * 60000) }, dateEnd: { gte: new Date(now.getTime() - 2 * 3600000) } } }, data: { checkedInAt: now, attendanceSource: "QR", ...(ended ? { status: "COMPLETED", hours: sessionHours(session.dateStart, session.dateEnd!), completedAt: session.dateEnd } : {}) } });
    if (!result.count) {
      const saved = await tx.trainingCompletion.findUnique({ where: { id: record.id } });
      if (saved?.checkedInAt) return { message: "Your attendance is already received.", checkedInAt: saved.checkedInAt, name: record.employee.name, training: session.course.name };
      throw new AttendanceError(409, "This attendance link has changed. Please scan the latest QR code from HR.");
    }
    return { message: "Attendance received. Thank you!", checkedInAt: now, name: record.employee.name, training: session.course.name };
  });
}

export async function finalizeTrainingAttendance(now = new Date()) {
  const sessions = await prisma.trainingSession.findMany({ where: { archivedAt: null, dateEnd: { lte: now }, completions: { some: { checkedInAt: { not: null }, status: "REQUIRED" } } }, select: { id: true, dateStart: true, dateEnd: true } });
  for (const session of sessions) {
    if (!session.dateEnd || session.dateEnd <= session.dateStart) continue;
    await prisma.trainingCompletion.updateMany({ where: { sessionId: session.id, checkedInAt: { not: null }, status: "REQUIRED", session: { archivedAt: null } }, data: { status: "COMPLETED", completedAt: session.dateEnd, hours: sessionHours(session.dateStart, session.dateEnd) } });
  }
}

export function startAttendanceWorker() {
  if (!env.databaseUrl) return;
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await finalizeTrainingAttendance(); } catch { console.error("Training attendance could not be finalized. Check database connectivity and schema."); } finally { busy = false; } };
  const timer = setInterval(() => { void tick(); }, 60000); timer.unref(); void tick();
}

// Check-in helper for the guest form: once someone has typed at least three
// characters of an employee ID, offer the matching people on this training's
// list only, so they can pick their own name instead of retyping it.
export const participantLookupSchema = z.string().trim().min(3).max(100);
export async function lookupAttendanceParticipants(token: string, query: string, now = new Date()) {
  const { session, opensAt } = await publicAttendanceSession(token, now);
  if (now < opensAt) throw new AttendanceError(409, "Check-in opens 30 minutes before training starts.");
  return { matches: await participantsByIdPrefix(session.id, query) };
}

/** Up to six people on a training's list whose employee ID starts with `query` (at least 3 characters). */
export async function participantsByIdPrefix(sessionId: string, query: string) {
  const prefix = participantLookupSchema.parse(query).toLocaleUpperCase("en");
  const records = await prisma.trainingCompletion.findMany({ where: { sessionId }, include: { employee: true } });
  return records
    .filter(record => ["REQUIRED", "COMPLETED"].includes(record.status) && record.employee.status === "ACTIVE" && record.employee.name && record.employee.employeeId.toLocaleUpperCase("en").startsWith(prefix))
    .sort((a, b) => a.employee.employeeId.localeCompare(b.employee.employeeId))
    .slice(0, 6)
    .map(record => ({ employeeId: record.employee.employeeId, name: record.employee.name!, checkedIn: !!record.checkedInAt, submitted: !!record.summarySubmittedAt }));
}

/** The participant record for an employee ID + name pair, or a 400 that doesn't say which part was wrong. */
export async function matchedParticipant(sessionId: string, employeeId: string, name: string) {
  const record = await prisma.trainingCompletion.findFirst({ where: { sessionId, employee: { employeeId: { equals: employeeId, mode: "insensitive" }, status: "ACTIVE" } }, include: { employee: true } });
  if (!record || !record.employee.name || normalizeAttendanceName(record.employee.name) !== normalizeAttendanceName(name)) throw new AttendanceError(400, "Employee ID and name must match a participant selected for this training. Please check your details or contact HR.");
  if (!["REQUIRED", "COMPLETED"].includes(record.status)) throw new AttendanceError(409, "Please ask HR to review your status for this training.");
  return record;
}

/**
 * HR records someone as attended, for training that has started, including training
 * that ended long ago (people who forgot to scan, or paper sign-in sheets). A finished
 * training also gets its hours, as a QR check-in would. Their evaluation email follows
 * on the next sweep, and a pending absence notice is cancelled.
 */
export async function hrCheckIn(sessionId: string, completionId: string, now = new Date(), db = prisma) {
  const record = await db.trainingCompletion.findFirst({ where: { id: completionId, sessionId, session: { archivedAt: null } }, include: { session: true, employee: true } });
  if (!record) throw new AttendanceError(404, "This participant is not on this training.");
  if (!["REQUIRED", "COMPLETED"].includes(record.status)) throw new AttendanceError(409, "This participant is excluded from this training. Restore them before checking them in.");
  const { dateStart, dateEnd } = record.session;
  if (now < new Date(dateStart.getTime() - 30 * 60000)) throw new AttendanceError(409, "Check-in opens 30 minutes before the training starts.");
  if (record.checkedInAt) return { checkedInAt: record.checkedInAt, source: record.attendanceSource };
  const ended = !!dateEnd && dateEnd > dateStart && dateEnd <= now;
  await db.trainingCompletion.updateMany({ where: { id: record.id, checkedInAt: null }, data: { checkedInAt: now, attendanceSource: "HR", ...(ended && record.status === "REQUIRED" ? { status: "COMPLETED", hours: sessionHours(dateStart, dateEnd!), completedAt: dateEnd } : {}) } });
  return { checkedInAt: now, source: "HR" };
}

/** Undoes a check-in HR recorded by mistake. QR check-ins are the participant's own and stay. */
export async function undoHrCheckIn(sessionId: string, completionId: string, db = prisma) {
  const record = await db.trainingCompletion.findFirst({ where: { id: completionId, sessionId, session: { archivedAt: null } } });
  if (!record) throw new AttendanceError(404, "This participant is not on this training.");
  if (!record.checkedInAt) return { checkedInAt: null };
  if (record.attendanceSource !== "HR") throw new AttendanceError(409, "Only check-ins recorded by HR can be undone. This person checked in with the QR code.");
  await db.trainingCompletion.updateMany({ where: { id: record.id, attendanceSource: "HR" }, data: { checkedInAt: null, attendanceSource: null, ...(record.status === "COMPLETED" ? { status: "REQUIRED", hours: 0, completedAt: null } : {}) } });
  return { checkedInAt: null };
}
