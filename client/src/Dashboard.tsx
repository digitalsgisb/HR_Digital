import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CarFront, CheckCircle2, Clock3, GraduationCap, Plus, Wrench } from "lucide-react";
import type { DashboardSummary, FleetBoard, FleetBoardCar, FleetBoardTrip, Vehicle } from "@hr-training/shared";
import type { CalendarSession } from "./portal-data";
import type { TrainingTab } from "./ManageTraining";
import { trainingPhase } from "./ManageTraining";
import { api } from "./api";
import { malaysiaDate } from "./calendar-utils";
import { estimatePosition, formatDuration } from "./fleet-board-position";
import { addDays, booked, dayLabel, isDraft, lastDay, plural, startOf, trainingAttention, type Attention } from "./TrainingOverview";

type Props = {
  dashboard: DashboardSummary | null;
  sessions: CalendarSession[];
  onNavigate: (view: string) => void;
  onOpenTraining: (id: string, tab: TrainingTab) => void;
};

const REFRESH_MS = 60000;
const SERVICE_KM_WARNING = 500;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit" });
const dayOf = (iso: string) => malaysiaDate(new Date(iso));
const tripStart = (trip: FleetBoardTrip) => trip.bookedFrom ?? trip.startedAt;

type CarState = "overdue" | "in-use" | "collecting" | "booked" | "available" | "service";
const stateLabel: Record<CarState, string> = { overdue: "Overdue", "in-use": "In use", collecting: "Collecting key", booked: "Booked today", available: "Available", service: "In service" };
function carState(car: FleetBoardCar, now: number, today: string): CarState {
  if (car.current) {
    if (car.current.status === "AWAITING_DEPARTURE") return "collecting";
    return estimatePosition(car.current, now).phase === "overdue" ? "overdue" : "in-use";
  }
  if (car.status === "SERVICE_DUE" || car.status === "OUT_OF_SERVICE") return "service";
  if (car.next && dayOf(tripStart(car.next)) === today) return "booked";
  return "available";
}
function carLine(car: FleetBoardCar, state: CarState, now: number) {
  const trip = car.current;
  if (trip && state === "overdue") return `${trip.driverName}, ${formatDuration(estimatePosition(trip, now).overdueMs)} late`;
  if (trip) return `${trip.driverName} to ${trip.destination}${trip.expectedReturnAt ? `, back ${clock(trip.expectedReturnAt)}` : ""}`;
  if (car.next) return `${car.next.driverName} at ${clock(tripStart(car.next))}${dayOf(tripStart(car.next)) === malaysiaDate(new Date(now)) ? "" : `, ${dayLabel(dayOf(tripStart(car.next)), { weekday: "short", day: "numeric", month: "short" })}`}`;
  return state === "service" ? "Not available to book" : "Free to book";
}

/** Cars and their service details, refreshed every minute while the dashboard is open. */
function useFleet() {
  const [board, setBoard] = useState<FleetBoard | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true; const controller = new AbortController();
    const load = () => Promise.all([api.getFleetBoard(controller.signal), api.getVehicles()])
      .then(([nextBoard, nextVehicles]) => { if (active) { setBoard(nextBoard); setVehicles(nextVehicles.filter(v => !v.archivedAt)); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    void load(); const timer = window.setInterval(load, REFRESH_MS);
    return () => { active = false; controller.abort(); window.clearInterval(timer); };
  }, []);
  return { board, vehicles, failed };
}

type AgendaItem = { id: string; at: number; time: string; kind: "training" | "car"; title: string; detail: string; open: () => void; live?: boolean; late?: boolean };

export function Dashboard({ dashboard, sessions, onNavigate, onOpenTraining }: Props) {
  const nowDate = new Date(), now = nowDate.getTime();
  const today = malaysiaDate(nowDate);
  const { board, vehicles, failed } = useFleet();
  const cars = board?.cars ?? [];
  const states = cars.map(car => ({ car, state: carState(car, now, today) }));
  const count = (state: CarState) => states.filter(item => item.state === state).length;
  const out = count("in-use") + count("overdue") + count("collecting");

  // Today: trainings running today and car trips starting or returning today, in time order.
  const agenda: AgendaItem[] = [];
  for (const s of sessions.filter(s => s.date <= today && today <= lastDay(s))) {
    const running = trainingPhase(s, nowDate) === "running";
    agenda.push({ id: `t-${s.id}`, at: new Date(`${today}T${s.time}:00+08:00`).getTime(), time: s.time, kind: "training", title: s.title, detail: `${s.time}–${s.endTime}${s.venue ? `, ${s.venue}` : ""}, ${plural(s.attendees.filter(booked).length, "person", "people")}`, live: running, open: () => onOpenTraining(s.id, running ? "attendance" : "details") });
  }
  for (const car of cars) {
    const trip = car.current;
    if (trip?.expectedReturnAt && dayOf(trip.expectedReturnAt) === today) agenda.push({ id: `r-${trip.id}`, at: Date.parse(trip.expectedReturnAt), time: clock(trip.expectedReturnAt), kind: "car", title: `${car.plate} due back`, detail: `${trip.driverName} from ${trip.destination}`, live: Date.parse(trip.expectedReturnAt) >= now, late: Date.parse(trip.expectedReturnAt) < now, open: () => onNavigate("fleet-board") });
    if (car.next && dayOf(tripStart(car.next)) === today) agenda.push({ id: `b-${car.next.id}`, at: Date.parse(tripStart(car.next)), time: clock(tripStart(car.next)), kind: "car", title: `${car.plate} booked`, detail: `${car.next.driverName} to ${car.next.destination}`, open: () => onNavigate("fleet") });
  }
  agenda.sort((a, b) => a.at - b.at);
  const trainingToday = agenda.filter(item => item.kind === "training").length;
  const overdue = count("overdue");
  const summary = [trainingToday ? plural(trainingToday, "training") : "", out ? `${plural(out, "car")} out` : "", overdue ? `${overdue} overdue` : ""].filter(Boolean);

  // Attention: cars first (they are time-critical), then training.
  const attention: Attention[] = [];
  for (const { car, state } of states) if (state === "overdue" && car.current) attention.push({ id: `late-${car.id}`, tone: "danger", icon: Clock3, title: `${car.plate} is overdue`, detail: `${car.current.driverName} was due back ${car.current.expectedReturnAt ? clock(car.current.expectedReturnAt) : "earlier"} from ${car.current.destination}.`, action: "See live board", open: () => onNavigate("fleet-board") });
  for (const v of vehicles) {
    const kmLeft = v.serviceAt ? v.serviceAt - v.mileage : Infinity;
    const dateDue = v.serviceDueDate ? v.serviceDueDate.slice(0, 10) : null;
    const reasons = [v.status === "OUT_OF_SERVICE" && "out of service", v.status === "SERVICE_DUE" && "marked service due", kmLeft <= SERVICE_KM_WARNING && (kmLeft <= 0 ? `${Math.abs(kmLeft).toLocaleString("en-MY")} km past service` : `${kmLeft.toLocaleString("en-MY")} km to service`), dateDue && dateDue <= addDays(today, 14) && (dateDue < today ? `service was due ${dayLabel(dateDue, { day: "numeric", month: "short" })}` : `service due ${dayLabel(dateDue, { day: "numeric", month: "short" })}`)].filter(Boolean);
    if (reasons.length) attention.push({ id: `svc-${v.id}`, tone: v.status === "OUT_OF_SERVICE" || kmLeft <= 0 || (dateDue !== null && dateDue < today) ? "danger" : "warning", icon: Wrench, title: `${v.plate} needs a service`, detail: `${v.model}: ${reasons.join(", ")}.`, action: "Open maintenance", open: () => onNavigate("fleet-maintenance") });
  }
  attention.push(...trainingAttention(sessions, onOpenTraining, nowDate));

  // Coming up after today: trainings and car bookings over the next week.
  const weekEnd = addDays(today, 7);
  const comingUp = [
    ...sessions.filter(s => s.date > today && s.date <= weekEnd).map(s => ({ id: `t-${s.id}`, at: startOf(s).getTime(), date: s.date, kind: "training" as const, title: s.title, detail: `${s.time}–${s.endTime}${lastDay(s) > s.date ? " daily" : ""}, ${s.attendees.filter(booked).length}/${s.capacity || "—"} booked`, disabled: isDraft(s), open: () => onOpenTraining(s.id, "details") })),
    ...cars.filter(c => c.next && dayOf(tripStart(c.next)) > today && dayOf(tripStart(c.next)) <= weekEnd).map(c => ({ id: `b-${c.next!.id}`, at: Date.parse(tripStart(c.next!)), date: dayOf(tripStart(c.next!)), kind: "car" as const, title: `${c.plate} booked`, detail: `${clock(tripStart(c.next!))}, ${c.next!.driverName} to ${c.next!.destination}`, disabled: false, open: () => onNavigate("fleet") }))
  ].sort((a, b) => a.at - b.at).slice(0, 6);

  const stats = dashboard?.stats;
  const upcomingMonth = sessions.filter(s => s.date >= today && s.date <= addDays(today, 30)).length;

  return <section className="page-stack overview-training dash">
    <section className="ov-next dash-today" aria-labelledby="dash-today-title">
      <div className="dash-today-head">
        <div><p className="ov-when">{dayLabel(today, { weekday: "long" })}</p><h2 id="dash-today-title">{dayLabel(today, { day: "numeric", month: "long", year: "numeric" })}</h2>
          <p className="ov-next-lead">{agenda.length ? `Today: ${summary.join(", ") || plural(agenda.length, "item")}.` : "Nothing scheduled today. Plan a training or check the cars on the right."}</p></div>
        <div className="ov-next-actions"><button className="button button-light" onClick={() => onNavigate("training-planner")}><Plus size={17} />Plan training</button><button className="button ov-ghost" onClick={() => onNavigate("fleet")}><CarFront size={16} />Book a car</button></div>
      </div>
      {agenda.length > 0 && <ol className="dash-agenda">{agenda.map(item => <li key={item.id} className={item.late ? "is-late" : undefined}><button type="button" onClick={item.open}>
        <time>{item.time}</time>
        <span className={`dash-kind kind-${item.kind}`}>{item.kind === "training" ? <GraduationCap size={15} /> : <CarFront size={15} />}</span>
        <span className="dash-agenda-body"><strong><span className="dash-agenda-title">{item.title}</span>{item.live && <span className="ov-live" aria-label="now" />}{item.late && <em className="dash-late">Overdue</em>}</strong><small>{item.detail}</small></span>
      </button></li>)}</ol>}
    </section>

    <div className="dash-body">
    <div className="dash-main">
    <div className="ov-columns">
      <section className="card ov-attention" aria-labelledby="dash-attention-title">
        <header><h2 id="dash-attention-title">Needs your attention</h2>{attention.length > 0 && <span className="ov-count">{attention.length}</span>}</header>
        {attention.length ? <ul>{attention.slice(0, 7).map(item => <li key={item.id} className={`tone-${item.tone}`}>
          <span className="ov-attention-icon"><item.icon size={16} /></span>
          <div><strong>{item.title}</strong><p>{item.detail}</p></div>
          <button type="button" className="button button-secondary" onClick={item.open}>{item.action}</button>
        </li>)}</ul> : <p className="ov-clear"><CheckCircle2 size={18} />All clear. No overdue cars, no services due and training is in order.</p>}
        {attention.length > 7 && <p className="ov-more">{plural(attention.length - 7, "more item")}. Open Training overview or Vehicle status for the rest.</p>}
      </section>
      <section className="card ov-coming" aria-labelledby="dash-coming-title">
        <header><h2 id="dash-coming-title">Next 7 days</h2><button type="button" className="ov-link" onClick={() => onNavigate("training-calendar")}>Open calendar</button></header>
        {comingUp.length ? <ol>{comingUp.map(item => <li key={item.id}><button type="button" disabled={item.disabled} onClick={item.open}>
          <span className="ov-date"><small>{dayLabel(item.date, { weekday: "short" })}</small><strong>{dayLabel(item.date, { day: "numeric" })}</strong></span>
          <span className="ov-coming-body"><strong>{item.title}</strong><small>{item.detail}</small></span>
          <span className={`dash-kind kind-${item.kind}`} aria-label={item.kind === "training" ? "Training" : "Car booking"}>{item.kind === "training" ? <GraduationCap size={15} /> : <CarFront size={15} />}</span>
        </button></li>)}</ol> : <p className="ov-clear">No training or car bookings in the next week.</p>}
      </section>
    </div>

    <section className="card ov-glance" aria-label="At a glance">
      <button type="button" onClick={() => onNavigate("employees")}><small>Active employees</small><strong>{stats?.activeEmployees ?? "—"}</strong><span>{stats ? `in ${plural(stats.departments, "department")}` : "Waiting for the server"}</span></button>
      <button type="button" onClick={() => onNavigate("training-overview")}><small>Training, next 30 days</small><strong>{upcomingMonth}</strong><span>{stats ? `${stats.totalTrainingHours.toLocaleString("en-MY")} hours completed so far` : "sessions planned"}</span></button>
      <button type="button" onClick={() => onNavigate("fleet-board")}><small>Cars available now</small><strong>{board ? `${count("available") + count("booked")}/${cars.length}` : "—"}</strong><span>{board ? `${out} out, ${count("service")} in service` : "Loading cars"}</span></button>
      <button type="button" onClick={() => onNavigate("fleet-status")}><small>Fleet mileage</small><strong>{vehicles.length ? `${Math.round(vehicles.reduce((sum, v) => sum + v.mileage, 0) / 1000).toLocaleString("en-MY")}k` : "—"}</strong><span>{vehicles.length ? `km across ${plural(vehicles.length, "car")}` : "No cars loaded"}</span></button>
    </section>

    <section className="card dash-hours" aria-labelledby="dash-hours-title">
      <header><h2 id="dash-hours-title">Training hours by department</h2><button type="button" className="ov-link" onClick={() => onNavigate("training-records")}>Manage training</button></header>
      {dashboard?.departmentHours.length ? <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%"><BarChart data={dashboard.departmentHours} layout="vertical" margin={{ right: 22, left: 12 }}><CartesianGrid horizontal={false} stroke="#ece8e6" /><XAxis type="number" /><YAxis type="category" dataKey="department" width={150} tick={{ fontSize: 12 }} /><Tooltip /><Bar dataKey="hours" fill="#17181a" radius={[0, 6, 6, 0]} barSize={16} /></BarChart></ResponsiveContainer></div> : <p className="ov-clear"><GraduationCap size={18} />Hours appear here once training records are completed.</p>}
    </section>
    </div>
      <aside className="card dash-cars" aria-labelledby="dash-cars-title">
        <header><h2 id="dash-cars-title">Cars right now</h2><button type="button" className="ov-link" onClick={() => onNavigate("fleet-board")}>Live board</button>
          {board && <p className="dash-car-counts">{([["available", "available"], ["in-use", "in use"], ["overdue", "overdue"], ["booked", "booked today"], ["service", "in service"]] as const).filter(([state]) => count(state) || state === "available").map(([state, label]) => <span key={state} className={`car-${state}`}><i />{count(state)} {label}</span>)}</p>}</header>
        {failed && !board ? <p className="ov-clear">Car information could not be loaded. Open the live board to try again.</p> : !board ? <p className="ov-clear">Loading cars…</p> : !cars.length ? <p className="ov-clear">No cars yet. Add them in Manage cars.</p> :
          <ul className="dash-car-list">{states.map(({ car, state }) => <li key={car.id}><button type="button" className={`dash-car car-${state}`} onClick={() => onNavigate("fleet-board")}>
            <span className="dash-car-photo">{car.photo ? <img src={car.photo} alt="" loading="lazy" /> : <CarFront size={20} aria-hidden="true" />}</span>
            <span className="dash-car-text"><span className="dash-car-top"><strong>{car.plate}</strong><em>{stateLabel[state]}</em></span>
            <small>{car.model}</small>
            <span className="dash-car-line">{carLine(car, state, now)}</span></span>
          </button></li>)}</ul>}
      </aside>
    </div>
  </section>;
}

