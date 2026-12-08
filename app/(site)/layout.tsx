import SiteDocument from "@/components/layout/site-document";
export { metadata } from "@/components/layout/site-document";
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return <SiteDocument>{children}</SiteDocument>;
}

// Public HTML can be regenerated; request-bound pages still opt out individually.
export const revalidate = 86400;
