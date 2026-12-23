import { rateLimit, type Options, type RateLimitInfo } from "express-rate-limit";

/**
 * Answers 429 with `details.retryAfterSeconds`, so the website can say how long to wait.
 * `skipFailedRequests` counts only successful requests (status < 400).
 */
const limiter = (windowMinutes: number, limit: number, message: string, extra: Partial<Options> = {}) =>
  rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (req, res, _next, options) => {
      const resetTime = (req as typeof req & { rateLimit?: RateLimitInfo }).rateLimit?.resetTime;
      const retryAfterSeconds = resetTime
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.ceil(options.windowMs / 1000);
      res.status(options.statusCode).json({
        error: { message, details: { code: "rate_limited", retryAfterSeconds } },
      });
    },
    ...extra,
  });

/** PIN code checks and dropdown data: generous, just stops scraping. */
export const lookupLimiter = limiter(1, 120, "Too many requests. Please wait a minute and try again.");

/** Enquiry form submissions per IP. */
export const enquiryLimiter = limiter(15, 10, "Too many enquiries from this connection. Please try again later.");

/** Staff login attempts per IP. */
export const loginLimiter = limiter(15, 10, "Too many login attempts. Please wait 15 minutes and try again.");

/** "Change my password" attempts per IP (stops guessing the current password). */
export const passwordChangeLimiter = limiter(15, 10, "Too many attempts. Please wait 15 minutes and try again.");
