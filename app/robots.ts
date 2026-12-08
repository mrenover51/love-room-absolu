import type { MetadataRoute } from "next";

import { siteConfig } from "@/lib/site-config";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin/", "/api/", "/maintenance", "/offline", "/recherche", "/*/recherche", "/*/reservation/succes", "/mon-sejour/", "/blog/recherche", "/reservation/confirmation", "/reservation/succes", "/reservation/annulee", "/reservation/indisponible", "/bons-cadeaux/confirmation", "/bons-cadeaux/verification"],
    },
    sitemap: `${siteConfig.url}/sitemap.xml`,
    host: siteConfig.url,
  };
}
