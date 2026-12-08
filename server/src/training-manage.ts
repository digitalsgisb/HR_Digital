import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { prisma } from "./prisma.js";
import { processTrainingEmails, queueTrainingEmails, refreshCalendarInvites, reinstateCalendarInvite } from "./training-email.js";
import { eligibleTrainingEmailRecipient, trainingEmailSchedule } from "./training-email-schedule.js";
import { REMOVED_BY_HR, restorableKinds } from "./training-email-tracker.js";

class HttpError extends Error { constructor(public readonly status: number, message: string) { super(message); } }
const asyncHandler = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
const param = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value ?? "");
const activeStatuses = ["PENDING", "SENDING", "FAILED"];
const inTraining: Array<"REQUIRED" | "COMPLETED"> = ["REQUIRED", "COMPLETED"];

export const trainingDetailsSchema = z.object({
  title: z.string().trim().min(1, "Enter the training title.").max(300), category: z.enum(["Compliance", "Safety", "System", "Development"]),
  dateStart: z.string().datetime(), dateEnd: z.string().datetime(),
  trainerName: z.string().trim().min(1, "Enter the trainer.").max(300), venue: z.string().trim().min(1, "Enter the venue.").max(300),
  capacity: z.number().int().min(1).max(5000), deliveryMethod: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(20000).optional().nullable()
}).refine(value => new Date(value.dateEnd) > new Date(value.dateStart), "End time must be after start time.");

type Db = typeof prisma;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

export async function updateTrainingDetails(id: string, input: z.infer<typeof trainingDetailsSchema>, now = new Date(), db: Db = prisma) {
  return db.$transaction(async tx => {
    const existing = await tx.trainingSession.findFirst({ where: { id, archivedAt: null }, include: { course: true } });
    if (!existing) throw new HttpError(404, "Training was not found.");
    const people = await tx.trainingCompletion.count({ where: { sessionId: id, status: { in: inTraining } } });
    if (input.capacity < people) throw new HttpError(409, `Capacity can't be lower than the ${people} people in this training. Remove people first, or keep the capacity at ${people} or more.`);
    const start = new Date(input.dateStart), end = new Date(input.dateEnd);
    const startChanged = existing.dateStart.getTime() !== start.getTime();
    const endChanged = existing.dateEnd?.getTime() !== end.getTime();
    // Courses are shared by name and category, like a new plan.
    const sameCourse = existing.course.name === input.title && (existing.course.category ?? "") === input.category;
    const course = sameCourse ? existing.course : await tx.trainingCourse.findFirst({ where: { name: input.title, category: input.category, status: "ACTIVE" } })
      ?? await tx.trainingCourse.create({ data: { code: `TRN-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`, name: input.title, category: input.category } });
    // Anything shown in the Outlook calendar entry changed: re-send the invitation so it updates.
    const calendarChanged = endChanged || existing.venue !== input.venue || existing.trainerName !== input.trainerName || existing.course.name !== input.title;
    await tx.trainingSession.update({ where: { id }, data: { courseId: course.id, dateStart: start, dateEnd: end, trainerName: input.trainerName, venue: input.venue, capacity: input.capacity, deliveryMethod: input.deliveryMethod, notes: input.notes || null } });
    const reinvited = startChanged ? await rescheduleInvitations(tx, id, start, now) : calendarChanged ? await refreshCalendarInvites(tx, { id, dateStart: start }, now) : 0;
    // Evaluation emails not yet sent are re-created at the new end time by the worker.
    if (startChanged || endChanged) await tx.trainingEmailJob.updateMany({ where: { sessionId: id, kind: { in: ["FOLLOW_UP", "SUMMARY_REMINDER"] }, sentAt: null, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CANCELLED", lastError: "Training date changed." } });
    return { saved: true, reinvited };
  });
}

// Everyone who was going to be (or was) invited gets an invitation and reminder for
// the new time. A plan saved without invitations stays without them.
async function rescheduleInvitations(tx: Tx, sessionId: string, start: Date, now: Date) {
  const invited = await tx.trainingEmailJob.findMany({ where: { sessionId, kind: "INVITATION", NOT: { lastError: REMOVED_BY_HR } }, select: { employeeId: true } });
  if (!invited.length) return 0;
  const records = await tx.trainingCompletion.findMany({ where: { sessionId, employeeId: { in: invited.map(job => job.employeeId) } }, include: { employee: true } });
  const people = records.filter(record => eligibleTrainingEmailRecipient(record.employee, record.status));
  const ids = people.map(record => record.employeeId);
  const schedule = trainingEmailSchedule(start, now);
  for (const kind of ["INVITATION", "REMINDER"] as const) {
    const job = schedule.find(item => item.kind === kind);
    if (!job) { await tx.trainingEmailJob.updateMany({ where: { sessionId, kind, status: { in: activeStatuses } }, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError: "Training time changed." } }); continue; }
    await tx.trainingEmailJob.updateMany({ where: { sessionId, kind, employeeId: { in: ids }, status: { not: "SENDING" } }, data: { status: "PENDING", dueAt: job.dueAt, expiresAt: job.expiresAt, attempts: 0, sentAt: null, claimToken: null, lockedAt: null, lastError: null } });
    await tx.trainingEmailJob.createMany({ data: people.map(record => ({ sessionId, employeeId: record.employeeId, kind, dueAt: job.dueAt, expiresAt: job.expiresAt, recipient: record.employee.email!.trim().toLowerCase() })), skipDuplicates: true });
  }
  return schedule.length ? ids.length : 0;
}

export async function addTrainingParticipants(id: string, employeeIds: string[], notify: boolean, now = new Date(), db: Db = prisma) {
  return db.$transaction(async tx => {
    const session = await tx.trainingSession.findFirst({ where: { id, archivedAt: null } });
    if (!session) throw new HttpError(404, "Training was not found.");
    const ids = [...new Set(employeeIds)];
    if (await tx.employee.count({ where: { id: { in: ids }, status: "ACTIVE" } }) !== ids.length) throw new HttpError(400, "Some of these people are no longer active. Refresh and choose again.");
    const existing = await tx.trainingCompletion.findMany({ where: { sessionId: id, employeeId: { in: ids } } });
    const restoring = existing.filter(record => !(inTraining as string[]).includes(record.status));
    const fresh = ids.filter(employeeId => !existing.some(record => record.employeeId === employeeId));
    const people = await tx.trainingCompletion.count({ where: { sessionId: id, status: { in: inTraining } } });
    const seats = (session.capacity ?? Infinity) - people;
    const adding = fresh.length + restoring.length;
    if (adding > seats) throw new HttpError(409, seats > 0 ? `Only ${seats} ${seats === 1 ? "seat is" : "seats are"} left. Raise the capacity in Details, or add fewer people.` : "This training is full. Raise the capacity in Details first.");
    if (fresh.length) await tx.trainingCompletion.createMany({ data: fresh.map(employeeId => ({ sessionId: id, employeeId, status: "REQUIRED" as const })), skipDuplicates: true });
    for (const record of restoring) {
      await tx.trainingCompletion.update({ where: { id: record.id }, data: { status: record.checkedInAt ? "COMPLETED" : "REQUIRED" } });
      await tx.trainingEmailJob.updateMany({ where: { sessionId: id, employeeId: record.employeeId, kind: { in: restorableKinds }, status: "CANCELLED", lastError: REMOVED_BY_HR }, data: { status: "PENDING", attempts: 0, lastError: null } });
      await reinstateCalendarInvite(tx, session, record.employeeId, now);
    }
    const invited = notify && fresh.length ? (await queueTrainingEmails(tx, session, true, now, fresh)).recipients : 0;
    return { added: adding, invited: session.dateStart > now ? invited : 0 };
  });
}

export function createTrainingManageRouter() {
  const router = Router();
  router.patch("/training-sessions/:id/details", asyncHandler(async (req, res) => {
    res.json(await updateTrainingDetails(param(req.params.id), trainingDetailsSchema.parse(req.body)));
    void processTrainingEmails().catch(() => {});
  }));
  router.post("/training-sessions/:id/participants", asyncHandler(async (req, res) => {
    const input = z.object({ employeeIds: z.array(z.string().trim().min(1)).min(1, "Choose at least one person.").max(5000), notify: z.boolean().default(true) }).parse(req.body);
    res.json(await addTrainingParticipants(param(req.params.id), input.employeeIds, input.notify));
    void processTrainingEmails().catch(() => {});
  }));
  return router;
}
