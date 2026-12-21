/** Indian mobile numbers: "98765 43210", "+91 9876543210", "09876543210" → "9876543210". */
export const normalizePhone = (value: string) =>
  value
    .trim()
    .replace(/[\s-]/g, "")
    .replace(/^(\+91|91|0)(?=\d{10}$)/, "");

export const PHONE_RE = /^[6-9][0-9]{9}$/;
