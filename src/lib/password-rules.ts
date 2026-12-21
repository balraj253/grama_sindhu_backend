/**
 * Rules for passwords people choose themselves (sign-up, change password). People may choose any
 * password they like; only a minimum length applies. Staff logins can see Aadhaar and enquiry data,
 * so they need a longer one.
 */

import type { RoleCode } from "./roles.js";

export const AGENT_MIN_PASSWORD_LENGTH = 6;
export const STAFF_MIN_PASSWORD_LENGTH = 10;

export const minPasswordLength = (role: RoleCode) => (role === "agent" ? AGENT_MIN_PASSWORD_LENGTH : STAFF_MIN_PASSWORD_LENGTH);

/** Returns what is wrong with a new password, or null if it is fine. */
export const passwordProblem = (password: string, rules: { minLength: number; current?: string }): string | null => {
  if (password.length < rules.minLength) return `Use at least ${rules.minLength} characters.`;
  if (password.length > 200) return "Use at most 200 characters.";
  if (rules.current !== undefined && password === rules.current) return "Choose a password different from your current one.";
  return null;
};
