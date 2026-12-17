import { forbidden } from "./errors";
import type { User } from "./user";

export { PERMISSIONS, can, type Permission } from "./permissions";
import { can, type Permission } from "./permissions";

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
