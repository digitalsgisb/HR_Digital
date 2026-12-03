import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, MailX, PenLine, UserCheck, UserX } from "lucide-react";
import type { TrainingAttendanceData } from "./api";

type Person = TrainingAttendanceData["participants"][number];
type Show = "all" | "waiting" | "submitted" | "absent";

const clock = (value: string) => new Date(value).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit" });
const day = (value: string) => new Date(value).toLocaleDateString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short" });
const today = (value: string) => day(value) === day(new Date().toISOString());
const ago = (value: string, now: number) => {
  const minutes = Math.floor((now - new Date(value).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ${minutes % 60} min ago` : `${Math.floor(hours / 24)} days ago`;
};
const stillMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const inEvaluation = (person: Person) => ["REQUIRED", "COMPLETED"].includes(person.status);

// Newest submissions first, then drafts, then everyone still to submit in employee ID order.
export function sortEvaluations(people: Person[]) {
  const rank = (person: Person) => person.evaluationSubmittedAt ? 0 : person.evaluationStarted ? 1 : 2;
  return [...people].sort((a, b) => rank(a) - rank(b)
    || (a.evaluationSubmittedAt && b.evaluationSubmittedAt ? b.evaluationSubmittedAt.localeCompare(a.evaluationSubmittedAt) : 0)
    || a.employeeId.localeCompare(b.employeeId));
}

/** Who has sent their training evaluation, latest first, like the attendance roster. */
const attended = (person: Person) => !!person.checkedInAt || person.status === "COMPLETED";

/** A small attendance mark, so HR sees at a glance who was actually in the room. */
function AttendanceMark({ person, started }: { person: Person; started: boolean }) {
  if (attended(person)) return <em className="eval-attend in"><UserCheck size={12} aria-hidden="true" />Attended{person.checkedInAt ? ` ${clock(person.checkedInAt)}` : ""}</em>;
  return started ? <em className="eval-attend out"><UserX size={12} aria-hidden="true" />Didn't attend</em> : <em className="eval-attend">Not checked in yet</em>;
}

export function EvaluationTracker({ participants, opensAt, startsAt }: { participants: Person[]; opensAt?: string | null; startsAt?: string | null }) {
  const people = useMemo(() => sortEvaluations(participants.filter(inEvaluation)), [participants]);
  const sent = people.filter(person => person.evaluationSubmittedAt);
  const waiting = people.length - sent.length;
  const latest = sent[0];
  const open = !!opensAt && new Date(opensAt).getTime() <= Date.now();
  const [show, setShow] = useState<Show>("all");
  const shown = people.filter(person => show === "all" || (show === "absent" ? !attended(person) : (show === "submitted") === !!person.evaluationSubmittedAt));
  const now = Date.now();
  const started = !!startsAt && new Date(startsAt).getTime() <= now;
  const present = people.filter(attended).length;

  // Who submitted since the list was opened: they get the arrival animation.
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const sentIds = sent.map(person => person.employeeId).join();
  useEffect(() => {
    const ids = new Set(sent.map(person => person.employeeId));
    if (known.current) {
      const added = [...ids].filter(id => !known.current!.has(id));
      if (added.length) {
        setFresh(current => new Set([...current, ...added]));
        window.setTimeout(() => setFresh(current => new Set([...current].filter(id => !added.includes(id)))), 6000);
      }
    }
    known.current = ids;
  }, [sentIds]);

  // FLIP: rows glide to their new place when someone submits or the filter changes.
  const rows = useRef(new Map<string, HTMLLIElement>());
  const tops = useRef(new Map<string, number>());
  const order = shown.map(person => person.employeeId).join();
  useLayoutEffect(() => {
    const reduce = stillMotion();
    rows.current.forEach((row, id) => {
      const top = row.offsetTop, before = tops.current.get(id);
      if (!reduce && before !== undefined && before !== top && typeof row.animate === "function")
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: "translateY(0)" }], { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" });
      tops.current.set(id, top);
    });
  }, [order]);

  const status = (person: Person) => person.evaluationSubmittedAt
    ? <><time dateTime={person.evaluationSubmittedAt}>{today(person.evaluationSubmittedAt) ? clock(person.evaluationSubmittedAt) : day(person.evaluationSubmittedAt)}</time><small>{fresh.has(person.employeeId) ? "Just submitted" : "Submitted"}</small></>
    : person.evaluationStarted ? <small className="draft"><PenLine size={12} aria-hidden="true" />Started, not sent</small>
    : <small>{open ? "Not submitted" : "Not open yet"}</small>;

  return <div className="roster roster-eval">
    <div className="roster-progress" aria-hidden="true"><i style={{ width: `${people.length ? (sent.length / people.length) * 100 : 0}%` }} /></div>
    {latest ? <div className="roster-latest" key={latest.employeeId} aria-live="polite">
      <span className="roster-mark in"><Check size={18} strokeWidth={3} /></span>
      <div><small>Latest evaluation · {ago(latest.evaluationSubmittedAt!, now)} · {attended(latest) ? "attended" : "didn't attend"}</small><strong>{latest.name}</strong><span>{latest.employeeId} · {latest.department}</span></div>
      <time dateTime={latest.evaluationSubmittedAt!}>{today(latest.evaluationSubmittedAt!) ? clock(latest.evaluationSubmittedAt!) : day(latest.evaluationSubmittedAt!)}</time>
    </div> : <div className="roster-latest roster-latest-empty"><span className="roster-mark" /><div><small>Latest evaluation</small>
      <strong>{open ? "No one has submitted yet" : opensAt ? `The evaluation opens at ${clock(opensAt)}` : "Set an end time to open the evaluation"}</strong>
      <span>{open ? "Names appear here the moment someone sends their form." : "People with a work email get it then. Others scan the evaluation QR."}</span></div></div>}
    <p className="eval-attend-summary"><span className="in"><UserCheck size={14} aria-hidden="true" />{present} attended</span><span className={started && people.length - present ? "out" : ""}><UserX size={14} aria-hidden="true" />{people.length - present} {started ? "didn't attend" : "not checked in yet"}</span></p>
    <div className="roster-filter" role="radiogroup" aria-label="Show">
      {([["all", "Everyone", people.length], ["waiting", "Not submitted", waiting], ["submitted", "Submitted", sent.length], ["absent", "Didn't attend", people.length - present]] as const).map(([value, label, count]) =>
        <button key={value} type="button" role="radio" aria-checked={show === value} className={show === value ? "selected" : ""} onClick={() => setShow(value)}>{label}<span>{count}</span></button>)}
    </div>
    {!shown.length ? <p className="roster-none">{show === "waiting" ? "Everyone has submitted their evaluation." : show === "submitted" ? "No evaluations yet." : show === "absent" ? "Everyone in this training attended." : "Nobody is in this training."}</p>
      : <ol className="roster-list" aria-label="Participants, latest evaluation first">
      {shown.map(person => <li key={person.employeeId} ref={node => { if (node) rows.current.set(person.employeeId, node); else rows.current.delete(person.employeeId); }} className={`roster-row${person.evaluationSubmittedAt ? " in" : ""}${fresh.has(person.employeeId) ? " fresh" : ""}`}>
        <span className={`roster-mark${person.evaluationSubmittedAt ? " in" : person.evaluationStarted ? " half" : ""}`} aria-hidden="true">{person.evaluationSubmittedAt && <Check size={14} strokeWidth={3} />}</span>
        <span className="roster-who"><strong>{person.name}</strong><small>{person.employeeId} · {person.department}</small><span className="eval-tags"><AttendanceMark person={person} started={started} />{!person.evaluationSubmittedAt && person.hasEmail === false && <em className="roster-noemail"><MailX size={12} aria-hidden="true" />No email, give them the QR</em>}</span></span>
        <span className="roster-when">{status(person)}</span>
      </li>)}
    </ol>}
  </div>;
}
