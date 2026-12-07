import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { VehicleTripPing } from "@hr-training/shared";

const pinLabel: Record<VehicleTripPing["kind"], string> = { DEPART: "Started", ARRIVE: "Arrived", RETURN: "Ended" };
const time = (iso: string) => new Date(iso).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Where the driver's phone was when the trip started and ended. Tiles come from OpenStreetMap. */
export default function TripMap({ pings }: { pings: VehicleTripPing[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current || !pings.length) return;
    const map = L.map(box.current, { scrollWheelZoom: false, attributionControl: true });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
    const points = pings.map(ping => {
      const at = L.latLng(ping.latitude, ping.longitude);
      // Circle markers need no image files, so nothing else is fetched.
      L.circleMarker(at, { radius: 9, weight: 3, color: "#ffffff", fillColor: ping.kind === "RETURN" ? "#b42318" : "#17181a", fillOpacity: 1 })
        .bindTooltip(`${pinLabel[ping.kind]} · ${time(ping.recordedAt)}`, { permanent: true, direction: "top", offset: [0, -10] })
        .addTo(map);
      if (ping.accuracy && ping.accuracy < 2000) L.circle(at, { radius: ping.accuracy, weight: 1, color: "#17181a", fillOpacity: .06 }).addTo(map);
      return at;
    });
    if (points.length === 1) map.setView(points[0], 15); else map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 16 });
    return () => { map.remove(); };
  }, [pings]);
  return <div ref={box} className="trip-map" role="img" aria-label={pings.map(ping => `${pinLabel[ping.kind]} at ${ping.latitude.toFixed(5)}, ${ping.longitude.toFixed(5)}`).join("; ")} />;
}
