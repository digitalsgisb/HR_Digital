import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { prisma } from "./prisma.js";
import { AttendanceError, checkInSchema, matchedParticipant, participantsByIdPrefix } from "./attendance.js";
import { evaluationOpensAt } from "./training-evaluation.js";
import { attendedTraining } from "./training-email-schedule.js";
import { idLookupClient, idLookupField } from "./id-lookup.js";
import { publicTrainingPage, portalFacts, portalHead } from "./public-training-ui.js";
import { trainingTimeRange } from "./training-details-view.js";

// The evaluation QR: one link per training (it reuses the training's details
// token) for people without an email address. They pick themselves from the
// training's list and are taken to their own FR-HR-002 evaluation form.
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]!);
const format = (date: Date) => new Intl.DateTimeFormat("en-MY", { timeZone:"Asia/Kuala_Lumpur", dateStyle:"medium", timeStyle:"short" }).format(date);
const shell = (content: string) => publicTrainingPage(content, { title:"Training evaluation", section:"Training evaluation", script:"/training/evaluate/client.js", variant:"attendance" });
const startSchema = checkInSchema;

export async function evaluationEntrySession(token: string) {
  if (!tokenSchema.safeParse(token).success) throw new AttendanceError(404, "This evaluation link is invalid. Please ask HR for the current QR code.");
  const session = await prisma.trainingSession.findFirst({ where: { detailsToken: token, archivedAt: null }, include: { course: true } });
  if (!session) throw new AttendanceError(404, "This evaluation link is invalid. Please ask HR for the current QR code.");
  if (!session.dateEnd) throw new AttendanceError(409, "This training has no end time yet, so its evaluation can't open. Please contact HR.");
  return { session, opensAt: evaluationOpensAt(session.dateEnd, session.evaluationOpenedAt), dueAt: new Date(session.dateEnd.getTime() + 7 * 86400000) };
}

async function openSession(token: string, now = new Date()) {
  const entry = await evaluationEntrySession(token);
  if (now < entry.opensAt) throw new AttendanceError(409, `The evaluation opens at ${format(entry.opensAt)}, 30 minutes before the training ends.`);
  return entry;
}

export async function startEvaluation(token: string, input: z.infer<typeof startSchema>, now = new Date()) {
  const { session } = await openSession(token, now);
  const record = await matchedParticipant(session.id, input.employeeId, input.name);
  // No attendance, no evaluation. Someone already submitted can still view their answers.
  if (!record.summarySubmittedAt && !attendedTraining(record)) throw new AttendanceError(409, "We have no check-in for you at this training, so there is no evaluation to fill in. Check in with the attendance QR code first, or contact HR if you attended.");
  return { url: `/training/summary/${record.summaryToken}`, submitted: !!record.summarySubmittedAt, name: record.employee.name };
}

const clientScript = String.raw`const form=document.querySelector('form');
${idLookupClient}
if(form) form.addEventListener('submit',async event=>{
  event.preventDefault(); if(!form.reportValidity()) return;
  const button=form.querySelector('button'), output=document.querySelector('#message'), label=button.textContent;
  button.disabled=true; button.dataset.state='done'; button.textContent='Opening your evaluation';
  output.removeAttribute('data-state'); output.textContent='';
  try {
    const response=await fetch(form.action,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',body:JSON.stringify({employeeId:form.elements.employeeId.value,name:form.elements.name.value,confirmed:form.elements.confirmed.checked})});
    const data=await response.json(); if(!response.ok) throw new Error(data.message||'Your evaluation could not be opened.');
    location.assign(data.url);
  } catch(error) { output.dataset.state='error'; output.textContent=error.message||'Connection failed. Please try again.'; button.disabled=false; delete button.dataset.state; button.textContent=label; output.focus(); }
});`;

export function createEvaluationEntryRouter() {
  const router = Router();
  const attempts = new Map<string, { count:number; until:number }>();
  const limit = (key: string, res: Response, max: number) => {
    const now = Date.now(); const prior = attempts.get(key); const bucket = !prior || prior.until < now ? { count:0, until:now + 10 * 60000 } : prior;
    if (++bucket.count > max) { res.set("Retry-After", String(Math.max(1, Math.ceil((bucket.until - now) / 1000)))); throw new AttendanceError(429, "Too many attempts. Please wait a few minutes or contact HR."); }
    if (attempts.size >= 10000 && !attempts.has(key)) attempts.delete(attempts.keys().next().value!);
    attempts.set(key, bucket);
  };
  router.use((_req, res, next) => { res.set({ "Cache-Control":"no-store", "Referrer-Policy":"no-referrer", "X-Robots-Tag":"noindex, nofollow" }); next(); });
  router.get("/client.js", (_req, res) => { res.type("application/javascript").send(clientScript); });
  router.get("/:token", async (req, res, next) => {
    try {
      const token = String(req.params.token);
      const { session, opensAt, dueAt } = await evaluationEntrySession(token);
      const early = new Date() < opensAt;
      const when = new Intl.DateTimeFormat("en-MY", { timeZone:"Asia/Kuala_Lumpur", dateStyle:"long" }).format(session.dateStart);
      const heading = portalHead({ ref:"Training evaluation · Form FR-HR-002", title:session.course.name, when, status: early ? ["waiting", "Evaluation opens soon"] : ["open", "Evaluation is open"] });
      const aside = `<aside class="attendance-session">${portalFacts([["Time", trainingTimeRange(session)], ["Venue", session.venue || "Ask HR"], ["Evaluation opens", format(opensAt)], ["Please submit by", format(dueAt)]], "portal-facts-stack")}<p class="portal-aside-note">Only people who checked in to this training can open its evaluation. If you have a work email, the same form is in your inbox. All times are Malaysia time.</p></aside>`;
      const body = early
        ? `<section class="portal-card portal-card-wait attendance-form-card"><h2>The evaluation opens ${escape(format(opensAt))}</h2><p>That's 30 minutes before the training ends. Scan this QR code again then.</p></section>`
        : `<section class="portal-card attendance-form-card"><h2>Fill in your evaluation for this training</h2><p>This opens your evaluation for <strong>${escape(session.course.name)}</strong> only. Type your employee ID and pick your name. You don't need an email address.</p><form action="/training/evaluate/${escape(token)}/start" method="post">${idLookupField({ lookup:`/training/evaluate/${escape(token)}/lookup`, doneKey:"submitted", doneLabel:"Submitted", doneText:"You've already submitted it. You can still view your answers." })}<label>Full name<input name="name" type="text" required minlength="2" maxlength="200" autocomplete="name" placeholder="As HR has it"></label><label class="consent"><input type="checkbox" name="confirmed" required><span>I am filling in my own evaluation for this training.</span></label><button type="submit" class="attendance-submit">Open my evaluation</button></form><div id="message" role="status" tabindex="-1" aria-live="polite"></div><noscript>Turn on JavaScript to open your evaluation.</noscript></section>`;
      res.type("html").send(shell(`${heading}<div class="portal-columns attendance-layout">${body}${aside}</div>`));
    } catch (error) { if (error instanceof AttendanceError) res.status(error.status).type("html").send(shell(`<section class="portal-card error-card"><h1>Evaluation unavailable</h1><p>${escape(error.message)}</p><p>Contact Human Resources for help with your training evaluation.</p></section>`)); else next(error); }
  });
  router.get("/:token/lookup", async (req, res, next) => {
    try {
      const token = String(req.params.token);
      limit(`lookup:${req.ip}:${token}`, res, 300);
      const { session } = await openSession(token);
      res.json({ matches: await participantsByIdPrefix(session.id, String(req.query.employeeId ?? "")) });
    } catch (error) { if (error instanceof z.ZodError) { res.status(400).json({ message:"Type at least 3 characters of your employee ID." }); return; } next(error); }
  });
  router.post("/:token/start", async (req, res, next) => {
    try {
      const token = String(req.params.token);
      limit(`${req.ip}:${token}`, res, 1000);
      res.json(await startEvaluation(token, startSchema.parse(req.body)));
    } catch (error) { next(error); }
  });
  router.use((_req, res) => { res.status(404).type("html").send(shell('<section class="portal-card error-card"><h1>Evaluation unavailable</h1><p>Please use the evaluation QR code supplied by HR.</p></section>')); });
  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AttendanceError) { res.status(error.status).json({ message:error.message }); return; }
    if (error instanceof z.ZodError) { res.status(400).json({ message:"Enter your employee ID, full name, and confirm that this is your own evaluation." }); return; }
    res.status(503).json({ message:"The evaluation is temporarily unavailable. Please contact HR or try again later." });
  });
  return router;
}
