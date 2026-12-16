import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";
import { prisma } from "./prisma.js";
import { emailState, REMOVED_BY_HR, resendTrainingInvitations, setParticipantRemoved, sortTrainings, summarizeTrainingEmails, trainingPhase } from "./training-email-tracker.js";

const now = new Date("2026-11-17T04:00Z");
const at = (iso: string) => new Date(iso);
const person = (employeeId: string, extra: Record<string, unknown> = {}) => ({ employeeId, status: "REQUIRED", checkedInAt: at("2026-11-10T01:00Z") as Date | null, summarySubmittedAt: null as Date | null, employee: { status: "ACTIVE", email: `${employeeId}@example.test` }, ...extra });
const job = (employeeId: string, kind: string, status: string, sentAt: Date | null = null) => ({ id: `${employeeId}-${kind}`, employeeId, kind, status, recipient: `${employeeId}@example.test`, dueAt: now, sentAt, lastError: null });

test("training phase follows the session dates", () => {
  assert.equal(trainingPhase({ dateStart: at("2026-11-18T01:00Z"), dateEnd: at("2026-11-18T09:00Z") }, now), "UPCOMING");
  assert.equal(trainingPhase({ dateStart: at("2026-11-17T01:00Z"), dateEnd: at("2026-11-17T09:00Z") }, now), "IN_PROGRESS");
  assert.equal(trainingPhase({ dateStart: at("2026-11-10T01:00Z"), dateEnd: at("2026-11-10T09:00Z") }, now), "FOLLOW_UP");
  assert.equal(trainingPhase({ dateStart: at("2026-11-16T01:00Z"), dateEnd: null }, now), "FOLLOW_UP");
});

test("email state treats recurring and stopped reminders by whether they were sent", () => {
  assert.equal(emailState({ status: "PENDING", sentAt: null }), "SCHEDULED");
  assert.equal(emailState({ status: "PENDING", sentAt: now }), "RECURRING");
  assert.equal(emailState({ status: "SENT", sentAt: now }), "SENT");
  assert.equal(emailState({ status: "FAILED", sentAt: null }), "FAILED");
  assert.equal(emailState({ status: "CANCELLED", sentAt: now }), "SENT");
  assert.equal(emailState({ status: "CANCELLED", sentAt: null }), "CANCELLED");
});

test("summary counts invitations, evaluations and failures per training", () => {
  const session = {
    dateStart: at("2026-11-10T01:00Z"), dateEnd: at("2026-11-10T09:00Z"),
    completions: [person("a", { summarySubmittedAt: now }), person("b"), person("c", { status: "ABSENT" }), person("d", { employee: { status: "ACTIVE", email: null } }), person("e", { checkedInAt: null }), person("f", { checkedInAt: null, status: "COMPLETED" })],
    emailJobs: [job("a", "INVITATION", "SENT", now), job("b", "INVITATION", "SENT", now), job("b", "SUMMARY_REMINDER", "PENDING", now), job("a", "SUMMARY_REMINDER", "CANCELLED"), job("b", "HOD_SUMMARY", "FAILED")]
  };
  const summary = summarizeTrainingEmails(session, 4, now);
  assert.equal(summary.phase, "FOLLOW_UP");
  assert.equal(summary.participants, 6); assert.equal(summary.withoutEmail, 1);
  // "e" never checked in, so no evaluation is expected; "f" was marked attended by HR.
  assert.deepEqual(summary.evaluations, { eligible: 4, submitted: 1, outstanding: 3 });
  assert.deepEqual(summary.byKind.INVITATION, { sent: 2, scheduled: 0, failed: 0, cancelled: 0 });
  assert.deepEqual(summary.byKind.SUMMARY_REMINDER, { sent: 1, scheduled: 0, failed: 0, cancelled: 1 });
  assert.equal(summary.emails.sent, 3); assert.equal(summary.emails.scheduled, 1); assert.equal(summary.emails.failed, 1); assert.equal(summary.emails.sends, 4);
  assert.equal(summary.emails.lastSentAt?.toISOString(), now.toISOString());
  // Evaluations are not outstanding before training ends.
  assert.equal(summarizeTrainingEmails({ ...session, dateStart: at("2026-11-20T01:00Z"), dateEnd: at("2026-11-20T09:00Z") }, 0, now).evaluations.outstanding, 0);
});

test("current training lists running first, then soonest upcoming, then latest follow-up", () => {
  const rows = [
    { id: "old", phase: "FOLLOW_UP" as const, dateStart: at("2026-11-01") }, { id: "recent", phase: "FOLLOW_UP" as const, dateStart: at("2026-11-12") },
    { id: "later", phase: "UPCOMING" as const, dateStart: at("2026-12-01") }, { id: "soon", phase: "UPCOMING" as const, dateStart: at("2026-11-20") },
    { id: "now", phase: "IN_PROGRESS" as const, dateStart: at("2026-11-17") }
  ];
  assert.deepEqual(sortTrainings(rows).map(row => row.id), ["now", "soon", "later", "recent", "old"]);
});

test("tracker routes return per-participant email status and only retry failed emails", async t => {
  const session = {
    id: "session-1", dateStart: at("2026-11-10T01:00Z"), dateEnd: at("2026-11-10T09:00Z"), venue: "Room A", trainerName: "Trainer", archivedAt: null,
    course: { name: "Forklift safety", code: "TRN-1", category: "Safety" },
    completions: [{ ...person("emp-1"), checkedInAt: null, reviewSubmittedAt: null, employee: { employeeId: "S001", name: "Aina", email: "aina@example.test", status: "ACTIVE", department: { name: "Production" } } }],
    emailJobs: [job("emp-1", "INVITATION", "SENT", now), job("emp-1", "FOLLOW_UP", "FAILED")]
  };
  const events = [{ id: "e1", jobId: "emp-1-INVITATION", employeeId: "emp-1", kind: "INVITATION", recipient: "aina@example.test", cc: [], outcome: "SENT", error: null, createdAt: now }];
  const originals = { findMany: prisma.trainingSession.findMany, findFirst: prisma.trainingSession.findFirst, groupBy: prisma.trainingEmailEvent.groupBy, events: prisma.trainingEmailEvent.findMany, retry: prisma.trainingEmailJob.updateMany };
  let retryWhere: any;
  (prisma.trainingSession as any).findMany = async () => [session];
  (prisma.trainingSession as any).findFirst = async ({ where }: any) => (where.id === session.id ? session : null);
  (prisma.trainingEmailEvent as any).groupBy = async () => [{ sessionId: "session-1", _count: 1 }];
  (prisma.trainingEmailEvent as any).findMany = async () => events;
  (prisma.trainingEmailJob as any).updateMany = async ({ where }: any) => { retryWhere ??= where; return { count: where.id === "emp-1-FOLLOW_UP" ? 1 : 0 }; };
  t.after(() => { Object.assign(prisma.trainingSession, { findMany: originals.findMany, findFirst: originals.findFirst }); Object.assign(prisma.trainingEmailEvent, { groupBy: originals.groupBy, findMany: originals.events }); prisma.trainingEmailJob.updateMany = originals.retry; });
  const server = createApp({ auth: false }).listen(0, "127.0.0.1"); await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api/training-email`;

  const list: any = await (await fetch(`${base}/trainings`)).json();
  assert.equal(list.trainings.length, 1); assert.equal(list.trainings[0].title, "Forklift safety"); assert.equal(list.trainings[0].emails.sends, 1); assert.equal(list.trainings[0].emails.failed, 1);
  assert.equal((await fetch(`${base}/trainings?scope=bad`)).status, 400);

  const detail: any = await (await fetch(`${base}/trainings/session-1`)).json();
  const [row] = detail.participants;
  assert.equal(row.name, "Aina"); assert.equal(row.department, "Production");
  assert.equal(row.emails.INVITATION.state, "SENT"); assert.equal(row.emails.INVITATION.sends, 1);
  assert.equal(row.emails.FOLLOW_UP.state, "FAILED"); assert.equal(row.history.length, 1);
  assert.equal((await fetch(`${base}/trainings/missing`)).status, 404);

  const { env } = await import("./env.js"); const old = { ...env };
  Object.assign(env, { emailTransport: "smtp", smtpHost: "", smtpUser: "" });
  t.after(() => { Object.assign(env, old); });
  assert.equal((await fetch(`${base}/jobs/emp-1-FOLLOW_UP/retry`, { method: "POST" })).status, 503);
  Object.assign(env, { smtpHost: "localhost" });
  const originalProcess = prisma.trainingEmailJob.findMany; (prisma.trainingEmailJob as any).findMany = async () => [];
  t.after(() => { prisma.trainingEmailJob.findMany = originalProcess; });
  assert.equal((await fetch(`${base}/jobs/emp-1-FOLLOW_UP/retry`, { method: "POST" })).status, 200);
  assert.equal(retryWhere.status, "FAILED");
  assert.equal((await fetch(`${base}/jobs/emp-1-INVITATION/retry`, { method: "POST" })).status, 409);
});

test("HR can remove a participant from a training to stop their emails, and restore them", async () => {
  const record = { id: "c1", status: "COMPLETED", checkedInAt: now as Date | null, session: { dateStart: at("2026-11-10T01:00Z"), dateEnd: at("2026-11-10T09:00Z") } };
  const calls: any[] = [];
  const tx = {
    trainingCompletion: { findFirst: async () => ({ ...record }), update: async ({ data }: any) => { record.status = data.status; calls.push(["status", data.status]); } },
    trainingEmailJob: { updateMany: async (args: any) => { calls.push(["jobs", args]); return { count: 2 }; } }
  };
  const db = { $transaction: (fn: any) => fn(tx) } as any;

  assert.deepEqual(await setParticipantRemoved("s1", "e1", true, db), { removed: true, cancelled: 2 });
  assert.equal(record.status, "NOT_REQUIRED");
  const cancel = calls.find(call => call[0] === "jobs")[1];
  assert.deepEqual(cancel.where, { sessionId: "s1", employeeId: "e1", status: { in: ["PENDING", "SENDING", "FAILED"] } });
  assert.equal(cancel.data.status, "CANCELLED"); assert.equal(cancel.data.lastError, REMOVED_BY_HR);
  await assert.rejects(setParticipantRemoved("s1", "e1", true, db), /already excluded/);

  calls.length = 0;
  assert.deepEqual(await setParticipantRemoved("s1", "e1", false, db), { removed: false, reopened: 2 });
  assert.equal(record.status, "COMPLETED");
  const reopen = calls.find(call => call[0] === "jobs")[1];
  assert.equal(reopen.where.lastError, REMOVED_BY_HR); assert.deepEqual(reopen.where.kind, { in: ["INVITATION", "REMINDER", "HOD_SUMMARY", "SUPERIOR_REVIEW", "ABSENCE_NOTICE"] });

});

test("HR re-sends the invitation for upcoming training, to everyone or one person", async () => {
  const session = { id: "s1", dateStart: at("2026-11-20T01:00Z") };
  const records = [
    { sessionId: "s1", employeeId: "e1", status: "REQUIRED", employee: { status: "ACTIVE", email: " E1@Example.test " } },
    { sessionId: "s1", employeeId: "e2", status: "COMPLETED", employee: { status: "ACTIVE", email: "e2@example.test" } },
    { sessionId: "s1", employeeId: "e3", status: "REQUIRED", employee: { status: "ACTIVE", email: null } },
    { sessionId: "s1", employeeId: "e4", status: "NOT_REQUIRED", employee: { status: "ACTIVE", email: "e4@example.test" } }
  ];
  const updates: any[] = [], creates: any[] = [];
  const tx: any = {
    trainingSession: { findFirst: async () => session },
    trainingCompletion: { findMany: async ({ where }: any) => records.filter(row => !where.employeeId || (where.employeeId.in ? where.employeeId.in.includes(row.employeeId) : row.employeeId === where.employeeId)) },
    trainingEmailJob: {
      updateMany: async (args: any) => { updates.push(args); return { count: 1 }; }, createMany: async (args: any) => { creates.push(...args.data); return { count: 0 }; },
      // e1 and e2 hold an invitation; only e2 already has the training-day reminder.
      findMany: async ({ where }: any) => where.kind === "INVITATION" ? ["e1", "e2"].map(employeeId => ({ sessionId: "s1", employeeId, session })) : [{ sessionId: "s1", employeeId: "e2" }]
    }
  };
  const db = { $transaction: (fn: any) => fn(tx) } as any;

  assert.deepEqual(await resendTrainingInvitations("s1", undefined, now, db), { queued: 2, skipped: 1 });
  assert.deepEqual(updates.map(u => u.where.employeeId), ["e1", "e2"]);
  assert.deepEqual(updates[0].where, { sessionId: "s1", employeeId: "e1", kind: "INVITATION", status: { not: "SENDING" } });
  assert.equal(updates[0].data.status, "PENDING"); assert.equal(updates[0].data.dueAt, now); assert.equal(updates[0].data.expiresAt, session.dateStart);
  assert.equal(updates[0].data.recipient, "e1@example.test"); assert.equal(updates[0].data.sentAt, null);
  assert.equal(creates.filter(job => job.kind === "INVITATION").length, 2, "people never invited get one too");
  const reminders = creates.filter(job => job.kind === "REMINDER");
  assert.deepEqual(reminders.map(job => job.employeeId), ["e1"], "a late invitation also gets the day reminder");
  assert.equal(reminders[0].dueAt.toISOString(), "2026-11-20T00:00:00.000Z"); assert.equal(reminders[0].recipient, "e1@example.test");

  updates.length = 0;
  assert.deepEqual(await resendTrainingInvitations("s1", "e2", now, db), { queued: 1, skipped: 0 });
  assert.deepEqual(updates.map(u => u.where.employeeId), ["e2"]);
  await assert.rejects(resendTrainingInvitations("s1", "e3", now, db), /no valid email address/);
  await assert.rejects(resendTrainingInvitations("s1", undefined, at("2026-11-20T01:00Z"), db), /before the training starts/);
});
