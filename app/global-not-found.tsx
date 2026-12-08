import SiteDocument, { metadata as siteMetadata } from "@/components/layout/site-document";
import NotFound from "@/app/(site)/not-found";

export const metadata = { ...siteMetadata, robots: { index: false, follow: false } };

export default function GlobalNotFound() {
  return <SiteDocument><NotFound /></SiteDocument>;
}
