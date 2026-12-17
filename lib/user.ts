import { query } from "./db";
import { AppError, unauthorized } from "./errors";

export type Role = "procurement" | "warehouse" | "sales" | "finance" | "manager" | "admin";
export type User = {
  id: string;
  name: string;
  role: Role;
  branch_id: string | null;
  warehouse_id: string | null;
  approval_limit: number;
};

export async function currentUser(req: Request): Promise<User> {
  const id = req.headers.get("x-demo-user");
  if (!id) throw unauthorized();
  const [user] = await query<User>(
    "SELECT id, name, role, branch_id, warehouse_id, approval_limit::float8 AS approval_limit FROM users WHERE id = $1 AND active",
    [id],
  );
  if (!user) throw new AppError(401, "UNKNOWN_USER", "Unknown user");
  return user;
}
