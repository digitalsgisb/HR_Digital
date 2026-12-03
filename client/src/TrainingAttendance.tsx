import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { QrCode, X } from "lucide-react";
import { api, type TrainingAttendanceData } from "./api";
import { errorText, optimistic } from "./optimistic";
import { AttendanceRoster } from "./AttendanceRoster";
import { EvaluationQr } from "./EvaluationQr";

const when = (value: string | null | undefined) => value ? new Date(value).toLocaleString("en-MY", { timeZone:"Asia/Kuala_Lumpur", dateStyle:"medium", timeStyle:"short" }) : "—";
/** Pass `open` / `onOpenChange` to open the window from elsewhere too (e.g. pressing a training card). */
export function TrainingAttendance({ sessionId, onRefresh, open: openProp, onOpenChange }: { sessionId: string; onRefresh: () => void; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [ownOpen,setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (value: boolean) => { if (onOpenChange) onOpenChange(value); else setOwnOpen(value); };
  const [data,setData] = useState<TrainingAttendanceData>();
  const [image,setImage] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const requestVersion = useRef(0);
  const load = async () => { const version = ++requestVersion.current; try { const result=await api.getTrainingAttendance(sessionId); if(version===requestVersion.current) { setData(result); setError(""); } } catch(cause) { if(version===requestVersion.current) setError(cause instanceof Error ? cause.message : "Attendance could not be loaded."); } };
  useEffect(() => { if(!open) return; dialog.current?.showModal(); void load(); const timer=window.setInterval(()=>{void load();},10000); return ()=>{requestVersion.current++; window.clearInterval(timer);}; },[open,sessionId]);
  useEffect(()=>{ let active=true; setImage(""); if(data?.url) QRCode.toDataURL(data.url,{width:480,margin:4,errorCorrectionLevel:"M",color:{dark:"#000000",light:"#ffffff"}}).then(value=>{if(active)setImage(value);}).catch(()=>{if(active)setError("The QR image could not be generated. Please retry.");}); return ()=>{active=false;}; },[data?.url]);
  const closeCheckIn = () => { const before=data; setError(""); requestVersion.current++;
    void optimistic(()=>{ setData(current=>current&&{...current,enabled:false,url:null}); return ()=>setData(before); },()=>api.closeTrainingAttendance(sessionId)).then(result=>{ if(result.ok){ void load(); onRefresh(); } else setError(`Check-in is still open. ${errorText(result.error,"Please try again.")}`); });
  };
  const update = async (action:"enable"|"rotate"|"close") => { if(action==="close") return closeCheckIn(); setBusy(true); setError(""); requestVersion.current++; try { setData(await api.enableTrainingAttendance(sessionId,action==="rotate")); onRefresh(); } catch(cause) { setError(cause instanceof Error ? cause.message : "Attendance settings could not be saved."); } finally {setBusy(false);} };
  const close = () => { setOpen(false); onRefresh(); };
  const exportAttendance = () => {
    if(!data)return;
    const cell=(value:string|number)=>`"${String(value).replaceAll('"','""')}"`;
    const rows=[["Employee ID","Name","Department","Check-in (Malaysia)","Status","Hours"],...data.participants.map(person=>[person.employeeId,person.name,person.department,when(person.checkedInAt),person.status,person.hours])];
    const url=URL.createObjectURL(new Blob(["\uFEFF"+rows.map(row=>row.map(cell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a"); link.href=url;link.download=`attendance-${sessionId}.csv`;link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  return <><button className="button button-secondary" type="button" onClick={()=>setOpen(true)}><QrCode size={16}/>Attendance / QR</button>{open&&<dialog ref={dialog} className="training-attendance-dialog" aria-labelledby={`attendance-${sessionId}`} onCancel={event=>{if(busy)event.preventDefault();else close();}} onClose={close}><header><div><h2 id={`attendance-${sessionId}`}>{data?.title || "Training attendance"}</h2></div><button className="row-action" aria-label="Close attendance" disabled={busy} onClick={()=>dialog.current?.close()}><X size={20}/></button></header>{error&&<p className="form-error" role="alert">{error}</p>}{!data&&!error&&<p role="status">Loading attendance…</p>}{data&&<><p>{when(data.dateStart)} – {when(data.dateEnd)} · Malaysia time</p><div className="training-attendance-grid"><div className="attendance-side"><section className="attendance-qr"><h3>Trainee check-in</h3>{data.enabled&&data.url ? <>{image?<img src={image} alt={`Attendance QR code for ${data.title}`}/>:<p>Preparing QR code…</p>}<p>Scan with a phone camera, type your employee ID and pick your name. No email address is needed.</p><p><strong>Open:</strong> {when(data.opensAt)}<br/><strong>Close:</strong> {when(data.closesAt)}</p><div className="toolbar-actions">{image&&<a className="button button-primary" href={image} download={`attendance-${sessionId}.png`}>Download QR</a>}<button className="button button-secondary" onClick={async()=>{try{await navigator.clipboard.writeText(data.url!);}catch{setError("Copy the attendance link from the field below.");}}}>Copy link</button></div><input aria-label="Trainee attendance link" readOnly value={data.url}/><div className="toolbar-actions"><button className="button button-secondary" disabled={busy} onClick={()=>void update("rotate")}>Regenerate QR</button><button className="button button-secondary" disabled={busy} onClick={()=>void update("close")}>Close check-in</button></div><small>Regenerating the QR invalidates the previous code. Closing check-in keeps saved attendance.</small></> : <><p>Enable a QR code for participants to register attendance. A start and end time are required.</p><button className="button button-primary" disabled={busy||!data.dateEnd} onClick={()=>void update("enable")}>Enable QR attendance</button></>}</section><EvaluationQr sessionId={sessionId} title={data.title} url={data.evaluationUrl} opensAt={data.evaluationOpensAt}/></div><section><div className="attendee-heading"><strong>{data.participants.filter(person=>person.checkedInAt).length} / {data.participants.length} checked in</strong><button className="button button-secondary" onClick={()=>void load()}>Refresh attendance</button></div><p>The latest check-in is at the top. This list updates every 10 seconds, and training hours are recorded after the session ends.</p><button className="button button-secondary" onClick={exportAttendance}>Export attendance</button><AttendanceRoster participants={data.participants}/></section></div></>}</dialog>}</>;
}
