import { trainingDayCount } from "./attendance.js";

// Outlook / Microsoft 365 meeting requests (iCalendar, RFC 5545) for training.
// Each participant gets their own event with a stable UID, so a later REQUEST
// with a higher SEQUENCE moves the entry in their calendar and a CANCEL removes it.

export type CalendarMethod = "REQUEST" | "CANCEL";
export type TrainingCalendarEvent = {
  sessionId: string; employeeId: string;
  title: string; start: Date; end: Date | null;
  venue?: string | null; trainer?: string | null; description?: string;
  organizer: string; attendee: { email: string; name?: string };
};

const DAY = 86400000;
const SEQUENCE_EPOCH = Date.UTC(2025, 0, 1);

export const trainingCalendarUid = (sessionId: string, employeeId: string) => `training-${sessionId}-${employeeId}@hr-digital.local`;
// Every send must carry a higher SEQUENCE than the last one, or Outlook ignores the
// update. Seconds since 2025 always grows and fits the 32-bit integer clients expect.
export const calendarSequence = (now = new Date()) => Math.max(0, Math.floor((now.getTime() - SEQUENCE_EPOCH) / 1000));

const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const text = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n").replace(/[\r\x00-\x08\x0b-\x1f\x7f]/g, "");
const param = (value: string) => `"${value.replace(/["\r\n\x00-\x1f\x7f]/g, "")}"`;
// SMTP_FROM may be "HR Digital <hr@company.com>".
export const mailboxAddress = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim();
// Microsoft 365 turns a mail carrying a meeting request into a real meeting and never
// invites the organizer to their own meeting. Sent to the sending mailbox itself, it is
// left with no recipients and rejected (550 5.2.254), and repeats get the sender
// throttled. That mailbox gets the email without the calendar part instead.
export const isSendingMailbox = (recipient: string, from: string, smtpUser = "") => {
  const address = recipient.trim().toLowerCase();
  return [mailboxAddress(from), smtpUser.trim()].some(own => own.includes("@") && own.toLowerCase() === address);
};

// Lines longer than 75 octets are folded with CRLF + space, never inside a UTF-8 character.
function fold(line: string) {
  const out: string[] = []; let current = "", size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > (out.length ? 74 : 75)) { out.push(current); current = ""; size = 0; }
    current += char; size += bytes;
  }
  out.push(current);
  return out.join("\r\n ");
}

// A multi-day training (same hours every day) is one daily repeating entry, so the
// calendar is not blocked overnight. Otherwise it is a single block.
function timing(start: Date, end: Date | null) {
  const finish = end && end > start ? end : new Date(start.getTime() + 3600000);
  const days = trainingDayCount(start, finish);
  const firstEnd = new Date(finish.getTime() - (days - 1) * DAY);
  return days > 1 && firstEnd > start ? { end: firstEnd, rule: `RRULE:FREQ=DAILY;COUNT=${days}` } : { end: finish, rule: null };
}

export function trainingCalendarInvite(event: TrainingCalendarEvent, method: CalendarMethod, now = new Date()) {
  const { end, rule } = timing(event.start, event.end);
  const organizer = mailboxAddress(event.organizer);
  const attendee = event.attendee.email.trim().toLowerCase();
  const cancel = method === "CANCEL";
  const lines = [
    "BEGIN:VCALENDAR", "PRODID:-//HR Digital//Training//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", `METHOD:${method}`,
    "BEGIN:VEVENT",
    `UID:${trainingCalendarUid(event.sessionId, event.employeeId)}`,
    `SEQUENCE:${calendarSequence(now)}`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(event.start)}`,
    `DTEND:${stamp(end)}`,
    ...(rule ? [rule] : []),
    `SUMMARY:${text(`${cancel ? "Cancelled: " : ""}${event.title}`)}`,
    ...(event.venue ? [`LOCATION:${text(event.venue)}`] : []),
    ...(event.description || event.trainer ? [`DESCRIPTION:${text([event.trainer ? `Trainer: ${event.trainer}` : "", event.description ?? ""].filter(Boolean).join("\n\n"))}`] : []),
    `ORGANIZER;CN=${param("HR Digital")}:mailto:${organizer}`,
    `ATTENDEE;CN=${param(event.attendee.name || attendee)};CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=${cancel ? "FALSE" : "TRUE"}:mailto:${attendee}`,
    `STATUS:${cancel ? "CANCELLED" : "CONFIRMED"}`,
    "TRANSP:OPAQUE", "CLASS:PUBLIC",
    ...(cancel ? [] : ["BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${text(event.title)}`, "TRIGGER:-PT30M", "END:VALARM"]),
    "END:VEVENT", "END:VCALENDAR"
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

// nodemailer adds this as a text/calendar alternative, which Outlook shows with
// Accept / Tentative / Decline buttons and places in the calendar.
export const calendarMailPart = (event: TrainingCalendarEvent, method: CalendarMethod, now = new Date()) =>
  ({ method, filename: method === "CANCEL" ? "cancel.ics" : "invite.ics", content: trainingCalendarInvite(event, method, now) });
