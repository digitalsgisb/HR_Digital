import test from "node:test";
import assert from "node:assert/strict";
import { addTrainingParticipants, updateTrainingDetails } from "./training-manage.js";
import { REMOVED_BY_HR } from "./training-email-tracker.js";

const now = new Date("2026-12-02T02:00Z");
const details = { title: "Forklift safety", category: "Safety" as const, dateStart: "2026-12-10T01:00:00.000Z", dateEnd: "2026-12-10T09:00:00.000Z", trainerName: "Ahmad", venue: "Hall A", capacity: 10, deliveryMethod: "Instructor-led", notes: "" };

function fakeDb(state: { session: any; completions: any[]; jobs: any[]; activeEmployees?: number }) {
  const calls: any[] = [];
  const matches = (row: any, where: any): boolean => Object.entries(where).every(([key, value]: [string, any]): boolean => {
    if (key === "NOT") return !matches(row, value);
    if (value && typeof value === "object" && "in" in value) return value.in.includes(row[key]);
    if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
    return row[key] === value;
  });
  const tx: any = {
    trainingSession: { findFirst: async () => state.session, update: async ({ data }: any) => { Object.assign(state.session, data); calls.push(["session", data]); } },
    trainingCourse: { findFirst: async () => null, create: async ({ data }: any) => { calls.push(["course", data]); return { id: "new-course", ...data }; } },
    employee: { count: async ({ where }: any) => state.activeEmployees ?? where.id.in.length },
    trainingCompletion: {
      count: async ({ where }: any) => state.completions.filter(row => matches(row, { status: where.status })).length,
      findMany: async ({ where }: any) => state.completions.filter(row => row.sessionId === where.sessionId && (!where.employeeId || where.employeeId.in.includes(row.employeeId))).map(row => ({ ...row, employee: { status: "ACTIVE", email: `${row.employeeId}@example.test` } })),
      createMany: async ({ data }: any) => { state.completions.push(...data); calls.push(["create", data]); return { count: data.length }; },
      update: async ({ where, data }: any) => { Object.assign(state.completions.find(row => row.id === where.id), data); }
    },
    trainingEmailJob: {
      findMany: async ({ where }: any) => state.jobs.filter(row => matches(row, where)),
      updateMany: async ({ where, data }: any) => { const rows = state.jobs.filter(row => matches(row, where)); rows.forEach(row => Object.assign(row, data)); calls.push(["jobs", where, data]); return { count: rows.length }; },
      createMany: async ({ data }: any) => { const fresh = data.filter((row: any) => !state.jobs.some(job => job.employeeId === row.employeeId && job.kind === row.kind)); state.jobs.push(...fresh.map((row: any) => ({ ...row, status: "PENDING" }))); return { count: fresh.length }; }
    }
  };
  return { db: { $transaction: (fn: any) => fn(tx) } as any, calls, state };
}

test("HR edits a training; a new start time re-invites people and a too-small capacity is refused", async () => {
  const { db, state, calls } = fakeDb({
    session: { id: "s1", dateStart: new Date("2026-12-08T01:00Z"), dateEnd: new Date("2026-12-08T09:00Z"), capacity: 10, course: { id: "c1", name: "Forklift safety", category: "Safety" } },
    completions: [{ id: "r1", sessionId: "s1", employeeId: "e1", status: "REQUIRED" }, { id: "r2", sessionId: "s1", employeeId: "e2", status: "REQUIRED" }],
    jobs: [{ sessionId: "s1", employeeId: "e1", kind: "INVITATION", status: "SENT", sentAt: new Date("2026-12-01T01:00Z"), lastError: null }, { sessionId: "s1", employeeId: "e1", kind: "REMINDER", status: "PENDING", sentAt: null, lastError: null }]
  });
  assert.deepEqual(await updateTrainingDetails("s1", details, now, db), { saved: true, reinvited: 1 });
  assert.equal(state.session.dateStart.toISOString(), details.dateStart);
  assert.equal(calls.some(call => call[0] === "course"), false, "same title and category keeps the course");
  const invitation = state.jobs.find(job => job.kind === "INVITATION");
  assert.equal(invitation.status, "PENDING"); assert.equal(invitation.sentAt, null);
  assert.equal(state.jobs.filter(job => job.employeeId === "e2").length, 0, "someone never invited stays uninvited");

  await updateTrainingDetails("s1", { ...details, title: "Forklift refresher" }, now, db);
  assert.equal(state.session.courseId, "new-course");
  await assert.rejects(updateTrainingDetails("s1", { ...details, capacity: 1 }, now, db), /can't be lower than the 2 people/);
});

test("HR adds people, restores removed ones, and is stopped at capacity", async () => {
  const { db, state } = fakeDb({
    session: { id: "s1", dateStart: new Date("2026-12-10T01:00Z"), dateEnd: new Date("2026-12-10T09:00Z"), capacity: 3 },
    completions: [{ id: "r1", sessionId: "s1", employeeId: "e1", status: "REQUIRED" }, { id: "r2", sessionId: "s1", employeeId: "e2", status: "NOT_REQUIRED", checkedInAt: null }],
    jobs: [{ sessionId: "s1", employeeId: "e2", kind: "INVITATION", status: "CANCELLED", lastError: REMOVED_BY_HR }]
  });
  assert.deepEqual(await addTrainingParticipants("s1", ["e2", "e3"], true, now, db), { added: 2, invited: 1 });
  assert.equal(state.completions.find(row => row.employeeId === "e2").status, "REQUIRED");
  assert.equal(state.jobs.find(job => job.employeeId === "e2").status, "PENDING");
  assert.ok(state.jobs.some(job => job.employeeId === "e3" && job.kind === "INVITATION"));
  await assert.rejects(addTrainingParticipants("s1", ["e4"], true, now, db), /training is full/);
});
