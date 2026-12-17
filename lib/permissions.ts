import type { Role } from "./user";

/** What each role may do. The UI hides modules with the same table, the API enforces it. */
export const PERMISSIONS = {
  "po.view": ["procurement", "manager", "finance", "warehouse", "admin"],
  "po.create": ["procurement"],
  "po.approve": ["manager", "finance"],
  "receipt.create": ["warehouse"],
  "receipt.reverse": ["warehouse", "finance"],
  "bill.view": ["finance", "manager", "admin"],
  "bill.create": ["finance"],
  "payment.create": ["finance"],
  "so.view": ["sales", "warehouse", "finance", "manager", "admin"],
  "so.create": ["sales"],
  "so.ship": ["warehouse"],
  "invoice.view": ["sales", "finance", "manager", "admin"],
  "receipt_in.create": ["finance"],
  "stock.view": ["warehouse", "procurement", "sales", "finance", "manager", "admin"],
  "finance.view": ["finance", "manager", "admin"],
  "period.manage": ["finance", "admin"],
  "report.view": ["finance", "manager", "admin"],
  "audit.view": ["admin", "finance"],
  "export.run": ["finance", "admin"],
  "proposal.decide": ["procurement"],
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (user: { role: Role }, p: Permission) => (PERMISSIONS[p] as Role[]).includes(user.role);

