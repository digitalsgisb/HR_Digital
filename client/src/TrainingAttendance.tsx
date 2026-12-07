import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { QrCode, RefreshCw, X } from "lucide-react";
import { api, type TrainingAttendanceData } from "./api";
import { errorText, optimistic } from "./optimistic";
import { AttendanceRoster } from "./AttendanceRoster";
import { EvaluationQr } from "./EvaluationQr";
import type { CalendarSession } from "./portal-data";

export const when = (value: string | null | undefined) => value ? new Date(value).toLocaleString("en-MY", { timeZone:"Asia/Kuala_Lumpur", dateStyle:"medium", timeStyle:"short" }) : "—";
const stillMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What the page already knows about a training, shaped like the attendance API, so the window opens with it at once. */
function previewData(session: CalendarSession): TrainingAttendanceData {
  return {
    id: session.id, title: session.title, dateStart: session.startsAt || `${session.date}T${session.time}:00+08:00`, dateEnd: session.endsAt ?? null, enabled: false, url: null,
    participants: session.attendees.filter(person => ["Required", "Completed"].includes(person.status)).map(person => ({
      id: person.id, employeeId: person.staffId || person.id, name: person.name, department: person.department, checkedInAt: person.checkedInAt ?? null, source: null,
      status: person.status.toUpperCase().replaceAll(" ", "_"), hours: person.hours ?? 0,
    })),
  };
}

/**
 * The live attendance of one training: loads while `active`, refreshes every 10 seconds,
 * and shows what the page already knows (`preview`) until the live copy arrives.
 * Used by the Attendance / QR window and by the training page in Manage training.
 */
export function useTrainingAttendance({ sessionId, active, preview, onRefresh }: { sessionId: string; active: boolean; preview?: CalendarSession; onRefresh: () => void }) {
  const [data,setData] = useState<TrainingAttendanceData>();
  const [image,setImage] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [refreshing,setRefreshing] = useState(false);
  const requestVersion = useRef(0);
  const placeholder = useMemo(() => preview ? previewData(preview) : undefined, [preview]);
  // Live data once it has loaded (kept between openings), otherwise what the page already knows.
  const shown = data ?? placeholder;
  const syncing = !data;

  const load = async () => {
    const version = ++requestVersion.current; setRefreshing(true);
    try { const result = await api.getTrainingAttendance(sessionId); if (version === requestVersion.current) { setData(result); setError(""); } }
    catch (cause) { if (version === requestVersion.current) setError(cause instanceof Error ? cause.message : "Attendance could not be loaded."); }
    finally { if (version === requestVersion.current) setRefreshing(false); }
  };
  useEffect(() => { if(!active) return; void load(); const timer=window.setInterval(()=>{void load();},10000); return ()=>{requestVersion.current++; window.clearInterval(timer);}; },[active,sessionId]);
  useEffect(()=>{ let live=true; setImage(""); if(data?.url) QRCode.toDataURL(data.url,{width:480,margin:4,errorCorrectionLevel:"M",color:{dark:"#000000",light:"#ffffff"}}).then(value=>{if(live)setImage(value);}).catch(()=>{if(live)setError("The QR image could not be generated. Please retry.");}); return ()=>{live=false;}; },[data?.url]);

  const closeCheckIn = () => { const before=data; setError(""); requestVersion.current++;
    void optimistic(()=>{ setData(current=>current&&{...current,enabled:false,url:null}); return ()=>setData(before); },()=>api.closeTrainingAttendance(sessionId)).then(result=>{ if(result.ok){ void load(); onRefresh(); } else setError(`Check-in is still open. ${errorText(result.error,"Please try again.")}`); });
  };
  // Open the evaluation early: shown as open at once, put back if the server refuses.
  const openEvaluation = () => { const before=data; setError(""); requestVersion.current++;
    void optimistic(()=>{ setData(current=>current&&{...current,evaluationOpensAt:new Date().toISOString(),evaluationOpenedEarly:true}); return ()=>setData(before); },()=>api.openTrainingEvaluation(sessionId)).then(result=>{ if(result.ok){ setData(result.value); onRefresh(); } else setError(`The evaluation is still closed. ${errorText(result.error,"Please try again.")}`); });
  };
  // Regenerate: the old QR is cleared at once (it stops working the moment HR asks), and comes back if the save fails.
  const update = async (action:"enable"|"rotate"|"close") => {
    if(action==="close") return closeCheckIn();
    const before=data; setBusy(true); setError(""); requestVersion.current++;
    if(action==="rotate") { setImage(""); setData(current=>current&&{...current,url:null}); }
    try { setData(await api.enableTrainingAttendance(sessionId,action==="rotate")); onRefresh(); }
    catch(cause) { setData(before); setError(cause instanceof Error ? cause.message : "Attendance settings could not be saved."); }
    finally {setBusy(false);}
  };
  // HR checks someone in by hand (missed scan, paper sheet), however long ago the training ended.
  // The row turns green at once and goes back if the server refuses.
  const setCheckIn = (person: TrainingAttendanceData["participants"][number], checkIn: boolean) => { const before=data; setError(""); requestVersion.current++;
    void optimistic(()=>{ setData(current=>current&&{...current,participants:current.participants.map(row=>row.id===person.id?{...row,checkedInAt:checkIn?new Date().toISOString():null,source:checkIn?"HR":null}:row)}); return ()=>setData(before); },
      ()=>checkIn?api.checkInTrainingParticipant(sessionId,person.id):api.undoTrainingCheckIn(sessionId,person.id)).then(result=>{ if(result.ok){ setData(result.value); onRefresh(); } else setError(`${person.name} was not ${checkIn?"checked in":"changed"}. ${errorText(result.error,"Please try again.")}`); });
  };
  const exportAttendance = () => {
    if(!data)return;
    const cell=(value:string|number)=>`"${String(value).replaceAll('"','""')}"`;
    const rows=[["Employee ID","Name","Department","Check-in (Malaysia)","Status","Hours","Evaluation"],...data.participants.map(person=>[person.employeeId,person.name,person.department,when(person.checkedInAt),person.status,person.hours,person.evaluationSubmittedAt?`Submitted ${when(person.evaluationSubmittedAt)}`:person.evaluationStarted?"Draft":"Not submitted"])];
    const url=URL.createObjectURL(new Blob(["\ufeff"+rows.map(row=>row.map(cell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a"); link.href=url;link.download=`attendance-${sessionId}.csv`;link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  return { data, shown, syncing, image, error, setError, busy, refreshing, load, update, openEvaluation, exportAttendance, setCheckIn };
}
export type TrainingAttendanceState = ReturnType<typeof useTrainingAttendance>;

export const qrSkeleton = (label: string) => <div className="qr-skeleton-wrap" role="status"><div className="qr-skeleton" aria-hidden="true" /><p>{label}</p></div>;

/** The trainee check-in QR with its open/close times and controls. */
export function CheckInQr({ state, sessionId }: { state: TrainingAttendanceState; sessionId: string }) {
  const { shown, syncing, busy, image, update, setError } = state;
  if (!shown) return null;
  if (syncing) return qrSkeleton("Getting the current QR code…");
  if (!(shown.enabled && (shown.url || busy))) return <><p>Turn on the QR code so people can check in with their phones. The training needs a start and end time.</p><button className="button button-primary" disabled={busy||!shown.dateEnd} onClick={()=>void update("enable")}>Turn on QR check-in</button></>;
  return <>
    {image ? <img key={image} src={image} alt={`Attendance QR code for ${shown.title}`}/> : qrSkeleton(busy ? "Making a new QR code…" : "Preparing QR code…")}
    <p>Scan with a phone camera, type your employee ID and pick your name. No email address is needed.</p>
    <p><strong>Open:</strong> {when(shown.opensAt)}<br/><strong>Close:</strong> {when(shown.closesAt)}</p>
    <div className="toolbar-actions">{image&&<a className="button button-primary" href={image} download={`attendance-${sessionId}.png`}>Download QR</a>}<button className="button button-secondary" disabled={!shown.url} onClick={async()=>{try{await navigator.clipboard.writeText(shown.url!);}catch{setError("Copy the attendance link from the field below.");}}}>Copy link</button></div>
    <input aria-label="Trainee attendance link" readOnly value={shown.url ?? ""}/>
    <div className="toolbar-actions"><button className="button button-secondary" disabled={busy} onClick={()=>void update("rotate")}>Regenerate QR</button><button className="button button-secondary" disabled={busy} onClick={()=>void update("close")}>Close check-in</button></div>
    <small>Regenerating the QR invalidates the previous code. Closing check-in keeps saved attendance.</small>
  </>;
}

/**
 * Pass `open` / `onOpenChange` to open the window from elsewhere too (e.g. pressing a training card),
 * and `preview` to show the training's known attendance straight away while the live copy loads.
 */
export function TrainingAttendance({ sessionId, onRefresh, open: openProp, onOpenChange, preview }: { sessionId: string; onRefresh: () => void; open?: boolean; onOpenChange?: (open: boolean) => void; preview?: CalendarSession }) {
  const [ownOpen,setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (value: boolean) => { if (onOpenChange) onOpenChange(value); else setOwnOpen(value); };
  const state = useTrainingAttendance({ sessionId, active: open, preview, onRefresh });
  const { data, shown, syncing, error, busy, refreshing, load, openEvaluation, exportAttendance, setCheckIn } = state;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);

  const finishClose = () => { setOpen(false); onRefresh(); };
  // Play the exit animation, then close the native dialog.
  const requestClose = () => {
    const node = dialog.current; if (!node || node.dataset.closing) return;
    if (stillMotion()) { node.close(); return; }
    node.dataset.closing = "1";
    window.setTimeout(() => { delete node.dataset.closing; node.close(); }, 190);
  };

  return <><button className="button button-secondary" type="button" onClick={()=>setOpen(true)}><QrCode size={16}/>Attendance / QR</button>{open&&<dialog ref={dialog} className="training-attendance-dialog" aria-labelledby={`attendance-${sessionId}`} aria-busy={syncing} onCancel={event=>{event.preventDefault(); if(!busy) requestClose();}} onClose={finishClose}>
    <header><div><h2 id={`attendance-${sessionId}`}>{shown?.title || "Training attendance"}</h2></div><button className="row-action" aria-label="Close attendance" disabled={busy} onClick={requestClose}><X size={20}/></button></header>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {!shown&&!error&&<div className="attendance-loading" role="status">{qrSkeleton("Loading attendance…")}</div>}
    {shown&&<><p>{when(shown.dateStart)} – {when(shown.dateEnd)} · Malaysia time</p><div className="training-attendance-grid">
      <div className="attendance-side">
        <section className="attendance-qr"><h3>Trainee check-in</h3><CheckInQr state={state} sessionId={sessionId}/></section>
        {syncing ? <section className="attendance-qr evaluation-qr"><h3>Training evaluation</h3>{qrSkeleton("Getting the evaluation QR code…")}</section> : <EvaluationQr sessionId={sessionId} title={shown.title} url={shown.evaluationUrl} opensAt={shown.evaluationOpensAt} openedEarly={shown.evaluationOpenedEarly} onOpenNow={openEvaluation}/>}
      </div>
      <section>
        <div className="attendee-heading"><strong>{shown.participants.filter(person=>person.checkedInAt).length} / {shown.participants.length} checked in</strong><button className={`button button-secondary attendance-refresh${refreshing ? " is-refreshing" : ""}`} onClick={()=>void load()}><RefreshCw size={15} aria-hidden="true"/>Refresh attendance</button></div>
        <p>The latest check-in is at the top. This list updates every 10 seconds, and training hours are recorded after the session ends.</p>
        <button className="button button-secondary" disabled={!data} onClick={exportAttendance}>Export attendance</button>
        <AttendanceRoster participants={shown.participants} opensAt={shown.dateStart} onCheckIn={data ? setCheckIn : undefined}/>
      </section>
    </div></>}
  </dialog>}</>;
}
