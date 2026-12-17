"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { can, type Permission } from "@/lib/permissions";
import { getUser, setUser, type DemoUser } from "./api";
import { Assistant } from "./assistant";

const NAV: { href: string; label: string; perm?: Permission }[] = [
  { href: "/", label: "Desk" },
  { href: "/purchasing", label: "Purchasing", perm: "po.view" },
  { href: "/receiving", label: "Receiving", perm: "receipt.create" },
  { href: "/stock", label: "Stock", perm: "stock.view" },
  { href: "/sales", label: "Sales", perm: "so.view" },
  { href: "/payables", label: "Bills & Payments", perm: "bill.view" },
  { href: "/ledger", label: "Ledger", perm: "finance.view" },
  { href: "/reports", label: "Reports", perm: "report.view" },
  { href: "/admin", label: "Audit", perm: "audit.view" },
];

export function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [user, setU] = useState<DemoUser | null>(null);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const u = getUser();
    if (!u) router.replace("/login");
    else setU(u); // eslint-disable-line react-hooks/set-state-in-effect -- read once from localStorage after mount
  }, [router]);

  if (!user) return null;
  const items = NAV.filter((n) => !n.perm || can(user, n.perm));
  const scope = user.warehouse_id ?? (user.branch_id ? `${user.branch_id === "MUM" ? "Mumbai" : "Bengaluru"}` : "All branches");

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b-[3px] border-double border-ink">
        <div className="max-w-6xl mx-auto px-4 md:px-8 py-3 flex items-center gap-6">
          <Link href="/" className="text-2xl tracking-wide font-semibold">EnterpriseX</Link>
          <nav className="hidden lg:flex flex-wrap gap-x-4 font-sans text-sm" aria-label="Modules">
            {items.map((n) => (
              <Link key={n.href} href={n.href} className={`py-1 border-b-2 ${path === n.href ? "border-accent" : "border-transparent hover:border-rule-dark"}`}>{n.label}</Link>
            ))}
          </nav>
          <div className="ml-auto text-right font-sans text-xs leading-tight hidden sm:block">
            <div className="font-semibold text-sm">{user.name}</div>
            <div className="text-muted">{user.title} · {scope}</div>
          </div>
          <button className="btn ghost hidden sm:block" onClick={() => { setUser(null); router.push("/login"); }}>Switch user</button>
          <button className="btn ghost lg:hidden" aria-expanded={menu} aria-controls="mobile-nav" onClick={() => setMenu(!menu)}>Menu</button>
        </div>
        {menu && (
          <nav id="mobile-nav" className="lg:hidden border-t border-rule px-4 py-2 font-sans text-sm grid grid-cols-2 gap-1" aria-label="Modules">
            {items.map((n) => (
              <Link key={n.href} href={n.href} onClick={() => setMenu(false)} className={`py-1.5 ${path === n.href ? "text-accent font-semibold" : ""}`}>{n.label}</Link>
            ))}
            <button className="text-left py-1.5 text-credit sm:hidden" onClick={() => { setUser(null); router.push("/login"); }}>Switch user ({user.name})</button>
          </nav>
        )}
      </header>
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 md:px-8 py-6">{children}</main>
      <Assistant user={user} />
    </div>
  );
}
