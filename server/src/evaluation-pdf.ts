import PDFDocument from "pdfkit";
import { emailLogo } from "./email-template.js";
import { answerText, fieldApplies, participantFields, resolvedHod, resolvedHodName, reviewerFields, EVALUATION_COMPANY, type EvaluationField } from "./training-evaluation.js";

type HodSource = Parameters<typeof resolvedHod>[0];
export type EvaluationPdfRecord = {
  evaluation: unknown; review?: unknown; reviewSubmittedAt?: Date | null; summarySubmittedAt: Date | null;
  summaryLearning: string | null; summaryApplication: string | null; summaryFeedback: string | null; summaryNotes: string | null; summaryAttachments: unknown;
  employee: HodSource & { name: string | null; employeeId: string; department?: { name: string } | null };
  session: { dateStart: Date; dateEnd: Date | null; venue?: string | null; trainerName?: string | null; course: { name: string } };
};

const INK = "#171819", MAROON = "#8d2027", MUTED = "#6f6963", RULE = "#dcd6cf", SOFT = "#f4f1ee";
const M = 50; // page margin
const longDate = (d: Date) => d.toLocaleDateString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });

export const evaluationPdfName = (r: EvaluationPdfRecord) =>
  `Training evaluation - ${r.employee.name || r.employee.employeeId} - ${r.session.course.name}`.replace(/[^\w .()&,-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) + ".pdf";

/** The FR-HR-002 form as a printable PDF: Section A, plus B–D once the superior's review is in. */
export function evaluationPdf(r: EvaluationPdfRecord): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margins: { top: M, bottom: M + 14, left: M, right: M }, bufferPages: true, info: { Title: evaluationPdfName(r).replace(/\.pdf$/, ""), Author: "HR Digital", Subject: "Training Evaluation Questionnaire FR-HR-002" } });
  const chunks: Buffer[] = [];
  doc.on("data", c => chunks.push(c));
  const finished = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  const width = doc.page.width - 2 * M, bottom = () => doc.page.height - doc.page.margins.bottom;
  const room = (h: number) => { if (doc.y + h > bottom()) doc.addPage(); };
  const answers = (r.evaluation || {}) as Record<string, string>;

  // Header band: the logo is white, so it sits on the brand's dark ink.
  doc.rect(0, 0, doc.page.width, 92).fill(INK);
  doc.rect(0, 92, doc.page.width, 3).fill(MAROON);
  doc.image(emailLogo, M, 28, { height: 36 });
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#ffffff").text("Training Evaluation Questionnaire", M, 33, { width, align: "right" });
  doc.font("Helvetica").fontSize(8.5).fillColor("#bdb8b3").text("FR-HR-002  |  Revision 2  |  Effective 15-09-2024", M, 51, { width, align: "right" });

  doc.y = 122;
  doc.font("Helvetica-Bold").fontSize(17).fillColor(INK).text(r.session.course.name, M, doc.y, { width });
  doc.moveDown(0.2).font("Helvetica").fontSize(10).fillColor(MUTED).text(`Training on ${longDate(r.session.dateStart)}${r.session.venue ? `  |  ${r.session.venue}` : ""}`, { width });
  doc.moveDown(1);

  // Particulars as a two-column grid.
  const facts: Array<[string, string]> = [
    ["Participant", r.employee.name || r.employee.employeeId], ["Employee no.", r.employee.employeeId],
    ["Department", r.employee.department?.name || "—"], ["Company", answers.company || EVALUATION_COMPANY],
    ["Immediate superior", answers.superior || "—"], ["Head of department", resolvedHodName(r.employee) || resolvedHod(r.employee) || "—"],
    ["Training vendor", answers.vendor || "—"], ["Submitted", r.summarySubmittedAt ? longDate(r.summarySubmittedAt) : "Not submitted"],
  ];
  const col = width / 2, top = doc.y, rowH = 34;
  doc.rect(M, top, width, Math.ceil(facts.length / 2) * rowH + 12).fill(SOFT);
  facts.forEach(([label, value], i) => {
    const x = M + 14 + (i % 2) * col, y = top + 10 + Math.floor(i / 2) * rowH;
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(label, x, y, { width: col - 24 });
    doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(value, x, y + 10, { width: col - 24, height: 13, ellipsis: true });
  });
  doc.y = top + Math.ceil(facts.length / 2) * rowH + 30;

  const heading = (title: string, note?: string) => {
    room(60);
    doc.x = M;
    doc.font("Helvetica-Bold").fontSize(12.5).fillColor(INK).text(title, M, doc.y, { width });
    const y = doc.y + 4; doc.moveTo(M, y).lineTo(M + width, y).lineWidth(1.2).strokeColor(MAROON).stroke();
    doc.y = y + 8;
    if (note) doc.font("Helvetica-Oblique").fontSize(8.5).fillColor(MUTED).text(note, M, doc.y, { width }).moveDown(0.4);
  };

  // One question: number in the margin, question in bold, answer beneath.
  const question = (label: string, answer: string, opts: { rating?: number; follow?: boolean; long?: boolean } = {}) => {
    const match = /^((?:[A-D]\.)?(?:[IV]+\.)?\d+)\.\s+(.*)$/.exec(label);
    const num = match?.[1] ?? "", text = match?.[2] ?? label;
    const indent = opts.follow ? 50 : 30, x = M + indent, w = width - indent;
    doc.font("Helvetica-Bold").fontSize(9.5);
    const qh = doc.heightOfString(text, { width: w }), ah = doc.font("Helvetica").fontSize(10).heightOfString(answer, { width: w - (opts.rating ? 70 : 0) });
    room(Math.min(qh + ah + 16, 120));
    const y0 = doc.y;
    if (num) doc.font("Helvetica-Bold").fontSize(9.5).fillColor(MAROON).text(num, M, y0, { width: indent - 6 });
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(INK).text(text, x, y0, { width: w });
    const ay = doc.y + 3;
    let ax = x;
    if (opts.rating) {
      for (let n = 1; n <= 4; n++) { const cx = x + 5 + (n - 1) * 14, cy = ay + 6; doc.circle(cx, cy, 4.6).lineWidth(1).fillAndStroke(n <= opts.rating ? MAROON : "#ffffff", n <= opts.rating ? MAROON : "#b9b1a9"); }
      ax = x + 64;
    }
    doc.font("Helvetica").fontSize(10).fillColor(answer === "Not entered" ? MUTED : "#2b2b2b").text(answer, ax, ay, { width: w - (ax - x), lineGap: opts.long ? 1.5 : 0 });
    if (opts.follow) doc.moveTo(M + 38, y0 - 2).lineTo(M + 38, doc.y).lineWidth(1.5).strokeColor(RULE).stroke();
    doc.y += 9; doc.x = M;
  };
  const fieldQuestion = (fields: EvaluationField[], key: string, data: Record<string, string>) => {
    const f = fields.find(x => x.key === key)!;
    if (!fieldApplies(f, data)) return;
    question(f.label, answerText(f, data[key]), { rating: f.kind === "rating" && data[key] ? Number(data[key]) : undefined, follow: !!f.showIf, long: !f.kind });
  };
  const text = (value: string | null) => value?.trim() || "Not entered";

  heading("Section A — Participant evaluation");
  for (const key of ["briefing", "briefingFeeling", "relevance"]) fieldQuestion(participantFields, key, answers);
  question("3. What skills / knowledge did you learn?", text(r.summaryLearning), { long: true });
  for (const key of ["opportunity", "opportunityReason"]) fieldQuestion(participantFields, key, answers);
  question("5. In which areas of your job will you apply the skills?", text(r.summaryApplication), { long: true });
  for (const key of ["confidence", "confidenceReason", "assistance"]) fieldQuestion(participantFields, key, answers);

  const files = Array.isArray(r.summaryAttachments) ? (r.summaryAttachments as Array<{ name: string }>) : [];
  if (r.summaryFeedback?.trim() || r.summaryNotes?.trim() || files.length) {
    heading("Participant notes");
    if (r.summaryFeedback?.trim()) question("Feedback or support needed", r.summaryFeedback.trim(), { long: true });
    if (r.summaryNotes?.trim()) question("Notes and useful materials", r.summaryNotes.trim(), { long: true });
    if (files.length) question("Attachments", files.map(f => f.name).join("\n"));
  }

  if (r.reviewSubmittedAt && r.review) {
    const review = r.review as Record<string, string>;
    heading("Sections B–D — Three-month review", `Submitted ${longDate(r.reviewSubmittedAt)}. Typed names record acknowledgement; they are not verified digital signatures.`);
    for (const f of reviewerFields) fieldQuestion(reviewerFields, f.key, review);
  }

  // Footer on every page.
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    doc.page.margins.bottom = 0; // writing inside the bottom margin must not start a new page
    const y = doc.page.height - M + 8;
    doc.moveTo(M, y - 8).lineTo(M + width, y - 8).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED);
    doc.text(`${r.employee.name || r.employee.employeeId}  |  ${r.session.course.name}`.slice(0, 110), M, y, { width: width - 90, lineBreak: false, height: 10 });
    doc.text(`Page ${i + 1} of ${pages.count}`, M + width - 90, y, { width: 90, align: "right", lineBreak: false });
  }
  doc.end();
  return finished;
}
