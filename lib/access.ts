import { forbidden } from "./errors";
import type { Role, User } from "./user";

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
  "proposal.decide": ["manager", "finance"],
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (user: Pick<User, "role">, p: Permission) => (PERMISSIONS[p] as Role[]).includes(user.role);

export function requirePerm(user: User, p: Permission) {
  if (!can(user, p)) throw forbidden(`Your role (${user.role}) can't do this`);
}

/** Users tied to a branch only see and act on that branch; finance and admin see all branches. */
export function requireBranch(user: User, branchId: string) {
  if (user.branch_id && user.branch_id !== branchId) throw forbidden("That record belongs to another branch");
}

/** Warehouse operators only touch their own warehouse. */
export function requireWarehouse(user: User, warehouseId: string) {
  if (user.role === "warehouse" && user.warehouse_id !== warehouseId) throw forbidden("That stock belongs to another warehouse");
}

/** SQL fragment + params that limit rows to the user's branch (column is e.g. "po.branch_id"). */
export function branchFilter(user: User, column: string, params: unknown[]): string {
  if (!user.branch_id) return "TRUE";
  params.push(user.branch_id);
  return `${column} = $${params.length}`;
}
