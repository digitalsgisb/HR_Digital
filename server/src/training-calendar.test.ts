import test from "node:test";
import assert from "node:assert/strict";
import { calendarSequence, isSendingMailbox, mailboxAddress, trainingCalendarInvite } from "./training-calendar.js";
import { env } from "./env.js";
import { CALENDAR_CANCEL, processCalendarCancellations, queueCalendarCancellations, refreshCalendarInvites, reinstateCalendarInvite } from "./training-email.js";
import { updateTrainingDetails } from "./training-manage.js";

const now = new Date("2026-12-02T02:00Z");
const event = { sessionId: "s1", employeeId: "e1", title: "Forklift safety", start: new Date("2026-12-10T01:00Z"), end: new Date("2026-12-10T09:00Z"), venue: "Hall A", trainer: "Ahmad", organizer: "HR Digital <hr@example.test>", attendee: { email: "Person@Example.test", name: "Siti" } };
const unfold = (ics: string) => ics.replace(/\r\n /g, "");

test("meeting request is a valid Outlook invitation for one participant", () => {
  const ics = trainingCalendarInvite(event, "REQUEST", now);
  assert.ok(ics.endsWith("\r\n")); assert.doesNotMatch(ics, /[^\r]\n/, "CRLF line endings only");
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, `folded: ${line}`);
  const body = unfold(ics);
  assert.match(body, /^METHOD:REQUEST$/m);
  assert.match(body, /^UID:training-s1-e1@hr-digital\.local$/m);
  assert.match(body, /^DTSTART:20261210T010000Z$/m); assert.match(body, /^DTEND:20261210T090000Z$/m);
  assert.doesNotMatch(body, /RRULE/);
  assert.match(body, /^ORGANIZER;CN="HR Digital":mailto:hr@example\.test$/m);
  assert.match(body, /^ATTENDEE;CN="Siti";.*RSVP=TRUE:mailto:person@example\.test$/m);
  assert.match(body, /^LOCATION:Hall A$/m); assert.match(body, /^STATUS:CONFIRMED$/m); assert.match(body, /TRIGGER:-PT30M/);
});

test("multi-day training repeats daily; text is escaped and long lines are folded", () => {
  const ics = unfold(trainingCalendarInvite({ ...event, end: new Date("2026-12-12T09:00Z"), venue: "Hall A, Level 2; East wing", description: "Line one\nLine two " + "x".repeat(200) }, "REQUEST", now));
  assert.match(ics, /^DTEND:20261210T090000Z$/m); assert.match(ics, /^RRULE:FREQ=DAILY;COUNT=3$/m);
  assert.match(ics, /^LOCATION:Hall A\\, Level 2\\; East wing$/m);
  assert.match(ics, /Line one\\nLine two x{200}/);
  // An end time earlier in the day than the start is one block, not a broken repeat.
  const block = unfold(trainingCalendarInvite({ ...event, end: new Date("2026-12-11T00:30Z") }, "REQUEST", now));
  assert.doesNotMatch(block, /RRULE/); assert.match(block, /^DTEND:20261211T003000Z$/m);
});

test("cancellation removes the same entry and sequence always increases", () => {
  const ics = unfold(trainingCalendarInvite(event, "CANCEL", now));
  assert.match(ics, /^METHOD:CANCEL$/m); assert.match(ics, /^STATUS:CANCELLED$/m); assert.match(ics, /^UID:training-s1-e1@hr-digital\.local$/m);
  assert.doesNotMatch(ics, /VALARM/);
  assert.ok(calendarSequence(new Date(now.getTime() + 1000)) > calendarSequence(now));
  assert.ok(calendarSequence(new Date("2060-01-01")) < 2 ** 31);
  assert.equal(mailboxAddress("hr@example.test"), "hr@example.test");
});

function jobsDb(events: any[], jobs: any[] = []) {
  const upserts: any[] = [], updates: any[] = [];
  const db: any = {
    trainingEmailEvent: { findMany: async ({ where }: any) => events.filter(e => e.sessionId === where.sessionId && e.kind === where.kind && e.outcome === where.outcome && (!where.employeeId || where.employeeId.in.includes(e.employeeId))) },
    trainingEmailJob: { upsert: async (args: any) => { upserts.push(args); return {}; }, updateMany: async (args: any) => { updates.push(args); return { count: jobs.length }; } }
  };
  return { db, upserts, updates };
}

test("only people who were sent the invitation get a cancellation, and only before the training ends", async () => {
  const session = { id: "s1", dateStart: new Date("2026-12-10T01:00Z"), dateEnd: new Date("2026-12-10T09:00Z") };
  const events = [{ sessionId: "s1", employeeId: "e1", kind: "INVITATION", outcome: "SENT", recipient: "e1@example.test" }, { sessionId: "s1", employeeId: "e1", kind: "INVITATION", outcome: "SENT", recipient: "e1@example.test" }, { sessionId: "s1", employeeId: "e2", kind: "INVITATION", outcome: "FAILED", recipient: "e2@example.test" }];
  const all = jobsDb(events);
  assert.equal(await queueCalendarCancellations(all.db, session, now), 1);
  assert.equal(all.upserts[0].create.kind, CALENDAR_CANCEL); assert.equal(all.upserts[0].create.recipient, "e1@example.test");
  assert.equal(all.upserts[0].create.expiresAt, session.dateEnd);
  assert.equal(await queueCalendarCancellations(jobsDb(events).db, session, now, ["e2"]), 0);
  assert.equal(await queueCalendarCancellations(jobsDb(events).db, session, new Date("2026-12-10T10:00Z")), 0);

  const back = jobsDb([]);
  await reinstateCalendarInvite(back.db, session, "e1", now);
  assert.equal(back.updates[0].where.kind, CALENDAR_CANCEL); assert.equal(back.updates[0].data.status, "CANCELLED");
  assert.deepEqual(back.updates[1].where, { sessionId: "s1", employeeId: "e1", kind: "INVITATION", status: "SENT" }); assert.equal(back.updates[1].data.status, "PENDING");

  const refreshed = jobsDb([], [{}]);
  assert.equal(await refreshCalendarInvites(refreshed.db, session, now), 1);
  assert.equal(await refreshCalendarInvites(refreshed.db, session, new Date("2026-12-11T00:00Z")), 0, "started training is not re-sent");
});

test("worker sends the Outlook cancellation and records it", async () => {
  const old = { ...env }; Object.assign(env, { emailTransport: "smtp", smtpHost: "localhost", smtpUser: "" });
  try {
    const row: any = { id: "j1", kind: CALENDAR_CANCEL, sessionId: "s1", employeeId: "e1", recipient: "e1@example.test", status: "PENDING", attempts: 0, claimToken: null,
      employee: { name: "Siti", employeeId: "E1" }, session: { id: "s1", archivedAt: new Date(), dateStart: new Date("2026-12-10T01:00Z"), dateEnd: new Date("2026-12-10T09:00Z"), venue: "Hall A", course: { name: "Forklift safety" } } };
    const events: any[] = []; const messages: any[] = [];
    const db: any = {
      trainingEmailEvent: { create: async ({ data }: any) => events.push(data) },
      trainingEmailJob: {
        findMany: async () => row.status === "PENDING" ? [{ id: row.id }] : [],
        updateMany: async ({ where, data }: any) => { if (where.id && (where.status !== row.status || (where.claimToken && where.claimToken !== row.claimToken))) return { count: 0 }; if (!where.id) return { count: 0 }; const { attempts, ...rest } = data; Object.assign(row, rest); if (attempts?.increment) row.attempts++; return { count: 1 }; },
        findUniqueOrThrow: async () => ({ ...row })
      }
    };
    await processCalendarCancellations(now, db, async message => { messages.push(message); return { rejected: [] }; });
    assert.equal(messages.length, 1); assert.equal(row.status, "SENT");
    assert.equal(messages[0].icalEvent.method, "CANCEL"); assert.match(messages[0].icalEvent.content, /UID:training-s1-e1@hr-digital\.local/);
    assert.equal(messages[0].subject, "Cancelled: Forklift safety"); assert.match(messages[0].text, /has been cancelled/);
    assert.equal(events[0].kind, CALENDAR_CANCEL); assert.equal(events[0].outcome, "SENT");
  } finally { Object.assign(env, old); }
});

test("changing the venue re-sends the invitation so the calendar entry updates", async () => {
  const session: any = { id: "s1", dateStart: new Date("2026-12-10T01:00Z"), dateEnd: new Date("2026-12-10T09:00Z"), venue: "Hall A", trainerName: "Ahmad", capacity: 10, course: { id: "c1", name: "Forklift safety", category: "Safety" } };
  const jobs = [{ sessionId: "s1", employeeId: "e1", kind: "INVITATION", status: "SENT" }];
  const tx: any = {
    trainingSession: { findFirst: async () => session, update: async ({ data }: any) => Object.assign(session, data) },
    trainingCompletion: { count: async () => 1 },
    trainingEmailJob: { updateMany: async ({ where, data }: any) => { const rows = jobs.filter(job => job.kind === where.kind && job.status === where.status); rows.forEach(job => Object.assign(job, data)); return { count: rows.length }; } }
  };
  const input = { title: "Forklift safety", category: "Safety" as const, dateStart: "2026-12-10T01:00:00.000Z", dateEnd: "2026-12-10T09:00:00.000Z", trainerName: "Ahmad", venue: "Hall A", capacity: 10, deliveryMethod: "Instructor-led", notes: "" };
  assert.deepEqual(await updateTrainingDetails("s1", input, now, { $transaction: (fn: any) => fn(tx) } as any), { saved: true, reinvited: 0 }, "nothing in the calendar changed");
  assert.equal(jobs[0].status, "SENT");
  assert.deepEqual(await updateTrainingDetails("s1", { ...input, venue: "Hall B" }, now, { $transaction: (fn: any) => fn(tx) } as any), { saved: true, reinvited: 1 });
  assert.equal(jobs[0].status, "PENDING");
});

test("the sending mailbox is recognised so it never gets a meeting request for its own meeting", () => {
  assert.equal(isSendingMailbox(" HR@gcisb.com ", "HR Digital <hr@gcisb.com>"), true);
  assert.equal(isSendingMailbox("hr@gcisb.com", "hr@gcisb.com"), true);
  assert.equal(isSendingMailbox("login@gcisb.com", "HR Digital <hr@gcisb.com>", "Login@gcisb.com"), true, "the SMTP sign-in mailbox counts too");
  assert.equal(isSendingMailbox("someone@gcisb.com", "HR Digital <hr@gcisb.com>", "hr@gcisb.com"), false);
  assert.equal(isSendingMailbox("someone@gcisb.com", "HR Digital <hr@gcisb.com>", ""), false);
});
