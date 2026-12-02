import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";
import { prisma } from "./prisma.js";
import { summarySchema } from "./training-portal.js";
import { maintenanceSchema } from "./fleet-workflow.js";
import { nextReminderAt, reminderProgress, workingMorningFrom } from "./training-email-schedule.js";
test("HR can remove current and past usage without losing evidence, mileage or newer reservations", async t => {
    const restore: Array<() => void> = [];
    const replace = (target: any, key: string, handler: any) => { const previous = target[key]; target[key] = handler; restore.push(() => target[key] = previous); };
    t.after(() => restore.reverse().forEach(fn => fn()));
    const car: any = { id: "car", plate: "TEST 123", model: "Test car", status: "IN_USE", mileage: 500, serviceAt: 10000, serviceDueDate: null, archivedAt: null };
    let rows: any[] = [];
    let updates = 0;
    const make = (id: string, status: string) => ({ id, vehicleId: car.id, status, archivedAt: null, driverEmployeeId: "EMP1", conditionBefore: "GOOD", odometerStart: 400, odometerEnd: status === "COMPLETED" ? 500 : null, odometerPhotoBefore: "photo-before", odometerPhotoAfter: "photo-after" });
    const filter = (where: any) => rows.filter(row => (!where.id || row.id === where.id) && (!where.NOT?.id || row.id !== where.NOT.id) && (where.archivedAt !== null || !row.archivedAt) && (!where.status?.in || where.status.in.includes(row.status)) && (!where.driverEmployeeId || row.driverEmployeeId === where.driverEmployeeId));
    const tx = { $queryRaw: async () => [], vehicleTrip: {
        findUnique: async ({ where }: any) => rows.find(row => row.id === where.id) || null,
        findUniqueOrThrow: async ({ where }: any) => ({ ...rows.find(row => row.id === where.id), vehicle: { ...car } }),
        update: async ({ where, data }: any) => Object.assign(rows.find(row => row.id === where.id), data),
        findFirst: async ({ where }: any) => filter(where)[0] || null
    }, vehicle: { update: async ({ data }: any) => { updates++; Object.assign(car, data); return car; } } };
    replace(prisma, "$transaction", async (run: any) => run(tx));
    replace(prisma.vehicle, "count", async () => 1);
    replace(prisma.vehicleTrip, "findMany", async ({ where }: any) => { assert.equal(where.archivedAt, null); return filter(where); });
    const server = createApp({ auth: false }).listen(0, "127.0.0.1"); await new Promise<void>(resolve => server.once("listening", resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/vehicle-trips`;
    const remove = (id: string, confirmCarReturned = true, reason = "Duplicate usage") => fetch(`${url}/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason, confirmCarReturned }) });
    rows = [make("pending", "AWAITING_DEPARTURE"), make("past", "COMPLETED")];
    assert.equal((await remove("pending", false)).status, 400); assert.equal(rows[0].archivedAt, null); assert.equal(updates, 0);
    assert.equal((await remove("pending", true, "")).status, 400);
    assert.equal((await remove("missing")).status, 404);
    assert.equal((await remove("pending")).status, 200); assert.equal(car.status, "AVAILABLE"); assert.equal(car.mileage, 500);
    assert.equal(rows[0].status, "CANCELLED"); assert.ok(rows[0].archivedAt); assert.equal(rows[0].removedFromStatus, "AWAITING_DEPARTURE"); assert.equal(rows[0].removalReason, "Duplicate usage"); assert.equal(rows[0].odometerPhotoBefore, "photo-before");
    const visible = await (await fetch(url)).json() as any[]; assert.deepEqual(visible.map(row => row.id), ["past"]);
    car.status = "IN_USE"; rows.push(make("new", "IN_PROGRESS")); const previousUpdates = updates;
    assert.equal((await remove("pending")).status, 200); assert.equal(updates, previousUpdates); assert.equal(car.status, "IN_USE");
    assert.equal((await remove("past", false)).status, 200); assert.equal(car.status, "IN_USE"); assert.equal(car.mileage, 500); assert.equal(rows[1].status, "COMPLETED"); assert.equal(rows[1].odometerPhotoAfter, "photo-after");
    car.serviceAt = 500; assert.equal((await remove("new")).status, 200); assert.equal(car.status, "SERVICE_DUE"); assert.equal(rows[2].removedFromStatus, "IN_PROGRESS");
    car.status = "IN_USE"; car.serviceAt = 10000; rows = [make("unsafe", "IN_PROGRESS")]; rows[0].conditionBefore = "UNSAFE";
    assert.equal((await remove("unsafe")).status, 200); assert.equal(car.status, "OUT_OF_SERVICE");
    car.status = "IN_USE"; rows = [make("first", "IN_PROGRESS"), make("second", "AWAITING_DEPARTURE")];
    assert.equal((await remove("first")).status, 200); assert.equal(car.status, "IN_USE"); assert.equal(rows[1].archivedAt, null);
});
test("employee ID lookup returns only the active employee's name and canonical ID", async t => {
    const original = prisma.employee.findFirst;
    t.after(() => { prisma.employee.findFirst = original; });
    prisma.employee.findFirst = (async ({ where, select }: any) => {
        assert.equal(where.status, "ACTIVE");
        assert.equal(where.employeeId.mode, "insensitive");
        assert.deepEqual(select, { employeeId: true, name: true });
        if (where.employeeId.equals.toLowerCase() === "emp1") return { employeeId: "EMP1", name: "Test Employee" };
        if (where.employeeId.equals === "NO-NAME") return { employeeId: "NO-NAME", name: null };
        return null;
    }) as any;
    const server = createApp({ auth: false }).listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const identify = (employeeId: string) => fetch(`http://127.0.0.1:${address.port}/api/vehicle-drivers/identify`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ employeeId })
    });
    const response = await identify("  emp1  ");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { employeeId: "EMP1", name: "Test Employee" });
    for (const id of ["UNKNOWN", "INACTIVE", "NO-NAME"]) assert.equal((await identify(id)).status, 404);
    assert.equal((await identify(" ")).status, 400);
    assert.equal((await identify("x".repeat(101))).status, 400);
});
test("reminders follow three days after the last send at 09:00 Malaysia time, skipping weekends", () => {
    // Thu 1 Oct 12:00 MYT + 3 days = Sun 4 Oct, moved to Mon 5 Oct 09:00 MYT.
    assert.equal(nextReminderAt(new Date("2026-10-01T04:00:00Z")).toISOString(), "2026-10-05T01:00:00.000Z");
    assert.equal(nextReminderAt(new Date("2026-10-05T01:00:00Z")).toISOString(), "2026-10-08T01:00:00.000Z");
    // Wed 7 Oct 18:00 MYT + 3 days = Sat 10 Oct, moved to Mon 12 Oct.
    assert.equal(nextReminderAt(new Date("2026-10-07T10:00:00Z")).toISOString(), "2026-10-12T01:00:00.000Z");
    // Late UTC evening is already the next Malaysian day (Fri 2 Oct 04:00 MYT).
    assert.equal(nextReminderAt(new Date("2026-10-01T20:00:00Z")).toISOString(), "2026-10-05T01:00:00.000Z");
    assert.equal(workingMorningFrom(new Date("2026-10-01T00:00:00Z")).toISOString(), "2026-10-01T01:00:00.000Z");
    assert.equal(workingMorningFrom(new Date("2026-10-01T04:00:00Z")).toISOString(), "2026-10-02T01:00:00.000Z");
    assert.equal(workingMorningFrom(new Date("2026-10-03T04:00:00Z")).toISOString(), "2026-10-05T01:00:00.000Z");
    assert.deepEqual(reminderProgress("SUMMARY_REMINDER", 4), { reminders: 4, escalated: false });
    assert.deepEqual(reminderProgress("SUMMARY_REMINDER", 5), { reminders: 5, escalated: true });
    assert.deepEqual(reminderProgress("SUPERIOR_REVIEW", 5), { reminders: 4, escalated: false });
    assert.deepEqual(reminderProgress("FOLLOW_UP", 1), { reminders: 0, escalated: false });
    assert.equal(summarySchema.safeParse({ submit: true, notes: "Only notes" }).success, false);
    assert.equal(summarySchema.safeParse({ notes: "Draft notes" }).success, true);
    assert.equal(summarySchema.safeParse({ attachments: [{ name: "bad.html", data: "data:text/html;base64,eA==" }] }).success, false);
    const maintenance = { type: "Repair", servicedAt: "2026-10-01T04:00:00Z", odometer: 100, workshop: "Workshop", workCompleted: "Brake replacement", cost: 250, nextServiceAt: 90, nextServiceDate: null };
    assert.equal(maintenanceSchema.safeParse(maintenance).success, false);
    assert.equal(maintenanceSchema.safeParse({ ...maintenance, nextServiceAt: 200 }).success, true);
});

test("maintenance retains its invoice, updates service targets and cannot release an occupied car",async t=>{
 const restore:Array<()=>void>=[];const replace=(target:any,key:string,handler:any)=>{const old=target[key];target[key]=handler;restore.push(()=>target[key]=old);};t.after(()=>restore.reverse().forEach(f=>f()));
 const car:any={id:"car",archivedAt:null,status:"OUT_OF_SERVICE",mileage:500,serviceAt:500,serviceDueDate:null};const rows:any[]=[];let occupied=false;
 const tx:any={$queryRaw:async()=>[],vehicle:{findUniqueOrThrow:async()=>car,update:async({data}:any)=>Object.assign(car,data)},vehicleTrip:{findFirst:async()=>occupied?{id:"active"}:null},vehicleMaintenance:{create:async({data}:any)=>{const row={id:"service",...data};rows.push(row);return row;}}};replace(prisma,"$transaction",async(fn:any)=>fn(tx));replace(prisma.vehicleMaintenance,"findMany",async()=>rows);
 const server=createApp({ auth: false }).listen(0,"127.0.0.1");await new Promise<void>(r=>server.once("listening",r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));const address=server.address();assert.ok(address&&typeof address!=="string");const url=`http://127.0.0.1:${address.port}/api/vehicles/car/maintenance`;
 const body={type:"Scheduled service",servicedAt:"2020-01-01T04:00:00Z",odometer:510,workshop:"Test workshop",workCompleted:"Changed engine oil",cost:250.50,attachment:{name:"invoice.pdf",data:"data:application/pdf;base64,eA=="},nextServiceAt:10500,nextServiceDate:"2099-01-01T04:00:00Z",releaseVehicle:true};const save=()=>fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 occupied=true;assert.equal((await save()).status,409);assert.equal(rows.length,0);occupied=false;assert.equal((await save()).status,201);assert.equal(car.status,"AVAILABLE");assert.equal(car.mileage,510);assert.equal(car.serviceAt,10500);assert.equal(car.serviceDueDate.toISOString(),body.nextServiceDate.replace("Z",".000Z"));const result=await(await fetch(url)).json() as any[];assert.equal(result[0].attachment.name,"invoice.pdf");assert.equal(result[0].cost,250.5);
});
test("summary pages retain drafts, submit once, cancel reminders and queue HOD delivery", async (t) => {
    const restore: Array<() => void> = [];
    const replace = (target: any, key: string, handler: any) => { const old = target[key]; target[key] = handler; restore.push(() => target[key] = old); };
    t.after(() => restore.reverse().forEach(f => f()));
    const row: any = { id: "completion", sessionId: "session", employeeId: "employee", summaryToken: "summary-token-test-12345678", status: "COMPLETED", summarySubmittedAt: null, employee: { name: "Test Employee", employeeId: "EMP1", status: "ACTIVE", hodEmail: "hod@example.test" }, session: { archivedAt: null, dateStart: new Date("2020-01-01T01:00Z"), dateEnd: new Date("2020-01-01T04:00Z"), course: { name: "Safety <script>alert(1)</script>" }, venue: "Room", trainerName: "Trainer", deliveryMethod: "Internal", notes: null } };
    const jobs: any[] = [{ kind: "FOLLOW_UP", status: "PENDING" }, { kind: "SUMMARY_REMINDER", status: "PENDING" }];
    let hodCreates = 0;
    replace(prisma.trainingCompletion, "findUnique", async ({ where }: any) => where.summaryToken === row.summaryToken ? row : null);
    const tx: any = { trainingCompletion: { updateMany: async ({ data }: any) => { if (row.summarySubmittedAt)
                return { count: 0 }; Object.assign(row, data); return { count: 1 }; } }, trainingEmailJob: { updateMany: async () => { jobs.forEach(j => j.status = "CANCELLED"); return { count: 2 }; }, upsert: async () => { hodCreates++; } } };
    replace(prisma, "$transaction", async (fn: any) => fn(tx));
    const server = createApp({ auth: false }).listen(0, "127.0.0.1");
    await new Promise<void>(r => server.once("listening", r));
    t.after(() => new Promise<void>(r => server.close(() => r())));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const root = `http://127.0.0.1:${address.port}/training/summary/`;
    assert.equal((await fetch(root + "invalid")).status, 400);
    const page = await fetch(root + row.summaryToken);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Safety &lt;script&gt;/);
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /Save draft/);
    const save = (body: unknown) => fetch(root + row.summaryToken, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await save({ submit: true })).status, 400);
    assert.equal((await save({ notes: "My notes", learning: "Learning draft" })).status, 200);
    assert.equal(row.summaryNotes, "My notes");
    assert.equal(row.summarySubmittedAt, null);
    assert.equal(hodCreates, 0);
    assert.equal(jobs[1].status, "PENDING");
    const files = [{ name: "notes.txt", data: "data:text/plain;base64,bm90ZXM=" }];
    assert.equal((await save({ learning: "Safe work", application: "Use the checklist", notes: "Full notes", attachments: files, evaluation:{company:"Sugihara Grand Industries Sdn Bhd", superior:"Test Superior",vendor:"Test vendor",briefing:"No",relevance:"4",opportunity:"Yes",confidence:"4",assistance:"No assistance required"}, submit: true })).status, 200);
    assert.ok(row.summarySubmittedAt);
    assert.equal(hodCreates, 2);
    assert.deepEqual(row.summaryAttachments, files);
    assert.ok(jobs.every(j => j.status === "CANCELLED"));
    assert.equal((await save({ learning: "Duplicate", application: "Duplicate", submit: true })).status, 200);
    assert.equal(hodCreates, 2);
    assert.equal(row.summaryLearning, "Safe work");
    row.session.archivedAt = new Date();
    assert.equal((await fetch(root + row.summaryToken)).status, 404);
});
test("one car reservation excludes competing employees and requires evidence before departure", async (t) => {
    const restore: Array<() => void> = [];
    const replace = (target: any, key: string, handler: any) => { const old = target[key]; target[key] = handler; restore.push(() => target[key] = old); };
    t.after(() => restore.reverse().forEach(f => f()));
    const car: any = { id: "car", status: "AVAILABLE", mileage: 100, serviceAt: 10000, serviceDueDate: null, archivedAt: null };
    let trip: any;
    const employee = { id: "employee", employeeId: "EMP1", name: "Test Driver", status: "ACTIVE" };
    replace(prisma.employee, "findFirst", async ({ where }: any) => where.employeeId.equals === "EMP1" ? employee : { ...employee, id: "other", employeeId: "EMP2", name: "Other Driver" });
    const tx: any = { $queryRaw: async () => [], vehicle: { updateMany: async () => { if (car.status !== "AVAILABLE")
                return { count: 0 }; car.status = "IN_USE"; return { count: 1 }; }, findUniqueOrThrow: async () => car, update: async ({ data }: any) => Object.assign(car, data) }, vehicleTrip: { findMany: async () => [], findFirst: async ({ where }: any) => trip && trip.driverEmployeeId === where.driverEmployeeId ? trip : null, create: async ({ data }: any) => (trip = { id: "trip", ...data, vehicle: car }), findUniqueOrThrow: async () => trip, updateMany: async ({ where, data }: any) => { if (where.status !== trip.status)
                return { count: 0 }; Object.assign(trip, data); return { count: 1 }; } } };
    replace(prisma, "$transaction", async (fn: any) => fn(tx));
    const server = createApp({ auth: false }).listen(0, "127.0.0.1");
    await new Promise<void>(r => server.once("listening", r));
    t.after(() => new Promise<void>(r => server.close(() => r())));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const root = `http://127.0.0.1:${address.port}/api/vehicle-trips`;
    const post = (path: string, data: unknown) => fetch(root + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    const identity = { driverEmployeeId: "EMP1", driverName: "Test Driver" };
    const reservation = { ...identity, vehicleId: "car", destination: "Office", purpose: "Meeting", expectedReturnAt: new Date(Math.ceil(Date.now() / 1800000) * 1800000 + 7200000).toISOString() };
    assert.equal((await post("/reserve", { ...reservation, driverName: "Wrong Name" })).status, 400);
    assert.equal((await post("/reserve", reservation)).status, 201);
    assert.equal(trip.status, "AWAITING_DEPARTURE");
    assert.equal(trip.odometerPhotoBefore, undefined);
    assert.equal((await post("/reserve", { ...reservation, driverEmployeeId: "EMP2", driverName: "Other Driver" })).status, 409);
    assert.equal((await post("/trip/depart", identity)).status, 400);
    const evidence = { ...identity, odometerStart: 101, odometerPhotoBefore: "data:image/jpeg;base64,eA==", fuelBefore: 75, conditionBefore: "GOOD", checksBefore: { exterior: true, tyres: true, lights: true, documents: true } };
    assert.equal((await post("/trip/depart", { ...evidence, driverEmployeeId: "EMP2", driverName: "Other Driver" })).status, 403);
    assert.equal((await post("/trip/depart", { ...evidence, odometerStart: 99 })).status, 400);
    assert.equal((await post("/trip/depart", evidence)).status, 200);
    assert.equal(trip.status, "IN_PROGRESS");
    assert.equal(trip.mileageMismatch, true);
    assert.equal(car.mileage, 101);
    assert.equal((await post("/trip/depart", evidence)).status, 409);
    assert.equal((await post("/trip/cancel-reservation", identity)).status, 409);
});
