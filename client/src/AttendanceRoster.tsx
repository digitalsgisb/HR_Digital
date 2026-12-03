import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { TrainingAttendanceData } from "./api";

type Person = TrainingAttendanceData["participants"][number];

const clock = (value: string) => new Date(value).toLocaleTimeString("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit" });
const ago = (value: string, now: number) => {
  const minutes = Math.floor((now - new Date(value).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min ago`;
};
const statusText = (person: Person) => person.status === "COMPLETED" ? `Completed · ${person.hours} h` : person.checkedInAt ? "Checked in" : person.status === "REQUIRED" ? "Not checked in yet" : person.status.toLowerCase().replaceAll("_", " ");
const stillMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Newest check-ins first, then everyone still expected in employee ID order.
export function sortRoster(people: Person[]) {
  return [...people].sort((a, b) => {
    if (a.checkedInAt && b.checkedInAt) return b.checkedInAt.localeCompare(a.checkedInAt);
    if (a.checkedInAt) return -1;
    if (b.checkedInAt) return 1;
    return a.employeeId.localeCompare(b.employeeId);
  });
}

export function AttendanceRoster({ participants }: { participants: Person[] }) {
  const roster = useMemo(() => sortRoster(participants), [participants]);
  const arrived = roster.filter(person => person.checkedInAt);
  const latest = arrived[0];
  const now = Date.now();

  // Who checked in since the list was opened: they get the arrival animation.
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    const ids = new Set(arrived.map(person => person.employeeId));
    if (known.current) {
      const added = [...ids].filter(id => !known.current!.has(id));
      if (added.length) {
        setFresh(current => new Set([...current, ...added]));
        window.setTimeout(() => setFresh(current => new Set([...current].filter(id => !added.includes(id)))), 6000);
      }
    }
    known.current = ids;
  }, [arrived.map(person => person.employeeId).join()]);

  // FLIP: rows glide from where they were to where they now sit.
  const rows = useRef(new Map<string, HTMLLIElement>());
  const tops = useRef(new Map<string, number>());
  const order = roster.map(person => person.employeeId).join();
  useLayoutEffect(() => {
    const reduce = stillMotion();
    rows.current.forEach((row, id) => {
      const top = row.offsetTop, before = tops.current.get(id);
      if (!reduce && before !== undefined && before !== top && typeof row.animate === "function")
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: "translateY(0)" }], { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" });
      tops.current.set(id, top);
    });
  }, [order]);

  return <div className="roster">
    <div className="roster-progress" aria-hidden="true"><i style={{ width: `${participants.length ? (arrived.length / participants.length) * 100 : 0}%` }} /></div>
    {latest ? <div className="roster-latest" key={latest.employeeId} aria-live="polite">
      <span className="roster-mark in"><Check size={18} strokeWidth={3} /></span>
      <div><small>Latest check-in · {ago(latest.checkedInAt!, now)}</small><strong>{latest.name}</strong><span>{latest.employeeId} · {latest.department}</span></div>
      <time dateTime={latest.checkedInAt!}>{clock(latest.checkedInAt!)}</time>
    </div> : <div className="roster-latest roster-latest-empty"><span className="roster-mark" /><div><small>Latest check-in</small><strong>No one has checked in yet</strong><span>Names appear here the moment someone scans the QR code.</span></div></div>}
    <ol className="roster-list" aria-label="Participants, latest check-in first">
      {roster.map(person => <li key={person.employeeId} ref={node => { if (node) rows.current.set(person.employeeId, node); else rows.current.delete(person.employeeId); }} className={`roster-row${person.checkedInAt ? " in" : ""}${fresh.has(person.employeeId) ? " fresh" : ""}`}>
        <span className={`roster-mark${person.checkedInAt ? " in" : ""}`} aria-hidden="true">{person.checkedInAt && <Check size={14} strokeWidth={3} />}</span>
        <span className="roster-who"><strong>{person.name}</strong><small>{person.employeeId} · {person.department}</small></span>
        <span className="roster-when">{person.checkedInAt ? <><time dateTime={person.checkedInAt}>{clock(person.checkedInAt)}</time><small>{fresh.has(person.employeeId) ? "Just checked in" : statusText(person)}</small></> : <small>{statusText(person)}</small>}</span>
      </li>)}
    </ol>
  </div>;
}
