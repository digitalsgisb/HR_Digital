import { z } from "zod";

// FR-HR-002, revision 2, effective 15 September 2024.
// `kind` picks the control; `showIf` ties a follow-up to an earlier answer. A follow-up
// is only asked (and required) while its condition holds, and is cleared when it does not.
export type EvaluationField = { key: string; label: string; options?: string[]; multiple?: boolean;
  kind?: "yesno" | "rating" | "line" | "date" | "text" | "person" | "fixed"; scale?: string[]; showIf?: { key: string; values: string[] }; optional?: boolean };
export const EVALUATION_COMPANY = "Sugihara Grand Industries Sdn Bhd";
/** Evaluations open (emails go out, the form and evaluation QR accept answers) 30 minutes before training ends. */
export const EVALUATION_OPENS_BEFORE_END_MS = 30 * 60000;
/** 30 minutes before the end, or earlier if HR opened it early (`openedAt`). */
export const evaluationOpensAt = (end: Date, openedAt?: Date | null) => {
  const planned = new Date(end.getTime() - EVALUATION_OPENS_BEFORE_END_MS);
  return openedAt && openedAt < planned ? openedAt : planned;
};
const yesNo = ["Yes", "No"], ratings = ["1", "2", "3", "4"];
const rating = (key: string, label: string, scale: string[]): EvaluationField => ({ key, label, options: ratings, kind: "rating", scale });
export const participantFields: EvaluationField[] = [
  // Older records may name another group company, so the list stays valid input; the form always records Sugihara.
  { key: "company", label: "Company", kind: "fixed", options: ["Machinery & Industrial Supplies Sdn Bhd", "Sanyco Grand Industries Sdn Bhd", "Grand Carpet Industries Sdn Bhd", EVALUATION_COMPANY, "PT Grand Surya Techno"] },
  { key: "superior", label: "Immediate superior", kind: "person" }, { key: "vendor", label: "Training vendor", kind: "line" },
  { key: "briefing", label: "1. Did your immediate superior conduct a pre-course briefing?", options: yesNo, kind: "yesno" },
  { key: "briefingFeeling", label: "How did you feel about the briefing?", showIf: { key: "briefing", values: ["Yes"] } },
  rating("relevance", "2. Was the course relevant to your job?", ["Not relevant", "Slightly relevant", "Relevant", "Very relevant"]),
  { key: "opportunity", label: "4. Do you have opportunities to apply the newly learnt skills in your job?", options: yesNo, kind: "yesno" },
  { key: "opportunityReason", label: "Why not?", showIf: { key: "opportunity", values: ["No"] } },
  rating("confidence", "6. How confident are you in applying these skills?", ["Not confident at all", "Slightly confident", "Confident", "Very confident"]),
  { key: "confidenceReason", label: "What makes you unsure?", showIf: { key: "confidence", values: ["1", "2"] } },
  { key: "assistance", label: "7. What assistance do you require from your immediate superior?" },
];
export const reviewerFields: EvaluationField[] = [
  { key: "demonstrated", label: "B.I.1. Has the employee demonstrated successful application of the skills?", options: yesNo, kind: "yesno" },
  { key: "applicationExamples", label: "Specific situations or examples", optional: true, showIf: { key: "demonstrated", values: ["Yes"] } },
  rating("applied", "B.I.2. How effectively were the outcomes applied?", ["Not effective", "Somewhat effective", "Effective", "Exceptionally effective"]),
  rating("impact", "B.II.1. Impact on overall job performance", ["No impact", "Some impact", "Significant impact", "Exceptional impact"]),
  { key: "improvements", label: "B.II.2. Areas of improvement (select all that apply)", multiple:true, options:["Quality of work","Productivity","Problem-solving abilities","Communication skills","Team collaboration","Other","No improvements observed"] },
  { key: "improvementOther", label: "Other improvement — please specify", showIf: { key: "improvements", values: ["Other"] } },
  rating("effectiveness", "B.III.1. Effectiveness in addressing the employee's needs and challenges", ["Not effective", "Somewhat effective", "Very effective", "Extremely effective"]),
  rating("objectives", "B.III.2. Were the objectives clear and achieved?", ["Not clear or achieved", "Partly clear and achieved", "Clear and achieved", "Extremely clear and achieved"]),
  rating("improvement", "B.III.3. Overall skill improvement", ["No improvement", "Some improvement", "Clear improvement", "Significant improvement"]),
  { key: "reviewer", label: "B. Completed by — name / typed acknowledgement", kind: "person" }, { key: "reviewDate", label: "B. Review date", kind: "date" },
  { key: "discussionDate", label: "C. Feedback discussion date", kind: "date" }, { key: "conductedBy", label: "C. Discussion conducted by", kind: "person" },
  { key: "employeeAcknowledgement", label: "C. Employee acknowledgement — recorded name", kind: "line" },
  { key: "hodAcknowledgement", label: "C. Reviewed by HOD — recorded name", kind: "person" }, { key: "hodDate", label: "C. HOD review date", kind: "date" },
  { key: "skillsUpdatedBy", label: "D. Skills map updated by", kind: "person" }, { key: "skillsUpdatedDate", label: "D. Skills map update date", kind: "date" },
];
const fieldsSchema = (fields: EvaluationField[]) => z.object(Object.fromEntries(fields.map(f => [f.key, f.options && !f.multiple ? z.union([z.enum(f.options as [string, ...string[]]), z.literal("")]).default("") : z.string().trim().max(20000).default("")])));
export const evaluationSchema = fieldsSchema(participantFields);
export const reviewSchema = fieldsSchema(reviewerFields);
/** Whether a field is asked, given the other answers. */
export const fieldApplies = (field: EvaluationField, data: Record<string, string>) =>
  !field.showIf || field.showIf.values.some(value => (data[field.showIf!.key] || "").split(" | ").includes(value));
/** Blanks follow-up answers whose condition no longer holds (e.g. a reason typed before switching Yes to No). */
export function withoutInapplicable<T extends Record<string, string>>(data: T, review = false): T {
  const fields = review ? reviewerFields : participantFields;
  return Object.fromEntries(Object.entries(data).map(([key, value]) => { const field = fields.find(f => f.key === key); return [key, field && !fieldApplies(field, data) ? "" : value]; })) as T;
}
export function missingFields(data: Record<string, string>, review = false) {
  return (review ? reviewerFields : participantFields).filter(f => !f.optional && fieldApplies(f, data) && !data[f.key]).map(f => f.key);
}
/** "3 — Relevant" for ratings; the answer itself otherwise. */
export function answerText(field: EvaluationField, value: string | undefined) {
  if (!value) return "Not entered";
  return field.kind === "rating" && field.scale ? `${value} of 4 — ${field.scale[Number(value) - 1] ?? ""}` : value;
}
export function reviewDueDate(end: Date) {
  // Calendar months in Malaysia time, clamped to the destination month's last day.
  const local = new Date(end.getTime() + 8 * 3600000), day = local.getUTCDate();
  local.setUTCDate(1); local.setUTCMonth(local.getUTCMonth() + 3);
  const last = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
  local.setUTCDate(Math.min(day, last)); return new Date(local.getTime() - 8 * 3600000);
}
type HodPerson = { name?: string | null; employeeId: string; email?: string | null; status: string };
type HodDepartment = { hodName?: string | null; hodEmail?: string | null; hodEmployeeId?: string | null; hodEmployee?: HodPerson | null; parent?: HodDepartment | null };
type HodContact = { id?: string; email?: string | null; hodName?: string | null; hodEmail?: string | null; department?: HodDepartment | null };
/** Whose HOD reviews this person: their department's, or, when they lead that department themself, the next one up its "reports to" line. */
export function reviewingDepartment(person: HodContact) {
  const ownEmail = person.email?.trim().toLowerCase(), seen = new Set<HodDepartment>();
  for (let department = person.department; department && !seen.has(department); department = department.parent) {
    seen.add(department);
    const leadsIt = department.hodEmployeeId ? !!person.id && department.hodEmployeeId === person.id : !!ownEmail && department.hodEmail?.trim().toLowerCase() === ownEmail;
    if (!leadsIt) return department;
  }
  return null;
}
export function resolvedHod(person: HodContact) {
  if (person.hodEmail?.trim()) return person.hodEmail.trim();
  const department = reviewingDepartment(person);
  if (department?.hodEmployeeId) return department.hodEmployee?.status === "ACTIVE" ? department.hodEmployee.email?.trim() || "" : "";
  return department?.hodEmail?.trim() || "";
}
export function resolvedHodName(person: HodContact) {
  if (person.hodEmail?.trim()) return person.hodName?.trim() || person.hodEmail.trim();
  const department = reviewingDepartment(person);
  if(department?.hodEmployeeId) return department.hodEmployee?.status === "ACTIVE" ? department.hodEmployee.name || department.hodEmployee.employeeId : "";
  return department?.hodName || department?.hodEmail || "";
}

/** Section A in form order, with the two free-text questions (3 and 5) in place. Hidden follow-ups are left out. */
export function orderedParticipantAnswers(r: { evaluation: unknown; summaryLearning: string | null; summaryApplication: string | null }) {
  const data = (r.evaluation || {}) as Record<string, string>, out: Array<{ label: string; value: string; rating?: number }> = [];
  for (const f of participantFields) {
    if (fieldApplies(f, data)) out.push({ label: f.label, value: answerText(f, data[f.key]), ...(f.kind === "rating" && data[f.key] ? { rating: Number(data[f.key]) } : {}) });
    if (f.key === "relevance") out.push({ label: "3. What skills / knowledge did you learn?", value: r.summaryLearning?.trim() || "Not entered" });
    if (f.key === "opportunityReason") out.push({ label: "5. In which areas of your job will you apply the skills?", value: r.summaryApplication?.trim() || "Not entered" });
  }
  return out;
}
export function orderedReviewAnswers(review: unknown) {
  const data = (review || {}) as Record<string, string>;
  return reviewerFields.filter(f => fieldApplies(f, data)).map(f => ({ label: f.label, value: answerText(f, data[f.key]), ...(f.kind === "rating" && data[f.key] ? { rating: Number(data[f.key]) } : {}) }));
}
