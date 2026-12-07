import {Suspense} from "react";
import {SearchResults} from "@/components/search-results";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { Breadcrumb } from "@/components/seo/Breadcrumb";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Recherche | Absolu",
  description: "Recherchez rapidement une page, un équipement ou une information pratique du site Absolu pour préparer sereinement votre séjour romantique à Avize.",
  path: "/recherche",
  index: false,
});

export default function Search() {
  return <><Header /><main className="min-h-[80svh] bg-[#090909] px-5 pb-24 pt-36"><div className="mx-auto max-w-3xl"><Breadcrumb current="Recherche" /><h1 className="mt-10 font-heading text-5xl">Recherche</h1><Suspense><SearchResults /></Suspense></div></main><Footer /></>;
}
