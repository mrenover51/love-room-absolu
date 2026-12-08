import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${isDev ? "'unsafe-eval'" : ""} https://www.googletagmanager.com https://plausible.io https://connect.facebook.net`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://www.facebook.com https://*.supabase.co https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com https://www.google-analytics.com https://plausible.io https://www.facebook.com https://nominatim.openstreetmap.org",
  "frame-src https://js.stripe.com https://hooks.stripe.com https://www.youtube-nocookie.com https://player.vimeo.com https://www.google.com/maps https://www.google.com/maps/",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://checkout.stripe.com",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: csp,
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin",
  },
  {
    key: "Permissions-Policy",
    value:
      'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.stripe.com"), browsing-topics=()',
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "Cross-Origin-Opener-Policy",
    value: "same-origin-allow-popups",
  },
];

if (!isDev) {
  securityHeaders.push({
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  });

  securityHeaders.push({
    key: "X-DNS-Prefetch-Control",
    value: "off",
  });

  securityHeaders.push({
    key: "Origin-Agent-Cluster",
    value: "?1",
  });
}

const nextConfig: NextConfig = {
  experimental: { globalNotFound: true },
  compress: true,
  outputFileTracingRoot: process.cwd(),
  poweredByHeader: false,
  trailingSlash: false,

  images: {
    formats: ["image/avif", "image/webp"],
    qualities: [75, 90],
    deviceSizes: [360, 640, 750, 828, 1080, 1200, 1440, 1920],
    imageSizes: [32, 48, 64, 96, 128, 256, 384],
    minimumCacheTTL: 2678400,
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co" },
      { protocol: "https", hostname: "**.googleusercontent.com" },
    ],
  },

  async headers() {
    return [
      {
        source: "/images/optimized/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      {
        // HTTP loopback has no TLS listener. Keep the production HTTPS policy
        // everywhere else, including Vercel previews and custom domains.
        source: "/(.*)",
        has: [{ type: "host", value: "(?:localhost|127\\.0\\.0\\.1)" }],
        headers: [{ key: "Content-Security-Policy", value: csp.replace("; upgrade-insecure-requests", "") }],
      },
    ];
  },
  async redirects() {
    return [
      { source: "/", destination: "/fr", permanent: true },
      { source: "/la-suite", destination: "/fr/la-suite", permanent: true },
      { source: "/reservation", destination: "/fr/reservation", permanent: true },
      { source: "/equipements", destination: "/fr/equipements", permanent: true },
      { source: "/balneo", destination: "/fr/balneo", permanent: true },
      { source: "/sauna", destination: "/fr/sauna", permanent: true },
      { source: "/faq", destination: "/fr/faq", permanent: true },
      { source: "/contact", destination: "/fr/contact", permanent: true },
      { source: "/conditions", destination: "/fr/conditions", permanent: true },
      { source: "/politique-confidentialite", destination: "/fr/politique-confidentialite", permanent: true },
      {
        source: "/confidentialite",
        destination: "/fr/politique-confidentialite",
        permanent: true,
      },
      {
        source: "/conditions-reservation",
        destination: "/fr/conditions",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
