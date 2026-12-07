"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {analyticsPath,analyticsReferrer,analyticsMetadata} from "@/lib/analytics/privacy";
import { localeFromPathname, localizedPath } from "@/lib/i18n/routing";
import { getUiDictionary } from "@/lib/i18n/ui";

type Consent = { analytics: boolean; marketing: boolean; preferences: boolean };
const empty: Consent = {
  analytics: false,
  marketing: false,
  preferences: false,
};

function loadScript(src: string, id: string) {
  if (document.getElementById(id)) return;
  const script = document.createElement("script");
  script.id = id;
  script.src = src;
  script.async = true;
  document.head.appendChild(script);
}

export function ConsentManager() {
  const pathname = usePathname();
  const locale = localeFromPathname(pathname) ?? "fr";
  const labels = getUiDictionary(locale).cookies;
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(empty);

  function apply(value: Consent) {
    setSettings(value);
    localStorage.setItem("absolu-consent", JSON.stringify(value));
    const gaId=process.env.NEXT_PUBLIC_GA_ID;
    if(gaId) (window as unknown as Record<string,unknown>)[`ga-disable-${gaId}`]=!value.analytics || /\/(?:mon-sejour|admin)(?:\/|$)|\/reservation\/(?:succes|confirmation)/.test(location.pathname);
    if (value.analytics) {
      const ga = process.env.NEXT_PUBLIC_GA_ID;
      const plausible = process.env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN;
      if (ga) {
        window.dataLayer = window.dataLayer ?? [];
        window.gtag =
          window.gtag ??
          function gtag(...args: unknown[]) {
            window.dataLayer?.push(args);
          };
        window.gtag("js", new Date());
        window.gtag("set", {page_location:location.origin+analyticsPath(location.pathname),page_referrer:analyticsReferrer(document.referrer)??"",send_page_view:false});
        window.gtag("config", ga, { anonymize_ip: true,send_page_view:false,allow_google_signals:false });
        loadScript(
          `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga)}`,
          "absolu-ga",
        );
      }
      if (plausible) window.plausible=(event,options)=>{
        let allowed=false;try{allowed=Boolean(JSON.parse(localStorage.getItem("absolu-consent")??"{}").analytics)}catch{}
        if(!allowed)return;
        void fetch("https://plausible.io/api/event",{method:"POST",headers:{"content-type":"application/json"},referrerPolicy:"no-referrer",keepalive:true,body:JSON.stringify({name:event,url:location.origin+analyticsPath(location.pathname),domain:plausible,referrer:analyticsReferrer(document.referrer),props:analyticsMetadata(options?.props)})}).catch(()=>undefined);
      };
    }
    if (value.marketing && process.env.NEXT_PUBLIC_META_PIXEL_ID) {
      loadScript(
        "https://connect.facebook.net/en_US/fbevents.js",
        "absolu-meta",
      );
    }
    setOpen(false);
  }

  useEffect(() => {
    queueMicrotask(() => {
      const stored = localStorage.getItem("absolu-consent");
      if (!stored) {
        setOpen(true);
        return;
      }
      try {
        apply(JSON.parse(stored) as Consent);
      } catch {
        localStorage.removeItem("absolu-consent");
        setOpen(true);
      }
    });
  }, []);

  useEffect(()=>{
    const ga=process.env.NEXT_PUBLIC_GA_ID;
    const sensitive=/\/(?:mon-sejour|admin)(?:\/|$)|\/reservation\/(?:succes|confirmation)/.test(pathname);
    if(ga) (window as unknown as Record<string,unknown>)[`ga-disable-${ga}`]=!settings.analytics||sensitive;
    if(settings.analytics){
      window.gtag?.("set",{page_location:location.origin+analyticsPath(pathname),page_referrer:analyticsReferrer(document.referrer)??""});
      if(!sensitive)window.gtag?.("event","page_view",{page_location:location.origin+analyticsPath(pathname),page_referrer:analyticsReferrer(document.referrer)??""});
      window.plausible?.("pageview");
    }
  },[pathname,settings.analytics]);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-3 left-3 z-40 rounded-full border border-white/15 bg-black/80 px-3 py-2 text-[.65rem] text-white/50 backdrop-blur"
      >
        {labels.button}
      </button>
    );
  }

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-title"
      className="fixed inset-x-3 bottom-3 z-[80] mx-auto max-w-3xl rounded-2xl border border-[#C9A86A]/30 bg-[#121212] p-5 text-[#F6F2EC] shadow-2xl"
    >
      <h2 id="consent-title" className="font-heading text-2xl">
        {labels.title}
      </h2>
      <p className="mt-2 text-sm leading-6 text-white/55">
        {labels.body}{" "}
        <a
          href={locale === "fr" ? "/cookies" : localizedPath(locale, "privacy")}
          aria-label={`${labels.title} ${labels.learn}`}
          className="text-[#C9A86A] underline underline-offset-4"
        >
          {labels.learn}
          <span className="sr-only"> — {labels.title}</span>
        </a>
        .
      </p>
      <div className="mt-4 flex flex-wrap gap-4 text-sm">
        {(["analytics", "marketing", "preferences"] as const).map((key) => (
          <label key={key} className="flex gap-2">
            <input
              type="checkbox"
              checked={settings[key]}
              onChange={(event) =>
                setSettings({ ...settings, [key]: event.target.checked })
              }
            />
            {key === "analytics"
              ? labels.analytics
              : key === "marketing"
                ? labels.marketing
                : labels.preferences}
          </label>
        ))}
      </div>
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => apply(empty)}
          className="min-h-11 border border-white/20 px-4"
        >
          {labels.reject}
        </button>
        <button
          type="button"
          onClick={() => apply(settings)}
          className="min-h-11 border border-[#C9A86A]/50 px-4"
        >
          {labels.save}
        </button>
        <button
          type="button"
          onClick={() =>
            apply({ analytics: true, marketing: true, preferences: true })
          }
          className="min-h-11 bg-[#C9A86A] px-4 font-semibold text-black"
        >
          {labels.accept}
        </button>
      </div>
    </section>
  );
}
