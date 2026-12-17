"use client";

import { useRouter } from "next/navigation";
import { inr0, setUser, useData, type DemoUser } from "@/components/api";
import { Loading } from "@/components/ui";

const ROLE_NOTE: Record<string, string> = {
  procurement: "Raises purchase orders, checks vendor prices, drafts reorders.",
  manager: "Approves purchase orders up to a limit for one branch.",
  warehouse: "Receives goods and ships orders for one warehouse.",
  sales: "Creates and confirms customer orders.",
  finance: "Bills, payments, receipts, ledger and period close.",
  admin: "Audit trail, outbox, period reopen, reports.",
};

export default function Login() {
  const router = useRouter();
  const { data, error } = useData<{ items: DemoUser[] }>("/api/demo-users");

  function pick(u: DemoUser) {
    setUser(u);
    router.push("/");
  }

  return (
    <main className="max-w-5xl mx-auto px-4 md:px-8 py-10">
      <div className="border-b-[3px] border-double border-ink pb-3 mb-6">
        <h1 className="text-4xl tracking-wide">EnterpriseX</h1>
        <p className="italic text-muted">Purchasing, stock, sales and accounts kept in one set of books.</p>
      </div>
      <h2 className="section !mt-0">Sign in as</h2>
      {!data ? <Loading error={error} /> : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-0 sheet">
          {data.items.map((u) => (
            <button key={u.id} onClick={() => pick(u)}
              className="text-left p-4 border-b border-r border-rule hover:bg-[#f3ecdd] focus-visible:outline-2 focus-visible:outline-accent">
              <div className="text-lg">{u.name}</div>
              <div className="label">{u.title} · {u.warehouse_id ?? u.branch_id ?? "All branches"}</div>
              <div className="font-sans text-sm text-muted mt-1">{ROLE_NOTE[u.role]}</div>
              {u.approval_limit > 0 && <div className="font-sans text-xs mt-1">Approval limit <span className="num">{inr0(u.approval_limit)}</span></div>}
            </button>
          ))}
        </div>
      )}
      <p className="font-sans text-xs text-muted mt-4">Demo accounts: pick anyone to see their desk. Every rule is enforced on the server for the chosen role.</p>
    </main>
  );
}
