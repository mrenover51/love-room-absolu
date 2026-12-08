import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isLocale, locales } from "@/lib/i18n/config";
import SiteDocument, { metadata as siteMetadata } from "@/components/layout/site-document";
export const revalidate = 86400;
export const dynamicParams=false;export function generateStaticParams(){return locales.map(locale=>({locale}));}
export async function generateMetadata({params}:{params:Promise<{locale:string}>}):Promise<Metadata>{const {locale}=await params;if(!isLocale(locale))return{};return{...siteMetadata,other:{"content-language":locale}};}
export default async function LocaleLayout({children,params}:{children:React.ReactNode;params:Promise<{locale:string}>}){const {locale}=await params;if(!isLocale(locale))notFound();return <SiteDocument locale={locale}>{children}</SiteDocument>}
