"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { queueAnalytics } from "@/lib/analytics/transport";
const thresholds = [25, 50, 75, 100];
const send = queueAnalytics;
export function FirstPartyTracker() {
  const pathname = usePathname();
  useEffect(() => {
    send("page_view");
    const reached = new Set<number>();
    function scroll() {
      const max = document.documentElement.scrollHeight - innerHeight,
        depth = max <= 0 ? 100 : Math.round((scrollY / max) * 100);
      for (const threshold of thresholds)
        if (depth >= threshold && !reached.has(threshold)) {
          reached.add(threshold);
          send("scroll", { scrollDepth: threshold });
        }
    }
    function click(event: MouseEvent) {
      if (innerWidth < 1 || document.documentElement.scrollHeight < 1) return;
      const anchor = (event.target as Element | null)?.closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      const href = anchor?.getAttribute("href") ?? "";
      if (href.startsWith("/reservation"))
        send("reserve_click", { metadata: { destination: "/reservation" } });
      else if (href.startsWith("tel:")) send("contact_phone_click");
      else if (href.startsWith("mailto:")) send("contact_email_click");
      send("click", {
        x: Math.round((event.clientX / innerWidth) * 100),
        y: Math.min(
          100,
          Math.round(
            ((event.clientY + scrollY) /
              document.documentElement.scrollHeight) *
              100,
          ),
        ),
      });
    }
    addEventListener("scroll", scroll, { passive: true });
    addEventListener("click", click, { passive: true });
    return () => {
      removeEventListener("scroll", scroll);
      removeEventListener("click", click);
    };
  }, [pathname]);
  return null;
}
