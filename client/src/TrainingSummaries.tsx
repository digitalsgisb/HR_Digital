import { participantStage, reviewStage } from "./evaluation-status";
import { useEffect, useState } from "react";
import { ClipboardCheck, Download, FileText, RefreshCw } from "lucide-react";
import { workflowRequest } from "./FleetAccess";
import { apiPath } from "./api-base";

type Answer = { label: string; value: string; rating?: number };
export type Summary = {
    id: string;
    employeeId: string;
    name: string;
    department: string;
    hodEmail: string | null;
    training: string;
    dateEnd: string | null;
    attendance: string;
    employeeStatus?: string;
    submittedAt: string | null;
    evaluation: Record<string, string> | null;
    answers: Answer[];
    review: Record<string, string> | null;
    reviewAnswers: Answer[];
    reviewDueAt: string | null;
    reviewSubmittedAt: string | null;
    hrComments: string | null;
    learning: string | null;
    application: string | null;
    feedback: string | null;
    notes: string | null;
    attachments: Array<{ name: string; data: string }>;
    delivery: { status: string; lastError: string | null } | null;
    url: string;
};

const day = (value: string) => new Date(value).toLocaleDateString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric" });
const stageTone: Record<string, string> = { Submitted: "active", "Submitted to HR": "active", Draft: "draft", Outstanding: "draft", Scheduled: "in-progress" };
const deliveryText = (row: Summary) => !row.submittedAt ? "After submission" : !row.hodEmail ? "No HOD email" : row.delivery ? ({ SENT: "Sent with PDF", PENDING: "Queued", SENDING: "Sending", FAILED: "Failed", CANCELLED: "Cancelled" } as Record<string, string>)[row.delivery.status] ?? row.delivery.status.toLowerCase() : "Not queued";

function AnswerList({ answers }: { answers: Answer[] }) {
    return <dl className="evaluation-answers">{answers.map((answer, index) => {
        const match = /^((?:[A-D]\.)?(?:[IV]+\.)?\d+)\.\s+(.*)$/.exec(answer.label);
        return <div key={index}><dt>{match && <span className="evaluation-qnum">{match[1]}</span>}{match ? match[2] : answer.label}</dt>
            <dd>{answer.rating && <span className="evaluation-dots" aria-hidden="true">{[1, 2, 3, 4].map(n => <i key={n} className={n <= answer.rating! ? "on" : ""} />)}</span>}{answer.value}</dd></div>;
    })}</dl>;
}

export function TrainingSummaries() {
    const [rows, setRows] = useState<Summary[]>([]);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("submitted");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    const load = async () => { setError(""); setLoading(true); try {
        setRows(await workflowRequest<Summary[]>("/training-summaries"));
    } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load evaluations.");
    } finally {
        setLoading(false);
    } };
    useEffect(() => { void load(); }, []);
    const visible = rows.filter(r => `${r.name} ${r.employeeId} ${r.training} ${r.department} ${r.notes || ""}`.toLowerCase().includes(query.toLowerCase()) && (filter === "all" || filter === "submitted" && r.submittedAt || filter === "outstanding" && ["Outstanding", "Draft"].includes(participantStage(r)) || filter === "review-due" && ["Outstanding", "Draft"].includes(reviewStage(r)) || filter === "overdue" && !r.submittedAt && ["Outstanding", "Draft"].includes(participantStage(r)) && !!r.dateEnd && new Date(r.dateEnd).getTime() + 7 * 86400000 < Date.now() || filter === "missing-hod" && !r.hodEmail));
    const submitted = rows.filter(r => r.submittedAt).length;
    return <section className="page-stack">
        <section className="card evaluation-toolbar">
            <div><h2>Training evaluations</h2><p>{submitted} submitted. Open any submitted form as a PDF; the same PDF goes to the participant's HOD.</p></div>
            <div className="toolbar-actions">
                <input aria-label="Search evaluations" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search employee, department or training" />
                <select aria-label="Show" value={filter} onChange={e => setFilter(e.target.value)}><option value="submitted">Submitted</option><option value="all">All evaluations</option><option value="outstanding">Not submitted yet</option><option value="overdue">Past the one-week deadline</option><option value="review-due">Three-month reviews due</option><option value="missing-hod">Missing HOD email</option></select>
                <button className="button button-secondary" disabled={loading} onClick={() => void load()}><RefreshCw size={15} />Refresh</button>
            </div>
            {error && <p className="form-error" role="alert">{error}</p>}
            {loading && <p role="status">Loading evaluations…</p>}
            {!loading && !visible.length && <p className="evaluation-empty">{filter === "submitted" && !query ? "No evaluations have been submitted yet. Choose “All evaluations” to see who still has one to complete." : "No evaluations match this search."}</p>}
        </section>
        {visible.map(row => {
            const stage = participantStage(row), review = reviewStage(row), pdf = apiPath(`/api/training-summaries/${row.id}/pdf`);
            return <article className="card evaluation-row" key={row.id}>
                <header>
                    <div><h3>{row.name}</h3><p>{row.employeeId}{row.department ? ` · ${row.department}` : ""}</p><p className="evaluation-training">{row.training}{row.dateEnd ? `, ${day(row.dateEnd)}` : ""}</p></div>
                    <div className="evaluation-actions">
                        {row.submittedAt ? <>
                            <a className="button button-primary" href={pdf} target="_blank" rel="noreferrer"><FileText size={15} />View form</a>
                            <a className="button button-secondary" href={`${pdf}?download=1`}><Download size={15} />Download PDF</a>
                            <a className="button button-secondary" href={apiPath(`/api/training-summaries/${row.id}/review-preview`)} target="_blank" rel="noreferrer"><ClipboardCheck size={15} />3-month review form</a>
                        </> : ["Outstanding", "Draft"].includes(stage) && <a className="button button-secondary" href={row.url} target="_blank" rel="noreferrer">Open participant's form</a>}
                    </div>
                </header>
                <dl className="evaluation-status">
                    <div><dt>Evaluation</dt><dd><span className={`status-badge ${stageTone[stage] ?? ""}`}>{stage}</span>{row.submittedAt && <small>{day(row.submittedAt)}</small>}</dd></div>
                    <div><dt>Copy to HOD</dt><dd>{deliveryText(row)}{row.delivery?.lastError && <small className="form-error">{row.delivery.lastError}</small>}</dd></div>
                    <div><dt>3-month review</dt><dd>{review}{row.reviewDueAt && !row.reviewSubmittedAt && <small>Due {day(row.reviewDueAt)}</small>}</dd></div>
                </dl>
                {row.submittedAt && <details className="evaluation-details">
                    <summary>Read answers</summary>
                    <h4>Section A — participant</h4>
                    <AnswerList answers={[{ label: "Immediate superior", value: row.evaluation?.superior || "Not entered" }, { label: "Training vendor", value: row.evaluation?.vendor || "Not entered" }, ...row.answers.filter(a => !["Company", "Immediate superior", "Training vendor"].includes(a.label))]} />
                    {(row.feedback || row.notes || row.attachments.length > 0) && <><h4>Notes and files</h4>
                        <AnswerList answers={[...(row.feedback ? [{ label: "Feedback or support needed", value: row.feedback }] : []), ...(row.notes ? [{ label: "Notes and useful materials", value: row.notes }] : [])]} />
                        {row.attachments.length > 0 && <ul className="evaluation-files">{row.attachments.map((file, index) => <li key={index}><a href={file.data} download={file.name}><Download size={14} />{file.name}</a></li>)}</ul>}</>}
                    {row.reviewAnswers.length > 0 && <><h4>Sections B–D — three-month review</h4><AnswerList answers={row.reviewAnswers} /></>}
                    <form className="evaluation-comments" onSubmit={async e => { e.preventDefault(); const comments = String(new FormData(e.currentTarget).get("hrComments") || ""); try { await workflowRequest(`/training-summaries/${row.id}/comments`, { hrComments: comments }, "PUT"); await load(); } catch (e) { setError(e instanceof Error ? e.message : "Could not save comments."); } }}>
                        <label className="field">HR comments<textarea name="hrComments" defaultValue={row.hrComments || ""} maxLength={20000} /></label>
                        <button className="button button-secondary">Save HR comments</button>
                    </form>
                </details>}
            </article>;
        })}
    </section>;
}
