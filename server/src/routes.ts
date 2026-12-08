import { employeeWithHod, hodEmployeeSelect } from "./department-hod.js";
import { locationFields, recordPing } from "./fleet-board.js";
import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  completionStatuses,
  employeeStatuses,
  vehicleConditions,
  vehicleStatuses,
  type DashboardSummary
} from "@hr-training/shared";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { parseProductionRoster } from "./production-roster.js";
import { parseEmployeeImport } from "./importer.js";
import { parseEmployeeEmails } from "./email-importer.js";
import { randomBytes } from "node:crypto";
import { enableAttendance, getAttendance, hrCheckIn, isInternalTraining, openEvaluationNow, undoHrCheckIn } from "./attendance.js";
import { trainingPlanSchema } from "./training-plan.js";
import { queueTrainingEmails, processTrainingEmails, trainingEmailReady, trainingEmailEnabled, ensureEvaluationEmails, queueCalendarCancellations, processCalendarCancellations } from "./training-email.js";
import { emailTestService, emailTestInput, calendarTestTime } from "./email-test.js";
import { emailTestTemplates } from "@hr-training/shared";
import { summarizeCourseHours, summarizeDepartmentHours, type CompletionRecordForSummary } from "./dashboard-summary.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const asyncHandler =
  (handler: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };

const departmentCode = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);

const routeParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value ?? "");

const nullableText = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((value) => (value ? value : undefined));

const employeeInputSchema = z.object({
  employeeId: z.string().trim().min(1),
  name: nullableText,
  email: nullableText,
  superiorName: nullableText,
  superiorEmail: z.union([z.string().trim().email(), z.literal(""), z.null()]).optional(),
  hodName: nullableText,
  hodEmail: z.union([z.string().trim().email(), z.literal(""), z.null()]).optional(),
  company: nullableText,
  base: nullableText,
  department: z.string().trim().min(1),
  section: nullableText,
  group: nullableText,
  line: nullableText,
  role: nullableText,
  status: z.enum(employeeStatuses).default("ACTIVE")
});

const employeeImportCommitSchema = z.object({
  rows: z.array(
    z.object({
      employeeId: z.string().trim().min(1),
      name: nullableText,
      email: z.string().trim().email().optional(),
      company: nullableText,
      base: nullableText,
      department: z.string().trim().min(1),
      section: nullableText,
      group: nullableText,
      line: nullableText,
      role: nullableText,
      status: z.enum(employeeStatuses).default("ACTIVE")
    })
  )
});

const courseInputSchema = z.object({
  code: z.string().trim().min(1),
  name: z.string().trim().min(1),
  defaultHours: z.coerce.number().min(0).default(0),
  category: nullableText,
  status: z.enum(["ACTIVE", "ARCHIVED"]).default("ACTIVE")
});

const sessionInputSchema = z.object({
  courseId: z.string().trim().min(1),
  dateStart: z.string().datetime(),
  dateEnd: z.string().datetime().optional().nullable(),
  trainerName: nullableText,
  scopeType: z.enum(["INDIVIDUAL", "DEPARTMENT", "LINE", "ROLE", "CUSTOM"]).default("CUSTOM"),
  scopeValue: nullableText,
  notes: nullableText,
  participantEmployeeIds: z.array(z.string().trim().min(1)).default([])
});

const bulkCompletionSchema = z.object({
  employeeIds: z.array(z.string().trim().min(1)).min(1),
  status: z.enum(completionStatuses),
  hours: z.coerce.number().min(0).default(0),
  completedAt: z.string().datetime().optional().nullable()
});

const beforeChecksSchema = z.object({
  exterior: z.literal(true),
  tyres: z.literal(true),
  lights: z.literal(true),
  documents: z.literal(true)
});

const afterChecksSchema = z.object({
  interiorClean: z.literal(true),
  fuelCardReturned: z.literal(true),
  belongingsRemoved: z.literal(true),
  damageReported: z.boolean()
});

const odometerPhotoSchema = z.string()
  .max(6_000_000, "Odometer photo is too large.")
  .refine((value) => /^data:image\/(jpeg|png|webp);base64,/i.test(value), "A valid odometer photo is required.");

const optionalVehiclePhotoSchema = z.string()
  .max(6_000_000, "Vehicle photo is too large.")
  .refine((value) => /^data:image\/(jpeg|png|webp);base64,/i.test(value), "Upload a valid vehicle photo.")
  .optional()
  .nullable();

const startVehicleTripSchema = z.object({
  vehicleId: z.string().trim().min(1),
  driverEmployeeId: z.string().trim().min(1),
  driverName: z.string().trim().min(2),
  destination: z.string().trim().min(2),
  purpose: z.string().trim().min(2),
  passengers: z.coerce.number().int().min(1).max(20).default(1),
  odometerStart: z.coerce.number().int().min(0),
  odometerPhotoBefore: odometerPhotoSchema.optional().nullable(),
  fuelBefore: z.coerce.number().int().min(0).max(100),
  conditionBefore: z.enum(vehicleConditions),
  checksBefore: beforeChecksSchema,
  notesBefore: nullableText
});

const completeVehicleTripSchema = z.object({
  odometerEnd: z.coerce.number().int().min(0),
  odometerPhotoAfter: odometerPhotoSchema.optional().nullable(),
  fuelAfter: z.coerce.number().int().min(0).max(100),
  conditionAfter: z.enum(vehicleConditions),
  checksAfter: afterChecksSchema,
  notesAfter: nullableText
});

const vehicleInputSchema = z.object({
  plate: z.string().trim().min(2).max(20).transform((value) => value.toUpperCase()),
  model: z.string().trim().min(2).max(100),
  category: z.string().trim().min(2).max(60),
  mileage: z.coerce.number().int().min(0),
  serviceAt: z.coerce.number().int().min(0),
  serviceDueDate: z.string().datetime().nullable().optional(),
  status: z.enum(vehicleStatuses).refine((status) => status !== "IN_USE", "A vehicle can only be marked in use by starting a trip."),
  assigned: z.string().trim().min(2).max(100),
  photo: optionalVehiclePhotoSchema
});

const odometerRecognitionSchema = z.object({
  photo: odometerPhotoSchema,
  minimumMileage: z.coerce.number().int().min(0).default(0)
});

/** Asks the on-prem vision model for the ODO reading. Used by the HR app and the public /fleet/ page. */
export async function recognizeOdometer(raw: unknown) {
  const input = odometerRecognitionSchema.parse(raw);
  if (!env.ollamaBaseUrl || !env.ollamaVisionModel) {
    throw new HttpError(503, "On-prem vision OCR is not configured.");
  }
  const image = input.photo.replace(/^data:image\/[^;]+;base64,/i, "");
  let response: globalThis.Response;
  try {
    response = await fetch(`${env.ollamaBaseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model: env.ollamaVisionModel,
        stream: false,
        format: "json",
        options: { temperature: 0 },
        messages: [{
          role: "user",
          content: `Read the vehicle's total ODO mileage from this dashboard photo. Ignore Trip A, Trip B, speedometer and tachometer numbers. The total mileage should not be below ${input.minimumMileage}. Return only JSON with mileage as an integer or null, confidence from 0 to 1, and a short reason.`,
          images: [image]
        }]
      })
    });
  } catch {
    throw new HttpError(503, "On-prem vision service is unavailable; bundled OCR will be used.");
  }
  if (!response.ok) throw new HttpError(502, `On-prem vision service returned ${response.status}.`);
  const payload = await response.json() as { message?: { content?: string } };
  let decoded: unknown;
  try { decoded = JSON.parse(payload.message?.content ?? "{}"); }
  catch { throw new HttpError(502, "On-prem vision service returned an unreadable result."); }
  const result = z.object({ mileage: z.number().int().min(0).nullable(), confidence: z.number().min(0).max(1).default(0), reason: z.string().default("") }).parse(decoded);
  if (result.mileage != null && result.mileage < input.minimumMileage) {
    return { ...result, mileage: null, reason: "Detected value was below the current recorded mileage." };
  }
  return result;
}

/** Closes a trip with the return evidence. `driverEmployeeId` restricts it to the trip's driver (public page). */
export async function completeVehicleTrip(id: string, raw: unknown, driverEmployeeId?: string) {
  const input = completeVehicleTripSchema.parse(raw);
  const { location } = locationFields.parse(raw);
  const completed = await prisma.$transaction(async (tx) => {
    const reference = await tx.vehicleTrip.findUniqueOrThrow({ where: { id }, select: { vehicleId: true } });
    await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${reference.vehicleId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "VehicleTrip" WHERE id = ${id} FOR UPDATE`;
    const trip = await tx.vehicleTrip.findUniqueOrThrow({ where: { id }, include: { vehicle: true } });
    if (driverEmployeeId && trip.driverEmployeeId !== driverEmployeeId) throw new HttpError(403, "This trip belongs to another employee.");
    if (trip.archivedAt || trip.status !== "IN_PROGRESS") throw new HttpError(409, "This trip has already been closed or removed.");
    if (input.odometerEnd < trip.odometerStart) throw new HttpError(400, `Ending odometer cannot be below ${trip.odometerStart} km.`);

    const nextStatus = input.conditionAfter === "UNSAFE"
      ? "OUT_OF_SERVICE"
      : input.conditionAfter === "ATTENTION_REQUIRED" || input.checksAfter.damageReported || input.odometerEnd >= trip.vehicle.serviceAt || (trip.vehicle.serviceDueDate && trip.vehicle.serviceDueDate <= new Date())
        ? "SERVICE_DUE"
        : "AVAILABLE";

    if (trip.locationConsent) await recordPing(tx, id, "RETURN", location);
    const updated = await tx.vehicleTrip.update({
      where: { id },
      data: { ...input, status: "COMPLETED", endedAt: new Date() },
      include: { vehicle: true }
    });
    await tx.vehicle.update({
      where: { id: trip.vehicleId },
      data: { mileage: input.odometerEnd, status: nextStatus }
    });
    return updated;
  });
  return completed;
}

const defaultVehicles = [
  { id: "VH-01", plate: "VBU 2841", model: "Toyota Hilux 2.4", category: "Operations", mileage: 48260, serviceAt: 50000, status: "IN_USE" as const, assigned: "Shared pool" },
  { id: "VH-02", plate: "BKV 9132", model: "Honda City 1.5", category: "Management", mileage: 31780, serviceAt: 35000, status: "AVAILABLE" as const, assigned: "Management" },
  { id: "VH-03", plate: "VFY 6620", model: "Perodua Alza", category: "Staff transport", mileage: 69440, serviceAt: 70000, status: "SERVICE_DUE" as const, assigned: "Shared pool" },
  { id: "VH-04", plate: "BPP 4418", model: "Toyota Hiace", category: "Logistics", mileage: 22510, serviceAt: 25000, status: "AVAILABLE" as const, assigned: "Warehouse" }
];

const ensureFleetData = async () => {
  if (await prisma.vehicle.count()) return;
  await prisma.vehicle.createMany({ data: defaultVehicles, skipDuplicates: true });
  await prisma.vehicleTrip.create({
    data: {
      id: "TRIP-408",
      vehicleId: "VH-01",
      driverEmployeeId: "EMP001",
      driverName: "Muhammad Muqri",
      destination: "Port Klang",
      purpose: "Vendor collection",
      passengers: 1,
      startedAt: new Date("2026-09-21T08:30:00+08:00"),
      odometerStart: 48174,
      fuelBefore: 78,
      conditionBefore: "GOOD",
      checksBefore: { exterior: true, tyres: true, lights: true, documents: true },
      notesBefore: "No visible defects.",
      status: "IN_PROGRESS"
    }
  });
};

const upsertDepartment = (name: string) =>
  prisma.department.upsert({
    where: { name },
    update: { code: departmentCode(name) },
    create: { name, code: departmentCode(name) }
  });

export const createRouter = () => {
  // This router is served behind the workspace's existing access controls.
  const router = Router();
  router.get("/training-sessions/:id/attendance", asyncHandler(async (req,res) => { res.json(await getAttendance(routeParam(req.params.id))); }));
  router.post("/training-sessions/:id/evaluation/open", asyncHandler(async (req,res) => { const result=await openEvaluationNow(routeParam(req.params.id)); // Queue and send the evaluation emails now rather than on the worker's next tick (the queue's lease makes overlap safe).
    void ensureEvaluationEmails().then(()=>processTrainingEmails()).catch(()=>console.error("Early evaluation emails could not be queued. The worker will retry."));
    res.json(result); }));
  // HR checks someone in (or undoes its own check-in), any time after check-in opens, however long ago the training ended.
  router.post("/training-sessions/:id/attendance/participants/:participantId/check-in", asyncHandler(async (req,res) => { const id=routeParam(req.params.id); await hrCheckIn(id,routeParam(req.params.participantId));
    void ensureEvaluationEmails().then(()=>processTrainingEmails()).catch(()=>console.error("Evaluation email could not be queued after check-in. The worker will retry."));
    res.json(await getAttendance(id)); }));
  router.delete("/training-sessions/:id/attendance/participants/:participantId/check-in", asyncHandler(async (req,res) => { const id=routeParam(req.params.id); await undoHrCheckIn(id,routeParam(req.params.participantId)); res.json(await getAttendance(id)); }));
  router.post("/training-sessions/:id/attendance/qr", asyncHandler(async (req,res) => { const input=z.object({rotate:z.boolean().default(false)}).parse(req.body || {}); res.json(await enableAttendance(routeParam(req.params.id),input.rotate)); }));
  router.delete("/training-sessions/:id/attendance/qr", asyncHandler(async (req,res) => { const result=await prisma.trainingSession.updateMany({where:{id:routeParam(req.params.id),archivedAt:null},data:{attendanceEnabled:false,attendanceToken:null}}); if(!result.count) throw new HttpError(404,"Training was not found."); res.json({closed:true}); }));
  router.get("/training-email/status", asyncHandler(async (_req, res) => {
    const groups = await prisma.trainingEmailJob.groupBy({ by: ["status"], _count: true, where: { session: { archivedAt: null } } });
    const failures = await prisma.trainingEmailJob.findMany({ where: { status: "FAILED", session: { archivedAt: null } }, select: { id: true, recipient: true, lastError: true, session: { select: { course: { select: { name: true } } } } }, orderBy: { updatedAt: "desc" }, take: 10 });
    res.json({ enabled: trainingEmailEnabled(), ready: trainingEmailReady(), counts: Object.fromEntries(groups.map(group => [group.status, group._count])), failures });
  }));
  router.get("/training-email/deliveries",asyncHandler(async(req,res)=>{
    const query=z.object({page:z.coerce.number().int().min(0).max(100000).default(0),status:z.enum(["all","PENDING","SENDING","SENT","FAILED","CANCELLED"]).default("all"),search:z.string().trim().max(200).default("")}).parse(req.query);
    const where:import("@prisma/client").Prisma.TrainingEmailJobWhereInput={session:{archivedAt:null},...(query.status!=="all"?{status:query.status}:{}),...(query.search?{OR:[{recipient:{contains:query.search,mode:"insensitive"}},{employee:{name:{contains:query.search,mode:"insensitive"}}},{employee:{employeeId:{contains:query.search,mode:"insensitive"}}},{session:{course:{name:{contains:query.search,mode:"insensitive"}}}}]}:{})};
    const [rows,total]=await Promise.all([prisma.trainingEmailJob.findMany({where,select:{id:true,kind:true,recipient:true,status:true,dueAt:true,sentAt:true,lastError:true,employee:{select:{name:true,employeeId:true}},session:{select:{course:{select:{name:true}}}}},orderBy:[{updatedAt:"desc"},{id:"desc"}],skip:query.page*25,take:25}),prisma.trainingEmailJob.count({where})]);
    res.json({rows,total});
  }));
  router.post("/training-email/retry", asyncHandler(async (_req, res) => {
    if (!trainingEmailReady()) throw new HttpError(503, "Configure SMTP and enable training emails before retrying.");
    const result = await prisma.trainingEmailJob.updateMany({ where: { status: "FAILED", expiresAt: { gt: new Date() }, session: { archivedAt: null } }, data: { status: "PENDING", attempts: 0, dueAt: new Date(), lastError: null } });
    res.json({ queued: result.count });
    void processTrainingEmails().catch(() => {});
  }));
  router.get("/email-test/status", (_req, res) => { res.json(emailTestService.status()); });
  router.get("/email-test/inbox", (_req, res) => { res.json(emailTestService.inbox()); });
  router.get("/email-test/preview/:templateId", (req, res) => { const calendar = req.query.start || req.query.end ? calendarTestTime.parse(req.query) : undefined; res.json(emailTestService.preview(z.enum(emailTestTemplates).parse(req.params.templateId), calendar)); });
  router.post("/email-test/verify", asyncHandler(async (_req, res) => { res.json(await emailTestService.verify()); }));
  router.post("/email-test/send", asyncHandler(async (req, res) => { res.json(await emailTestService.send(emailTestInput.parse(req.body))); }));

  router.get("/health", (_req, res) => {
    res.json({ ok: true, service: "hr-training-tracker", timestamp: new Date().toISOString() });
  });

  router.get(
    "/dashboard/summary",
    asyncHandler(async (_req, res) => {
      const [
        activeEmployees,
        departments,
        activeCourses,
        sessions,
        completionRecords,
        upcomingSessions,
        recentCompletions
      ] = await Promise.all([
        prisma.employee.count({ where: { status: "ACTIVE" } }),
        prisma.department.count(),
        prisma.trainingCourse.count({ where: { status: "ACTIVE" } }),
        prisma.trainingSession.count({ where: { archivedAt: null } }),
        prisma.trainingCompletion.findMany({
          where: { session: { archivedAt: null } },
          include: {
            employee: { include: { ...employeeWithHod } },
            session: { include: { course: true } }
          }
        }),
        prisma.trainingSession.findMany({
          where: { archivedAt: null, dateStart: { gte: new Date() } },
          include: { course: true, _count: { select: { completions: true } } },
          orderBy: { dateStart: "asc" },
          take: 5
        }),
        prisma.trainingCompletion.findMany({
          where: { session: { archivedAt: null }, completedAt: { not: null } },
          include: {
            employee: { include: { ...employeeWithHod } },
            session: { include: { course: true } }
          },
          orderBy: { completedAt: "desc" },
          take: 8
        })
      ]);

      const recordsForSummary: CompletionRecordForSummary[] = completionRecords.map((record) => ({
        department: record.employee.department.name,
        employeeId: record.employee.employeeId,
        courseName: record.session.course.name,
        status: record.status,
        hours: record.hours
      }));

      const totalTrainingHours = completionRecords
        .filter((record) => record.status === "COMPLETED")
        .reduce((total, record) => total + record.hours, 0);

      const completionByStatus = completionStatuses.map((status) => ({
        status,
        count: completionRecords.filter((record) => record.status === status).length
      }));

      const summary: DashboardSummary = {
        stats: {
          activeEmployees,
          departments,
          activeCourses,
          sessions,
          completedRecords: completionRecords.filter((record) => record.status === "COMPLETED").length,
          totalTrainingHours: Number(totalTrainingHours.toFixed(2))
        },
        departmentHours: summarizeDepartmentHours(recordsForSummary),
        completionByStatus,
        courseHours: summarizeCourseHours(recordsForSummary),
        upcomingSessions: upcomingSessions.map((session) => ({
          id: session.id,
          courseName: session.course.name,
          dateStart: session.dateStart.toISOString(),
          trainerName: session.trainerName,
          participantCount: session._count.completions
        })),
        recentCompletions: recentCompletions.map((record) => ({
          id: record.id,
          employeeId: record.employee.employeeId,
          employeeName: record.employee.name,
          courseName: record.session.course.name,
          department: record.employee.department.name,
          status: record.status,
          hours: record.hours,
          completedAt: record.completedAt?.toISOString() ?? null
        }))
      };

      res.json(summary);
    })
  );

  router.get(
    "/departments",
    asyncHandler(async (_req, res) => {
      const departments = await prisma.department.findMany({ include:{hodEmployee:{select:hodEmployeeSelect},_count:{select:{employees:true}}},orderBy: { name: "asc" } });
      res.json(departments);
    })
  );

  router.put("/departments/:id/hod", asyncHandler(async (req, res) => {
    const {hodEmployeeId}=z.object({hodEmployeeId:z.string().trim().min(1).nullable()}).parse(req.body);
    const id=routeParam(req.params.id);
    if(!await prisma.department.findUnique({where:{id}})) throw new HttpError(404,"Department not found.");
    if(hodEmployeeId){
      const person=await prisma.employee.findUnique({where:{id:hodEmployeeId},select:hodEmployeeSelect});
      if(!person) throw new HttpError(404,"The selected employee was not found.");
      if(person.status!=="ACTIVE") throw new HttpError(409,"Choose an active employee as the department HOD.");
    }
    const row=await prisma.department.update({where:{id},data:{hodEmployeeId,hodName:null,hodEmail:null},include:{hodEmployee:{select:hodEmployeeSelect},_count:{select:{employees:true}}}});
    res.json(row);
  }));
  router.put("/employees/:id/reports-to", asyncHandler(async (req, res) => {
    const {reportsToId}=z.object({reportsToId:z.string().trim().min(1).nullable()}).parse(req.body);
    const id=routeParam(req.params.id);
    if(!await prisma.employee.findUnique({where:{id},select:{id:true}})) throw new HttpError(404,"Employee not found.");
    if(reportsToId){
      const boss=await prisma.employee.findUnique({where:{id:reportsToId},select:{status:true}});
      if(!boss) throw new HttpError(404,"The person they report to was not found.");
      if(boss.status!=="ACTIVE") throw new HttpError(409,"Choose an active employee to report to.");
      // Walk up from the new boss: meeting this person again would make a loop.
      let current:string|null=reportsToId;
      for(let steps=0;current&&steps<100;steps++){
        if(current===id) throw new HttpError(409,"Someone can't report to themself or to a person who reports to them.");
        const row:{reportsToId:string|null}|null=await prisma.employee.findUnique({where:{id:current},select:{reportsToId:true}});
        current=row?.reportsToId??null;
      }
    }
    const row=await prisma.employee.update({where:{id},data:{reportsToId},select:{id:true,reportsToId:true}});
    res.json(row);
  }));
  router.get(
    "/employees",
    asyncHandler(async (req, res) => {
      const search = String(req.query.search ?? "").trim();
      const departmentId = String(req.query.departmentId ?? "").trim();
      const employees = await prisma.employee.findMany({
        where: {
          ...(departmentId ? { departmentId } : {}),
          ...(search
            ? {
                OR: [
                  { employeeId: { contains: search, mode: "insensitive" } },
                  { name: { contains: search, mode: "insensitive" } }
                ]
              }
            : {})
        },
        include: { ...employeeWithHod },
        orderBy: { employeeId: "asc" },
      });
      res.json(employees);
    })
  );

  router.post(
    "/employees",
    asyncHandler(async (req, res) => {
      const input = employeeInputSchema.parse(req.body);
      const department = await upsertDepartment(input.department);
      const employee = await prisma.employee.create({
        data: {
          employeeId: input.employeeId,
          name: input.name,
          email: input.email,
          superiorName: input.superiorName || null,
          superiorEmail: input.superiorEmail || null,
          hodName: input.hodName,
          hodEmail: input.hodEmail || null,
          company: input.company,
          base: input.base,
          departmentId: department.id,
          section: input.section ?? null,
          group: input.section === "Roll Making" ? null : input.group ?? null,
          line: input.section === "Roll Making" ? null : input.line ?? null,
          role: input.role,
          status: input.status
        },
        include: { ...employeeWithHod }
      });
      res.status(201).json(employee);
    })
  );

  router.put(
    "/employees/:id",
    asyncHandler(async (req, res) => {
      const input = employeeInputSchema.parse(req.body);
      const id = routeParam(req.params.id);
      const department = await upsertDepartment(input.department);
      const employee = await prisma.employee.update({
        where: { id },
        data: {
          employeeId: input.employeeId,
          name: input.name,
          email: input.email,
          superiorName: input.superiorName || null,
          superiorEmail: input.superiorEmail || null,
          hodName: input.hodName,
          hodEmail: input.hodEmail || null,
          company: input.company,
          base: input.base,
          departmentId: department.id,
          section: input.section ?? null,
          group: input.section === "Roll Making" ? null : input.group ?? null,
          line: input.section === "Roll Making" ? null : input.line ?? null,
          role: input.role,
          status: input.status
        },
        include: { ...employeeWithHod }
      });
      res.json(employee);
    })
  );

  router.delete(
    "/employees/:id",
    asyncHandler(async (req, res) => {
      const id = routeParam(req.params.id);
      const employee = await prisma.employee.update({
        where: { id },
        data: { status: "INACTIVE" }
      });
      res.json(employee);
    })
  );

  router.post(
    "/employees/emails/preview",
    upload.single("file"),
    asyncHandler(async (req, res) => {
      if (!req.file) throw new HttpError(400, "Upload an email .xlsx or .csv file.");
      const employees = await prisma.employee.findMany({ select: { employeeId: true, name: true, email: true } });
      try {
        res.json(await parseEmployeeEmails(req.file.buffer, req.file.originalname, employees));
      } catch (error) {
        throw new HttpError(400, error instanceof Error && "status" in error ? error.message : "The email file could not be read. Choose a valid .xlsx or .csv file.");
      }
    })
  );

  router.post(
    "/employees/emails/commit",
    asyncHandler(async (req, res) => {
      const input = z.object({
        rows: z.array(z.object({ employeeId: z.string().trim().min(1), email: z.string().trim().email().transform((value) => value.toLowerCase()) })).min(1).max(5000),
        replaceExisting: z.boolean().default(false)
      }).parse(req.body);
      if (new Set(input.rows.map((row) => row.employeeId)).size !== input.rows.length || new Set(input.rows.map((row) => row.email)).size !== input.rows.length) {
        throw new HttpError(400, "Choose one unique email address per employee.");
      }
      const result = await prisma.$transaction(async (tx) => {
        let imported = 0; let skipped = 0;
        for (const row of input.rows) {
          const employee = await tx.employee.findUnique({ where: { employeeId: row.employeeId } });
          if (!employee) throw new HttpError(400, `Employee ${row.employeeId} no longer exists. Refresh the preview.`);
          if (employee.email && employee.email.toLowerCase() !== row.email && !input.replaceExisting) { skipped++; continue; }
          const owner = await tx.employee.findFirst({ where: { email: { equals: row.email, mode: "insensitive" }, employeeId: { not: row.employeeId } } });
          if (owner) throw new HttpError(400, "An email address is already assigned to a different employee. Review the matches before saving.");
          // Conditional update protects existing addresses if they change after preview.
          const saved = await tx.employee.updateMany({ where: { employeeId: row.employeeId, email: employee.email }, data: { email: row.email } });
          if (!saved.count) throw new HttpError(409, "An employee email changed while importing. Refresh the preview and try again.");
          imported++;
        }
        return { imported, skipped };
      });
      res.json(result);
    })
  );

  router.post(
    "/employees/production/preview",
    upload.single("file"),
    asyncHandler(async (req, res) => {
      if (!req.file || !/\.xlsx$/i.test(req.file.originalname)) throw new HttpError(400, "Choose the Conversion .xlsx workbook.");
      let roster;
      try { roster = await parseProductionRoster(req.file.buffer); }
      catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "The roster could not be read."); }
      const employees = await prisma.employee.findMany({ where: { employeeId: { in: roster.rows.map(row => row.employeeId) } }, include: { ...employeeWithHod } });
      res.json({ sheet: roster.sheet, rows: roster.rows.map(row => {
        const employee = employees.find(person => person.employeeId === row.employeeId);
        return { ...row, matched: !!employee && /^production$/i.test(employee.department.name.trim()), currentName: employee?.name ?? null };
      }) });
    })
  );

  router.post(
    "/employees/production/commit",
    asyncHandler(async (req, res) => {
      const input = z.object({ rows: z.array(z.object({ employeeId: z.string().regex(/^\d{7}$/), section: z.literal("Conversion"), line: z.enum(["FC1", "MF", "FC3", "LM & SA", "Supervisor"]), group: z.enum(["A", "B", "N", "Normal Shift"]).nullable() })).min(1).max(5000) }).parse(req.body);
      if (new Set(input.rows.map(row => row.employeeId)).size !== input.rows.length) throw new HttpError(400, "Duplicate employee IDs.");
      await prisma.$transaction(async tx => {
        for (const row of input.rows) {
          const employee = await tx.employee.findUnique({ where: { employeeId: row.employeeId }, include: { ...employeeWithHod } });
          if (!employee || !/^production$/i.test(employee.department.name.trim())) throw new HttpError(409, `Employee ${row.employeeId} must be in Production. Refresh the roster preview.`);
          await tx.employee.update({ where: { id: employee.id }, data: { section: row.section, line: row.line, group: row.group } });
        }
      });
      res.json({ imported: input.rows.length });
    })
  );

  router.post(
    "/employees/import/preview",
    upload.single("file"),
    asyncHandler(async (req, res) => {
      if (!req.file) {
        res.status(400).json({ message: "Upload a CSV or Excel file." });
        return;
      }

      try {
        res.json(await parseEmployeeImport(req.file.buffer, req.file.originalname));
      } catch (error) {
        throw new HttpError(400, error instanceof Error && "status" in error ? error.message : "This spreadsheet could not be read. Upload a valid .xlsx or .csv file.");
      }
    })
  );

  router.post(
    "/employees/import/commit",
    asyncHandler(async (req, res) => {
      const input = employeeImportCommitSchema.parse(req.body);

      const result = await prisma.$transaction(async (tx) => {
        let imported = 0;

        for (const row of input.rows) {
          const department = await tx.department.upsert({
            where: { name: row.department },
            update: { code: departmentCode(row.department) },
            create: { name: row.department, code: departmentCode(row.department) }
          });

          await tx.employee.upsert({
            where: { employeeId: row.employeeId },
            update: {
              name: row.name,
              email: row.email,
              company: row.company,
              base: row.base,
              departmentId: department.id,
              section: row.section,
              group: row.group,
              line: row.line,
              role: row.role,
              status: row.status
            },
            create: {
              employeeId: row.employeeId,
              name: row.name,
              email: row.email,
              company: row.company,
              base: row.base,
              departmentId: department.id,
              section: row.section,
              group: row.group,
              line: row.line,
              role: row.role,
              status: row.status
            }
          });

          imported += 1;
        }

        return imported;
      });

      res.json({ imported: result });
    })
  );

  router.get(
    "/training-courses",
    asyncHandler(async (_req, res) => {
      const courses = await prisma.trainingCourse.findMany({ orderBy: { name: "asc" } });
      res.json(courses);
    })
  );

  router.post(
    "/training-courses",
    asyncHandler(async (req, res) => {
      const input = courseInputSchema.parse(req.body);
      const course = await prisma.trainingCourse.create({ data: input });
      res.status(201).json(course);
    })
  );

  router.put(
    "/training-courses/:id",
    asyncHandler(async (req, res) => {
      const input = courseInputSchema.parse(req.body);
      const id = routeParam(req.params.id);
      const course = await prisma.trainingCourse.update({ where: { id }, data: input });
      res.json(course);
    })
  );

  router.delete(
    "/training-courses/:id",
    asyncHandler(async (req, res) => {
      const id = routeParam(req.params.id);
      const course = await prisma.trainingCourse.update({
        where: { id },
        data: { status: "ARCHIVED" }
      });
      res.json(course);
    })
  );

  router.get(
    "/training-sessions",
    asyncHandler(async (_req, res) => {
      const sessions = await prisma.trainingSession.findMany({
        where: { archivedAt: null },
        include: { course: true, completions: { include: { employee: { include: { ...employeeWithHod } } } }, _count: { select: { completions: true } } },
        orderBy: { dateStart: "desc" },
      });
      res.json(sessions);
    })
  );

  router.post(
    "/training-plans",
    asyncHandler(async (req, res) => {
      const input = trainingPlanSchema.parse(req.body);
      const session = await prisma.$transaction(async (tx) => {
        const employees = await tx.employee.count({ where: { id: { in: input.participantEmployeeIds }, status: "ACTIVE" } });
        if (employees !== input.participantEmployeeIds.length) throw new HttpError(400, "Some participants are no longer active. Refresh the employee list.");
        const course = await tx.trainingCourse.findFirst({ where: { name: input.title, category: input.category, status: "ACTIVE" } }) ??
          await tx.trainingCourse.create({ data: { code: `TRN-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`, name: input.title, category: input.category } });
        const created = await tx.trainingSession.create({ data: {
          courseId: course.id, dateStart: new Date(input.dateStart), dateEnd: new Date(input.dateEnd),
          trainerName: input.trainerName, venue: input.venue, capacity: input.capacity, deliveryMethod: input.deliveryMethod, notes:input.notes||null,
          attendanceEnabled: true, attendanceToken: randomBytes(24).toString("base64url"),
          completions: { create: input.participantEmployeeIds.map((employeeId) => ({ employeeId, status: "REQUIRED" })) }
        }, include: { course: true, completions: { include: { employee: { include: { ...employeeWithHod } } } }, _count: { select: { completions: true } } } });
        const emailDelivery = await queueTrainingEmails(tx, created, input.notifyParticipants);
        return { ...created, emailDelivery };
      });
      res.status(201).json(session);
      void processTrainingEmails().catch(() => {});
    })
  );

  router.post(
    "/training-sessions",
    asyncHandler(async (req, res) => {
      const input = sessionInputSchema.parse(req.body);
      const session = await prisma.$transaction(async (tx) => {
        const created = await tx.trainingSession.create({
          data: {
            courseId: input.courseId,
            dateStart: new Date(input.dateStart),
            dateEnd: input.dateEnd ? new Date(input.dateEnd) : undefined,
            trainerName: input.trainerName,
            scopeType: input.scopeType,
            scopeValue: input.scopeValue,
            notes: input.notes
          }
        });

        if (input.participantEmployeeIds.length > 0) {
          await tx.trainingCompletion.createMany({
            data: input.participantEmployeeIds.map((employeeId) => ({
              employeeId,
              sessionId: created.id,
              status: "REQUIRED" as const
            })),
            skipDuplicates: true
          });
        }

        await queueTrainingEmails(tx, created);
        return tx.trainingSession.findUniqueOrThrow({
          where: { id: created.id },
          include: { course: true, _count: { select: { completions: true } } }
        });
      });

      res.status(201).json(session);
    })
  );

  router.get(
    "/training-sessions/:id",
    asyncHandler(async (req, res) => {
      const id = routeParam(req.params.id);
      const session = await prisma.trainingSession.findFirst({
        where: { id, archivedAt: null },
        include: {
          course: true,
          completions: {
            include: { employee: { include: { ...employeeWithHod } } },
            orderBy: { employee: { employeeId: "asc" } }
          }
        }
      });
      if (!session) throw new HttpError(404, "Training was not found.");
      res.json(session);
    })
  );

  router.put(
    "/training-sessions/:id",
    asyncHandler(async (req, res) => {
      const input = sessionInputSchema.parse(req.body);
      const id = routeParam(req.params.id);
      const existing = await prisma.trainingSession.findFirst({ where: { id, archivedAt: null } });
      if (!existing) throw new HttpError(404, "Training was not found.");
      const startChanged = existing.dateStart.toISOString() !== new Date(input.dateStart).toISOString();
      const endChanged = (existing.dateEnd?.toISOString() ?? null) !== (input.dateEnd ? new Date(input.dateEnd).toISOString() : null);
      // Invitations already carry the start date, so a new start needs a new plan. A
      // changed end only moves evaluation emails that have not gone out yet.
      if (startChanged && await prisma.trainingEmailJob.count({ where: { sessionId: id, kind: { in: ["INVITATION", "REMINDER"] } } })) throw new HttpError(409, "This training has email schedules. Delete it and create a new plan with the revised date so participants receive the correct invitation.");
      if (startChanged || endChanged) await prisma.trainingEmailJob.updateMany({ where: { sessionId: id, kind: { in: ["FOLLOW_UP", "SUMMARY_REMINDER"] }, sentAt: null, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CANCELLED", lastError: "Training date changed; rescheduled for the new end time." } });
      const session = await prisma.trainingSession.update({
        where: { id, archivedAt: null },
        data: {
          courseId: input.courseId,
          dateStart: new Date(input.dateStart),
          dateEnd: input.dateEnd ? new Date(input.dateEnd) : null,
          trainerName: input.trainerName,
          scopeType: input.scopeType,
          scopeValue: input.scopeValue,
          notes: input.notes
        },
        include: { course: true, _count: { select: { completions: true } } }
      });
      res.json(session);
    })
  );

  router.delete(
    "/training-sessions/:id",
    asyncHandler(async (req, res) => {
      const id = routeParam(req.params.id);
      await prisma.$transaction(async tx => {
        const found = await tx.trainingSession.findUnique({ where: { id } });
        if (!found) throw new HttpError(404, "Training was not found.");
        await tx.trainingSession.update({ where: { id }, data: { archivedAt: found.archivedAt || new Date() } });
        await tx.trainingEmailJob.updateMany({ where: { sessionId: id, status: { in: ["PENDING", "SENDING", "FAILED"] } }, data: { status: "CANCELLED", claimToken: null, lockedAt: null, lastError: "Training was deleted by HR." } });
        // Invited participants get an Outlook cancellation that removes it from their calendar.
        if (!found.archivedAt) await queueCalendarCancellations(tx, found);
      });
      res.json({ deleted: true });
      void processCalendarCancellations().catch(() => {});
    })
  );

  router.post(
    "/training-sessions/:id/completions/bulk",
    asyncHandler(async (req, res) => {
      const input = bulkCompletionSchema.parse(req.body);
      const id = routeParam(req.params.id);
      if (!(await prisma.trainingSession.count({ where: { id, archivedAt: null } }))) throw new HttpError(404, "Training was not found.");

      await prisma.$transaction(
        input.employeeIds.map((employeeId) =>
          prisma.trainingCompletion.upsert({
            where: { employeeId_sessionId: { employeeId, sessionId: id } },
            update: {
              status: input.status,
              hours: input.hours,
              completedAt: input.completedAt ? new Date(input.completedAt) : input.status === "COMPLETED" ? new Date() : null
            },
            create: {
              employeeId,
              sessionId: id,
              status: input.status,
              hours: input.hours,
              completedAt: input.completedAt ? new Date(input.completedAt) : input.status === "COMPLETED" ? new Date() : null
            }
          })
        )
      );

      res.json({ updated: input.employeeIds.length });
    })
  );

  router.get(
    "/vehicles",
    asyncHandler(async (_req, res) => {
      await ensureFleetData();
      const vehicleRows = await prisma.vehicle.findMany({
        where: { archivedAt: null },
        include: {
          trips: {
            where: { archivedAt: null, status: { in: ["IN_PROGRESS", "AWAITING_DEPARTURE"] } },
            orderBy: { startedAt: "desc" },
            take: 1
          }
        },
        orderBy: { plate: "asc" }
      });
      res.json(vehicleRows.map(({ trips, ...vehicle }) => ({ ...vehicle, activeTrip: trips[0] ?? null })));
    })
  );

  router.get(
    "/vehicles/:id",
    asyncHandler(async (req, res) => {
      const vehicle = await prisma.vehicle.findFirst({
        where: { id: String(req.params.id), archivedAt: null },
        include: { trips: { where: { archivedAt: null, status: { in: ["IN_PROGRESS", "AWAITING_DEPARTURE"] } }, orderBy: { startedAt: "desc" }, take: 1 } }
      });
      if (!vehicle) throw new HttpError(404, "This vehicle QR is no longer available. Please contact the fleet administrator.");
      const { trips, ...details } = vehicle;
      res.json({ ...details, activeTrip: trips[0] ?? null });
    })
  );

  router.get(
    "/vehicle-drivers",
    asyncHandler(async (_req, res) => {
      res.json(await prisma.employee.findMany({
        where: { status: "ACTIVE" },
        select: { id: true, employeeId: true, name: true, role: true, department: { select: { id: true, name: true } } },
        orderBy: [{ name: "asc" }, { employeeId: "asc" }]
      }));
    })
  );

  router.post(
    "/ocr/odometer",
    asyncHandler(async (req, res) => {
      res.json(await recognizeOdometer(req.body));
    })
  );

  router.post(
    "/vehicles",
    asyncHandler(async (req, res) => {
      const input = vehicleInputSchema.parse(req.body);
      const duplicate = await prisma.vehicle.findUnique({ where: { plate: input.plate } });
      if (duplicate) throw new HttpError(409, "A vehicle with this registration number already exists.");
      const vehicle = await prisma.vehicle.create({ data: input });
      res.status(201).json({ ...vehicle, activeTrip: null });
    })
  );

  router.put(
    "/vehicles/:id",
    asyncHandler(async (req, res) => {
      const input = vehicleInputSchema.parse(req.body);
      const id = routeParam(req.params.id);
      const current = await prisma.vehicle.findUnique({
        where: { id },
        include: { trips: { where: { archivedAt: null, status: { in: ["IN_PROGRESS", "AWAITING_DEPARTURE"] } }, orderBy: { startedAt: "desc" }, take: 1 } }
      });
      if (!current) throw new HttpError(404, "Vehicle not found.");
      const duplicate = await prisma.vehicle.findFirst({ where: { plate: input.plate, NOT: { id } } });
      if (duplicate) throw new HttpError(409, "A vehicle with this registration number already exists.");
      const activeTrip = current.trips[0] ?? null;
      if (activeTrip && input.mileage < activeTrip.odometerStart) {
        throw new HttpError(400, `Mileage cannot be below this active trip's starting odometer (${activeTrip.odometerStart} km).`);
      }
      const vehicle = await prisma.vehicle.update({
        where: { id },
        data: { ...input, status: activeTrip ? "IN_USE" : input.status }
      });
      res.json({ ...vehicle, activeTrip });
    })
  );

  router.delete(
    "/vehicles/:id",
    asyncHandler(async (req, res) => {
      const id = routeParam(req.params.id);
      const vehicle = await prisma.vehicle.findUnique({
        where: { id },
        include: { trips: { where: { archivedAt: null, status: { in: ["IN_PROGRESS", "AWAITING_DEPARTURE"] } }, take: 1 } }
      });
      if (!vehicle) throw new HttpError(404, "Vehicle not found.");
      if (vehicle.trips.length) throw new HttpError(409, "Return the active trip before removing this vehicle.");
      if (await prisma.vehicleTrip.count({ where: { vehicleId: id, archivedAt: null, status: "BOOKED" } })) throw new HttpError(409, "Cancel or move this car's upcoming bookings before removing it.");
      await prisma.vehicle.update({
        where: { id },
        data: { archivedAt: new Date(), status: "OUT_OF_SERVICE" }
      });
      res.json({ removed: true });
    })
  );

  router.get(
    "/vehicle-trips",
    asyncHandler(async (req, res) => {
      await ensureFleetData();
      const vehicleId = String(req.query.vehicleId ?? "").trim();
      const status = String(req.query.status ?? "").trim();
      const trips = await prisma.vehicleTrip.findMany({
        where: {
          archivedAt: null,
          ...(vehicleId ? { vehicleId } : {}),
          ...(status === "IN_PROGRESS" || status === "COMPLETED" ? { status } : {})
        },
        // Where the phone was when the trip started and ended, for the history map.
        include: { vehicle: true, pings: { orderBy: { recordedAt: "asc" }, select: { kind: true, latitude: true, longitude: true, accuracy: true, recordedAt: true } } },
        orderBy: { startedAt: "desc" },
        take: 100
      });
      res.json(trips);
    })
  );

  router.post(
    "/vehicle-trips/start",
    asyncHandler(async (req, res) => {
      const input = startVehicleTripSchema.parse(req.body);
      await ensureFleetData();
      const trip = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${input.vehicleId} FOR UPDATE`;
        const vehicle = await tx.vehicle.findUniqueOrThrow({ where: { id: input.vehicleId } });
        if (vehicle.archivedAt) throw new HttpError(409, "This vehicle is no longer in the active fleet.");
        const activeTrip = await tx.vehicleTrip.findFirst({ where: { vehicleId: input.vehicleId, archivedAt: null, status: { in: ["IN_PROGRESS", "AWAITING_DEPARTURE"] } } });
        if (activeTrip || vehicle.status === "IN_USE") throw new HttpError(409, "This vehicle already has an active trip.");
        if (vehicle.status === "SERVICE_DUE" || vehicle.status === "OUT_OF_SERVICE" || vehicle.mileage >= vehicle.serviceAt || (vehicle.serviceDueDate && vehicle.serviceDueDate <= new Date())) throw new HttpError(409, "This vehicle is not cleared for use.");
        if(input.conditionBefore !== "GOOD") throw new HttpError(409, "Report this vehicle's condition to HR before driving.");
        if (input.odometerStart < vehicle.mileage) throw new HttpError(400, `Starting odometer cannot be below ${vehicle.mileage} km.`);

        const created = await tx.vehicleTrip.create({ data: {...input, departedAt:new Date(),mileageMismatch:input.odometerStart!==vehicle.mileage} });
        await tx.vehicle.update({
          where: { id: vehicle.id },
          data: { status: "IN_USE", mileage: input.odometerStart }
        });
        return tx.vehicleTrip.findUniqueOrThrow({ where: { id: created.id }, include: { vehicle: true } });
      });
      res.status(201).json(trip);
    })
  );

  router.put(
    "/vehicle-trips/:id/complete",
    asyncHandler(async (req, res) => {
      res.json(await completeVehicleTrip(routeParam(req.params.id), req.body));
    })
  );

  return router;
};
