import { query } from "@/lib/db";
import { handle } from "@/lib/errors";

/** Accounts for the demo login page: the six main roles first. */
export const GET = handle(async () => ({
  items: await query(
    `SELECT u.id, u.name, u.title, u.role, u.branch_id, u.warehouse_id, u.approval_limit::float8 AS approval_limit
       FROM users u WHERE u.active
      ORDER BY (u.id IN ('asha', 'ravi', 'sana', 'neha', 'arjun', 'zoya')) DESC,
               array_position(ARRAY['procurement', 'manager', 'warehouse', 'sales', 'finance', 'admin'], u.role), u.name`,
  ),
}));
