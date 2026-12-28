"use client";
import { publicFetch } from "@/lib/public/fetch";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { BOOKING_CONFIG } from "@/lib/booking/constants";
import { dateRangesOverlap, nightsBetween } from "@/lib/booking/date-utils";
import {
  minimumArrivalDate,
  parisTodayIso,
} from "@/lib/booking/minimum-advance-days";
import type { DateRange } from "@/lib/booking/types";
import { AvailabilityLegend } from "./availability-legend";
import type { Locale } from "@/lib/i18n/config";
import { bookingCopy, intlLocale } from "@/lib/i18n/booking";
const localIso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const syncNotice: Record<Locale,string> = {
  fr:"Certaines disponibilités nécessitent une confirmation. Contactez-nous avant de réserver.",
  en:"Some availability needs confirmation. Please contact us before booking.",
  de:"Einige Verfügbarkeiten müssen bestätigt werden. Bitte kontaktieren Sie uns vor der Buchung.",
  nl:"Sommige beschikbaarheid moet worden bevestigd. Neem vóór het boeken contact met ons op.",
  it:"Alcune disponibilità richiedono conferma. Contattaci prima di prenotare.",
  es:"Algunas disponibilidades necesitan confirmación. Contáctanos antes de reservar.",
  pt:"Algumas disponibilidades precisam de confirmação. Contacte-nos antes de reservar.",
};
export function DateRangePicker({
  checkIn,
  checkOut,
  minimumAdvanceDays,
  minimumNights,
  maximumNights,
  locale = "fr",
  onChange,
}: {
  checkIn: string;
  checkOut: string;
  minimumAdvanceDays: number;
  minimumNights: number;
  maximumNights: number;
  locale?: Locale;
  onChange: (start: string, end: string) => void;
}) {
  const copy = bookingCopy(locale), dateLocale = intlLocale[locale];
  const today = parisTodayIso(),
    [parisYear, parisMonth] = today.split("-").map(Number),
    firstAllowedMonth = new Date(parisYear, parisMonth - 1, 1),
    lastAllowedMonth = new Date(
      parisYear,
      parisMonth - 1 + BOOKING_CONFIG.availabilityMonths,
      1,
    );
  const [month, setMonth] = useState(firstAllowedMonth),
    [ranges, setRanges] = useState<DateRange[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const [syncWarning,setSyncWarning] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    queueMicrotask(() => { if (active) { setLoading(true); setError(""); } });
    const from = parisTodayIso(),
      to = localIso(
        new Date(
          parisYear,
          parisMonth - 1 + BOOKING_CONFIG.availabilityMonths + 1,
          0,
        ),
      );
    publicFetch(`/api/availability?from=${from}&to=${to}`, controller.signal)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => { if (active) { setRanges(data.ranges); setSyncWarning(data.externalCalendarWarning === true); } })
      .catch(() => { if (active) setError(copy.calendar.loadError); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [copy.calendar.loadError, parisMonth, parisYear]);
  const monthDays = (displayMonth: Date) => {
    const first = new Date(
        displayMonth.getFullYear(),
        displayMonth.getMonth(),
        1,
      ),
      last = new Date(
        displayMonth.getFullYear(),
        displayMonth.getMonth() + 1,
        0,
      ),
      offset = (first.getDay() + 6) % 7;
    return [
      ...Array(offset).fill(null),
      ...Array.from(
        { length: last.getDate() },
        (_, index) =>
          new Date(
            displayMonth.getFullYear(),
            displayMonth.getMonth(),
            index + 1,
          ),
      ),
    ];
  };
  const unavailable = (date: string) =>
    ranges.some((range) => date >= range.start && date < range.end);
  function choose(value: string) {
    setError("");
    if (!checkIn || checkOut || value <= checkIn) {
      onChange(value, "");
      return;
    }
    const nights = nightsBetween(checkIn, value);
    if (nights < minimumNights) {
      setError(copy.calendar.minimum(minimumNights));
      return;
    }
    if (nights > maximumNights) {
      setError(copy.calendar.maximum(maximumNights));
      return;
    }
    if (
      ranges.some((range) =>
        dateRangesOverlap(checkIn, value, range.start, range.end),
      )
    ) {
      setError(copy.calendar.overlap);
      return;
    }
    onChange(checkIn, value);
  }
  const firstArrival = minimumArrivalDate(minimumAdvanceDays, today);
  return (
    <section aria-labelledby="calendar-title" aria-busy={loading}>
      {syncWarning && <p role="status" className="mb-4 rounded-lg border border-amber-300/30 bg-amber-950/30 p-3 text-sm text-amber-100">{syncNotice[locale]}</p>}
      <div className="mb-6 flex items-center justify-between">
        <button
          type="button"
          onClick={() =>
            setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))
          }
          disabled={month <= firstAllowedMonth}
          className="grid size-11 place-items-center disabled:opacity-25"
          aria-label={copy.calendar.previous}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <h3
          id="calendar-title"
          className="font-heading text-2xl"
          aria-live="polite"
        >
          {copy.calendar.title}
        </h3>
        <button
          type="button"
          onClick={() =>
            setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))
          }
          disabled={month >= lastAllowedMonth}
          className="grid size-11 place-items-center disabled:opacity-25"
          aria-label={copy.calendar.next}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      <div className="grid items-start gap-8 md:grid-cols-2">
        {[month, new Date(month.getFullYear(), month.getMonth() + 1, 1)].map(
          (displayMonth, monthIndex) => {
            const days = monthDays(displayMonth);
            return (
            <div
              key={`${displayMonth.toISOString()}-${monthIndex}`}
              className={monthIndex === 1 ? "hidden md:block" : "min-w-0"}
            >
              <h4 className="mb-5 text-center font-heading text-2xl capitalize">
                {new Intl.DateTimeFormat(dateLocale, {
                  month: "long",
                  year: "numeric",
                }).format(displayMonth)}
              </h4>
              <div
                className="text-center"
                role="table"
                aria-label={new Intl.DateTimeFormat(dateLocale, {
                  month: "long",
                  year: "numeric",
                }).format(displayMonth)}
              >
                <div role="row" className="grid grid-cols-7">
                  {copy.calendar.weekdays.map((label, keyIndex) => (
                    <span
                      role="columnheader"
                      key={`${label}-${keyIndex}`}
                      className="pb-3 text-[.65rem] uppercase tracking-wider text-white/40"
                    >
                      {label}
                    </span>
                  ))}
                </div>
                {Array.from({ length: Math.ceil(days.length / 7) }, (_, weekIndex) => (
                  <div role="row" className="grid grid-cols-7" key={`week-${weekIndex}`}>
                    {days.slice(weekIndex * 7, weekIndex * 7 + 7).map((date, index) => {
                      if (date === null) return <span key={`empty-${index}`} role="cell" />;
                      const value = localIso(date),
                        blocked = unavailable(value),
                        selected = value === checkIn || value === checkOut,
                        inRange = Boolean(
                          checkIn &&
                          checkOut &&
                          value > checkIn &&
                          value < checkOut,
                        ),
                        tooSoon = value < firstArrival;
                      return (
                        <div role="cell" key={`${value}-${index}`}>
                          <button
                            type="button"
                            onClick={() => choose(value)}
                            disabled={blocked || tooSoon || loading}
                            aria-disabled={blocked || tooSoon || loading}
                            aria-label={`${date.toLocaleDateString(dateLocale, { dateStyle: "full" })}${blocked ? `, ${copy.calendar.unavailable}` : selected ? `, ${copy.calendar.selected}` : inRange ? `, ${copy.calendar.inRange}` : ""}`}
                            aria-pressed={selected || inRange}
                            className={`min-h-11 w-full border border-transparent text-sm transition-colors disabled:cursor-not-allowed sm:aspect-square ${blocked || tooSoon ? "bg-white/[.035] text-white/20" : selected ? "bg-[#C9A86A] text-black" : inRange ? "bg-[#C9A86A]/15 text-white" : value === today ? "border-[#C9A86A]/45 text-[#E8CC91]" : "hover:border-[#C9A86A]/50"}`}
                          >
                            {date.getDate()}
                            <span className="sr-only">
                              {blocked ? ` ${copy.calendar.unavailable}` : ` ${copy.calendar.available}`}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
            );
          },
        )}
      </div>
      <div className="mt-6">
        <AvailabilityLegend locale={locale} />
      </div>
      {checkIn && (
        <p className="mt-5 text-sm text-white/65" aria-live="polite">
          {copy.calendar.arrival} :{" "}
          <strong>
            {new Date(`${checkIn}T12:00:00`).toLocaleDateString(dateLocale)}
          </strong>
          {checkOut && (
            <>
              {" "}
              — {copy.calendar.departure} :{" "}
              <strong>
                {new Date(`${checkOut}T12:00:00`).toLocaleDateString(dateLocale)}
              </strong>{" "}
              — {copy.calendar.nights(nightsBetween(checkIn, checkOut))}
            </>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      )}
    </section>
  );
}
