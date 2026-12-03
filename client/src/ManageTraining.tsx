import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { CalendarPlus, Check, CircleAlert, MapPin, Search, Settings2, Undo2, UserMinus, UserPlus, UsersRound, X } from "lucide-react";
import { api } from "./api";
import { workflowRequest } from "./FleetAccess";
import { errorText, optimistic } from "./optimistic";
import { useOrganizationFilter } from "./OrganizationFilters";
import { TrainingAttendance } from "./TrainingAttendance";
import { TrainingDeleteButton } from "./TrainingDeleteButton";
import type { CalendarSession, TrainingAttendee } from "./portal-data";
import type { Employee } from "./types";

type Notify = (message: string, tone?: "success" | "error") => void;
type Phase = "running" | "upcoming" | "ended";
type Tab = "people" | "details";

const DAY = 86400000;
const categories = ["Compliance", "Safety", "System", "Development"];
const deliveryMethods = ["Internal training / OJT", "Instructor-led", "Online", "On-the-job", "External provider"];
const inTraining = (person: TrainingAttendee) => ["Required", "Completed"].includes(person.status);
const startOf = (s: CalendarSession) => new Date(s.startsAt ?? `${s.date}T${s.time || "00:00"}:00+08:00`);
const endOf = (s: CalendarSession) => s.endsAt ? new Date(s.endsAt) : new Date(`${s.date}T${s.endTime || s.time || "23:59"}:00+08:00`);
export function trainingPhase(s: CalendarSession, now = new Date()): Phase { return startOf(s) > now ? "upcoming" : endOf(s) >= now ? "running" : "ended"; }

const calendarDay = (date: string) => new Date(`${date}T00:00:00Z`);
const dayPart = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-MY", { timeZone: "UTC", ...options }).format(calendarDay(date));
const relative = (s: CalendarSession, phase: Phase, now = new Date()) => {
  if (phase === "running") return "Running now";
  const days = Math.round((calendarDay(s.date).getTime() - calendarDay(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(now)).getTime()) / DAY);
  if (phase === "upcoming") return days <= 0 ? "Later today" : days === 1 ? "Tomorrow" : `In ${days} days`;
  return days === 0 ? "Ended today" : days === -1 ? "Ended yesterday" : `Ended ${-days} days ago`;
};
const timeRange = (s: CalendarSession) => s.endTime ? `${s.time}–${s.endTime}` : s.time;
const checkInTime = (iso: string) => new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));

/** Trainings as cards. Each opens a panel where HR edits details and adds or removes people. */
export function ManageTraining({ sessions, setSessions, showNotice, onDelete, onRefresh }: {
  sessions: CalendarSession[]; setSessions: Dispatch<SetStateAction<CalendarSession[]>>; showNotice: Notify; onDelete: (id: string) => Promise<void>; onRefresh: () => void;
}) {
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Phase | "all">("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const organization = useOrganizationFilter(sessions.flatMap(session => session.attendees));
  const now = new Date();
  const phased = sessions.map(session => ({ session, phase: trainingPhase(session, now) }));
  const counts = { running: 0, upcoming: 0, ended: 0 } as Record<Phase, number>;
  phased.forEach(item => counts[item.phase]++);
  const needle = query.trim().toLowerCase();
  const visible = phased.filter(({ session, phase }) => (show === "all" || phase === show)
    && (!needle || [session.title, session.venue, session.trainer, session.category, ...session.attendees.map(person => person.name)].join(" ").toLowerCase().includes(needle))
    && (session.attendees.length === 0 || session.attendees.some(organization.matches)));
  const groups: Array<[Phase, string]> = [["running", "Running now"], ["upcoming", "Upcoming"], ["ended", "Ended"]];
  const ordered = (phase: Phase) => visible.filter(item => item.phase === phase).sort((a, b) => (phase === "ended" ? -1 : 1) * (startOf(a.session).getTime() - startOf(b.session).getTime()));
  const open = sessions.find(session => session.id === openId);

  return <section className="page-stack manage-training">
    <div className="manage-training-toolbar">
      <label className="search-field"><Search size={17} /><input placeholder="Search training, venue, trainer or participant" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="manage-training-show" role="radiogroup" aria-label="Show">
        {([["all", "All", sessions.length], ["running", "Running", counts.running], ["upcoming", "Upcoming", counts.upcoming], ["ended", "Ended", counts.ended]] as const).map(([value, label, count]) =>
          <button key={value} type="button" role="radio" aria-checked={show === value} className={show === value ? "selected" : ""} onClick={() => setShow(value)}>{label}<span>{count}</span></button>)}
      </div>
    </div>
    <div className="directory-filters">{organization.controls}</div>
    {!sessions.length ? <p className="training-empty">No training yet. Plan a training and it will appear here.</p>
      : !visible.length ? <p className="training-empty">No training matches these filters. Clear the search or choose All.</p>
      : groups.map(([phase, heading]) => { const items = ordered(phase); return items.length ? <section key={phase} className="manage-training-group" aria-label={heading}>
        <h2>{heading}<span>{items.length}</span></h2>
        <div className="manage-training-grid">{items.map(({ session }) => <TrainingCard key={session.id} session={session} phase={phase} now={now} onManage={() => setOpenId(session.id)} onRefresh={onRefresh} />)}</div>
      </section> : null; })}
    {open && <ManageDialog session={open} phase={trainingPhase(open)} setSessions={setSessions} showNotice={showNotice} onRefresh={onRefresh} onDelete={async id => { setOpenId(null); await onDelete(id); }} onClose={() => setOpenId(null)} />}
  </section>;
}

function TrainingCard({ session, phase, now, onManage, onRefresh }: { session: CalendarSession; phase: Phase; now: Date; onManage: () => void; onRefresh: () => void }) {
  const people = session.attendees.filter(inTraining);
  const checkedIn = people.filter(person => person.checkedInAt).length;
  const capacity = Math.max(session.capacity, people.length, 1);
  const [attendanceOpen, setAttendanceOpen] = useState(false);
  // The title button stretches over the whole card, so pressing anywhere on it
  // opens attendance; the footer buttons sit above it and keep their own actions.
  return <article className={`training-card training-card-pressable ${phase}`}>
    <div className="training-card-date" aria-hidden="true"><span>{dayPart(session.date, { month: "short" })}</span><strong>{dayPart(session.date, { day: "numeric" })}</strong><span>{dayPart(session.date, { weekday: "short" })}</span></div>
    <div className="training-card-body">
      <p className="training-card-when"><span className="training-card-dot" />{relative(session, phase, now)}, {timeRange(session)}</p>
      <h3><button type="button" className="training-card-open" onClick={() => setAttendanceOpen(true)} aria-label={`${session.title}: open attendance and QR codes`}>{session.title}</button></h3>
      <p className="training-card-meta"><MapPin size={14} />{session.venue || "No venue set"}{session.trainer ? `, with ${session.trainer}` : ""}</p>
      <div className="training-card-seats">
        <div className="training-card-bar" role="img" aria-label={`${people.length} of ${session.capacity} seats filled, ${checkedIn} checked in`}><i style={{ width: `${(people.length / capacity) * 100}%` }} /><b style={{ width: `${(checkedIn / capacity) * 100}%` }} /></div>
        <span><strong>{people.length}</strong> of {session.capacity || people.length} seats</span>
        {phase !== "upcoming" && <span>{checkedIn} checked in</span>}
      </div>
    </div>
    <footer className="training-card-actions">
      <button type="button" className="button button-primary" onClick={onManage}><Settings2 size={15} />Manage</button>
      <TrainingAttendance sessionId={session.id} onRefresh={onRefresh} open={attendanceOpen} onOpenChange={setAttendanceOpen} preview={session} />
    </footer>
  </article>;
}

function ManageDialog({ session, phase, setSessions, showNotice, onRefresh, onDelete, onClose }: {
  session: CalendarSession; phase: Phase; setSessions: Dispatch<SetStateAction<CalendarSession[]>>; showNotice: Notify; onRefresh: () => void; onDelete: (id: string) => Promise<void>; onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("people");
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus?.(); };
  }, []);
  const patch = (change: (s: CalendarSession) => CalendarSession) => setSessions(current => current.map(item => item.id === session.id ? change(item) : item));

  return createPortal(<div className="fleet-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={panel} tabIndex={-1} className="fleet-dialog manage-training-dialog" role="dialog" aria-modal="true" aria-labelledby="manage-training-title">
      <header>
        <div><span>{dayPart(session.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, {timeRange(session)}</span><strong id="manage-training-title">{session.title}</strong></div>
        <button type="button" onClick={onClose} aria-label="Close"><X size={19} /></button>
      </header>
      <nav className="manage-training-tabs" role="tablist" aria-label="Manage training">
        <button type="button" role="tab" aria-selected={tab === "people"} onClick={() => setTab("people")}><UsersRound size={15} />People<span>{session.attendees.filter(inTraining).length}</span></button>
        <button type="button" role="tab" aria-selected={tab === "details"} onClick={() => setTab("details")}><Settings2 size={15} />Details</button>
      </nav>
      {tab === "people"
        ? <PeoplePanel session={session} phase={phase} patch={patch} showNotice={showNotice} onRefresh={onRefresh} />
        : <DetailsPanel session={session} phase={phase} patch={patch} showNotice={showNotice} onRefresh={onRefresh} onDelete={onDelete} />}
    </section>
  </div>, document.body);
}

function PeoplePanel({ session, phase, patch, showNotice, onRefresh }: { session: CalendarSession; phase: Phase; patch: (change: (s: CalendarSession) => CalendarSession) => void; showNotice: Notify; onRefresh: () => void }) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const people = session.attendees.filter(inTraining);
  const removed = session.attendees.filter(person => person.status === "Not required");
  const others = session.attendees.filter(person => !inTraining(person) && person.status !== "Not required");
  const seatsLeft = Math.max(0, session.capacity - people.length);
  const needle = query.trim().toLowerCase();
  const shown = people.filter(person => !needle || `${person.name} ${person.staffId ?? ""} ${person.department}`.toLowerCase().includes(needle)).sort((a, b) => a.name.localeCompare(b.name));

  const setStatus = (person: TrainingAttendee, remove: boolean) => {
    setConfirming(null);
    void optimistic(() => {
      patch(s => ({ ...s, attendees: s.attendees.map(item => item.id === person.id ? { ...item, status: remove ? "Not required" : item.checkedInAt ? "Completed" : "Required" } : item) }));
      showNotice(remove ? `${person.name} was removed. Their pending emails were stopped.` : `${person.name} is back in this training.`);
      return () => patch(s => ({ ...s, attendees: s.attendees.map(item => item.id === person.id ? person : item) }));
    }, () => workflowRequest(`/training-email/trainings/${session.id}/participants/${person.id}/${remove ? "remove" : "restore"}`, {}), { ids: [person.id] }).then(result => {
      if (result.ok) onRefresh();
      else showNotice(`${person.name} was not ${remove ? "removed" : "restored"}. ${errorText(result.error, "Check the connection and try again.")}`, "error");
    });
  };

  if (adding) return <AddPeople session={session} phase={phase} seatsLeft={seatsLeft} patch={patch} showNotice={showNotice} onRefresh={onRefresh} onDone={() => setAdding(false)} />;

  return <div className="manage-people">
    <div className="manage-people-head">
      <p><strong>{people.length}</strong> {people.length === 1 ? "person" : "people"}, {seatsLeft ? `${seatsLeft} ${seatsLeft === 1 ? "seat" : "seats"} left` : "no seats left"}</p>
      <label className="compact-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Find someone" aria-label="Find someone in this training" /></label>
      <button type="button" className="button button-primary" onClick={() => setAdding(true)}><UserPlus size={15} />Add people</button>
    </div>
    {phase === "ended" && <p className="manage-people-note">This training has ended. Removing someone stops their evaluation and review emails.</p>}
    {!people.length ? <p className="training-empty">Nobody is in this training. Add people to send them an invitation.</p>
      : !shown.length ? <p className="training-empty">Nobody here matches “{query}”.</p>
      : <ul className="manage-people-list">{shown.map(person => <li key={person.id} className={confirming === person.id ? "confirming" : ""}>
        <div><strong>{person.name}</strong><span>{[person.staffId, person.department].filter(Boolean).join(", ")}{person.email ? "" : ", no email"}</span></div>
        <em className={person.checkedInAt ? "in" : phase === "ended" ? "missed" : ""}>{person.checkedInAt ? <><Check size={13} />Checked in {checkInTime(person.checkedInAt)}</> : phase === "ended" ? "Didn't check in" : phase === "running" ? "Not checked in yet" : "Invited"}</em>
        {confirming === person.id
          ? <span className="manage-people-confirm"><span>Remove from this training?</span><button type="button" className="button button-secondary" onClick={() => setConfirming(null)}>Keep</button><button type="button" className="button button-danger" onClick={() => setStatus(person, true)}>Remove</button></span>
          : <button type="button" className="manage-people-remove" aria-label={`Remove ${person.name}`} onClick={() => setConfirming(person.id)}><UserMinus size={15} />Remove</button>}
      </li>)}</ul>}
    {others.length > 0 && <details className="manage-people-more"><summary>Marked absent or excused ({others.length})</summary><ul className="manage-people-list">{others.map(person => <li key={person.id}><div><strong>{person.name}</strong><span>{person.department}</span></div><em>{person.status}</em></li>)}</ul></details>}
    {removed.length > 0 && <details className="manage-people-more"><summary>Removed ({removed.length})</summary><ul className="manage-people-list">{removed.map(person => <li key={person.id} className="removed"><div><strong>{person.name}</strong><span>{person.department}</span></div><button type="button" className="manage-people-remove" disabled={seatsLeft === 0} title={seatsLeft === 0 ? "No seats left. Raise the capacity in Details." : undefined} onClick={() => setStatus(person, false)}><Undo2 size={15} />Restore</button></li>)}</ul></details>}
  </div>;
}

function AddPeople({ session, phase, seatsLeft, patch, showNotice, onRefresh, onDone }: { session: CalendarSession; phase: Phase; seatsLeft: number; patch: (change: (s: CalendarSession) => CalendarSession) => void; showNotice: Notify; onRefresh: () => void; onDone: () => void }) {
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [department, setDepartment] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [notify, setNotify] = useState(phase === "upcoming");
  useEffect(() => { api.getEmployees().then(setEmployees).catch(() => setLoadError("Employees could not be loaded. Check the connection and try again.")); }, []);
  const present = new Set(session.attendees.filter(inTraining).map(person => person.id));
  const candidates = useMemo(() => (employees ?? []).filter(person => person.status === "ACTIVE" && !present.has(person.id)), [employees, session.attendees]);
  const departments = [...new Set(candidates.map(person => person.department.name))].sort();
  const needle = query.trim().toLowerCase();
  const shown = candidates.filter(person => (!department || person.department.name === department) && (!needle || `${person.name ?? ""} ${person.employeeId} ${person.role ?? ""}`.toLowerCase().includes(needle)))
    .sort((a, b) => (a.name ?? a.employeeId).localeCompare(b.name ?? b.employeeId)).slice(0, 200);
  const over = chosen.length > seatsLeft;
  const toggle = (id: string) => setChosen(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);

  const add = () => {
    const picked = candidates.filter(person => chosen.includes(person.id));
    const names = picked.length === 1 ? picked[0].name ?? picked[0].employeeId : `${picked.length} people`;
    onDone();
    void optimistic(() => {
      patch(s => ({ ...s, attendees: [...s.attendees.filter(item => !chosen.includes(item.id)), ...picked.map(person => ({ id: person.id, staffId: person.employeeId, email: person.email, name: person.name || person.employeeId, department: person.department.name, section: person.section, line: person.line, group: person.group, role: person.role || "", status: "Required", checkedInAt: null }))] }));
      showNotice(`${names} added.${notify ? " Invitations are on their way." : ""}`);
      const before = session.attendees;
      return () => patch(s => ({ ...s, attendees: before }));
    }, () => workflowRequest(`/training-sessions/${session.id}/participants`, { employeeIds: chosen, notify }), { ids: chosen }).then(result => {
      if (result.ok) onRefresh();
      else showNotice(`${names} ${picked.length === 1 ? "was" : "were"} not added. ${errorText(result.error, "Check the connection and try again.")}`, "error");
    });
  };

  return <div className="manage-people add">
    <div className="manage-people-head">
      <button type="button" className="manage-people-back" onClick={onDone}><X size={15} />Cancel</button>
      <p>{seatsLeft ? `${seatsLeft} ${seatsLeft === 1 ? "seat" : "seats"} left` : "No seats left. Raise the capacity in Details first."}</p>
    </div>
    <div className="manage-add-filters">
      <label className="compact-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search name, employee ID or role" aria-label="Search employees" autoFocus /></label>
      <select value={department} onChange={event => setDepartment(event.target.value)} aria-label="Department"><option value="">All departments</option>{departments.map(name => <option key={name}>{name}</option>)}</select>
      {shown.length > 0 && <button type="button" className="manage-people-remove" onClick={() => setChosen(current => [...new Set([...current, ...shown.map(person => person.id)])])}>Choose all shown</button>}
    </div>
    {loadError ? <div className="form-error" role="alert"><CircleAlert size={16} />{loadError}</div>
      : !employees ? <p className="training-empty" role="status">Loading employees…</p>
      : !shown.length ? <p className="training-empty">{candidates.length ? "Nobody matches. Try another name or department." : "Every active employee is already in this training."}</p>
      : <ul className="manage-add-list">{shown.map(person => <li key={person.id}><label className={chosen.includes(person.id) ? "chosen" : ""}>
        <input type="checkbox" checked={chosen.includes(person.id)} onChange={() => toggle(person.id)} />
        <span><strong>{person.name || person.employeeId}</strong><small>{person.employeeId}, {person.department.name}{person.role ? `, ${person.role}` : ""}</small></span>
        {!person.email && <em>No email</em>}
      </label></li>)}</ul>}
    <footer className="manage-add-footer">
      {phase === "upcoming" ? <label className="employee-hod-toggle"><input type="checkbox" checked={notify} onChange={event => setNotify(event.target.checked)} />Email them an invitation</label>
        : <span className="field-help">{phase === "ended" ? "They'll be asked for their evaluation, as the training has ended." : "The training has started, so no invitation is sent."}</span>}
      {over && <span className="manage-add-over" role="alert">{chosen.length} chosen, but only {seatsLeft} {seatsLeft === 1 ? "seat is" : "seats are"} left.</span>}
      <button type="button" className="button button-primary" disabled={!chosen.length || over} onClick={add}><UserPlus size={15} />{chosen.length ? `Add ${chosen.length} ${chosen.length === 1 ? "person" : "people"}` : "Add people"}</button>
    </footer>
  </div>;
}

function DetailsPanel({ session, phase, patch, showNotice, onRefresh, onDelete }: { session: CalendarSession; phase: Phase; patch: (change: (s: CalendarSession) => CalendarSession) => void; showNotice: Notify; onRefresh: () => void; onDelete: (id: string) => Promise<void> }) {
  const [form, setForm] = useState({ title: session.title, category: categories.includes(session.category) ? session.category : "Development", date: session.date, time: session.time, endTime: session.endTime || session.time, venue: session.venue, trainer: session.trainer, capacity: String(session.capacity || session.attendees.filter(inTraining).length || 1), deliveryMethod: session.deliveryMethod || deliveryMethods[0], notes: session.notes || "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) => setForm(current => ({ ...current, [key]: value }));
  const people = session.attendees.filter(inTraining).length;
  const timeMoved = form.date !== session.date || form.time !== session.time;
  const invited = phase === "upcoming" && timeMoved;
  const methods = deliveryMethods.includes(form.deliveryMethod) ? deliveryMethods : [form.deliveryMethod, ...deliveryMethods];

  const save = async () => {
    const start = new Date(`${form.date}T${form.time}:00+08:00`), end = new Date(`${form.date}T${form.endTime}:00+08:00`);
    if (!(end > start)) { setError("End time must be after the start time."); return; }
    const capacity = Number(form.capacity);
    if (capacity < people) { setError(`Capacity can't be lower than the ${people} people in this training.`); return; }
    setBusy(true); setError("");
    const before = session;
    const result = await optimistic(() => {
      patch(s => ({ ...s, title: form.title.trim(), category: form.category, date: form.date, time: form.time, endTime: form.endTime, startsAt: start.toISOString(), endsAt: end.toISOString(), venue: form.venue.trim(), trainer: form.trainer.trim(), capacity, deliveryMethod: form.deliveryMethod, notes: form.notes }));
      return () => patch(() => before);
    }, () => workflowRequest<{ reinvited: number }>(`/training-sessions/${session.id}/details`, { title: form.title, category: form.category, dateStart: start.toISOString(), dateEnd: end.toISOString(), trainerName: form.trainer, venue: form.venue, capacity, deliveryMethod: form.deliveryMethod, notes: form.notes }, "PATCH"), { ids: [session.id] });
    setBusy(false);
    if (result.ok) { showNotice(result.value.reinvited ? `Training saved. ${result.value.reinvited} ${result.value.reinvited === 1 ? "person gets" : "people get"} an invitation with the new time.` : "Training saved."); onRefresh(); }
    else setError(`Changes were not saved. ${errorText(result.error, "Check the details and try again.")}`);
  };

  return <form className="fleet-form manage-details" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="form-grid">
      <label className="field span-2"><span>Training title</span><input value={form.title} onChange={event => set("title")(event.target.value)} required /></label>
      <label className="field"><span>Category</span><select value={form.category} onChange={event => set("category")(event.target.value)}>{categories.map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="field"><span>Delivery</span><select value={form.deliveryMethod} onChange={event => set("deliveryMethod")(event.target.value)}>{methods.map(value => <option key={value}>{value}</option>)}</select></label>
      <div className="manage-details-when span-2">
        <label className="field"><span>Date</span><input type="date" value={form.date} onChange={event => set("date")(event.target.value)} required /></label>
        <label className="field"><span>Starts</span><input type="time" value={form.time} onChange={event => set("time")(event.target.value)} required /></label>
        <label className="field"><span>Ends</span><input type="time" value={form.endTime} onChange={event => set("endTime")(event.target.value)} required /></label>
      </div>
      {invited && <p className="manage-details-warn span-2"><CalendarPlus size={15} />Everyone already invited gets a new invitation with the new date and time when you save.</p>}
      <label className="field"><span>Venue</span><input value={form.venue} onChange={event => set("venue")(event.target.value)} required /></label>
      <label className="field"><span>Trainer</span><input value={form.trainer} onChange={event => set("trainer")(event.target.value)} required /></label>
      <label className="field"><span>Capacity</span><input type="number" min={Math.max(1, people)} max={5000} value={form.capacity} onChange={event => set("capacity")(event.target.value)} required /><small className="field-help">{people} {people === 1 ? "person is" : "people are"} in this training.</small></label>
      <label className="field span-2"><span>Notes for participants</span><textarea rows={3} value={form.notes} onChange={event => set("notes")(event.target.value)} /></label>
    </div>
    {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
    <footer className="fleet-form-actions">
      <TrainingDeleteButton session={session} onDelete={onDelete} />
      <button className="button button-primary" disabled={busy}><Check size={16} />{busy ? "Saving…" : "Save changes"}</button>
    </footer>
  </form>;
}
