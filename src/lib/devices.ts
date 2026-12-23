/**
 * Each browser gets a random device id in a long-lived httpOnly cookie, and each session remembers
 * whether it is on a phone ("mobile") or a computer ("desktop").
 *
 * How many devices an agent may be logged in on (counted from their active sessions):
 * - plan "mobile": 1 phone; "desktop": 1 computer; "both": 1 phone and 1 computer; "premium": 2 phones and 2 computers.
 * - no plan (demo IDs, agents added by the office): any 2 devices.
 */
import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { env } from "../config/env.js";
import { query } from "../db/pool.js";
import { PLANS, type PlanCode } from "./pricing.js";

export const DEVICE_COOKIE = "gs_device";
/** Devices allowed at once for an account without a plan. */
export const MAX_AGENT_DEVICES = 2;

export type DeviceKind = "mobile" | "desktop";

/** Device slots: either "any N devices", or so many phones and so many computers. */
export type DeviceSlots = { any: number } | { mobile: number; desktop: number };

export const deviceSlots = (plan: PlanCode | null): DeviceSlots => (plan ? PLANS[plan].devices : { any: MAX_AGENT_DEVICES });

const DEVICE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile|Mobi|Tablet|Silk|Kindle/i;

/** Phone/tablet or computer, from a stored user agent. */
export const kindFromUserAgent = (ua: string | null | undefined): DeviceKind => (ua && MOBILE_UA.test(ua) ? "mobile" : "desktop");

/**
 * Phone/tablet or computer, from the request. `hint` is what the browser says about itself: iPads
 * (Safari) present themselves as a Mac, so a Mac that says it has a touch screen counts as a tablet.
 * Like the location, this can be faked by a determined user; it stops casual sharing of an account.
 */
export const deviceKindFor = (req: Request, hint?: DeviceKind): DeviceKind => {
  const ua = req.get("user-agent") ?? "";
  if (req.get("sec-ch-ua-mobile") === "?1" || MOBILE_UA.test(ua)) return "mobile";
  if (hint === "mobile" && /Macintosh/.test(ua)) return "mobile";
  return "desktop";
};

/** This browser's device id; creates one (and sets the cookie) if it has none yet. */
export const deviceIdFor = (req: Request, res: Response): string => {
  const existing: unknown = req.cookies?.[DEVICE_COOKIE];
  if (typeof existing === "string" && DEVICE_RE.test(existing)) return existing;
  const id = randomBytes(18).toString("base64url");
  res.cookie(DEVICE_COOKIE, id, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: "lax",
    path: "/",
    maxAge: 400 * 24 * 3_600_000, // the longest browsers allow
  });
  return id;
};

/** "Chrome on Android", "Edge on Windows"… from a user-agent string. */
export const describeDevice = (ua: string | null | undefined) => {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser/.test(ua)
        ? "Samsung Internet"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Chrome\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "Browser";
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iPhone/iPad"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "unknown system";
  return `${browser} on ${os}`;
};

export type ActiveDevice = { deviceId: string | null; name: string; kind: DeviceKind; lastSeenAt: Date; current: boolean };

/** Devices the user is logged in on now (this one first, then the most recently used). */
export const activeDevices = async (userId: number, currentDeviceId: string | null): Promise<ActiveDevice[]> => {
  const { rows } = await query<{ device_id: string | null; user_agent: string | null; device_kind: DeviceKind | null; last_seen_at: Date }>(
    `SELECT DISTINCT ON (device_id) device_id, user_agent, device_kind, last_seen_at
       FROM sessions
      WHERE user_id = $1 AND expires_at > now()
      ORDER BY device_id, last_seen_at DESC`,
    [userId],
  );
  return rows
    .map((r) => ({
      deviceId: r.device_id,
      name: describeDevice(r.user_agent),
      kind: r.device_kind ?? kindFromUserAgent(r.user_agent),
      lastSeenAt: r.last_seen_at,
      current: r.device_id !== null && r.device_id === currentDeviceId,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
};
