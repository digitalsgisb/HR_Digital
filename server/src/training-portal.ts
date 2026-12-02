import {publicTrainingPage,publicTrainingStyles} from "./public-training-ui.js";
import {trainingDetailsPage, type PublicTrainingDetails} from "./training-details-view.js";
import { departmentWithHod } from "./department-hod.js";
import { participantFields, reviewerFields, evaluationSchema, reviewSchema, missingFields, reviewDueDate, resolvedHod, resolvedHodName, withoutInapplicable, orderedParticipantAnswers, orderedReviewAnswers, EVALUATION_COMPANY, type EvaluationField } from "./training-evaluation.js";
import { actionBar, evaluationScript, renderAnswerList, renderAttachments, renderQuestion, renderTextQuestion } from "./evaluation-form.js";
import { evaluationPdf, evaluationPdfName } from "./evaluation-pdf.js";
import { workingMorningFrom } from "./training-email-schedule.js";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "./prisma.js";
import { attendanceUrl, AttendanceError } from "./attendance.js";
export const escapeHtml = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const attachmentSchema = z.object({ name: z.string().trim().min(1).max(180), data: z.string().max(2800000).regex(/^data:(application\/pdf|image\/png|image\/jpeg|text\/plain|application\/vnd.openxmlformats-officedocument.wordprocessingml.document);base64,[A-Za-z0-9+/=]+$/) });
export const summarySchema = z.object({ learning: z.string().trim().max(20000).default(""), application: z.string().trim().max(20000).default(""), feedback: z.string().trim().max(20000).default(""), notes: z.string().max(50000).default(""), attachments: z.array(attachmentSchema).max(3).default([]), evaluation: evaluationSchema.optional(), submit: z.boolean().default(false) }).superRefine((v, ctx) => { if (v.submit && (!v.learning || !v.application))
    ctx.addIssue({ code: "custom", message: "Please describe what you learned and how you will apply it." }); if(v.submit && (!v.evaluation || missingFields(v.evaluation).length)) ctx.addIssue({code:"custom",message:"Please complete all Section A questions, including applicable explanations."}); });
export const trainingPortalUrl = (path: string) => new URL(path, attendanceUrl("placeholder")).toString();
export function createTrainingReviewRouter() { const router = Router();
router.get("/training-summaries/:id/pdf",async(req,res,next)=>{try{
 const record=await prisma.trainingCompletion.findUnique({where:{id:String(req.params.id)},include:{employee:{include:{department:departmentWithHod}},session:{include:{course:true}}}});
 if(!record?.summarySubmittedAt) throw new AttendanceError(404,"This evaluation has not been submitted yet.");
 res.set("Cache-Control","no-store").type("pdf").set("Content-Disposition",`${req.query.download?"attachment":"inline"}; filename="${evaluationPdfName(record)}"`).send(await evaluationPdf(record));
}catch(e){next(e);}});
// HR's read-only view of the three-month review form (Section A to reread, then B–D) as the reviewer sees it.
router.get("/training-summaries/:id/review-preview",async(req,res,next)=>{try{
 const record=await prisma.trainingCompletion.findUnique({where:{id:String(req.params.id)},include:{employee:true,session:{include:{course:true}}}});
 if(!record||record.session.archivedAt||!record.session.dateEnd) throw new AttendanceError(404,"This review is unavailable.");
 res.set("Cache-Control","no-store").set("X-Robots-Tag","noindex, nofollow").type("html").send(publicTrainingPage(reviewPage(record,false,true),{title:"Three-month review preview",section:"Training evaluation",variant:"evaluation",script:""}));
}catch(e){next(e);}});
router.get("/training-summaries/status",async(_req,res,next)=>{try{
 const now=new Date();const base={summarySubmittedAt:null,status:{in:["REQUIRED","COMPLETED"] as ("REQUIRED"|"COMPLETED")[]},employee:{status:"ACTIVE" as const}};
 const [outstanding,overdue,submitted]=await Promise.all([prisma.trainingCompletion.count({where:{...base,session:{archivedAt:null,dateEnd:{lte:now}}}}),prisma.trainingCompletion.count({where:{...base,session:{archivedAt:null,dateEnd:{lte:new Date(now.getTime()-7*86400000)}}}}),prisma.trainingCompletion.count({where:{summarySubmittedAt:{not:null},session:{archivedAt:null}}})]);
 res.json({outstanding,overdue,submitted});
}catch(e){next(e);}});
router.put("/training-summaries/:id/comments",async(req,res,next)=>{try{const input=z.object({hrComments:z.string().max(20000)}).parse(req.body);await prisma.trainingCompletion.update({where:{id:String(req.params.id)},data:input});res.json({message:"HR comments saved."});}catch(e){next(e);}});
 router.get("/training-summaries", async (_req, res, next) => { try {
    const records = await prisma.trainingCompletion.findMany({ where: { session: { archivedAt: null } }, include: { employee: {include:{department:departmentWithHod}}, session: { include: { course: true, emailJobs: { where: { kind: "HOD_SUMMARY" }, select: { employeeId: true, status: true, lastError: true } } } } }, orderBy: { session: { dateStart: "desc" } } });
    res.json(records.map(r => ({ id: r.id, employeeId: r.employee.employeeId, name: r.employee.name || r.employee.employeeId, hodEmail: resolvedHod(r.employee), department: r.employee.department?.name || "", evaluation: r.evaluation, answers: orderedParticipantAnswers(r), reviewAnswers: r.reviewSubmittedAt ? orderedReviewAnswers(r.review) : [], review: r.review, reviewSubmittedAt:r.reviewSubmittedAt, reviewDueAt:r.session.dateEnd?reviewDueDate(r.session.dateEnd):null, hrComments:r.hrComments, training: r.session.course.name, dateEnd: r.session.dateEnd, attendance: r.status, employeeStatus:r.employee.status, submittedAt: r.summarySubmittedAt, learning: r.summaryLearning, application: r.summaryApplication, feedback: r.summaryFeedback, notes: r.summaryNotes, attachments: r.summaryAttachments || [], delivery: r.session.emailJobs.find(j => j.employeeId === r.employeeId) || null, url: trainingPortalUrl(`/training/summary/${r.summaryToken}`) })));
}
catch (e) {
    next(e);
} }); return router; }
const token = (value: unknown) => z.string().regex(/^[A-Za-z0-9_-]{20,64}$/).parse(value);
export function createTrainingPortalRouter() {
    const router = Router();
    router.get("/portal.css",(_req,res)=>res.type("css").send(publicTrainingStyles));
    router.get("/portal.js", (_q, r) => r.type("js").send(evaluationScript));
    router.get("/details/:token", async (req, res, next) => { try {
        const session = await prisma.trainingSession.findFirst({ where: { detailsToken: token(req.params.token), archivedAt: null }, include: { course: true } });
        if (!session)
            throw new AttendanceError(404, "Training was not found. Contact HR.");
        res.set("Cache-Control","no-store").set("X-Robots-Tag","noindex, nofollow").type("html").send(publicTrainingPage(trainingDetailsPage(session),{title:session.course.name,script:"",variant:"details"}));
    }
    catch (e) {
        next(e);
    } });
    const load = loadSummary;
    router.get("/summary/:token", async (req, res, next) => { try {
        const record = await load(req.params.token);
        res.set("Cache-Control", "no-store").type("html").send(evaluationShell(participantPage(record, req.query.saved === "draft")));
    }
    catch (e) {
        next(e);
    } });
    router.get("/summary/:token/people", async (req, res, next) => { try { await load(req.params.token); res.json(await findPeople(req.query.q)); } catch (e) { next(e); } });
    router.get("/review/:token/people", async (req, res, next) => { try { await loadReview(req.params.token); res.json(await findPeople(req.query.q)); } catch (e) { next(e); } });
    router.post("/summary/:token", async (req, res, next) => { try {
        const record = await load(req.params.token);
        if (record.summarySubmittedAt) {
            res.json({ message: "Your summary has already been submitted." });
            return;
        }
        const input = summarySchema.parse(req.body);
        if (input.evaluation) input.evaluation = withoutInapplicable({ ...input.evaluation, company: EVALUATION_COMPANY });
        await prisma.$transaction(async (tx) => { const saved = await tx.trainingCompletion.updateMany({ where: { id: record.id, summarySubmittedAt: null, session: { archivedAt: null }, status: { in: ["REQUIRED", "COMPLETED"] } }, data: { summaryLearning: input.learning, summaryApplication: input.application, summaryFeedback: input.feedback, summaryNotes: input.notes, summaryAttachments: input.attachments, ...(input.evaluation?{evaluation: input.evaluation}:{}), ...(input.submit ? { summarySubmittedAt: new Date() } : {}) } }); if (!saved.count)
            throw new AttendanceError(409, "Summary changed. Please reload."); if (input.submit) {
            await tx.trainingEmailJob.updateMany({ where: { sessionId: record.sessionId, employeeId: record.employeeId, kind: { in: ["FOLLOW_UP", "SUMMARY_REMINDER"] }, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CANCELLED" } });
            await tx.trainingEmailJob.upsert({where:{sessionId_employeeId_kind:{sessionId:record.sessionId,employeeId:record.employeeId,kind:"SUPERIOR_REVIEW"}},create:{sessionId:record.sessionId,employeeId:record.employeeId,kind:"SUPERIOR_REVIEW",recipient:record.employee.superiorEmail||resolvedHod(record.employee),dueAt:workingMorningFrom(reviewDueDate(record.session.dateEnd!)),expiresAt:new Date("9999-12-31")},update:{}});
            await tx.trainingEmailJob.upsert({ where: { sessionId_employeeId_kind: { sessionId: record.sessionId, employeeId: record.employeeId, kind: "HOD_SUMMARY" } }, create: { sessionId: record.sessionId, employeeId: record.employeeId, kind: "HOD_SUMMARY", recipient: resolvedHod(record.employee), dueAt: new Date(), expiresAt: new Date("9999-12-31") }, update: {} });
        } });
        res.json({ message: input.submit ? "Summary submitted. Thank you!" : "Draft saved. You can return using the same link." });
    }
    catch (e) {
        next(e);
    } });
    router.get("/review/:token", async (req,res,next)=>{try {
      const record=await loadReview(req.params.token);
      res.set("Cache-Control","no-store").type("html").send(evaluationShell(reviewPage(record, req.query.saved==="draft")));
    }catch(e){next(e);}});
    router.post("/review/:token", async(req,res,next)=>{try{
      const input=z.object({evaluation:reviewSchema,submit:z.boolean().default(false)}).parse(req.body);
      input.evaluation=withoutInapplicable(input.evaluation,true);
      const record=await loadReview(req.params.token);
      if(record.reviewSubmittedAt){res.json({message:"Review already submitted."});return;}
      if(!record.summarySubmittedAt || new Date()<reviewDueDate(record.session.dateEnd!)) throw new AttendanceError(409,"Review opens three months after training, after Section A is submitted.");
      if(input.submit && missingFields(input.evaluation,true).length) throw new AttendanceError(400,"Complete all review, feedback and skills-map fields before submission.");
      const areas=input.evaluation.improvements.split(" | ").filter(Boolean);
      const allowed=reviewerFields.find(f=>f.key==="improvements")!.options!;
      if(areas.some(area=>!allowed.includes(area)) || (areas.includes("No improvements observed")&&areas.length>1)) throw new AttendanceError(400,"Select valid improvement areas, or select no improvements on its own.");
      for(const [key,value] of Object.entries(input.evaluation)) if(key.endsWith("Date")&&value&&(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value||value>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kuala_Lumpur",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()))) throw new AttendanceError(400,"Enter a valid review date that is not in the future.");
      if(input.submit){const a=input.evaluation;const earliest=reviewDueDate(record.session.dateEnd!).toLocaleDateString("en-CA",{timeZone:"Asia/Kuala_Lumpur"});if(a.reviewDate<earliest||a.discussionDate<a.reviewDate||a.hodDate<a.discussionDate||a.skillsUpdatedDate<a.reviewDate)throw new AttendanceError(400,"Review dates must follow the three-month due date; feedback and HOD review must follow the review in order.");}
      const result=await prisma.trainingCompletion.updateMany({where:{id:record.id,reviewSubmittedAt:null,session:{archivedAt:null}},data:{review:input.evaluation,...(input.submit?{reviewSubmittedAt:new Date()}:{})}});
      if(!result.count) throw new AttendanceError(409,"Review changed. Reload the page.");
      res.json({message:input.submit?"Review submitted to HR.":"Draft saved."});
    }catch(e){next(e);}});
    return router;
}
async function loadReview(value:unknown){
 const record=await prisma.trainingCompletion.findUnique({where:{reviewToken:token(value)},include:{employee:true,session:{include:{course:true}}}});
 if(!record||record.session.archivedAt||!record.session.dateEnd||!["REQUIRED","COMPLETED"].includes(record.status)||record.employee.status!=="ACTIVE") throw new AttendanceError(404,"This review is unavailable. Contact HR.");
 return record;
}
async function loadSummary(value: unknown) { const record = await prisma.trainingCompletion.findUnique({ where: { summaryToken: token(value) }, include: { employee: {include:{department:departmentWithHod}}, session: { include: { course: true } } } }); if (!record || record.session.archivedAt || !["REQUIRED", "COMPLETED"].includes(record.status) || record.employee.status !== "ACTIVE")
        throw new AttendanceError(404, "This training summary is unavailable. Contact HR."); if (!record.session.dateEnd || record.session.dateEnd > new Date())
        throw new AttendanceError(409, "The summary opens after training ends."); return record; }
const evaluationShell = (body: string) => publicTrainingPage(body, { title: "Training evaluation", section: "Training evaluation", variant: "evaluation" });
const longDate = (value: Date) => value.toLocaleDateString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });
const field = (fields: EvaluationField[], key: string) => fields.find(f => f.key === key)!;
const questions = (fields: EvaluationField[], keys: string[], data: Record<string, string>) => keys.map(key => renderQuestion(field(fields, key), data)).join("");
const section = (title: string, body: string, note = "") => `<section class="eval-section"><h2>${escapeHtml(title)}</h2>${note ? `<p class="eval-section-note">${escapeHtml(note)}</p>` : ""}${body}</section>`;
const record = (rows: Array<[string, string]>) => `<dl class="eval-record">${rows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>`;
const message = (draft: boolean) => `<p id="message" role="status" tabindex="-1"${draft ? ' data-state="success"' : ""}>${draft ? "Draft saved. Open the same link to carry on." : ""}</p>`;
function header(title: string, course: string, when: Date, lead: string) {
  return `<header class="eval-head"><p class="eval-ref">Form FR-HR-002, revision 2</p><h1>${escapeHtml(title)}</h1><p class="eval-course"><strong>${escapeHtml(course)}</strong><span>${escapeHtml(longDate(when))}</span></p><p class="eval-lead">${lead}</p></header>`;
}
const sectionAAnswers = (r: { evaluation: unknown; summaryLearning: string | null; summaryApplication: string | null; summaryFeedback: string | null; summaryNotes: string | null }) =>
  renderAnswerList(participantFields.filter(f => f.key !== "company"), r.evaluation, { relevance: [["3. What skills or knowledge did you learn?", r.summaryLearning]], opportunityReason: [["5. In which areas of your job will you apply the skills?", r.summaryApplication]] }, [["Feedback or support needed", r.summaryFeedback], ["Notes and useful materials", r.summaryNotes]]);
const done = (title: string, body: string) => `<div class="eval-done"><span class="eval-done-mark" aria-hidden="true"></span><div><h2>${escapeHtml(title)}</h2><p>${body}</p></div></div>`;

type PortalRecord = Awaited<ReturnType<typeof loadSummary>>;

function participantPage(r: PortalRecord, draft: boolean) {
  const s = r.session, due = new Date(s.dateEnd!.getTime() + 7 * 86400000), late = due < new Date();
  const hod = resolvedHodName(r.employee) || resolvedHod(r.employee) || "Not assigned yet — HR will add one";
  const saved = { ...((r.evaluation || {}) as Record<string, string>) };
  if (!saved.superior) saved.superior = r.employee.superiorName || "";
  const facts = record([["Participant", r.employee.name || r.employee.employeeId], ["Employee no.", r.employee.employeeId], ["Department", r.employee.department?.name || "—"], ["Company", EVALUATION_COMPANY], ["Head of department", hod]]);
  if (r.summarySubmittedAt) {
    return `${header("Training evaluation", s.course.name, s.dateStart, "Thank you. This is what you submitted.")}${facts}${done("Evaluation submitted", `Received ${escapeHtml(longDate(r.summarySubmittedAt))}. HR has your answers and a PDF copy is sent to your head of department.`)}<section class="eval-section"><h2>Your answers</h2>${sectionAAnswers(r)}</section>`;
  }
  const lead = `${late ? "This was due" : "Please submit by"} <strong>${escapeHtml(longDate(due))}</strong>. Reminders arrive every three days until you submit. Save a draft any time and come back with the same link.`;
  const files = Array.isArray(r.summaryAttachments) ? r.summaryAttachments as Array<{ name: string }> : [];
  return `${header("Training evaluation", s.course.name, s.dateStart, lead)}${facts}<form class="eval-form" novalidate><input type="hidden" name="eval_company" value="${escapeHtml(EVALUATION_COMPANY)}">`
    + section("Before the course", questions(participantFields, ["superior", "vendor", "briefing", "briefingFeeling"], saved))
    + section("The course", questions(participantFields, ["relevance"], saved) + renderTextQuestion("learning", "3. What skills or knowledge did you learn?", r.summaryLearning))
    + section("Back at work", questions(participantFields, ["opportunity", "opportunityReason"], saved) + renderTextQuestion("application", "5. In which areas of your job will you apply the skills?", r.summaryApplication) + questions(participantFields, ["confidence", "confidenceReason", "assistance"], saved))
    + section("Anything else", renderTextQuestion("feedback", "Feedback on the training, or support you need", r.summaryFeedback, false) + renderTextQuestion("notes", "Your notes and useful materials", r.summaryNotes, false) + renderAttachments(files), "Optional. Notes and files go to HR and your head of department with the evaluation.")
    + `${message(draft)}${actionBar("Submit evaluation")}</form>`;
}

/** `preview`: HR's read-only view of exactly what the reviewer gets, whatever the review's state. */
export function reviewPage(r: Awaited<ReturnType<typeof loadReview>>, draft: boolean, preview = false) {
  const due = reviewDueDate(r.session.dateEnd!), participant = r.employee.name || r.employee.employeeId;
  const lead = `Three months after training, review how ${escapeHtml(participant)} is applying it. Start by rereading their evaluation below, then complete Section B. Fill in C after your feedback discussion and D after updating the skills map; save a draft between stages. Typed names record acknowledgement; they are not digital signatures.`;
  const facts = record([["Participant", participant], ["Employee no.", r.employee.employeeId], ["Review opens", longDate(due)]]);
  // Open by default: the reviewer is asked to reread Section A before answering Section B.
  const sectionA = `<details class="eval-section eval-a" open><summary><h2>Section A: ${escapeHtml(participant)}'s evaluation</h2></summary>${r.summarySubmittedAt ? `<p class="eval-section-note">Submitted ${escapeHtml(longDate(r.summarySubmittedAt))}, after the training. Reread it before you complete Section B.</p>${sectionAAnswers(r)}` : "<p>Not submitted yet.</p>"}</details>`;
  const banner = preview ? `<p class="eval-wait"><strong>HR preview.</strong> This is the form the reviewer (${escapeHtml(r.employee.superiorName || r.employee.superiorEmail || "immediate superior or HOD")}) completes. ${r.reviewSubmittedAt ? `They submitted it on ${escapeHtml(longDate(r.reviewSubmittedAt))}.` : new Date() < due ? `It opens for them on ${escapeHtml(longDate(due))}.` : "It is open for them now."} Nothing can be changed here.</p>` : "";
  const head = header("Three-month review", r.session.course.name, r.session.dateStart, lead) + banner + facts;
  if (r.reviewSubmittedAt && !preview) return `${head}${done("Review submitted to HR", `Received ${escapeHtml(longDate(r.reviewSubmittedAt))}.`)}<section class="eval-section"><h2>Your review</h2>${renderAnswerList(reviewerFields, r.review)}</section>${sectionA}`;
  if (!r.summarySubmittedAt && !preview) return `${head}<p class="eval-wait">The participant has not submitted Section A yet. This review opens once they do.</p>`;
  if (new Date() < due && !preview) return `${head}<p class="eval-wait">This review opens on <strong>${escapeHtml(longDate(due))}</strong>, three months after training.</p>${sectionA}`;
  const saved = (r.review || {}) as Record<string, string>;
  const body = section("B.I Applying the skills", questions(reviewerFields, ["demonstrated", "applicationExamples", "applied"], saved))
    + section("B.II Effect on job performance", questions(reviewerFields, ["impact", "improvements", "improvementOther"], saved))
    + section("B.III Training effectiveness", questions(reviewerFields, ["effectiveness", "objectives", "improvement", "reviewer", "reviewDate"], saved))
    + section("C. Feedback discussion", questions(reviewerFields, ["discussionDate", "conductedBy", "employeeAcknowledgement", "hodAcknowledgement", "hodDate"], saved), "Complete after you discuss this review with the participant.")
    + section("D. Skills map", questions(reviewerFields, ["skillsUpdatedBy", "skillsUpdatedDate"], saved), "Complete after the participant's skills map is updated.");
  if (preview) return `${head}${sectionA}<form class="eval-form" novalidate><fieldset class="eval-preview" disabled>${body}</fieldset></form>`;
  return `${head}${sectionA}<form class="eval-form" novalidate>${body}${message(draft)}${actionBar("Submit review to HR")}</form>`;
}

/** Name suggestions for the superior / reviewer fields. Names and departments of active staff only. */
async function findPeople(value: unknown) {
  const q = z.string().trim().min(2).max(60).safeParse(value);
  if (!q.success) return [];
  const rows = await prisma.employee.findMany({ where: { status: "ACTIVE", name: { not: null }, OR: [{ name: { contains: q.data, mode: "insensitive" } }, { employeeId: { startsWith: q.data, mode: "insensitive" } }] }, select: { name: true, department: { select: { name: true } } }, orderBy: { name: "asc" }, take: 8 });
  return rows.map(row => ({ name: row.name!, detail: row.department?.name || "" }));
}

