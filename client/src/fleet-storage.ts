// Per-phone conveniences for the company-car flow. Storage can be unavailable
// (private mode, cleared site data), so every access is best-effort.
const EMPLOYEE_KEY = "hr-fleet-employee-id";
const OLD_TRIP_KEY = "hr-fleet-trip-token";
const DRAFT_PREFIX = "hr-fleet-draft:";

function read(key: string) { try { return window.localStorage.getItem(key); } catch { return null; } }
function write(key: string, value: string | null) {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* best effort */ }
}

export const rememberedEmployeeId = () => read(EMPLOYEE_KEY) ?? "";
export const rememberEmployeeId = (id: string | null) => write(EMPLOYEE_KEY, id);

export function readDraft<T>(key: string): Partial<T> | null {
  const raw = read(DRAFT_PREFIX + key);
  if (!raw) return null;
  try { const value = JSON.parse(raw); return value && typeof value === "object" ? value : null; } catch { return null; }
}
export const writeDraft = (key: string, value: unknown) => write(DRAFT_PREFIX + key, JSON.stringify(value));
export const clearDraft = (key: string) => write(DRAFT_PREFIX + key, null);
export function clearTripDrafts(tripId: string) {
  write(DRAFT_PREFIX + `depart:${tripId}`, null);
  write(DRAFT_PREFIX + `return:${tripId}`, null);
}

/** Old trip links (?trip=) and car stickers (?car=) now open the plain page: the employee ID finds the trip. */
export function forgetOldTripLinks() {
  write(OLD_TRIP_KEY, null);
  const url = new URL(window.location.href);
  const before = url.search;
  for (const key of ["trip", "car", "vehicle", "fleet"]) url.searchParams.delete(key);
  if (url.search !== before) window.history.replaceState({}, "", url.toString());
}
