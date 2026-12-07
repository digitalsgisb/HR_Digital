import { useEffect, useRef, useState } from "react";
import { KeyRound } from "lucide-react";
import type { Vehicle, VehicleTrip } from "@hr-training/shared";
import type { api } from "./api";
import { LOCATION_CONSENT_TEXT } from "./trip-location";
import { CompleteTripForm, StartTripForm } from "./TripForms";

/** A booked trip can be started this long before its booked time, and is released this long after. */
const START_WINDOW_MS = 30 * 60000;
const STAGES = ["Booked", "On the road", "Done"] as const;
const myt = (date: string | Date) => new Date(date).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const clock = (date: string | Date) => new Date(date).toLocaleTimeString("en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit" });

export type FinishedTrip = { plate: string; model: string; distance: number };
type StartInput = Parameters<typeof api.startVehicleTrip>[0];
type EndInput = Parameters<typeof api.completeVehicleTrip>[1];

/** Where the trip is: 0 booked (or reserved), 1 on the road, 2 done. */
function StageStrip({ stage }: { stage: 0 | 1 | 2 }) {
  return <ol className="trip-stages" aria-label="Trip progress">
    {STAGES.map((label, index) => <li key={label} data-state={index < stage ? "done" : index === stage ? "current" : "todo"} aria-current={index === stage ? "step" : undefined}>
      <span className="trip-stage-bar" aria-hidden="true" />
      <span className="trip-stage-label">{label}</span>
    </li>)}
  </ol>;
}

function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), intervalMs); return () => window.clearInterval(timer); }, [intervalMs]);
  return now;
}

export function TripStage({ trip, car, busy, locationConsent, onLocationConsent, onStart, onEnd, onCancel }: {
  trip: VehicleTrip; car: Vehicle; busy: boolean;
  locationConsent: boolean; onLocationConsent: (value: boolean) => void;
  onStart: (input: StartInput) => Promise<void>;
  onEnd: (input: EndInput) => Promise<void>;
  onCancel: () => void;
}) {
  const now = useNow();
  const [formOpen, setFormOpen] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setFormOpen(false); }, [trip.id, trip.status]);
  useEffect(() => {
    if (formOpen) formRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }, [formOpen]);

  const onRoad = trip.status === "IN_PROGRESS";
  const bookedFrom = trip.bookedFrom ? new Date(trip.bookedFrom) : null;
  const opensAt = trip.status === "BOOKED" && bookedFrom ? new Date(bookedFrom.getTime() - START_WINDOW_MS) : null;
  const releasedAt = trip.status === "BOOKED" && bookedFrom ? new Date(bookedFrom.getTime() + START_WINDOW_MS) : null;
  const tooEarly = !!opensAt && now < opensAt.getTime();

  const heading = onRoad ? "On the road" : tooEarly ? `Booked for ${myt(bookedFrom!)}` : "Ready to start";
  const hint = onRoad
    ? "Back at the office? Park the car, then end your trip. You'll key in the odometer and take a photo of it."
    : tooEarly
      ? `On the day, collect the key from HR and scan the QR again. You can start from ${myt(opensAt!)}.`
      : `Collect the key from HR, get in the car, then start your trip. You'll key in the odometer and take a photo of it.${releasedAt ? ` Start by ${clock(releasedAt)} or the booking is released.` : ""}`;
  const action = onRoad ? "End trip" : "Start trip";

  return <section className="card trip-stage" data-tone={onRoad ? "end" : "go"} aria-labelledby="trip-stage-title">
    <StageStrip stage={onRoad ? 1 : 0} />
    <div className="trip-stage-body">
      <h2 id="trip-stage-title">{heading}</h2>
      <div className="trip-stage-car">
        {car.photo ? <img src={car.photo} alt="" /> : null}
        <div><span className="fleet-plate">{car.plate}</span><span>{car.model}</span></div>
      </div>
      <dl className="trip-stage-facts">
        <div><dt>Going to</dt><dd>{trip.destination}</dd></div>
        {onRoad && trip.departedAt && <div><dt>Started</dt><dd>{myt(trip.departedAt)}</dd></div>}
        {!onRoad && bookedFrom && <div><dt>Booked from</dt><dd>{myt(bookedFrom)}</dd></div>}
        <div><dt>Back by</dt><dd>{trip.expectedReturnAt ? myt(trip.expectedReturnAt) : "Not set"}</dd></div>
        {onRoad && <div><dt>Odometer at start</dt><dd>{trip.odometerStart.toLocaleString()} km</dd></div>}
      </dl>
      <p className="trip-stage-hint">{hint}</p>
      {!formOpen && <button type="button" className="button button-primary trip-stage-action" disabled={busy || tooEarly} onClick={() => setFormOpen(true)}>
        {tooEarly ? `Start trip from ${clock(opensAt!)}` : action}
      </button>}
    </div>
    {formOpen && <div ref={formRef} className="trip-stage-form">
      <h3>{action}</h3>
      {onRoad
        ? <CompleteTripForm key={trip.id} draftKey={`return:${trip.id}`} vehicle={car} trip={trip} showCarPhoto={false} requirePhoto submitLabel="End trip" onSubmit={onEnd} />
        : <>
          <label className="fleet-location-consent"><input type="checkbox" checked={locationConsent} onChange={event => onLocationConsent(event.target.checked)} /><span>{LOCATION_CONSENT_TEXT}</span></label>
          <StartTripForm key={trip.id} draftKey={`depart:${trip.id}`} reservation={trip} vehicles={[car]} selectedVehicleId={car.id} onVehicleChange={() => { }} showCarPhoto={false} requirePhoto submitLabel="Start trip" onSubmit={onStart} />
        </>}
      <button type="button" className="trip-stage-link" onClick={() => setFormOpen(false)}>Not now</button>
    </div>}
    <footer className="trip-stage-foot">
      <span>Reference {trip.id.slice(-8).toUpperCase()}</span>
      {!onRoad && <button type="button" className="trip-stage-link trip-stage-cancel" disabled={busy} onClick={onCancel}>{trip.status === "BOOKED" ? "Cancel booking" : "Cancel reservation"}</button>}
    </footer>
  </section>;
}

/** Shown once the trip is ended: the only thing left is the key. */
export function TripDone({ finished, onBook }: { finished: FinishedTrip; onBook: () => void }) {
  return <section className="card trip-stage" data-tone="done" aria-labelledby="trip-done-title">
    <StageStrip stage={2} />
    <div className="trip-stage-body trip-done">
      <span className="trip-done-icon" aria-hidden="true"><KeyRound size={30} /></span>
      <h2 id="trip-done-title">Put the key in the key box</h2>
      <p className="trip-stage-hint">Your trip in <strong>{finished.plate}</strong> has ended{finished.distance > 0 ? `: ${finished.distance.toLocaleString()} km driven` : ""}. Nothing else to do. Thank you.</p>
      <button type="button" className="button button-primary fleet-book-tone" onClick={onBook}>Book another car</button>
    </div>
  </section>;
}
