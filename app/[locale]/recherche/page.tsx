import {Suspense} from "react";
import {LocalSearchResults} from "@/components/i18n/search-results";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { dictionaries, isLocale, locales } from "@/lib/i18n/config";
export const dynamicParams=false;export function generateStaticParams(){return locales.map(locale=>({locale}));}
export async function generateMetadata({params}:{params:Promise<{locale:string}>}):Promise<Metadata>{const{locale}=await params;if(!isLocale(locale))return{};const d=dictionaries[locale];return{title:`${d.search} | Absolu`,description:`${d.search} dans les guides, articles et réponses de Love Room Absolu en ${d.localeName}.`,alternates:{canonical:`https://love-room-absolu.fr/${locale}/recherche`},robots:{index:false,follow:true}};}
export default async function LocalSearch({params}:{params:Promise<{locale:string}>}){const {locale}=await params;if(!isLocale(locale))notFound();return <Suspense><LocalSearchResults locale={locale}/></Suspense>}
