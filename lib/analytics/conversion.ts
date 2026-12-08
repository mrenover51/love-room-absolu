import { queueAnalytics } from "./transport";
import { analyticsMetadata, analyticsPath, analyticsReferrer } from "./privacy";
export type ConversionEvent =
  | "language_selected"
  | "booking_started"
  | "date_selected"
  | "option_selected"
  | "checkout_started"
  | "booking_completed"
  | "reserve_click"
  | "calendar_open"
  | "contact_phone_click"
  | "contact_email_click"
  | "cro_sticky_cta_click"
  | "cro_popup_open"
  | "cro_quote_requested"
  | "cro_quote_available"
  | "booking_dates_selected"
  | "booking_step_view"
  | "booking_promo_applied"
  | "booking_request_started"
  | "booking_request_submitted"
  | "begin_checkout"
  | "checkout_redirect"
  | "purchase";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    plausible?: (
      event: string,
      options?: { props?: Record<string, string | number | boolean> },
    ) => void;
  }
}

export function trackConversion(
  event: ConversionEvent,
  properties: Record<string, string | number | boolean> = {},
) {
  if (typeof window === "undefined") return;
  let consent = false;
  try {
    consent = Boolean(
      JSON.parse(localStorage.getItem("absolu-consent") ?? "{}").analytics,
    );
  } catch {
    consent = false;
  }
  if (!consent) return;
  properties = analyticsMetadata(properties);
  const payload = { event, ...properties };
  window.dataLayer = window.dataLayer ?? [];
  window.dataLayer.push(payload);
  window.gtag?.("event", event, {...properties,page_location:location.origin+analyticsPath(location.pathname),page_referrer:analyticsReferrer(document.referrer)??""});
  window.plausible?.(event, { props: properties });
  queueAnalytics(event, {value: typeof properties.value === "number" ? properties.value : undefined, metadata:properties});
}
