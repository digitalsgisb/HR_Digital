import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { ClipboardCheck, Send } from "lucide-react";

const when = (value: string) => new Date(value).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", dateStyle: "medium", timeStyle: "short" });

// The second QR in the attendance window: it opens each person's own
// FR-HR-002 evaluation after they pick themselves by employee ID.
// `onOpenNow` lets HR open it ahead of time when training finishes early.
export function EvaluationQr({ sessionId, title, url, opensAt, openedEarly, onOpenNow }: { sessionId: string; title: string; url?: string | null; opensAt?: string | null; openedEarly?: boolean; onOpenNow?: () => void }) {
  const [image, setImage] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    let active = true; setImage("");
    if (url) QRCode.toDataURL(url, { width: 480, margin: 4, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }).then(value => { if (active) setImage(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [url]);
  // Re-check "open yet?" every half minute so the button disappears when the planned time arrives.
  useEffect(() => { const timer = window.setInterval(() => tick(n => n + 1), 30000); return () => window.clearInterval(timer); }, []);
  const open = !!opensAt && new Date(opensAt).getTime() <= Date.now();
  useEffect(() => { if (open) setConfirming(false); }, [open]);
  return <section className="attendance-qr evaluation-qr">
    <h3><ClipboardCheck size={18} />Training evaluation{open && <span className={`evaluation-state${openedEarly ? " early" : ""}`}>{openedEarly ? "Opened early" : "Open"}</span>}</h3>
    {url ? <>
      {image ? <img src={image} alt={`Evaluation QR code for ${title}`} /> : <p>Preparing QR code…</p>}
      <p>For people without a work email. They scan it, type their employee ID and pick their name to open their own evaluation form.</p>
      <p><strong>{open ? "Open since" : "Opens"}:</strong> {when(opensAt!)}<br /><small>{openedEarly ? "Opened early by HR. Evaluation emails went out at the same time." : "30 minutes before the training ends. Emails go out at the same time."}</small></p>
      {!open && onOpenNow && <div className={`evaluation-early${confirming ? " is-confirming" : ""}`}>
        {!confirming ? <button type="button" className="button button-secondary evaluation-early-start" onClick={() => setConfirming(true)}><Send size={15} />Open evaluation now</button>
          : <div className="evaluation-early-confirm" role="group" aria-label="Open the evaluation now?">
            <p><strong>Open the evaluation now?</strong> Use this if the training finished early. People can fill it in straight away, and everyone with a work email gets it now. This can't be undone.</p>
            <div className="toolbar-actions"><button type="button" className="button button-primary" onClick={() => { setConfirming(false); onOpenNow(); }}>Yes, open it now</button><button type="button" className="button button-secondary" onClick={() => setConfirming(false)}>Cancel</button></div>
          </div>}
      </div>}
      <div className="toolbar-actions">
        {image && <a className="button button-primary" href={image} download={`evaluation-${sessionId}.png`}>Download QR</a>}
        <button className="button button-secondary" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } }}>{copied ? "Link copied" : "Copy link"}</button>
      </div>
      <input aria-label="Evaluation link" readOnly value={url} />
    </> : <p>Set an end time for this training to get its evaluation QR code.</p>}
  </section>;
}
