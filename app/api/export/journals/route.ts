import { badRequest, handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import * as reports from "@/lib/services/reports";

const date = (v: string | null) => {
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest("Dates must look like 2026-12-01");
  return v ?? undefined;
};

/** GET /api/export/journals?from=YYYY-MM-DD&to=YYYY-MM-DD -> CSV */
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const csv = await reports.journalCsv(await currentUser(req), date(url.searchParams.get("from")), date(url.searchParams.get("to")));
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="journals.csv"' } });
});
