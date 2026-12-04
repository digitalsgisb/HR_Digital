import {portalEscape as escape,portalFacts,portalHead} from "./public-training-ui.js";
import {attendanceWindow,sessionHours,trainingDayCount} from "./attendance.js";
export type PublicTrainingDetails={course:{name:string;category?:string|null};dateStart:Date;dateEnd:Date|null;venue:string|null;trainerName:string|null;deliveryMethod:string|null;notes:string|null;attendanceEnabled?:boolean;attendanceToken?:string|null};
const date=(value:Date)=>new Intl.DateTimeFormat("en-MY",{timeZone:"Asia/Kuala_Lumpur",dateStyle:"long"}).format(value);
const time=(value:Date)=>new Intl.DateTimeFormat("en-MY",{timeZone:"Asia/Kuala_Lumpur",timeStyle:"short"}).format(value);
export function trainingTimeRange(s:Pick<PublicTrainingDetails,"dateStart"|"dateEnd">){
 const days=s.dateEnd?trainingDayCount(s.dateStart,s.dateEnd):1;
 return `${time(s.dateStart)}${s.dateEnd?`–${time(s.dateEnd)}`:""}${days>1?` daily, ${date(s.dateStart)} to ${date(s.dateEnd!)}`:""}`;
}
export function trainingDateRange(s:Pick<PublicTrainingDetails,"dateStart"|"dateEnd">){
 return s.dateEnd&&trainingDayCount(s.dateStart,s.dateEnd)>1?`${date(s.dateStart)} to ${date(s.dateEnd)}`:date(s.dateStart);
}
export function trainingDetailsHeader(s:PublicTrainingDetails,context="Training details"){
 const days=s.dateEnd?trainingDayCount(s.dateStart,s.dateEnd):1;
 const minutes=s.dateEnd&&s.dateEnd>s.dateStart?Math.round(sessionHours(s.dateStart,s.dateEnd)*60/days):0;
 const span=`${Math.floor(minutes/60)?`${Math.floor(minutes/60)} hr `:""}${minutes%60?`${minutes%60} min`:""}`.trim();
 const duration=minutes>0?(days>1?`${days} days, ${span} a day`:span):"To be confirmed by HR";
 return portalHead({ref:context,title:s.course.name,course:s.course.category||"",when:trainingDateRange(s),lead:"Your schedule, venue and what to do next. All times are Malaysia time."})
  +portalFacts([[days>1?"Dates":"Date",trainingDateRange(s)],["Time",trainingTimeRange(s)],["Duration",duration],["Venue",s.venue||"Contact HR for the venue"],["Trainer",s.trainerName||"Human Resources"],["Delivery",s.deliveryMethod||"Contact HR for details"]]);
}
export function trainingDetailsPage(s:PublicTrainingDetails,now=new Date()){
 let attendance=`<section class="portal-card"><h2>Attendance</h2><p>HR will share the attendance link or QR code for this session.</p></section>`;
 if(s.attendanceEnabled&&s.attendanceToken&&s.dateEnd){
  const {opensAt,closesAt}=attendanceWindow(s);const opens=`${date(opensAt)}, ${time(opensAt)}`,closes=`${date(closesAt)}, ${time(closesAt)}`;
  attendance=now>closesAt?`<section class="portal-card"><h2>Attendance has closed</h2><p>Contact HR if your attendance for this session is missing.</p></section>`:`<section class="portal-card portal-card-ink"><h2>${now<opensAt?"Check-in opens on the day":"Check in now"}</h2><p>${now<opensAt?`Check-in opens ${escape(opens)}, 30 minutes before the training.`:"Register your own attendance with your employee ID and full name."}</p><p>It closes ${escape(closes)}.</p><a class="button" href="/attendance/${escape(s.attendanceToken)}">${now<opensAt?"Open the check-in page":"Register attendance"}</a></section>`;
 }
 const steps=[["Before the training","Check the date, time and venue. Read the notes from HR above."],["On the day, check in","Use the button in your training-day email or scan the QR code at the venue. Check-in opens 30 minutes before the start."],["Within a week, send your evaluation","You'll get your own evaluation link by email after the training. Reminders arrive every three days until you submit."],["Three months later, your HOD reviews it","Your head of department receives a short review to discuss how you're applying what you learned."]];
 return `${trainingDetailsHeader(s)}<div class="portal-columns"><div><section class="portal-card"><h2>About this training</h2><p class="training-notes">${s.notes?escape(s.notes):"HR has not added notes for this session. Check the schedule and venue above so you can plan to attend."}</p></section><section class="portal-card"><h2>What happens next</h2><ol class="portal-steps">${steps.map(([title,body])=>`<li><strong>${title}</strong><p>${body}</p></li>`).join("")}</ol></section></div><div>${attendance}<section class="portal-card"><h2>Need help?</h2><p>Contact Human Resources if you can't attend, need the venue confirmed, or have trouble checking in.</p></section></div></div>`;
}
