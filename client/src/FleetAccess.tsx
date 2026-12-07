import { FleetCarPicker } from "./FleetCarPicker";
import { FleetActionSheet, useActionSheet, type SheetCopy } from "./FleetActionSheet";
import { useEffect, useLayoutEffect, useState, type FormEvent } from "react";
import { CalendarPlus, CarFront, Check, CircleCheck, Info, UserRound } from "lucide-react";
import type { Vehicle, VehicleAvailability, VehicleReservation, VehicleTrip } from "@hr-training/shared";
import { api } from "./api";
import { apiBase } from "./api-base";
import { BookingWindowPicker, bookingWindowRequest, defaultBookingWindow } from "./BookingWindowPicker";
import { currentLocation } from "./trip-location";
import { TripDone, TripStage, type FinishedTrip } from "./FleetTrip";
import { clearTripDrafts, forgetOldTripLinks, rememberEmployeeId, rememberedEmployeeId } from "./fleet-storage";
export async function workflowRequest<T>(path: string, body?: unknown, method = "POST"): Promise<T> { const response = await fetch(`${apiBase}${path}`, body === undefined ? undefined : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const result = await response.json(); if (!response.ok)
    throw Error(result.message || "Could not save. Please retry."); return result; }

const scrollContent = (behavior: ScrollBehavior = "instant") => window.scrollTo({ top: 0, behavior });
/** Fields that bring up the phone keyboard (not ticks, radios or the camera button). */
const opensKeyboard = (target: EventTarget | null) => target instanceof HTMLElement && (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && !["checkbox", "radio", "file", "button", "submit", "range"].includes(target.type)));
const successMessage = /reserved|booked|started|ended|cancelled|released/i;
const myt = (date: string | Date) => new Date(date).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function FleetAccess() {
    useLayoutEffect(() => {
        forgetOldTripLinks();
        document.documentElement.classList.add("fleet-access-mode");
        document.body.classList.add("fleet-access-mode");
        scrollContent();
        return () => {
            document.documentElement.classList.remove("fleet-access-mode");
            document.body.classList.remove("fleet-access-mode");
        };
    }, []);
    const [vehicles, setVehicles] = useState<Vehicle[]>([]);
    const [employeeId, setEmployeeId] = useState(rememberedEmployeeId);
    // The ID came from this phone: offer "Continue as …" instead of the ID form.
    const [fromMemory, setFromMemory] = useState(() => Boolean(rememberedEmployeeId()));
    const [employee, setEmployee] = useState<{employeeId: string; name: string} | null>(null);
    const [identityLoading, setIdentityLoading] = useState(() => Boolean(rememberedEmployeeId()));
    const [identityError, setIdentityError] = useState("");
    const [identityAttempt, setIdentityAttempt] = useState(0);
    const [identified, setIdentified] = useState(false);
    const [trip, setTrip] = useState<VehicleTrip | null>(null);
    const [finished, setFinished] = useState<FinishedTrip | null>(null);
    const [carId, setCarId] = useState("");
    const [destination, setDestination] = useState("");
    const [purpose, setPurpose] = useState("");
    const [when, setWhen] = useState(() => defaultBookingWindow());
    const [availability, setAvailability] = useState<VehicleAvailability[] | null>(null);
    const [availabilityError, setAvailabilityError] = useState("");
    const [locationConsent, setLocationConsent] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [tab, setTab] = useState<"book" | "trip" | "me">("book");
    // Hide the tab bar only while the keyboard is on screen, so it does not float above it.
    // iPhone keeps the field focused after the keyboard is closed, so focus alone is not enough:
    // the visible area shrinking well below the window height is what says the keyboard is up.
    const [typing, setTyping] = useState(false);
    useEffect(() => {
        const viewport = window.visualViewport;
        const update = () => {
            const focused = opensKeyboard(document.activeElement);
            const keyboardUp = viewport ? window.innerHeight - viewport.height > 120 : focused;
            setTyping(focused && keyboardUp);
        };
        const later = () => window.setTimeout(update, 50);
        document.addEventListener("focusin", later);
        document.addEventListener("focusout", later);
        viewport?.addEventListener("resize", update);
        return () => { document.removeEventListener("focusin", later); document.removeEventListener("focusout", later); viewport?.removeEventListener("resize", update); };
    }, []);
    // Land on the open trip when there is one, otherwise on booking.
    useEffect(() => { if (identified) setTab(trip || finished ? "trip" : "book"); }, [identified, trip?.id, finished]);
    const showTab = (next: typeof tab) => { setTab(next); setMessage(""); setError(""); scrollContent(); };
    useEffect(() => {
        scrollContent(window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth");
    }, [identified, trip?.status]);
    const name = employee?.name || "";
    const identity = { driverEmployeeId: employee?.employeeId || employeeId, driverName: name };
    const closeTrip = (tripId: string) => { clearTripDrafts(tripId); setTrip(null); };
    useEffect(() => {
        if (identified || !employeeId.trim()) return;
        const controller = new AbortController();
        setIdentityLoading(true);
        const timer = window.setTimeout(() => {
            api.identifyFleetDriver(employeeId.trim(), controller.signal).then(result => {
                if (!controller.signal.aborted) setEmployee(result);
            }).catch(error => {
                if (controller.signal.aborted) return;
                setIdentityError(error instanceof Error ? error.message : "Could not find your employee details. Please retry.");
                setFromMemory(false);
            }).finally(() => {
                if (!controller.signal.aborted) setIdentityLoading(false);
            });
        }, 500);
        return () => { window.clearTimeout(timer); controller.abort(); };
    }, [employeeId, identified, identityAttempt]);
    const load = async () => setVehicles(await api.getVehicles());
    useEffect(() => { void load().catch(e => setError(e.message)); }, []);
    const actionSheet = useActionSheet();
    const act = async (fn: () => Promise<void>, copy?: SheetCopy) => { setBusy(true); setError(""); try {
        await (copy ? actionSheet.run(copy, fn) : fn());
    }
    catch (e) {
        setError(e instanceof Error ? e.message : "Please retry.");
    }
    finally {
        setBusy(false);
    } };
    const actWith = (copy: SheetCopy, fn: () => Promise<void>) => act(fn, copy);
    const signIn = async (event?: FormEvent) => { event?.preventDefault(); if (!employee || identityLoading) return; await actWith({ pending: "Finding your trip", done: `Signed in as ${employee.name}` }, async () => { const trips = await workflowRequest<VehicleTrip[]>("/vehicle-trips/lookup", identity); rememberEmployeeId(employee.employeeId); setFinished(null); setTrip(trips[0] || null); setMessage(""); setIdentified(true); await load(); }); };
    const notYou = () => { setIdentified(false); setTrip(null); setFinished(null); setMessage(""); setError(""); setEmployeeId(""); setEmployee(null); setIdentityError(""); setIdentityLoading(false); setFromMemory(false); rememberEmployeeId(null); };
    const car = trip?.vehicle || vehicles.find(v => v.id === (trip?.vehicleId ?? carId));
    const windowRequest = bookingWindowRequest(when);
    const windowKey = "error" in windowRequest ? "" : `${windowRequest.startAt}|${windowRequest.endAt}`;
    const choosing = identified && !trip;
    // Cars free for the chosen window (bookings and cars still out are excluded by the server).
    useEffect(() => {
        if (!choosing || !windowKey || "error" in windowRequest) { setAvailability(null); return; }
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            api.getVehicleAvailability(windowRequest, undefined, controller.signal).then(cars => { setAvailability(cars); setAvailabilityError(""); })
                .catch(e => { if (!controller.signal.aborted) setAvailabilityError(e instanceof Error ? e.message : "Could not check which cars are free."); });
        }, 250);
        return () => { window.clearTimeout(timer); controller.abort(); };
    }, [choosing, windowKey, vehicles]);
    const availableCars = (availability ?? []).filter(v => v.available);
    const busyCars = (availability ?? []).filter(v => !v.available);
    const pickedCar = availableCars.find(free => free.id === carId);
    const stepDone = [!("error" in windowRequest), Boolean(pickedCar), destination.trim().length >= 2 && purpose.trim().length >= 2];
    const stepBadge = (index: number) => <span aria-hidden="true">{stepDone[index] ? <Check size={15} strokeWidth={3}/> : index + 1}</span>;

    const startTrip = (input: Parameters<typeof api.startVehicleTrip>[0]) => !trip || !car ? Promise.resolve() : actionSheet.run({ pending: "Starting your trip", done: "Trip started", detail: "Drive safely. Scan the QR again when you are back.", plate: car.plate }, async () => {
        const location = locationConsent ? await currentLocation() : null;
        const saved = await workflowRequest<VehicleTrip>(`/vehicle-trips/${trip.id}/depart`, { ...input, ...identity, locationConsent, location });
        setTrip(saved);
        setMessage(`Trip started. Drive safely. When you are back, scan the QR again to end your trip.${locationConsent && !location ? " Your location could not be read this time." : ""}`);
        await load();
    });
    const endTrip = (input: Parameters<typeof api.completeVehicleTrip>[1]) => !trip || !car ? Promise.resolve() : actionSheet.run({ pending: "Ending your trip", done: "Trip ended", detail: "Put the key in the key box.", plate: car.plate }, async () => {
        const location = trip.locationConsent ? await currentLocation() : null;
        await workflowRequest<VehicleTrip>(`/vehicle-trips/${trip.id}/return`, { ...input, ...identity, location });
        setFinished({ plate: car.plate, model: car.model, distance: Math.max(0, input.odometerEnd - trip.odometerStart) });
        closeTrip(trip.id);
        setMessage("");
        await load();
    });
    const cancelTrip = () => {
        if (!trip || !car) return;
        const booking = trip.status === "BOOKED";
        if (!window.confirm(booking ? `Cancel your booking for ${car.plate}?` : `Cancel your reservation for ${car.plate}? Return the key to HR if you have it.`)) return;
        void actWith({ pending: booking ? "Cancelling booking" : "Cancelling reservation", done: booking ? "Booking cancelled" : "Reservation cancelled", detail: booking ? "The car is free for others again." : "Return the key to HR if you collected it.", plate: car.plate }, async () => {
            const result = await workflowRequest<{ message: string }>(`/vehicle-trips/${trip.id}/cancel-reservation`, identity);
            closeTrip(trip.id); setMessage(result.message); await load();
        });
    };
    const book = (event: FormEvent) => {
        event.preventDefault();
        if ("error" in windowRequest) return;
        const now = when.mode === "now";
        void actWith({ pending: now ? "Reserving your car" : "Booking your car", done: now ? "Car reserved" : "Car booked", detail: now ? "Collect the key from HR, then start your trip." : "On the day, scan the QR to start your trip.", plate: car?.plate }, async () => {
            const saved = await workflowRequest<VehicleReservation>("/vehicle-trips/reserve", { ...identity, vehicleId: carId, destination, purpose, startAt: windowRequest.startAt, expectedReturnAt: windowRequest.endAt });
            const { linkDelivery, ...reserved } = saved;
            const emailed = linkDelivery === "employee" ? " We have emailed you the details." : linkDelivery === "hod" ? " We have emailed the details to your HOD." : "";
            setFinished(null);
            setTrip(reserved);
            setMessage((reserved.status === "BOOKED"
                ? `Car booked for ${myt(reserved.bookedFrom ?? reserved.startedAt)}. On the day, collect the key from HR and scan the QR to start your trip.`
                : "Car reserved. Collect the key from HR, then tap Start trip.") + emailed);
            await load();
        });
    };

    const entry = fromMemory && !identityError
        ? <section className="card fleet-form fleet-welcome-back" aria-live="polite">
            {identityLoading || !employee ? <p role="status">Finding your employee details…</p> : <>
                <p>Continue as <strong>{employee.name}</strong> <span>{employee.employeeId}</span></p>
                <button type="button" className="button button-primary" disabled={busy} onClick={() => void signIn()}>Continue</button>
                <button type="button" className="trip-stage-link" onClick={notYou}>Not you? Use another employee ID</button>
            </>}
        </section>
        : <form className="card fleet-form" onSubmit={signIn}>
            <label className="field">Employee ID<input required maxLength={100} autoComplete="off" spellCheck={false} value={employeeId} onChange={e => { setEmployeeId(e.target.value); setEmployee(null); setIdentityError(""); setIdentityLoading(Boolean(e.target.value.trim())); }}/></label>
            <label className="field">Employee name<input readOnly value={name} placeholder="Your name appears automatically" /></label>
            <p role="status" aria-live="polite">{identityLoading ? "Finding your employee details…" : identityError || (employee ? "Employee found. Continue if this is your name." : "Enter your employee ID to find your name.")}</p>
            {identityError && <button type="button" className="button button-secondary" onClick={() => { setIdentityError(""); setIdentityLoading(true); setIdentityAttempt(attempt => attempt + 1); }}>Retry lookup</button>}
            <button className="button button-primary" disabled={busy || identityLoading || !employee}>Continue</button>
        </form>;

    const me = <>
        <section className="card fleet-form fleet-identity-card"><div><small>EMPLOYEE</small><p><strong>{name}</strong></p><span>{employee?.employeeId || employeeId}</span></div><button className="button button-secondary" onClick={notYou}>Change employee</button></section>
        <section className="card fleet-form fleet-howto"><h2>How it works</h2><ol>
            <li><strong>Book</strong> a car for now or for later.</li>
            <li><strong>Start trip</strong>: collect the key from HR, scan the QR and key in the odometer with a photo.</li>
            <li><strong>End trip</strong>: back at the office, scan the QR again and key in the odometer with a photo.</li>
            <li><strong>Key box</strong>: put the key in the key box at HR. That's it.</li>
        </ol><p>There is one QR for every car. Your employee ID always brings you back to your trip.</p></section>
    </>;

    const bookingForm = <form className="card fleet-form fleet-booking" onSubmit={book}><h2>Book a car</h2><section className="fleet-book-section" aria-labelledby="book-when"><h3 className="fleet-book-step" id="book-when" data-done={stepDone[0]}>{stepBadge(0)}When do you need it?</h3><BookingWindowPicker value={when} onChange={setWhen}/></section><section className="fleet-book-section" aria-labelledby="book-car"><h3 className="fleet-book-step" id="book-car" data-done={stepDone[1]}>{stepBadge(1)}Pick a car</h3>{availabilityError ? <p className="form-error">{availabilityError}</p> : availability === null ? <p role="status">{"error" in windowRequest ? "Choose a valid time to see free cars." : "Checking which cars are free…"}</p> : availableCars.length ? <FleetCarPicker vehicles={availableCars} value={carId} onChange={setCarId} labelledBy="book-car"/> : <p role="status">No car is free for this time. Try another time.</p>}{busyCars.length > 0 && <details className="fleet-busy-cars"><summary>{busyCars.length} not available for this time</summary><ul>{busyCars.map(busyCar => <li key={busyCar.id}><strong>{busyCar.plate}</strong>: {busyCar.reason}</li>)}</ul></details>}</section>{pickedCar && <section className="fleet-book-section" aria-labelledby="book-trip"><h3 className="fleet-book-step" id="book-trip" data-done={stepDone[2]}>{stepBadge(2)}Where are you going?</h3><label className="field">Destination<input required minLength={2} autoComplete="off" placeholder="e.g. Sendayan" value={destination} onChange={e => setDestination(e.target.value)}/></label><label className="field">Purpose<input required minLength={2} autoComplete="off" placeholder="e.g. Supplier meeting" value={purpose} onChange={e => setPurpose(e.target.value)}/></label></section>}{pickedCar && !("error" in windowRequest) && <section className="fleet-book-summary" aria-label="Your booking"><h3>Your booking</h3><dl><div><dt>Car</dt><dd><span className="fleet-plate">{pickedCar.plate}</span> {pickedCar.model}</dd></div><div><dt>Pick up</dt><dd>{windowRequest.startAt ? myt(windowRequest.startAt) : "Now, from HR"}</dd></div><div><dt>Return by</dt><dd>{myt(windowRequest.endAt)}</dd></div><div><dt>Going to</dt><dd>{destination.trim() || "Not filled in yet"}</dd></div></dl></section>}<button className="button button-primary" disabled={busy || "error" in windowRequest || !availableCars.some(vehicle => vehicle.id === carId)}>{!pickedCar ? "Pick a car to continue" : when.mode === "now" ? `Reserve ${pickedCar.plate}` : `Book ${pickedCar.plate}`}</button></form>;

    const tripTab = trip && car
        ? <TripStage trip={trip} car={car} busy={busy} locationConsent={locationConsent} onLocationConsent={setLocationConsent} onStart={startTrip} onEnd={endTrip} onCancel={cancelTrip}/>
        : finished ? <TripDone finished={finished} onBook={() => { setFinished(null); showTab("book"); }}/>
        : <section className="card fleet-form fleet-empty"><h2>No trip yet</h2><p>When you book a car, your trip shows here.</p><button type="button" className="button button-primary fleet-book-tone" onClick={() => showTab("book")}>Book a car</button></section>;

    const bookTab = trip
        ? <section className="card fleet-form fleet-empty"><h2>You already have a trip</h2><p>End or cancel your trip on <strong>{trip.vehicle?.plate ?? "your car"}</strong> before booking another car.</p><button type="button" className="button button-primary" onClick={() => showTab("trip")}>Open my trip</button></section>
        : bookingForm;

    return <main className={`vehicle-usage-page${identified ? " has-tabbar" : ""}`}><div className="fleet-header-shell"><header className="vehicle-usage-brand"><img src={`${import.meta.env.BASE_URL}sugihara-mark.png`} alt="Sugihara Grand Industries"/><div className="fleet-product-brand"><strong>HR Digital</strong><span>Company car access</span></div><span className="fleet-header-company">Sugihara Grand Industries</span></header></div><div className="fleet-scroll"><div className="vehicle-usage-container">
        {!identified && <section className="card vehicle-usage-heading"><h1>Company cars</h1><p>Enter your employee ID to book a car, start your trip or end it.</p></section>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {message && <p key={message} className={`card fleet-notice ${successMessage.test(message) ? "is-success" : "is-info"}`} role="status">{successMessage.test(message) ? <CircleCheck size={22} aria-hidden="true"/> : <Info size={22} aria-hidden="true"/>}<span>{message}</span></p>}
        {!identified ? entry : tab === "me" ? me : tab === "trip" ? tripTab : bookTab}
    </div></div>{identified && <nav className="fleet-tabbar" aria-label="Company car sections" data-hidden={typing}>
        {([["book", "Book", CalendarPlus], ["trip", "My trip", CarFront], ["me", "Me", UserRound]] as const).map(([key, label, Icon]) => <button key={key} type="button" aria-current={tab === key ? "page" : undefined} onClick={() => showTab(key)}>
            <span className="fleet-tab-icon"><Icon size={22} aria-hidden="true"/>{key === "trip" && trip && <i className="fleet-tab-dot" aria-label="Open trip"/>}</span>{label}
        </button>)}
    </nav>}<FleetActionSheet sheet={actionSheet.sheet} onClose={actionSheet.close}/></main>;
}
