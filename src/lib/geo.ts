/**
 * Agents may log in only near their centre's registered location (latitude/longitude in users).
 * The browser reports the position; GPS can be faked, so this stops casual misuse, not a determined cheat.
 */
import { z } from "zod";
import { env } from "../config/env.js";

export type GeoPoint = { lat: number; lng: number; accuracy: number };

/** A position from the browser's geolocation API. */
export const geoPointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(1_000_000),
});

/** Distance in metres between two points (haversine). */
export const distanceMetres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/**
 * Is `here` within the allowed radius of `centre`? A reading's accuracy adds a little slack
 * (at most GEOFENCE_ACCURACY_SLACK_M), because indoor and laptop positions are often off by a bit.
 */
export const withinGeofence = (centre: { lat: number; lng: number }, here: GeoPoint) => {
  const distance = distanceMetres(centre, here);
  const allowed = env.geofenceRadiusM + Math.min(here.accuracy, env.geofenceAccuracySlackM);
  return { ok: distance <= allowed, distance: Math.round(distance), radius: env.geofenceRadiusM };
};
