/**
 * Prices (in paise, without GST). GST is added on top of every payment.
 *
 * - Demo ID application fee: ₹150 + GST. The ₹150 goes into the agent's demo wallet.
 * - Upgrade plans decide which devices a full account may use. The wallet is taken off the plan price,
 *   and GST is charged on what is left. "premium" also includes the centre name board.
 */
import type { PoolClient } from "pg";

export const GST_PERCENT = 18;
export const APPLICATION_FEE_PAISE = 150_00;

export type PlanCode = "mobile" | "desktop" | "both" | "premium";
export const PLAN_CODES = ["mobile", "desktop", "both", "premium"] as const;

/** `membershipYears`: how long the full account's membership lasts from the upgrade; null = permanent. */
export const PLANS: Record<PlanCode, { pricePaise: number; devices: { mobile: number; desktop: number }; membershipYears: number | null }> = {
  mobile: { pricePaise: 1500_00, devices: { mobile: 1, desktop: 0 }, membershipYears: 2 },
  desktop: { pricePaise: 1850_00, devices: { mobile: 0, desktop: 1 }, membershipYears: 2 },
  both: { pricePaise: 2699_00, devices: { mobile: 1, desktop: 1 }, membershipYears: 3 },
  // 2 mobiles + 2 computers, and the Grama Sindhu name board for the centre.
  premium: { pricePaise: 7000_00, devices: { mobile: 2, desktop: 2 }, membershipYears: null },
};

/** Membership years for a plan (null: permanent, or no plan). */
export const membershipYears = (plan: PlanCode | null) => (plan ? PLANS[plan].membershipYears : null);

export type Quote = { pricePaise: number; walletUsedPaise: number; taxablePaise: number; gstPaise: number; totalPaise: number };

/** Price → wallet taken off → GST on the rest → total. */
export const quote = (pricePaise: number, walletPaise = 0): Quote => {
  const walletUsedPaise = Math.min(Math.max(walletPaise, 0), pricePaise);
  const taxablePaise = pricePaise - walletUsedPaise;
  const gstPaise = Math.round((taxablePaise * GST_PERCENT) / 100);
  return { pricePaise, walletUsedPaise, taxablePaise, gstPaise, totalPaise: taxablePaise + gstPaise };
};

/** The next invoice number, e.g. GS/2026-27/000001 (Indian financial year, April to March). */
export const nextInvoiceNo = async (db: PoolClient, at = new Date()) => {
  const { rows } = await db.query<{ n: number }>("SELECT nextval('invoice_seq') AS n");
  const y = at.getMonth() >= 3 ? at.getFullYear() : at.getFullYear() - 1;
  return `GS/${y}-${String((y + 1) % 100).padStart(2, "0")}/${String(Number(rows[0]!.n)).padStart(6, "0")}`;
};

export const toRupees = (paise: number) => paise / 100;
