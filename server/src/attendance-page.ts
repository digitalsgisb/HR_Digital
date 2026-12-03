import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { AttendanceError, attendanceTokenSchema, checkInSchema, lookupAttendanceParticipants, publicAttendanceSession, registerAttendance } from "./attendance.js";
import {publicTrainingPage,portalFacts,portalHead} from "./public-training-ui.js";
import { idLookupClient, idLookupField } from "./id-lookup.js";
import {trainingTimeRange} from "./training-details-view.js";

const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]!);
const format = (date: Date) => new Intl.DateTimeFormat("en-MY", { timeZone:"Asia/Kuala_Lumpur", dateStyle:"medium", timeStyle:"short" }).format(date);
const shell = (content:string) => publicTrainingPage(content,{title:"Training attendance",section:"Training attendance",script:"/attendance/client.js",variant:"attendance"});

const clientScript = String.raw`const form=document.querySelector('form');
${idLookupClient}
if(form) form.addEventListener('submit',async event=>{
  event.preventDefault(); if(!form.reportValidity()) return;
  const button=form.querySelector('button'), output=document.querySelector('#message');
  const label=button.textContent, name=form.elements.name.value.trim(), training=(form.dataset&&form.dataset.training)||'';
  const reduce=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nl=String.fromCharCode(10);
  button.disabled=true; if(button.dataset) button.dataset.state='done'; button.textContent='Submitted';
  // Optimistic: show the receipt straight away while HR records save it,
  // and put the form back with the reason if the save fails.
  const reveal=new Promise(resolve=>setTimeout(()=>{
    output.dataset.state='success'; output.dataset.pending='1';
    output.textContent=['Attendance received. Thank you!',name,training].filter(Boolean).join(nl);
    form.hidden=true; resolve();
  },reduce?0:420));
  try {
    const response=await fetch(form.action,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',body:JSON.stringify({employeeId:form.elements.employeeId.value,name:form.elements.name.value,confirmed:form.elements.confirmed.checked})});
    const data=await response.json(); if(!response.ok) throw new Error(data.message||'Attendance could not be saved.');
    await reveal;
    output.textContent=[data.message,data.name,data.training,'Recorded: '+new Intl.DateTimeFormat('en-MY',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'medium',timeStyle:'short'}).format(new Date(data.checkedInAt))].join(nl);
    delete output.dataset.pending; output.dataset.state='success'; form.hidden=true; output.focus();
  } catch(error) {
    await reveal; delete output.dataset.pending; form.hidden=false;
    output.dataset.state='error'; output.textContent=error.message||'Connection failed. Please try again.';
    button.disabled=false; if(button.dataset) delete button.dataset.state; button.textContent=label; output.focus();
  }
});`;

// One deliberately narrow guest path, separate from the HR application and API.
// No SPA bundles, public roster, email address or third-party script is needed.
export function createAttendancePageRouter() {
  const router = Router();
  const attempts = new Map<string, { count:number; until:number }>();
  const limit = (key:string,res:Response,max:number) => {
    const now = Date.now(); const prior = attempts.get(key); const bucket = !prior || prior.until < now ? {count:0,until:now+10*60000} : prior;
    if (++bucket.count > max) { res.set("Retry-After",String(Math.max(1,Math.ceil((bucket.until-now)/1000)))); throw new AttendanceError(429,"Too many attempts. Please wait a few minutes or contact HR."); }
    if (attempts.size >= 10000 && !attempts.has(key)) attempts.delete(attempts.keys().next().value!);
    attempts.set(key,bucket);
  };
  router.use((_req,res,next) => { res.set({"Cache-Control":"no-store", "Referrer-Policy":"no-referrer", "X-Robots-Tag":"noindex, nofollow"}); next(); });
  router.get("/client.js", (_req,res) => { res.type("application/javascript").send(clientScript); });
  router.get("/:token", async (req,res,next) => {
    try {
      const {session,opensAt,closesAt} = await publicAttendanceSession(String(req.params.token));
      const early = new Date() < opensAt;
      const when=new Intl.DateTimeFormat("en-MY",{timeZone:"Asia/Kuala_Lumpur",dateStyle:"long"}).format(session.dateStart);
      const heading=portalHead({ref:"Training attendance",title:session.course.name,when,status:early?["waiting","Check-in opens soon"]:["open","Check-in is open"]});
      const sessionDetails=`<aside class="attendance-session">${portalFacts([["Time",trainingTimeRange(session)],["Venue",session.venue||"Ask HR"],["Trainer",session.trainerName||"Human Resources"],["Check-in closes",format(closesAt)]],"portal-facts-stack")}<p class="portal-aside-note">Only people on this training's list can check in. All times are Malaysia time.</p></aside>`;
      const form=early?`<section class="portal-card portal-card-wait attendance-form-card"><h2>Check-in opens ${escape(format(opensAt))}</h2><p>That's 30 minutes before the training. Open this same link again then. The button in your email and the QR code at the venue both bring you here.</p></section>`:`<section class="portal-card attendance-form-card"><h2>Check in for this training</h2><p>This form records attendance for <strong>${escape(session.course.name)}</strong> on ${escape(when)} only. Type your employee ID and pick your name. You don't need an email address.</p><form action="/attendance/${escape(String(req.params.token))}/check-in" method="post" data-training="${escape(session.course.name)}">${idLookupField({lookup:`/attendance/${escape(String(req.params.token))}/lookup`,doneKey:"checkedIn",doneLabel:"Checked in",doneText:"Your attendance is already received."})}<label>Full name<input name="name" type="text" required minlength="2" maxlength="200" autocomplete="name" placeholder="As HR has it"></label><label class="consent"><input type="checkbox" name="confirmed" required><span>I am submitting my own attendance for this training.</span></label><button type="submit" class="attendance-submit">Submit attendance</button></form><div id="message" role="status" tabindex="-1" aria-live="polite"></div><noscript>Turn on JavaScript to submit your attendance.</noscript></section>`;
      res.type("html").send(shell(`${heading}<div class="portal-columns attendance-layout">${form}${sessionDetails}</div>`));
    } catch(error) { if (error instanceof AttendanceError) res.status(error.status).type("html").send(shell(`<section class="portal-card error-card"><h1>Attendance unavailable</h1><p>${escape(error.message)}</p><p>Contact Human Resources for help with your training attendance.</p></section>`)); else next(error); }
  });
  router.get("/:token/lookup", async (req,res,next) => {
    try {
      if (!attendanceTokenSchema.safeParse(req.params.token).success) throw new AttendanceError(404,"Attendance link is invalid or closed.");
      limit(`lookup:${req.ip}:${req.params.token}`,res,300);
      res.json(await lookupAttendanceParticipants(String(req.params.token),String(req.query.employeeId ?? "")));
    } catch(error) { if (error instanceof z.ZodError) { res.status(400).json({message:"Type at least 3 characters of your employee ID."}); return; } next(error); }
  });
  router.post("/:token/check-in", async (req,res,next) => {
    try {
      if (!attendanceTokenSchema.safeParse(req.params.token).success) throw new AttendanceError(404,"Attendance link is invalid or closed.");
      limit(`${req.ip}:${req.params.token}`,res,1000);
      res.json(await registerAttendance(String(req.params.token),checkInSchema.parse(req.body)));
    } catch(error) { next(error); }
  });
  router.use((_req,res) => { res.status(404).type("html").send(shell('<section class="portal-card error-card"><h1>Attendance unavailable</h1><p>Please use the attendance link or QR code supplied by HR.</p></section>')); });
  router.use((error: unknown,_req: Request,res: Response,_next: NextFunction) => {
    if(error instanceof AttendanceError) { res.status(error.status).json({message:error.message}); return; }
    if(error instanceof z.ZodError) { res.status(400).json({message:"Enter your employee ID, full name, and confirm that this is your own attendance."}); return; }
    res.status(503).json({message:"Attendance is temporarily unavailable. Please contact HR or try again later."});
  });
  return router;
}
