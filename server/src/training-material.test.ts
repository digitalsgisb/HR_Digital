import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./env.js";
import { TRAINING_MATERIAL } from "./training-email.js";
import { addTrainingMaterial, cleanFileName, parseMaterialUpload, processMaterialEmails, queueTrainingMaterial, materialEmailText, trainerEmailSuggestion } from "./training-material.js";

const now = new Date("2026-12-18T02:00Z");
const dataUrl = (text: string, type = "application/pdf") => `data:${type};base64,${Buffer.from(text).toString("base64")}`;

test("uploads are read from data URLs and unsafe names or types are refused", () => {
  const file = parseMaterialUpload({ name: "C:\\fakepath\\Slides \"v2\".pdf", data: dataUrl("slides") });
  assert.equal(file.name, "Slides v2.pdf"); assert.equal(file.contentType, "application/pdf"); assert.equal(file.size, 6);
  assert.equal(file.data.toString(), "slides");
  assert.equal(cleanFileName("../a\r\nb.docx"), "ab.docx");
  assert.throws(() => parseMaterialUpload({ name: "setup.exe", data: dataUrl("x") }), /can't be sent by email/);
  assert.throws(() => parseMaterialUpload({ name: "notes.pdf", data: "not a data url" }), /could not be read/);
  assert.throws(() => parseMaterialUpload({ name: "big.pdf", data: dataUrl("x".repeat(5 * 1024 * 1024 + 1)) }), /larger than 5 MB/);
});

test("a training keeps its files under the per-training limits", async () => {
  const created: any[] = [];
  const db = (sizes: number[]): any => ({
    trainingSession: { findFirst: async () => ({ id: "s1" }) },
    trainingMaterial: { findMany: async () => sizes.map(size => ({ size })), create: async ({ data }: any) => { created.push(data); return { id: "m1", name: data.name } } }
  });
  assert.deepEqual(await addTrainingMaterial("s1", { name: "a.pdf", data: dataUrl("abc") }, db([])), { id: "m1", name: "a.pdf" });
  assert.equal(created[0].sessionId, "s1"); assert.equal(created[0].size, 3);
  await assert.rejects(addTrainingMaterial("s1", { name: "a.pdf", data: dataUrl("abc") }, db(Array(10).fill(1))), /up to 10 files/);
  await assert.rejects(addTrainingMaterial("s1", { name: "a.pdf", data: dataUrl("abc") }, db([15 * 1024 * 1024 - 2])), /under 15 MB/);
});

test("sending queues one email per participant with an email address, or only those who attended", async () => {
  const records = [
    { employeeId: "e1", status: "REQUIRED", checkedInAt: now, employee: { status: "ACTIVE", email: " E1@Example.test " } },
    { employeeId: "e2", status: "REQUIRED", checkedInAt: null, employee: { status: "ACTIVE", email: "e2@example.test" } },
    { employeeId: "e3", status: "COMPLETED", checkedInAt: null, employee: { status: "ACTIVE", email: null } }
  ];
  const updates: any[] = [], creates: any[] = []; let saved: any; let files = 1;
  const tx: any = {
    trainingSession: { findFirst: async () => ({ id: "s1" }), update: async ({ data }: any) => { saved = data; } },
    trainingMaterial: { count: async () => files },
    trainingCompletion: { findMany: async ({ where }: any) => records.filter(row => !where.employeeId || row.employeeId === where.employeeId) },
    trainingEmailJob: { updateMany: async (args: any) => { updates.push(args); return { count: 0 }; }, createMany: async (args: any) => { creates.push(...args.data); return { count: 1 }; } }
  };
  const db = { $transaction: (fn: any) => fn(tx) } as any;

  assert.deepEqual(await queueTrainingMaterial("s1", { message: "  Bring this.  ", cc: [" Trainer@Example.test ", "trainer@example.test"] }, now, db), { queued: 2, skipped: 1, cc: ["trainer@example.test"] });
  assert.equal(saved.materialMessage, "Bring this."); assert.deepEqual(saved.materialCc, ["trainer@example.test"]);
  // The trainer is copied on one email only.
  assert.deepEqual(creates.map(job => job.cc), [["trainer@example.test"], []]);
  assert.deepEqual(updates.map(update => update.data.cc), [["trainer@example.test"], []]);
  assert.deepEqual(creates.map(job => [job.employeeId, job.kind, job.recipient]), [["e1", TRAINING_MATERIAL, "e1@example.test"], ["e2", TRAINING_MATERIAL, "e2@example.test"]]);
  assert.deepEqual(updates[0].where, { sessionId: "s1", employeeId: "e1", kind: TRAINING_MATERIAL, status: { not: "SENDING" } });
  assert.equal(updates[0].data.status, "PENDING"); assert.equal(updates[0].data.sentAt, null);

  creates.length = 0;
  // e3 was marked attended (COMPLETED) but has no email address.
  assert.deepEqual(await queueTrainingMaterial("s1", { audience: "attended" }, now, db), { queued: 1, skipped: 1, cc: [] });
  assert.deepEqual(creates.map(job => job.employeeId), ["e1"]);
  assert.equal(saved.materialMessage, null);
  await assert.rejects(queueTrainingMaterial("s1", { employeeId: "e3" }, now, db), /no valid email address/);
  files = 0;
  await assert.rejects(queueTrainingMaterial("s1", {}, now, db), /Attach the training material/);
});

test("HR's note and the file list go under the template text", () => {
  assert.equal(materialEmailText("  Read before class  ", ["Slides.pdf", "Quiz.docx"]), "Read before class\n\nAttached:\n• Slides.pdf\n• Quiz.docx");
  assert.equal(materialEmailText(null, ["Slides.pdf"]), "Attached:\n• Slides.pdf");
});

test("worker sends the files as attachments and records the send", async () => {
  const old = { ...env }; Object.assign(env, { emailTransport: "smtp", smtpHost: "localhost", smtpUser: "" });
  try {
    const row: any = { id: "j1", kind: TRAINING_MATERIAL, sessionId: "s1", employeeId: "e1", recipient: "e1@example.test", status: "PENDING", attempts: 0, claimToken: null, dueAt: now, cc: ["trainer@example.test"],
      employee: { name: "Siti", employeeId: "E1", email: "E1@example.test", status: "ACTIVE" }, session: { id: "s1", archivedAt: null, dateStart: now, dateEnd: null, venue: "Hall A", trainerName: "Ahmad", detailsToken: "tok", materialMessage: "See you there <b>", course: { name: "Forklift safety" } } };
    let materials = [{ name: "Slides.pdf", contentType: "application/pdf", data: Buffer.from("slides") }];
    const events: any[] = []; const messages: any[] = [];
    const db: any = {
      trainingEmailEvent: { create: async ({ data }: any) => events.push(data) },
      trainingCompletion: { findFirst: async () => ({ status: "REQUIRED" }) },
      trainingEmailTemplate: { findUnique: async () => null },
      trainingMaterial: { findMany: async () => materials },
      trainingEmailJob: {
        findMany: async () => row.status === "PENDING" ? [{ id: row.id }] : [],
        updateMany: async ({ where, data }: any) => { if (!where.id || where.status !== row.status || (where.claimToken && where.claimToken !== row.claimToken)) return { count: 0 }; const { attempts, ...rest } = data; Object.assign(row, rest); if (attempts?.increment) row.attempts++; return { count: 1 }; },
        findUniqueOrThrow: async () => ({ ...row })
      }
    };
    await processMaterialEmails(now, db, async message => { messages.push(message); return { rejected: [] }; });
    assert.equal(messages.length, 1); assert.equal(row.status, "SENT");
    assert.equal(messages[0].to, "e1@example.test"); assert.equal(messages[0].subject, "Training material — Forklift safety");
    assert.match(messages[0].text, /Your training material/); assert.match(messages[0].text, /See you there <b>\n\nAttached:\n• Slides.pdf/);
    assert.match(messages[0].html, /See you there &lt;b&gt;/); assert.match(messages[0].html, /training\/details\/tok/); assert.equal(messages[0].cc, "trainer@example.test");
    assert.equal(messages[0].attachments[0].filename, "Slides.pdf"); assert.equal(messages[0].attachments[0].content.toString(), "slides");
    assert.equal(events[0].kind, TRAINING_MATERIAL); assert.equal(events[0].outcome, "SENT"); assert.deepEqual(events[0].cc, ["trainer@example.test"]);

    // Files removed before the send: nothing goes out.
    Object.assign(row, { status: "PENDING", claimToken: null }); materials = [];
    await processMaterialEmails(now, db, async message => { messages.push(message); return { rejected: [] }; });
    assert.equal(messages.length, 1); assert.equal(row.status, "CANCELLED"); assert.match(row.lastError, /removed/);
  } finally { Object.assign(env, old); }
});

test("the trainer's email is suggested only when their name matches exactly one active employee", async () => {
  const db = (rows: Array<{ email: string | null }>): any => ({ employee: { findMany: async () => rows } });
  assert.deepEqual(await trainerEmailSuggestion("Ahmad", db([{ email: " Ahmad@Example.test " }])), ["ahmad@example.test"]);
  assert.deepEqual(await trainerEmailSuggestion("Ahmad", db([{ email: "a@x.test" }, { email: "b@x.test" }])), []);
  assert.deepEqual(await trainerEmailSuggestion("  ", db([{ email: "a@x.test" }])), []);
  assert.deepEqual(await trainerEmailSuggestion(null, db([{ email: "a@x.test" }])), []);
});
