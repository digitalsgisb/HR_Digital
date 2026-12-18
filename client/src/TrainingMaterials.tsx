import { useEffect, useRef, useState, type DragEvent } from "react";
import { Copy, Download, Paperclip, Plus, Send, X } from "lucide-react";
import { workflowRequest } from "./FleetAccess";
import { apiBase, apiPath } from "./api-base";

type Material = { id: string; name: string; contentType: string; size: number; createdAt: string };
/** The parts of a tracker participant these tools need. */
export type MaterialParticipant = {
  employeeId: string; staffId: string; name: string; department: string; email: string | null; employeeStatus: string;
  attendance: string; checkedInAt: string | null; emails: Record<string, { state: string; sentAt: string | null }>;
};

export const MATERIAL_KIND = "TRAINING_MATERIAL";
// Everything goes in one email, and Microsoft 365 refuses emails much over 25 MB of attachments.
const MAX_TOTAL = 25 * 1024 * 1024;
const MAX_FILE = MAX_TOTAL;
const MAX_FILES = 10;

const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
/** Uploads one file as form data, reporting progress (large files take a moment). */
const uploadFile = (path: string, file: File, onProgress: (percent: number) => void) => new Promise<Material>((resolve, reject) => {
  const request = new XMLHttpRequest();
  request.open("POST", `${apiBase}${path}`);
  request.responseType = "json";
  request.upload.onprogress = event => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)); };
  request.onload = () => request.status >= 200 && request.status < 300 ? resolve(request.response as Material) : reject(new Error((request.response as { message?: string } | null)?.message || `${file.name} was not uploaded.`));
  request.onerror = () => reject(new Error(`${file.name} was not uploaded. Check your connection and try again.`));
  const body = new FormData(); body.append("file", file, file.name);
  request.send(body);
});
const attended = (person: MaterialParticipant) => !!person.checkedInAt || person.attendance === "COMPLETED";
/** Who the server will email: on the training, active, with an email address. */
const reachable = (person: MaterialParticipant) => !!person.email?.trim() && person.employeeStatus === "ACTIVE" && ["REQUIRED", "COMPLETED"].includes(person.attendance);

/** Attach files to a training and email them to its participants. */
export function TrainingMaterialCard({ sessionId, ready, started, participants, onSent, showNotice }: { sessionId: string; ready: boolean; started: boolean; participants: MaterialParticipant[]; onSent: () => void; showNotice: (message: string) => void }) {
  const [materials, setMaterials] = useState<Material[]>();
  const [message, setMessage] = useState("");
  const [cc, setCc] = useState("");
  const [trainer, setTrainer] = useState<string | null>(null);
  const [audience, setAudience] = useState<"all" | "attended">("all");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const base = `/training-email/trainings/${encodeURIComponent(sessionId)}/materials`;

  useEffect(() => {
    let live = true;
    workflowRequest<{ message: string; cc: string[]; trainer: string | null; materials: Material[] }>(base)
      .then(data => { if (live) { setMaterials(data.materials); setMessage(data.message); setCc(data.cc.join("; ")); setTrainer(data.trainer); } })
      .catch(e => { if (live) { setMaterials([]); setError(e instanceof Error ? e.message : "Could not load the training material."); } });
    return () => { live = false; };
  }, [base]);

  const attach = async (files: FileList | null) => {
    if (!files?.length || !materials) return;
    setError("");
    let current = materials;
    for (const file of Array.from(files)) {
      const total = current.reduce((sum, row) => sum + row.size, 0);
      if (current.length >= MAX_FILES) { setError(`A training can have up to ${MAX_FILES} files.`); break; }
      if (file.size > MAX_FILE) { setError(`${file.name} is ${size(file.size)}. An email can carry at most 25 MB, so share this file by link in the message instead.`); continue; }
      if (total + file.size > MAX_TOTAL) { setError(`${file.name} was not added: all files together must stay under 25 MB, because they go in one email. ${size(MAX_TOTAL - total)} is left.`); continue; }
      setBusy(`Uploading ${file.name}…`);
      try {
        const saved = await uploadFile(base, file, percent => setBusy(`Uploading ${file.name}… ${percent}%`));
        current = [...current, saved]; setMaterials(current);
      } catch (e) { setError(e instanceof Error ? e.message : `${file.name} was not uploaded.`); }
    }
    setBusy("");
    if (input.current) input.current.value = "";
  };

  const remove = async (file: Material) => {
    setError(""); setBusy(`Removing ${file.name}…`);
    try { await workflowRequest(`${base}/${encodeURIComponent(file.id)}`, {}, "DELETE"); setMaterials(current => current?.filter(row => row.id !== file.id)); }
    catch (e) { setError(e instanceof Error ? e.message : `${file.name} was not removed.`); }
    finally { setBusy(""); }
  };

  const ccList = cc.split(/[;,\s]+/).map(email => email.trim()).filter(Boolean);
  const badCc = ccList.find(email => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
  const recipients = participants.filter(person => reachable(person) && (audience === "all" || attended(person)));
  const send = async () => {
    setConfirm(false); setError(""); setBusy("Sending…");
    try {
      const result = await workflowRequest<{ queued: number; skipped: number }>(`${base}/send`, { message, audience, cc: ccList });
      showNotice(`Training material is on its way to ${result.queued} ${result.queued === 1 ? "person" : "people"}${ccList.length ? `, with one copy to ${ccList.join(", ")}` : ""}.${result.skipped ? ` ${result.skipped} without a valid email address were skipped.` : ""}`);
      onSent();
    } catch (e) { setError(`The material was not sent. ${e instanceof Error ? e.message : "Please try again."}`); }
    finally { setBusy(""); }
  };

  const cells = participants.map(person => person.emails[MATERIAL_KIND]).filter(Boolean);
  const sent = cells.filter(cell => cell.state === "SENT").length;
  const waiting = cells.filter(cell => ["SCHEDULED", "SENDING"].includes(cell.state)).length;
  const failed = cells.filter(cell => cell.state === "FAILED").length;
  const lastSent = cells.map(cell => cell.sentAt).filter((value): value is string => !!value).sort().pop();
  const total = materials?.reduce((sum, row) => sum + row.size, 0) ?? 0;

  const choose = () => input.current?.click();
  const canAdd = !!materials && !busy && materials.length < MAX_FILES;
  const drop = (event: DragEvent<HTMLElement>) => { event.preventDefault(); setDragging(false); if (canAdd) void attach(event.dataTransfer.files); };
  const dragProps = {
    onDragOver: (event: DragEvent<HTMLElement>) => { event.preventDefault(); if (canAdd) setDragging(true); },
    onDragLeave: (event: DragEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); },
    onDrop: drop,
  };

  return <section className="card material-card">
    <div className="section-header"><div><h3>Training material</h3><p className="material-sub">Attach slides, handouts or notes, then email them to the participants. The email uses the “Training material” template in Email settings.</p></div></div>
    <input ref={input} type="file" multiple hidden onChange={e => void attach(e.target.files)} />
    {error && <p role="alert" className="form-error">{error}</p>}
    {!materials && <p role="status">Loading material…</p>}
    {materials && !materials.length && <button type="button" className={`material-drop${dragging ? " dragging" : ""}`} disabled={!canAdd} onClick={choose} {...dragProps}>
      <span className="material-drop-icon" aria-hidden="true"><Paperclip size={22} /></span>
      <strong>Drop files here, or <u>choose files</u></strong>
      <small>PDF, Word, PowerPoint, Excel, images or ZIP. Up to {MAX_FILES} files and 25 MB in total.</small>
    </button>}
    {materials && materials.length > 0 && <div className={`material-files${dragging ? " dragging" : ""}`} {...dragProps}>
      <ul className="material-list">
        {materials.map(file => <li key={file.id}>
          <FileBadge name={file.name} />
          <span className="material-file"><a href={apiPath(`/api${base}/${encodeURIComponent(file.id)}`)} download={file.name} title={`Download ${file.name}`}>{file.name}</a><small>{size(file.size)}</small></span>
          <button className="material-remove" disabled={!!busy} onClick={() => void remove(file)} aria-label={`Remove ${file.name}`} title="Remove"><X size={15} /></button>
        </li>)}
      </ul>
      <div className="material-files-foot">
        <button type="button" className="material-add" disabled={!canAdd} onClick={choose}><Plus size={15} />{materials.length >= MAX_FILES ? "File limit reached" : "Add more files"}</button>
        <span className="material-capacity" aria-label={`${size(total)} of 25 MB used`}><small>{materials.length} {materials.length === 1 ? "file" : "files"}, {size(total)} of 25 MB</small><i><b style={{ width: `${Math.min(100, (total / MAX_TOTAL) * 100)}%` }} /></i></span>
      </div>
    </div>}
    <div className="material-send">
      <label className="field material-cc"><span>CC (optional)</span><input type="text" inputMode="email" value={cc} onChange={e => setCc(e.target.value)} placeholder={trainer ? `Email of ${trainer}` : "Trainer's email"} aria-describedby="material-cc-help" /><small id="material-cc-help" className="field-help">{badCc ? <span className="form-error">“{badCc}” is not a valid email address.</span> : "For example the trainer. They get one copy, not one per participant. Separate several addresses with ;"}</small></label>
      <label className="field material-message"><span>Message to participants (optional)</span><textarea value={message} maxLength={5000} rows={3} onChange={e => setMessage(e.target.value)} placeholder="For example: Please read the slides before the session." /></label>
      <div className="material-actions">
        {started && <label className="field"><span>Send to</span><select value={audience} onChange={e => setAudience(e.target.value as typeof audience)}><option value="all">Everyone on the list</option><option value="attended">Only people who attended</option></select></label>}
        <button className="button button-primary" disabled={!ready || !!busy || !materials?.length || !recipients.length || !!badCc || ccList.length > 5} onClick={() => setConfirm(true)}><Send size={16} />Email to {recipients.length} {recipients.length === 1 ? "person" : "people"}</button>
      </div>
    </div>
    {busy && <p role="status" className="field-help">{busy}</p>}
    {!ready && <p className="field-help">Email delivery is not set up yet, so material can't be sent. Configure SMTP in Email settings first.</p>}
    {cells.length > 0 && <p className="field-help">Last sent: {sent} delivered{waiting ? `, ${waiting} sending` : ""}{failed ? `, ${failed} failed (use “Retry material email” on the person below)` : ""}{lastSent ? ` · ${new Date(lastSent).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", dateStyle: "medium", timeStyle: "short" })}` : ""}.</p>}
    {confirm && materials && <SendMaterialDialog count={recipients.length} files={materials.length} cc={ccList} onCancel={() => setConfirm(false)} onConfirm={() => void send()} />}
  </section>;
}

/** A small document shape showing the file type, coloured by kind so a list of files scans at a glance. */
function FileBadge({ name }: { name: string }) {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "file").toLowerCase();
  const kind = ext === "pdf" ? "pdf" : ["doc", "docx", "rtf", "txt", "odt"].includes(ext) ? "doc" : ["xls", "xlsx", "csv", "ods"].includes(ext) ? "sheet" : ["ppt", "pptx", "odp"].includes(ext) ? "slides" : ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(ext) ? "image" : "other";
  return <span className={`file-badge ${kind}`} aria-hidden="true">{ext.slice(0, 4)}</span>;
}

function SendMaterialDialog({ count, files, cc, onCancel, onConfirm }: { count: number; files: number; cc: string[]; onCancel: () => void; onConfirm: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="training-delete-dialog" aria-labelledby="send-material-title" onCancel={onCancel} onClose={onCancel}>
    <h2 id="send-material-title">Email {files} {files === 1 ? "file" : "files"} to {count} {count === 1 ? "person" : "people"}?</h2>
    <p>Each participant gets their own email with the files attached. Sending again later (for example after adding a file) emails everyone again with all current files.</p>
    {cc.length > 0 && <p>{cc.join(", ")} {cc.length === 1 ? "is" : "are"} copied on one of the emails, so {cc.length === 1 ? "they get" : "each gets"} a single copy.</p>}
    <div className="toolbar-actions"><button type="button" className="button button-secondary" onClick={() => dialog.current?.close()}>Cancel</button><button type="button" className="button button-primary" autoFocus onClick={onConfirm}><Send size={15} />Send now</button></div>
  </dialog>;
}

/** Copies text, also on plain-HTTP intranet addresses where the Clipboard API is unavailable. */
async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const area = document.createElement("textarea");
  area.value = text; area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
  document.body.appendChild(area); area.select();
  try { return document.execCommand("copy"); } finally { area.remove(); }
}

const csvCell = (value: string) => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** Copy the email addresses of the listed participants (ready to paste into Outlook's To box), or download them as a spreadsheet. */
export function ParticipantEmailTools({ people, title, showNotice }: { people: MaterialParticipant[]; title: string; showNotice: (message: string) => void }) {
  // Removed participants are left out; addresses are de-duplicated.
  const listed = people.filter(person => person.attendance !== "NOT_REQUIRED");
  const emails = [...new Set(listed.map(person => person.email?.trim().toLowerCase()).filter((email): email is string => !!email))];
  const copy = async () => {
    if (await copyText(emails.join("; "))) showNotice(`${emails.length} email ${emails.length === 1 ? "address" : "addresses"} copied. Paste them into the To or BCC box of your email.`);
    else showNotice("Copying was blocked by the browser. Use Download list instead.");
  };
  const download = () => {
    const rows = [["Name", "Staff ID", "Department", "Email", "Attended"], ...listed.map(person => [person.name, person.staffId, person.department, person.email ?? "", attended(person) ? "Yes" : "No"])];
    const blob = new Blob(["\ufeff" + rows.map(row => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${title.replace(/[^\w\- ]+/g, "").trim() || "training"} participants.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return <div className="participant-email-tools">
    <button className="button button-secondary" disabled={!emails.length} onClick={() => void copy()} title="Copies the addresses of the participants shown, separated by semicolons"><Copy size={15} />Copy {emails.length} {emails.length === 1 ? "email" : "emails"}</button>
    <button className="button button-secondary" disabled={!listed.length} onClick={download}><Download size={15} />Download list</button>
  </div>;
}
