"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  BedDouble,
  BrainCircuit,
  CalendarDays,
  CloudCog,
  CreditCard,
  FileSpreadsheet,
  Gift,
  Inbox,
  LayoutDashboard,
  PackagePlus,
  Settings,
  TrendingUp,
  Users,
} from "lucide-react";

const items = [
  ["Dashboard", "/admin", LayoutDashboard],
  ["Assistant IA", "/admin/assistant", BrainCircuit],
  ["Réservations", "/admin/reservations", BedDouble],
  ["Demandes", "/admin/demandes-reservation", Inbox],
  ["Calendrier", "/admin/calendrier", CalendarDays],
  ["Clients", "/admin/clients", Users],
  ["Paiements", "/admin/paiements", CreditCard],
  ["Tarifs", "/admin/tarifs", TrendingUp],
  ["Options & Extras", "/admin/options", PackagePlus],
  ["Bons cadeaux", "/admin/bons-cadeaux", Gift],
  ["Statistiques", "/admin/statistiques", BarChart3],
  ["Rapports", "/admin/rapports", FileSpreadsheet],
  ["Synchronisation", "/admin/synchronisation", CloudCog],
  ["Paramètres", "/admin/parametres", Settings],
] as const;
export function AdminSidebar() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navigation administration"
      className="flex gap-2 overflow-x-auto border-b border-white/10 p-3 pb-4 lg:min-h-[calc(100svh-76px)] lg:flex-col lg:border-r lg:border-b-0 lg:p-5"
    >
      {items.map(([label, href, Icon]) => {
        const active =
          href === "/admin"
            ? pathname === href
            : href === "/admin/parametres"
              ? pathname.startsWith(href)
              : pathname.startsWith(href);
        return (
          <Link prefetch={false}             key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-11 shrink-0 items-center gap-3 rounded-xl px-4 py-3 text-sm transition ${active ? "bg-[#C9A86A]/15 text-[#E5C98E] ring-1 ring-[#C9A86A]/30" : "text-white/55 hover:bg-white/5 hover:text-white"}`}
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
