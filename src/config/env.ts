const toNumber = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const nodeEnv = process.env.NODE_ENV ?? "development";

export const env = {
  nodeEnv,
  port: toNumber(process.env.PORT, 4000),
  corsOrigins: (process.env.CORS_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  /** postgres://user:password@host:5432/dbname */
  databaseUrl: process.env.DATABASE_URL ?? "",
  /** Postgres schema that holds all the app's tables (never `public`). */
  dbSchema: process.env.DB_SCHEMA || "gs_prod",
  /** How long a staff login lasts. */
  sessionTtlHours: toNumber(process.env.SESSION_TTL_HOURS, 12),
  /** Send the login cookie only over HTTPS (on by default in production). */
  cookieSecure: (process.env.COOKIE_SECURE ?? (nodeEnv === "production" ? "true" : "false")) === "true",
  /** Number of proxies in front of the app (load balancer, Next.js rewrite), so client IPs are read correctly. */
  trustProxy: toNumber(process.env.TRUST_PROXY, 1),

  /** Agents: how long a free demo account can use services. */
  demoTrialMinutes: toNumber(process.env.DEMO_TRIAL_MINUTES, 20),
  /**
   * Full accounts may log in only within this distance of their registered centre. Only a fallback: the
   * admin sets the real value on the website (app_settings), and can give one agent their own.
   */
  geofenceRadiusM: toNumber(process.env.GEOFENCE_RADIUS_M, 3000),
  /** Extra metres allowed for an inaccurate position reading (at most). */
  geofenceAccuracySlackM: toNumber(process.env.GEOFENCE_ACCURACY_SLACK_M, 100),
  /**
   * "fake": a test payment screen that always succeeds, so anyone can upgrade for free.
   * "off": upgrades are not possible yet. A real gateway (Razorpay) will be added later.
   * Defaults to "off" in production; set PAYMENT_MODE=fake there only on purpose.
   */
  paymentMode: (process.env.PAYMENT_MODE ?? (nodeEnv === "production" ? "off" : "fake")) as "fake" | "off",
} as const;

export const isProduction = env.nodeEnv === "production";

/** Fails fast with a clear message when DATABASE_URL is missing. */
export const requireDatabaseUrl = (): string => {
  if (!env.databaseUrl) {
    throw new Error("DATABASE_URL is not set. Add it to .env (see .env.example).");
  }
  return env.databaseUrl;
};

/** The app's schema name, checked so it is safe to put in SQL. */
export const requireDbSchema = (): string => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(env.dbSchema) || env.dbSchema === "public") {
    throw new Error(`DB_SCHEMA "${env.dbSchema}" is not allowed: use lower-case letters, digits and _, and not "public".`);
  }
  return env.dbSchema;
};
