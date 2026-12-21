/** Staff roles. Ids and codes match the rows seeded into the `roles` table. */
export const ROLES = [
  {
    id: 1,
    code: "admin",
    name: "Admin",
    description: "Full access: all enquiries, assigning work and managing staff.",
  },
  {
    id: 2,
    code: "mini_admin",
    name: "Mini admin",
    description: "Sees all enquiries, assigns them to telecallers and updates their status.",
  },
  {
    id: 3,
    code: "telecaller",
    name: "Telecaller",
    description: "Sees the enquiries assigned to them, calls applicants and records the outcome.",
  },
  {
    id: 4,
    code: "agent",
    name: "Agent",
    description: "Authorised Grama Sindhu service agent in a village; has a profile (operated area, membership) but no access to the staff area.",
  },
] as const;

export type RoleCode = (typeof ROLES)[number]["code"];

export const isRoleCode = (value: string): value is RoleCode => ROLES.some((r) => r.code === value);

/** Roles that see every enquiry and can assign them. */
export const MANAGER_ROLES: RoleCode[] = ["admin", "mini_admin"];

/** Office staff who use the staff area (/admin). Agents are not staff. */
export const STAFF_ROLES: RoleCode[] = ["admin", "mini_admin", "telecaller"];
