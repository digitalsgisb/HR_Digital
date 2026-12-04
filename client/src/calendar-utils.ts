export const malaysiaDate = (value = new Date()) => {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
export const malaysiaTime = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
/** Calendar days from one yyyy-mm-dd date to another, counting both ends; 0 when the end is before the start. */
export const daySpan = (start: string, end: string) => start && end ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1 : 1;
const minutesOf = (time: string) => { const [hours, minutes] = time.split(":").map(Number); return hours * 60 + minutes; };
/** Minutes from a daily start time to a daily end time (hh:mm). */
export const dailyMinutes = (start: string, end: string) => start && end ? minutesOf(end) - minutesOf(start) : 0;
export const hoursText = (minutes: number) => `${Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)} hr` : ""}${minutes % 60 ? ` ${minutes % 60} min` : ""}`.trim();
/** "4 Dec 2026", or "4–6 Dec 2026" / "30 Nov – 2 Dec 2026" for a training over several days. */
export function dateRangeText(start: string, end = start) {
  const format = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-MY", { timeZone: "UTC", ...options }).format(new Date(`${value}T00:00:00Z`));
  if (!start) return "";
  if (!end || end <= start) return format(start, { day: "numeric", month: "short", year: "numeric" });
  if (start.slice(0, 7) === end.slice(0, 7)) return `${format(start, { day: "numeric" })}–${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
  if (start.slice(0, 4) === end.slice(0, 4)) return `${format(start, { day: "numeric", month: "short" })} – ${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
  return `${format(start, { day: "numeric", month: "short", year: "numeric" })} – ${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
}
export const monthTitle = (month: string) => new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
export function shiftMonth(month: string, amount: number) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + amount, 1)).toISOString().slice(0, 7);
}
export function calendarDays(month: string) {
  const first = new Date(`${month}-01T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => {
    const value = new Date(first); value.setUTCDate(index - offset + 1);
    const date = value.toISOString().slice(0, 10);
    return { date, day: value.getUTCDate(), muted: !date.startsWith(month) };
  });
}
