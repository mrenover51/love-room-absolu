"use client";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
const pages = [["La Suite", "/la-suite"], ["Galerie", "/galerie"], ["Équipements", "/equipements"], ["Réservation", "/reservation"], ["Contact", "/contact"], ["FAQ", "/faq"]];


export function SearchResults(){
 const q=useSearchParams().get("q")?.trim().toLocaleLowerCase("fr")??"";
 const results=q?pages.filter(([label])=>label.toLocaleLowerCase("fr").includes(q)):pages;
 return <><form className="mt-8 flex gap-3"><label htmlFor="q" className="sr-only">Votre recherche</label><input id="q" name="q" defaultValue={q} className="min-h-12 flex-1 border border-white/15 bg-[#121212] px-4" /><button className="bg-[#C9A86A] px-5 text-black">Rechercher</button></form><ul className="mt-8 space-y-3">{results.map(([label, href]) => <li key={href}><Link href={href} className="block border-b border-white/10 py-4 text-xl hover:text-[#C9A86A]">{label}</Link></li>)}</ul></>;
}
