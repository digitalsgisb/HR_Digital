import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { ClipboardCheck } from "lucide-react";

const when = (value: string) => new Date(value).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", dateStyle: "medium", timeStyle: "short" });

// The second QR in the attendance window: it opens each person's own
// FR-HR-002 evaluation after they pick themselves by employee ID.
export function EvaluationQr({ sessionId, title, url, opensAt }: { sessionId: string; title: string; url?: string | null; opensAt?: string | null }) {
  const [image, setImage] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let active = true; setImage("");
    if (url) QRCode.toDataURL(url, { width: 480, margin: 4, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }).then(value => { if (active) setImage(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [url]);
  const open = !!opensAt && new Date(opensAt).getTime() <= Date.now();
  return <section className="attendance-qr evaluation-qr">
    <h3><ClipboardCheck size={18} />Training evaluation</h3>
    {url ? <>
      {image ? <img src={image} alt={`Evaluation QR code for ${title}`} /> : <p>Preparing QR code…</p>}
      <p>For people without a work email. They scan it, type their employee ID and pick their name to open their own evaluation form.</p>
      <p><strong>{open ? "Open since" : "Opens"}:</strong> {when(opensAt!)}<br /><small>30 minutes before the training ends. Emails go out at the same time.</small></p>
      <div className="toolbar-actions">
        {image && <a className="button button-primary" href={image} download={`evaluation-${sessionId}.png`}>Download QR</a>}
        <button className="button button-secondary" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } }}>{copied ? "Link copied" : "Copy link"}</button>
      </div>
      <input aria-label="Evaluation link" readOnly value={url} />
    </> : <p>Set an end time for this training to get its evaluation QR code.</p>}
  </section>;
}
