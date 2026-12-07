import type { LucideIcon } from "lucide-react";
import { AlertTriangle, CalendarDays, CheckCircle2, Clock3, MailX, MapPin, Plus, QrCode, UserRound, UsersRound } from "lucide-react";
import type { DashboardSummary } from "@hr-training/shared";
import type { CalendarSession, TrainingAttendee } from "./portal-data";
import { trainingPhase, type TrainingTab } from "./ManageTraining";
import { dateRangeText, daySpan, malaysiaDate } from "./calendar-utils";

type Tool = { id: string; label: string; icon: LucideIcon; description?: string };
type Props = {
  dashboard: DashboardSummary | null;
  sessions: CalendarSession[];
  tools: Tool[];
  onNavigate: (view: string) => void;
  onOpenTraining: (id: string, tab: TrainingTab) => void;
  onOpenDate: (date: string) => void;
};

const DAY = 86400000;
export const booked = (person: TrainingAttendee) => ["Required", "Completed"].includes(person.status);
export const lastDay = (s: CalendarSession) => s.endDate || s.date;
export const isDraft = (s: CalendarSession) => s.id.startsWith("pending:");
export const startOf = (s: CalendarSession) => new Date(s.startsAt ?? `${s.date}T${s.time || "00:00"}:00+08:00`);
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const dayLabel = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-MY", { timeZone: "UTC", ...options }).format(new Date(`${date}T00:00:00Z`));
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "Today at 09:00", "Tomorrow at 09:00", "In 3 days, Thursday" or "Day 2 of 3, now". */
export function whenText(s: CalendarSession, today: string, running: boolean) {
  const days = daySpan(s.date, lastDay(s));
  if (running) return days > 1 ? `Happening now, day ${daySpan(s.date, today)} of ${days}` : `Happening now, until ${s.endTime}`;
  const away = daySpan(today, s.date) - 1;
  if (away === 0) return `Today at ${s.time}`;
  if (away === 1) return `Tomorrow at ${s.time}`;
  return away < 7 ? `In ${away} days, ${dayLabel(s.date, { weekday: "long" })}` : `In ${away} days`;
}

export type Attention = { id: string; tone: "danger" | "warning"; icon: LucideIcon; title: string; detail: string; action: string; open: () => void };

export function TrainingOverview({ dashboard, sessions, tools, onNavigate, onOpenTraining, onOpenDate }: Props) {
  const now = new Date();
  const today = malaysiaDate(now);
  const byStart = [...sessions].sort((a, b) => startOf(a).getTime() - startOf(b).getTime());
  const running = byStart.filter(s => trainingPhase(s, now) === "running");
  const upcoming = byStart.filter(s => trainingPhase(s, now) === "upcoming");
  const ended = byStart.filter(s => trainingPhase(s, now) === "ended");
  const featured = running[0] ?? upcoming[0];
  const comingUp = [...running, ...upcoming].filter(s => s !== featured).slice(0, 5);

  // The next 14 days, with every training that runs on each day.
  const horizon = Array.from({ length: 14 }, (_, index) => {
    const date = addDays(today, index);
    return { date, items: sessions.filter(s => s.date <= date && date <= lastDay(s)) };
  });

  const soon = addDays(today, 14);
  const attention = trainingAttention(sessions, onOpenTraining, now);

  const nextMonth = upcoming.filter(s => s.date <= addDays(today, 30));
  const bookedSoon = nextMonth.reduce((sum, s) => sum + s.attendees.filter(booked).length, 0);
  const endedPeople = ended.flatMap(s => s.attendees.filter(booked));
  const attended = endedPeople.filter(p => p.checkedInAt || p.status === "Completed").length;
  const attendanceRate = endedPeople.length ? Math.round(attended / endedPeople.length * 100) : null;

  return <section className="page-stack overview-training">
    <div className="ov-top">
      {featured ? <NextUp session={featured} running={trainingPhase(featured, now) === "running"} today={today} onOpenTraining={onOpenTraining} /> :
        <section className="ov-next ov-next-empty"><p className="ov-when">Nothing scheduled</p><h2>No training is planned yet</h2><p className="ov-next-lead">Plan a session and it shows here with its countdown, venue and participants.</p><div className="ov-next-actions"><button className="button button-light" onClick={() => onNavigate("training-planner")}><Plus size={17} />Plan training</button></div></section>}
      <section className="card ov-horizon" aria-labelledby="ov-horizon-title">
        <header><h2 id="ov-horizon-title">Next 14 days</h2><button type="button" className="ov-link" onClick={() => onNavigate("training-calendar")}>Open calendar</button></header>
        <div className="ov-days">{horizon.map(({ date, items }) => <button type="button" key={date} className={`ov-day${date === today ? " is-today" : ""}${items.length ? " has-training" : ""}`} onClick={() => onOpenDate(date)} aria-label={`${dayLabel(date, { weekday: "long", day: "numeric", month: "long" })}: ${items.length ? items.map(s => s.title).join(", ") : "no training"}`}>
          <small>{dayLabel(date, { weekday: "narrow" })}</small><strong>{dayLabel(date, { day: "numeric" })}</strong>
          <span className="ov-day-marks">{items.slice(0, 3).map(s => <i key={s.id} className={`cat-${s.category.toLowerCase()}`} />)}</span>
        </button>)}</div>
        <p className="ov-horizon-note">{(() => { const count = new Set(horizon.flatMap(d => d.items.map(s => s.id))).size; const busy = horizon.filter(d => d.items.length).length; return count ? `${plural(count, "training")} on ${plural(busy, "day")}.` : "No training in the next two weeks."; })()}</p>
      </section>
    </div>

    <div className="ov-columns">
      <section className="card ov-attention" aria-labelledby="ov-attention-title">
        <header><h2 id="ov-attention-title">Needs your attention</h2>{attention.length > 0 && <span className="ov-count">{attention.length}</span>}</header>
        {attention.length ? <ul>{attention.slice(0, 6).map(item => <li key={item.id} className={`tone-${item.tone}`}>
          <span className="ov-attention-icon"><item.icon size={16} /></span>
          <div><strong>{item.title}</strong><p>{item.detail}</p></div>
          <button type="button" className="button button-secondary" onClick={item.open}>{item.action}</button>
        </li>)}</ul> : <p className="ov-clear"><CheckCircle2 size={18} />{upcoming.some(x => x.date <= soon) ? "All clear. Recent attendance is marked, and the next two weeks have venues, trainers and participants." : "All clear. Recent attendance is marked and nothing is planned for the next two weeks."}</p>}
        {attention.length > 6 && <p className="ov-more">{plural(attention.length - 6, "more item")} in Manage training.</p>}
      </section>

      <section className="card ov-coming" aria-labelledby="ov-coming-title">
        <header><h2 id="ov-coming-title">Coming up</h2><button type="button" className="ov-link" onClick={() => onNavigate("training-records")}>Manage training</button></header>
        {comingUp.length ? <ol>{comingUp.map(s => { const people = s.attendees.filter(booked).length; return <li key={s.id}>
          <button type="button" disabled={isDraft(s)} onClick={() => onOpenTraining(s.id, "details")}>
            <span className="ov-date"><small>{dayLabel(s.date, { month: "short" })}</small><strong>{dayLabel(s.date, { day: "numeric" })}</strong></span>
            <span className="ov-coming-body"><strong>{s.title}</strong><small>{lastDay(s) > s.date ? `${dateRangeText(s.date, lastDay(s))}, ` : ""}{s.time}–{s.endTime}{lastDay(s) > s.date ? " daily" : ""}{s.venue ? `, ${s.venue}` : ""}</small></span>
            <span className="ov-coming-people">{isDraft(s) ? "Saving…" : `${people}/${s.capacity || people}`}</span>
          </button>
        </li>; })}</ol> : <p className="ov-clear">{featured ? "Nothing else is scheduled after this one." : "Planned trainings appear here in date order."}</p>}
      </section>
    </div>

    <section className="card ov-glance" aria-label="Training at a glance">
      <button type="button" onClick={() => onNavigate("training-calendar")}><small>Next 30 days</small><strong>{nextMonth.length}</strong><span>{plural(nextMonth.length, "training")} planned</span></button>
      <button type="button" onClick={() => onNavigate("training-records")}><small>People booked</small><strong>{bookedSoon}</strong><span>places in the next 30 days</span></button>
      <div><small>Attendance</small><strong>{attendanceRate === null ? "—" : `${attendanceRate}%`}</strong><span>{endedPeople.length ? `${attended} of ${endedPeople.length} attended past trainings` : "Shown once a training ends"}</span></div>
      <div><small>Training hours</small><strong>{dashboard ? dashboard.stats.totalTrainingHours.toLocaleString("en-MY") : "—"}</strong><span>from completed training records</span></div>
    </section>

    <nav className="ov-tools" aria-label="Training tools">{tools.map(tool => <button type="button" key={tool.id} onClick={() => onNavigate(tool.id)}><tool.icon size={18} /><span><strong>{tool.label}</strong>{tool.description && <small>{tool.description}</small>}</span></button>)}</nav>
  </section>;
}

export function NextUp({ session: s, running, today, onOpenTraining }: { session: CalendarSession; running: boolean; today: string; onOpenTraining: Props["onOpenTraining"] }) {
  const people = s.attendees.filter(booked);
  const capacity = Math.max(s.capacity || 0, people.length, 1);
  const checkedIn = people.filter(p => p.checkedInAt).length;
  const withEmail = people.filter(p => p.email).length;
  const days = daySpan(s.date, lastDay(s));
  const fill = running ? checkedIn / Math.max(people.length, 1) : people.length / capacity;
  return <section className={`ov-next${running ? " is-running" : ""}`} aria-labelledby="ov-next-title">
    <p className="ov-when">{running && <span className="ov-live" aria-hidden="true" />}{whenText(s, today, running)}</p>
    <h2 id="ov-next-title">{s.title}</h2>
    <dl className="ov-next-facts">
      <div><dt><CalendarDays size={15} />Date</dt><dd>{dateRangeText(s.date, lastDay(s))}{days > 1 ? ` (${days} days)` : ""}</dd></div>
      <div><dt><Clock3 size={15} />Time</dt><dd>{s.time}–{s.endTime}{days > 1 ? " daily" : ""}</dd></div>
      <div><dt><MapPin size={15} />Venue</dt><dd>{s.venue || "Not set"}</dd></div>
      <div><dt><UserRound size={15} />Trainer</dt><dd>{s.trainer || "Not set"}</dd></div>
    </dl>
    <div className="ov-fill">
      <div className="ov-fill-text"><strong>{running ? `${checkedIn} of ${people.length} checked in` : `${people.length} of ${capacity} places booked`}</strong><span>{running ? `${people.length - checkedIn} still to arrive` : `${withEmail} invited by email${people.length > withEmail ? `, ${people.length - withEmail} without email` : ""}`}</span></div>
      <div className="ov-fill-bar" role="presentation"><i style={{ transform: `scaleX(${Math.min(1, fill)})` }} /></div>
    </div>
    <div className="ov-next-actions">
      <button type="button" className="button button-light" disabled={isDraft(s)} onClick={() => onOpenTraining(s.id, running ? "attendance" : "details")}>{running ? <><QrCode size={16} />Open attendance</> : "Open training"}</button>
      {!running && <button type="button" className="button ov-ghost" disabled={isDraft(s)} onClick={() => onOpenTraining(s.id, "attendance")}><QrCode size={16} />Attendance / QR</button>}
      {!running && people.length === 0 && <span className="ov-next-warn"><AlertTriangle size={15} />No participants yet</span>}
    </div>
  </section>;
}

/** Training items HR should act on: unmarked attendance and upcoming trainings missing details. */
export function trainingAttention(sessions: CalendarSession[], onOpenTraining: (id: string, tab: TrainingTab) => void, now = new Date()): Attention[] {
  const today = malaysiaDate(now);
  const byStart = [...sessions].sort((a, b) => startOf(a).getTime() - startOf(b).getTime());
  const upcoming = byStart.filter(s => trainingPhase(s, now) === "upcoming");
  const ended = byStart.filter(s => trainingPhase(s, now) === "ended");
  const soon = addDays(today, 14), week = addDays(today, 7), monthAgo = addDays(today, -30);
  const attention: Attention[] = [];
  for (const s of ended.filter(s => lastDay(s) >= monthAgo && !isDraft(s)).reverse()) {
    const unmarked = s.attendees.filter(p => p.status === "Required" && !p.checkedInAt).length;
    if (unmarked) attention.push({ id: `att-${s.id}`, tone: "danger", icon: QrCode, title: `Attendance not finished for ${s.title}`, detail: `${plural(unmarked, "person", "people")} not marked. Ended ${dateRangeText(lastDay(s))}.`, action: "Mark attendance", open: () => onOpenTraining(s.id, "attendance") });
  }
  for (const s of upcoming.filter(s => s.date <= soon && !isDraft(s))) {
    const people = s.attendees.filter(booked);
    const missing = [!s.venue && "venue", !s.trainer && "trainer"].filter(Boolean);
    if (!people.length) attention.push({ id: `ppl-${s.id}`, tone: "warning", icon: UsersRound, title: `No participants in ${s.title}`, detail: `Starts ${dateRangeText(s.date)}. Add people so invitations go out.`, action: "Add people", open: () => onOpenTraining(s.id, "people") });
    if (missing.length) attention.push({ id: `det-${s.id}`, tone: "warning", icon: MapPin, title: `${s.title} has no ${missing.join(" or ")}`, detail: `Starts ${dateRangeText(s.date)}. Participants see these details in their invitation.`, action: "Edit details", open: () => onOpenTraining(s.id, "details") });
    const noEmail = people.filter(p => !p.email).length;
    if (noEmail && s.date <= week) attention.push({ id: `mail-${s.id}`, tone: "warning", icon: MailX, title: `${plural(noEmail, "person", "people")} in ${s.title} will not get an email`, detail: "Share the time and venue with them directly.", action: "See who", open: () => onOpenTraining(s.id, "people") });
  }

  return attention;
}
