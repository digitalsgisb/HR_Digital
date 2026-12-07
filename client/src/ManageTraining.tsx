import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ArrowLeft, CalendarPlus, Check, CircleAlert, ClipboardCheck, MapPin, QrCode, RefreshCw, Search, Settings2, Undo2, UserMinus, UserPlus, UsersRound, X } from "lucide-react";
import { api } from "./api";
import { workflowRequest } from "./FleetAccess";
import { errorText, optimistic } from "./optimistic";
import { useOrganizationFilter } from "./OrganizationFilters";
import { AttendanceRoster } from "./AttendanceRoster";
import { EvaluationQr } from "./EvaluationQr";
import { EvaluationTracker, inEvaluation } from "./EvaluationTracker";
import { CheckInQr, qrSkeleton, useTrainingAttendance, when } from "./TrainingAttendance";
import { TrainingDeleteButton } from "./TrainingDeleteButton";
import type { CalendarSession, TrainingAttendee } from "./portal-data";
import type { Employee } from "./types";

type Notify = (message: string, tone?: "success" | "error") => void;
type Phase = "running" | "upcoming" | "ended";
export type TrainingTab = "attendance" | "evaluation" | "people" | "details";
type Tab = TrainingTab;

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

/** Trainings as cards. Each opens its own page: attendance, evaluations, people and details. */
export function ManageTraining({ sessions, setSessions, showNotice, onDelete, onRefresh, request, onRequestHandled }: {
  sessions: CalendarSession[]; setSessions: Dispatch<SetStateAction<CalendarSession[]>>; showNotice: Notify; onDelete: (id: string) => Promise<void>; onRefresh: () => void;
  /** A training page asked for from elsewhere (e.g. the calendar), opened once on arrival. */
  request?: { id: string; tab: Tab } | null; onRequestHandled?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Phase | "all">("all");
  const [opened, setOpened] = useState<{ id: string; tab: Tab } | null>(null);
  // The page is a history entry, so the browser's back button returns to the cards.
  useEffect(() => {
    const onPop = (event: PopStateEvent) => setOpened(event.state?.trainingPage ?? null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const openPage = (id: string, tab: Tab) => {
    const page = { id, tab };
    window.history.pushState({ ...(window.history.state ?? {}), trainingPage: page }, "");
    setOpened(page);
    document.querySelector(".workspace")?.scrollTo({ top: 0 });
  };
  const handled = useRef<object | null>(null);
  useEffect(() => { if (request && handled.current !== request) { handled.current = request; openPage(request.id, request.tab); onRequestHandled?.(); } }, [request]);
  const closePage = () => { if (window.history.state?.trainingPage) window.history.back(); else setOpened(null); };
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
  const open = opened && sessions.find(session => session.id === opened.id);
  if (open) return <TrainingPage key={open.id} session={open} phase={trainingPhase(open)} initialTab={opened.tab} setSessions={setSessions} showNotice={showNotice} onRefresh={onRefresh}
    onDelete={async id => { closePage(); await onDelete(id); }} onBack={closePage} />;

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
        <div className="manage-training-grid">{items.map(({ session }) => <TrainingCard key={session.id} session={session} phase={phase} now={now} onOpen={tab => openPage(session.id, tab)} />)}</div>
      </section> : null; })}
  </section>;
}

function TrainingCard({ session, phase, now, onOpen }: { session: CalendarSession; phase: Phase; now: Date; onOpen: (tab: Tab) => void }) {
  const people = session.attendees.filter(inTraining);
  const checkedIn = people.filter(person => person.checkedInAt).length;
  const capacity = Math.max(session.capacity, people.length, 1);
  // The title button stretches over the whole card, so pressing anywhere on it opens the
  // training's page (at evaluations once it has ended); the footer buttons open other tabs.
  return <article className={`training-card training-card-pressable ${phase}`}>
    <div className="training-card-date" aria-hidden="true"><span>{dayPart(session.date, { month: "short" })}</span><strong>{dayPart(session.date, { day: "numeric" })}</strong><span>{dayPart(session.date, { weekday: "short" })}</span></div>
    <div className="training-card-body">
      <p className="training-card-when"><span className="training-card-dot" />{relative(session, phase, now)}, {timeRange(session)}</p>
      <h3><button type="button" className="training-card-open" onClick={() => onOpen(phase === "ended" ? "evaluation" : "attendance")} aria-label={`Open ${session.title}`}>{session.title}</button></h3>
      <p className="training-card-meta"><MapPin size={14} />{session.venue || "No venue set"}{session.trainer ? `, with ${session.trainer}` : ""}</p>
      <div className="training-card-seats">
        <div className="training-card-bar" role="img" aria-label={`${people.length} of ${session.capacity} seats filled, ${checkedIn} checked in`}><i style={{ width: `${(people.length / capacity) * 100}%` }} /><b style={{ width: `${(checkedIn / capacity) * 100}%` }} /></div>
        <span><strong>{people.length}</strong> of {session.capacity || people.length} seats</span>
        {phase !== "upcoming" && <span>{checkedIn} checked in</span>}
      </div>
    </div>
    <footer className="training-card-actions">
      <button type="button" className="button button-primary" onClick={() => onOpen("people")}><Settings2 size={15} />Manage</button>
      <button type="button" className="button button-secondary" onClick={() => onOpen("attendance")}><QrCode size={15} />Attendance / QR</button>
    </footer>
  </article>;
}

/** One training on its own page. The attendance and evaluation tabs carry live counts, so both are readable at a glance. */
function TrainingPage({ session, phase, initialTab, setSessions, showNotice, onRefresh, onDelete, onBack }: {
  session: CalendarSession; phase: Phase; initialTab: Tab; setSessions: Dispatch<SetStateAction<CalendarSession[]>>; showNotice: Notify; onRefresh: () => void; onDelete: (id: string) => Promise<void>; onBack: () => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const state = useTrainingAttendance({ sessionId: session.id, active: true, preview: session, onRefresh });
  const { data, shown, syncing, error, refreshing, load, openEvaluation, exportAttendance } = state;
  const patch = (change: (s: CalendarSession) => CalendarSession) => setSessions(current => current.map(item => item.id === session.id ? change(item) : item));
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  const everyone = shown?.participants ?? [];
  const expected = everyone.filter(inEvaluation);
  const checkedIn = everyone.filter(person => person.checkedInAt).length;
  const submitted = syncing ? null : expected.filter(person => person.evaluationSubmittedAt).length;
  const evaluationOpen = !!shown?.evaluationOpensAt && new Date(shown.evaluationOpensAt).getTime() <= Date.now();
  const share = (count: number, total: number) => `${total ? Math.round((count / total) * 100) : 0}%`;
  const tabs: Array<{ id: Tab; label: string; icon: typeof QrCode; count?: string; bar?: string; note?: string }> = [
    { id: "attendance", label: "Attendance", icon: QrCode, count: `${checkedIn} / ${everyone.length}`, bar: share(checkedIn, everyone.length), note: phase === "upcoming" ? "Check-in opens 30 min before" : "checked in" },
    { id: "evaluation", label: "Evaluation", icon: ClipboardCheck, count: submitted === null ? "…" : `${submitted} / ${expected.length}`, bar: share(submitted ?? 0, expected.length), note: evaluationOpen ? "submitted" : shown?.evaluationOpensAt ? `Opens ${when(shown.evaluationOpensAt)}` : "Needs an end time" },
    { id: "people", label: "People", icon: UsersRound, count: String(session.attendees.filter(inTraining).length), note: `of ${session.capacity || session.attendees.filter(inTraining).length} seats` },
    { id: "details", label: "Details", icon: Settings2, note: "Time, venue, trainer" },
  ];
  const refresh = <button type="button" className={`button button-secondary attendance-refresh${refreshing ? " is-refreshing" : ""}`} onClick={() => void load()}><RefreshCw size={15} aria-hidden="true" />Refresh</button>;

  return <section className={`page-stack training-page ${phase}`} aria-labelledby="training-page-title">
    <button type="button" className="training-page-back" onClick={onBack}><ArrowLeft size={16} />All training</button>
    <header className="training-page-head">
      <p className="training-page-when"><span className="training-card-dot" />{relative(session, phase)}, {dayPart(session.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}{session.endDate && session.endDate > session.date ? ` to ${dayPart(session.endDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}` : ""}, {timeRange(session)}{session.endDate && session.endDate > session.date ? " daily" : ""}</p>
      <h1 id="training-page-title" ref={heading} tabIndex={-1}>{session.title}</h1>
      <p className="training-page-meta"><MapPin size={14} />{session.venue || "No venue set"}{session.trainer ? `, with ${session.trainer}` : ""}{session.category ? `. ${session.category}` : ""}</p>
    </header>
    <nav className="training-page-tabs" role="tablist" aria-label={`${session.title} sections`}>
      {tabs.map(item => <button key={item.id} type="button" role="tab" id={`training-tab-${item.id}`} aria-controls="training-page-panel" aria-selected={tab === item.id} className={`training-page-tab ${item.id}`} onClick={() => setTab(item.id)}>
        <span className="training-page-tab-label"><item.icon size={15} aria-hidden="true" />{item.label}</span>
        {item.count && <strong>{item.count}</strong>}
        {item.bar !== undefined && <span className="training-page-tab-bar" aria-hidden="true"><i style={{ width: item.bar }} /></span>}
        {item.note && <small>{item.note}</small>}
      </button>)}
    </nav>
    {error && (tab === "attendance" || tab === "evaluation") && <p className="form-error" role="alert">{error}</p>}
    <div id="training-page-panel" role="tabpanel" aria-labelledby={`training-tab-${tab}`} className="training-page-panel" key={tab}>
      {tab === "attendance" && shown && <div className="training-page-split">
        <section className="attendance-qr"><h3>Trainee check-in</h3><CheckInQr state={state} sessionId={session.id} /></section>
        <section className="training-page-list">
          <div className="attendee-heading"><div><h2>Who's here</h2><p>The latest check-in is at the top. Updates every 10 seconds; training hours are recorded after the session ends.</p></div><div className="toolbar-actions">{refresh}<button type="button" className="button button-secondary" disabled={!data} onClick={exportAttendance}>Export</button></div></div>
          <AttendanceRoster participants={shown.participants} opensAt={shown.dateStart} onCheckIn={data ? state.setCheckIn : undefined} />
        </section>
      </div>}
      {tab === "evaluation" && shown && <div className="training-page-split">
        {syncing ? <section className="attendance-qr evaluation-qr"><h3>Training evaluation</h3>{qrSkeleton("Getting the evaluation QR code…")}</section>
          : <EvaluationQr sessionId={session.id} title={shown.title} url={shown.evaluationUrl} opensAt={shown.evaluationOpensAt} openedEarly={shown.evaluationOpenedEarly} onOpenNow={openEvaluation} />}
        <section className="training-page-list">
          <div className="attendee-heading"><div><h2>Who has sent their evaluation</h2><p>The latest submission is at the top. Updates every 10 seconds.</p></div><div className="toolbar-actions">{refresh}<button type="button" className="button button-secondary" disabled={!data} onClick={exportAttendance}>Export</button></div></div>
          {syncing ? qrSkeleton("Loading evaluations…") : <EvaluationTracker participants={shown.participants} opensAt={shown.evaluationOpensAt} startsAt={shown.dateStart} />}
        </section>
      </div>}
      {tab === "people" && <div className="training-page-card"><PeoplePanel session={session} phase={phase} patch={patch} showNotice={showNotice} onRefresh={() => { onRefresh(); void load(); }} /></div>}
      {tab === "details" && <div className="training-page-card"><DetailsPanel session={session} phase={phase} patch={patch} showNotice={showNotice} onRefresh={() => { onRefresh(); void load(); }} onDelete={onDelete} /></div>}
    </div>
  </section>;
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
  const [form, setForm] = useState({ title: session.title, category: categories.includes(session.category) ? session.category : "Development", date: session.date, endDate: session.endDate || session.date, time: session.time, endTime: session.endTime || session.time, venue: session.venue, trainer: session.trainer, capacity: String(session.capacity || session.attendees.filter(inTraining).length || 1), deliveryMethod: session.deliveryMethod || deliveryMethods[0], notes: session.notes || "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) => setForm(current => ({ ...current, [key]: value }));
  const people = session.attendees.filter(inTraining).length;
  const timeMoved = form.date !== session.date || form.time !== session.time || form.endDate !== (session.endDate || session.date);
  const invited = phase === "upcoming" && timeMoved;
  const methods = deliveryMethods.includes(form.deliveryMethod) ? deliveryMethods : [form.deliveryMethod, ...deliveryMethods];

  const save = async () => {
    const start = new Date(`${form.date}T${form.time}:00+08:00`), end = new Date(`${form.endDate}T${form.endTime}:00+08:00`);
    if (form.endDate < form.date) { setError("The end date must be on or after the start date."); return; }
    if (form.endTime <= form.time) { setError(form.endDate > form.date ? "The daily end time must be after the daily start time." : "End time must be after the start time."); return; }
    const capacity = Number(form.capacity);
    if (capacity < people) { setError(`Capacity can't be lower than the ${people} people in this training.`); return; }
    setBusy(true); setError("");
    const before = session;
    const result = await optimistic(() => {
      patch(s => ({ ...s, title: form.title.trim(), category: form.category, date: form.date, endDate: form.endDate, time: form.time, endTime: form.endTime, startsAt: start.toISOString(), endsAt: end.toISOString(), venue: form.venue.trim(), trainer: form.trainer.trim(), capacity, deliveryMethod: form.deliveryMethod, notes: form.notes }));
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
        <label className="field"><span>Start date</span><input type="date" value={form.date} onChange={event => { const value = event.target.value; setForm(current => ({ ...current, date: value, endDate: current.endDate === current.date || current.endDate < value ? value : current.endDate })); }} required /></label>
        <label className="field"><span>End date</span><input type="date" value={form.endDate} min={form.date} onChange={event => set("endDate")(event.target.value)} required /></label>
        <label className="field"><span>{form.endDate > form.date ? "Daily start" : "Starts"}</span><input type="time" value={form.time} onChange={event => set("time")(event.target.value)} required /></label>
        <label className="field"><span>{form.endDate > form.date ? "Daily end" : "Ends"}</span><input type="time" value={form.endTime} onChange={event => set("endTime")(event.target.value)} required /></label>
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
