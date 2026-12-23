import type { RequestHandler } from "express";
import type { RoleCode } from "../lib/roles.js";
import { findSessionUser, SESSION_COOKIE, type AuthUser } from "../lib/sessions.js";
import { HttpError } from "../utils/http-error.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Reads the login cookie and sets req.user when the session is valid. Never fails the request. */
export const loadUser: RequestHandler = async (req, _res, next) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string" && token.length > 0 && token.length < 100) {
    req.user = (await findSessionUser(token)) ?? undefined;
  }
  next();
};

/**
 * Requires full access to services: a real account, or a demo account that paid the application fee and whose
 * free trial has not ended. A real account whose membership term has ended must renew first.
 * Put this on every service/application endpoint (after requireRole). Answers 402 with code
 * "fee_required", "upgrade_required" or "membership_expired"; the agent site shows the matching popup.
 */
export const requireFullAccess: RequestHandler = (req, _res, next) => {
  const user = req.user;
  if (!user) throw new HttpError(401, "Please log in.");
  if (user.accountType === "demo" && !user.feePaid) {
    throw new HttpError(402, "Pay the application fee to start your free trial.", { code: "fee_required" });
  }
  if (user.accountType === "demo" && (!user.trialEndsAt || user.trialEndsAt.getTime() <= Date.now())) {
    throw new HttpError(402, "Your free trial has ended. Upgrade your account to continue.", { code: "upgrade_required" });
  }
  if (user.membershipExpired) {
    throw new HttpError(402, "Your membership has expired. Renew it to continue.", { code: "membership_expired" });
  }
  next();
};

/** Requires a logged-in staff member, optionally with one of the given roles. */
export const requireRole =
  (...roles: RoleCode[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) throw new HttpError(401, "Please log in.");
    if (roles.length && !roles.includes(req.user.role)) {
      throw new HttpError(403, "You do not have access to this.");
    }
    next();
  };
