import { TRAVEL_SPEED_KMH } from "./constants";

/** Great-circle distance in km between two lat/lng points. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Deterministic integer travel minutes at 20 km/h. */
export function travelMinutes(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const km = haversineKm(lat1, lng1, lat2, lng2);
  return Math.ceil((km / TRAVEL_SPEED_KMH) * 60);
}

/** ETA = prep minutes + distance-based travel time (integer, never NaN). */
export function computeEtaMinutes(
  prepMinutes: number,
  restaurant: { lat: number; lng: number },
  user: { lat: number; lng: number },
): number {
  const prep = Number.isFinite(prepMinutes) ? Math.max(0, Math.round(prepMinutes)) : 0;
  const travel = travelMinutes(restaurant.lat, restaurant.lng, user.lat, user.lng);
  return prep + travel;
}
