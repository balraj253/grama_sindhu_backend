/**
 * Each browser gets a random device id in a long-lived httpOnly cookie. Agents may be logged in on
 * at most MAX_AGENT_DEVICES devices at once (counted from their active sessions).
 */
import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { env } from "../config/env.js";
import { query } from "../db/pool.js";

export const DEVICE_COOKIE = "gs_device";
export const MAX_AGENT_DEVICES = 2;

const DEVICE_RE = /^[A-Za-z0-9_-]{16,64}$/;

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

export type ActiveDevice = { deviceId: string | null; name: string; lastSeenAt: Date; current: boolean };

/** Devices the user is logged in on now (this one first, then the most recently used). */
export const activeDevices = async (userId: number, currentDeviceId: string | null): Promise<ActiveDevice[]> => {
  const { rows } = await query<{ device_id: string | null; user_agent: string | null; last_seen_at: Date }>(
    `SELECT DISTINCT ON (device_id) device_id, user_agent, last_seen_at
       FROM sessions
      WHERE user_id = $1 AND expires_at > now()
      ORDER BY device_id, last_seen_at DESC`,
    [userId],
  );
  return rows
    .map((r) => ({
      deviceId: r.device_id,
      name: describeDevice(r.user_agent),
      lastSeenAt: r.last_seen_at,
      current: r.device_id !== null && r.device_id === currentDeviceId,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
};
