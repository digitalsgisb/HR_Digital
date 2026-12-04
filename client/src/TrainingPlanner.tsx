import { useOrganizationFilter, organizationLabel } from "./OrganizationFilters";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CalendarCheck2, CircleAlert, Search } from "lucide-react";
import { api } from "./api";
import { dailyMinutes, dateRangeText, daySpan, hoursText, malaysiaDate } from "./calendar-utils";
import { toCalendarSession } from "./training-data";
import type { Employee } from "./types";
import type { CalendarSession } from "./portal-data";
import { errorText, optimistic, pendingId } from "./optimistic";

type PlanForm = { title: string; startDate: string; endDate: string; time: string; endTime: string; trainer: string; venue: string; category: string; capacity: number; deliveryMethod: string; notes: string; notifyParticipants: boolean; selected: string[] };
/** A plan whose save failed after the page moved on; the planner reopens with it filled in. */
let unsavedPlan: PlanForm | null = null;
type PlannerEvents = {
  /** Called at once with a draft so the calendar shows the training while it saves. */
  onCreate: (draft: CalendarSession) => void;
  onSaved: (draftId: string, session: CalendarSession, message: string) => void;
  onFailed: (draftId: string, message: string) => void;
};

export function TrainingPlanner({ onCreate, onSaved, onFailed, initialDate }: PlannerEvents & { initialDate?: string }) {
  const [restored] = useState(() => { const plan = unsavedPlan; unsavedPlan = null; return plan; });
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [title, setTitle] = useState(restored?.title ?? "");
  const [startDate, setStartDate] = useState(restored?.startDate ?? (initialDate || malaysiaDate())); const [endDate, setEndDate] = useState(restored?.endDate ?? (initialDate || malaysiaDate()));
  const [time, setTime] = useState(restored?.time ?? "09:00"); const [endTime, setEndTime] = useState(restored?.endTime ?? "17:00");
  const [trainer, setTrainer] = useState(restored?.trainer ?? ""); const [venue, setVenue] = useState(restored?.venue ?? "");
  const [category, setCategory] = useState(restored?.category ?? "Safety"); const [capacity, setCapacity] = useState(restored?.capacity ?? 20);
  const [deliveryMethod, setDeliveryMethod] = useState(restored?.deliveryMethod ?? "Internal training / OJT");
  const [notes, setNotes] = useState(restored?.notes ?? "");
  const [notifyParticipants, setNotifyParticipants] = useState(restored?.notifyParticipants ?? true);
  const [selected, setSelected] = useState<string[]>(restored?.selected ?? []); const [query, setQuery] = useState("");
  const [department, setDepartment] = useState("");
  const [error, setError] = useState(restored ? "This plan was not saved. Check the details and create it again." : ""); const [loading, setLoading] = useState(true);
  useEffect(() => { let active = true; api.getEmployees().then((people) => { if (active) setEmployees(people.filter((person) => person.status === "ACTIVE")); }).catch(() => { if (active) setError("The employee list could not be loaded. Check the server connection and reopen this page."); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, []);
  const organization = useOrganizationFilter(employees.filter(person => !department || person.department.name === department));
  const departments = [...new Set(employees.map((person) => person.department.name))].sort();
  const visible = employees.filter((person) => organization.matches(person) && (!department || person.department.name === department) && `${person.name || ""} ${person.employeeId} ${person.department.name} ${organizationLabel(person)}`.toLowerCase().includes(query.toLowerCase()));
  const chosen = useMemo(() => new Set(selected), [selected]);
  // Selected people sit at the top, most recently picked first; everyone else keeps the directory order.
  const rank = useMemo(() => new Map(selected.map((id, index) => [id, index])), [selected]);
  const ordered = useMemo(() => [...visible].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)), [visible, rank]);
  const toggleOne = (id: string) => setSelected(current => current.includes(id) ? current.filter(other => other !== id) : [id, ...current]);
  const picker = useParticipantMotion(ordered.map(person => person.id).join(","));
  const filtered = !!(query || department || organization.active);
  const visibleChosen = visible.filter(person => chosen.has(person.id)).length;
  const allVisibleChosen = visible.length > 0 && visibleChosen === visible.length;
  const selectVisible = () => setSelected(current => { const have = new Set(current); return [...visible.map(person => person.id).filter(id => !have.has(id)), ...current]; });
  const deselectVisible = () => { const ids = new Set(visible.map(person => person.id)); setSelected(current => current.filter(id => !ids.has(id))); };
  const withEmail = employees.filter(person => chosen.has(person.id) && !!person.email).length;

  const days = daySpan(startDate, endDate);
  const perDay = dailyMinutes(time, endTime);
  const scheduleNote = days < 1 ? "The end date is before the start date." : perDay <= 0 ? "The end time is before the start time." : days === 1 ? `One day, ${hoursText(perDay)}.` : `${days} days of ${hoursText(perDay)}, ${hoursText(perDay * days)} in total.`;
  const changeStartDate = (value: string) => { setStartDate(value); if (!endDate || endDate === startDate || endDate < value) setEndDate(value); };

  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError("");
    if (days < 1) { setError("The end date must be on or after the start date."); return; }
    if (perDay <= 0) { setError(days > 1 ? "The daily end time must be after the daily start time." : "End time must be after start time."); return; }
    if (!selected.length) { setError("Choose at least one participant."); return; }
    if (capacity < selected.length) { setError("Increase capacity or select fewer participants."); return; }
    const plan: PlanForm = { title, startDate, endDate, time, endTime, trainer, venue, category, capacity, deliveryMethod, notes, notifyParticipants, selected };
    const draftId = pendingId();
    const people = employees.filter(person => chosen.has(person.id));
    const draft: CalendarSession = {
      id: draftId, date: startDate, endDate, time, endTime, title: title.trim(), code: "", category, trainer: trainer.trim(), venue: venue.trim(), capacity,
      startsAt: new Date(`${startDate}T${time}:00+08:00`).toISOString(), endsAt: new Date(`${endDate}T${endTime}:00+08:00`).toISOString(), deliveryMethod, notes, status: "Scheduled",
      attendees: people.map(person => ({ id: person.id, staffId: person.employeeId, email: person.email, name: person.name || person.employeeId, section: person.section, line: person.line, group: person.group, department: person.department.name, role: person.role || "", hours: 0, checkedInAt: null, status: "Required" }))
    };
    // The calendar shows the training straight away; the request finishes in the background.
    const result = await optimistic(() => { onCreate(draft); }, () => api.createTrainingPlan({ title, category, dateStart: draft.startsAt!, dateEnd: draft.endsAt!, trainerName: trainer, venue, capacity, deliveryMethod, participantEmployeeIds: selected, notes, notifyParticipants }), { ids: [draftId] });
    if (!result.ok) { unsavedPlan = plan; onFailed(draftId, `${plan.title || "The training"} was not saved. ${errorText(result.error, "Check the details and try again.")}`); return; }
    const session = result.value, delivery = session.emailDelivery;
    const summary = !notifyParticipants ? "Participant emails are turned off." : delivery?.historical ? "Historical training saved without scheduling emails." : delivery?.queued ? `${delivery.recipients} participant${delivery.recipients === 1 ? " has" : "s have"} emails queued.${delivery.enabled ? "" : " Delivery is waiting for SMTP configuration."}` : "No participant email addresses are available.";
    onSaved(draftId, toCalendarSession(session), `${session.course.name} saved. ${summary}`);
  };

  return <form className="planner-layout" onSubmit={submit}><div className="planner-main"><section className="card form-card"><h2>Training details</h2><div className="form-grid">
    <label className="field span-2"><span>Training title</span><input value={title} onChange={(event) => setTitle(event.target.value)} required /></label>
    <label className="field"><span>Category</span><select value={category} onChange={(event) => setCategory(event.target.value)}>{["Compliance", "Safety", "System", "Development"].map((value) => <option key={value}>{value}</option>)}</select></label>
    <label className="field"><span>Delivery method</span><select value={deliveryMethod} onChange={(event) => setDeliveryMethod(event.target.value)}>{["Internal training / OJT", "Instructor-led", "Online", "On-the-job", "External provider"].map((value) => <option key={value}>{value}</option>)}</select></label>
    <fieldset className="planner-schedule span-2"><legend>Schedule</legend>
      <label className="field"><span>Start date</span><input type="date" value={startDate} onChange={(event) => changeStartDate(event.target.value)} required /></label>
      <label className="field"><span>End date</span><input type="date" value={endDate} min={startDate} onChange={(event) => setEndDate(event.target.value)} required /></label>
      <label className="field"><span>{days > 1 ? "Daily start" : "Start time"}</span><input type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></label>
      <label className="field"><span>{days > 1 ? "Daily end" : "End time"}</span><input type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} required /></label>
      <p className={days < 1 || perDay <= 0 ? "planner-schedule-note is-wrong" : "planner-schedule-note"} aria-live="polite">{scheduleNote}</p>
    </fieldset>
    <div className="planner-people span-2">
    <label className="field"><span>Trainer</span><input value={trainer} onChange={(event) => setTrainer(event.target.value)} required /></label>
    <label className="field"><span>Venue / meeting link</span><input value={venue} onChange={(event) => setVenue(event.target.value)} required /></label>
    <label className="field"><span>Capacity</span><input type="number" min="1" max="5000" value={capacity} onChange={(event) => setCapacity(Number(event.target.value))} required /></label>
    </div>
    <label className="field span-2"><span>Participant information (optional)</span><textarea rows={5} maxLength={20000} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Share the training overview, agenda, topics or anything participants should prepare." /><small>This appears on the training details page linked from the invitation email.</small></label>
  </div></section>
  <section className="card form-card"><div className="participant-heading"><h2>Select participants</h2><span>{selected.length} selected of {capacity} places</span></div>
    <div className="participant-tools">
      <label className="compact-search"><Search size={16} /><input aria-label="Search participants" placeholder="Search by name, employee ID or department" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="participant-filters">
        <label>Department<select aria-label="Participant department" value={department} onChange={(event) => { setDepartment(event.target.value); organization.reset(); }}><option value="">All departments</option>{departments.map((name) => <option key={name}>{name}</option>)}</select></label>
        {organization.controls}
      </div>
      <div className="participant-bulk">
        <span>{visible.length} {visible.length === 1 ? "employee" : "employees"} shown{visibleChosen ? `, ${visibleChosen} selected` : ""}</span>
        {filtered && selected.length > visibleChosen && <button type="button" className="participant-clear" onClick={() => setSelected([])}>Clear all {selected.length} selected</button>}
        <button type="button" className="button button-secondary" disabled={!visibleChosen} onClick={deselectVisible}>{filtered ? "Deselect these" : "Deselect all"}</button>
        <button type="button" className="button button-secondary" disabled={allVisibleChosen || !visible.length} onClick={selectVisible}>{filtered ? `Select these ${visible.length}` : `Select all ${visible.length}`}</button>
      </div>
    </div>
    <div className="participant-picker" ref={picker}>
      {ordered.map((person) => <label key={person.id} data-id={person.id} className={chosen.has(person.id) ? "selected" : ""}><input type="checkbox" checked={chosen.has(person.id)} onChange={() => toggleOne(person.id)} /><span className="avatar">{(person.name || person.employeeId).slice(0, 2)}</span><span><strong>{person.name || person.employeeId}</strong><small>{[person.employeeId, person.department.name, organizationLabel(person)].filter(Boolean).join(" · ")}</small></span><em className={person.email ? "" : "no-email"}>{person.email ? "Has email" : "No email"}</em></label>)}
    </div>{!visible.length && <p className="training-empty">{loading ? "Loading employees…" : "No active employees match. Import employees or change the filters."}</p>}</section></div>
  <aside className="planner-side"><section className="card plan-summary"><h2>Review plan</h2>
    <div className="summary-hero"><CalendarCheck2 size={24} /><strong>{title || "New training"}</strong><span>{dateRangeText(startDate, endDate) || "Choose a date"}</span></div>
    <dl>
      <div><dt>Time</dt><dd>{time}–{endTime}{days > 1 ? " daily" : ""}</dd></div>
      <div><dt>Training hours</dt><dd>{days >= 1 && perDay > 0 ? `${hoursText(perDay * days)}${days > 1 ? ` over ${days} days` : ""}` : "Check the schedule"}</dd></div>
      <div><dt>Trainer</dt><dd>{trainer || "Not assigned"}</dd></div>
      <div><dt>Venue</dt><dd>{venue || "Not assigned"}</dd></div>
      <div><dt>Participants</dt><dd>{selected.length} / {capacity}</dd></div>
      {selected.length > 0 && <div><dt>Email</dt><dd>{withEmail} with, {selected.length - withEmail} without</dd></div>}
    </dl>
    {/internal|ojt|on.the.job/i.test(deliveryMethod) && <p className="training-empty"><strong>QR attendance is included.</strong> After saving, open Attendance / QR in the calendar to show or download the code. Trainees check in with their employee ID and full name.</p>}
    <label className="training-email-option"><input type="checkbox" checked={notifyParticipants} onChange={event => setNotifyParticipants(event.target.checked)} /><span>Send participant emails automatically</span></label>
    {notifyParticipants && <ul className="planner-email-steps"><li>Invitation when you save</li><li>Reminder at 8:00 AM on the first day (30 minutes before if it starts earlier)</li><li>Summary request two hours after it ends, then every three days until submitted</li></ul>}
    {notifyParticipants && selected.length > withEmail && <p className="training-empty">People without email stay on the list; share the details with them directly.</p>}
    {error && <p className="form-error" role="alert"><CircleAlert size={16} />{error}</p>}
    <button className="button button-primary full" disabled={loading} type="submit"><CalendarCheck2 size={17} />Create training plan</button>
  </section></aside></form>;
}

const EASE_IN_OUT = "cubic-bezier(.65,0,.35,1)";
/**
 * Slides participant cards from where they were to where they are now (FLIP), staggered,
 * so a picked person visibly travels to the top. Only cards inside the scrolled list's
 * view move; new cards fade in. Nothing moves when reduced motion is requested.
 */
function useParticipantMotion(orderKey: string) {
  const root = useRef<HTMLDivElement>(null);
  const before = useRef(new Map<string, { x: number; y: number }>());
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const list = root.current; if (!list) return;
    const box = list.getBoundingClientRect();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const top = list.scrollTop, bottom = top + list.clientHeight;
    const now = new Map<string, { x: number; y: number }>();
    let step = 0;
    list.querySelectorAll<HTMLElement>("[data-id]").forEach(card => {
      card.getAnimations().forEach(animation => animation.cancel());
      const rect = card.getBoundingClientRect();
      const at = { x: rect.left - box.left, y: rect.top - box.top + top };
      const id = card.dataset.id!; now.set(id, at);
      if (reduce) return;
      const was = before.current.get(id);
      const inView = (y: number) => y + rect.height > top && y < bottom;
      if (!was) {
        if (!inView(at.y)) return;
        card.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: EASE_IN_OUT, delay: Math.min(step++, 12) * (mounted.current ? 18 : 30), fill: "backwards" });
        return;
      }
      const dx = was.x - at.x, dy = was.y - at.y;
      if ((!dx && !dy) || (!inView(at.y) && !inView(was.y))) return;
      // A card travelling up (a new pick) passes over the others rather than under them.
      card.style.zIndex = dy > 0 ? "2" : "";
      const move = card.animate([{ transform: `translate(${dx}px, ${dy}px)`, boxShadow: dy > 0 ? "0 10px 24px rgba(23, 24, 26, .14)" : "none" }, { transform: "none", boxShadow: "none" }], { duration: 420, easing: EASE_IN_OUT, delay: step++ === 0 ? 0 : 40 + Math.min(step, 8) * 10, fill: "backwards" });
      move.onfinish = move.oncancel = () => { card.style.zIndex = ""; };
    });
    before.current = now;
    if (now.size) mounted.current = true;
  }, [orderKey]);
  return root;
}
