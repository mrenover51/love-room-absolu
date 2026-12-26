"use client";
import { publicFetch } from "@/lib/public/fetch";

import { useEffect, useState } from "react";
import { BookingFlow } from "./booking-flow";
import type { PublicPricingConfig } from "@/lib/booking/types";
import type { Locale } from "@/lib/i18n/config";
import type { BookingMode } from "@/lib/booking/workflow-settings";

type Configuration = { pricingConfig: PublicPricingConfig; bookingMode: BookingMode };

// Only the public shell is static. Fetch live configuration when the form mounts.
export function ReservationEngine({ locale = "fr" }: { locale?: Locale }) {
  const [config, setConfig] = useState<Configuration | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function load() {
      try {
        const response = await publicFetch("/api/booking-config", controller.signal);
        if (!response.ok) throw new Error("BOOKING_CONFIG_UNAVAILABLE");
        const next = await response.json() as Configuration;
        if (!controller.signal.aborted) setConfig(next);
      } catch {
        if (!controller.signal.aborted) {
          if (++attempts < 3) retry = setTimeout(load, attempts * 5000);
          else setFailed(true);
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(retry); };
  }, []);
  if (failed) throw new Error("BOOKING_CONFIG_UNAVAILABLE");
  return config
    ? <BookingFlow {...config} locale={locale} />
    : <div className="h-[680px] animate-pulse rounded-3xl bg-[#121212]" />;
}
