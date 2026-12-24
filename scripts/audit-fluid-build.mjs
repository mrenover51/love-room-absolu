import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const manifest = JSON.parse(readFileSync(".next/prerender-manifest.json", "utf8"));
const paths = JSON.parse(readFileSync(".next/app-path-routes-manifest.json", "utf8"));
const before = JSON.parse(readFileSync("reports/fluid-before.json", "utf8"));
const routeNames = Object.values(paths);
const staticRoutes = Object.keys(manifest.routes);
const previousPatterns = execFileSync("git", ["ls-files", "app"], { encoding: "utf8" }).trim().split(/\r?\n/)
  .filter(file => /(?:^|\/)(page\.tsx|route\.ts)$/.test(file))
  // Route groups belong to the filesystem, never to public URL patterns.
  .map(file => ("/" + file.replace(/^app\//, "").replace(/(?:^|\/)(page\.tsx|route\.ts)$/, "")).replace(/\/\([^/]+\)/g, "") || "/");
const removedPatterns = previousPatterns.filter(route => !routeNames.includes(route));
assert.deepEqual(removedPatterns, [], "Existing URL patterns removed");
const locales = ["fr", "en", "de", "nl", "it", "es", "pt"];
for (const locale of locales) {
  for (const route of [`/${locale}`, `/${locale}/reservation`]) {
    assert.ok(manifest.routes[route], `Route must be prerendered: ${route}`);
    const html = readFileSync(`.next/server/app${route}.html`, "utf8");
    assert.match(html, new RegExp(`<html lang="${locale}"`));
    assert.ok(!html.includes("http://localhost:3000"), `Local metadata URL: ${route}`);
    assert.match(html, /rel="canonical"/);
  }
}
const families = ["/blog/", "/equipements/", "/love-room/", "/restaurants/"];
const counts = Object.fromEntries(families.map(prefix => [prefix, staticRoutes.filter(r => r.startsWith(prefix)).length]));
for (const [family, count] of Object.entries(counts)) assert.ok(count > 0, `Missing SSG: ${family}`);
assert.ok(!staticRoutes.some(r => /^\/(admin|mon-sejour|api)(\/|$)/.test(r)), "Private or live routes must not be prerendered");
assert.ok(!staticRoutes.some(r => /\/reservation\/(succes|confirmation)$/.test(r)), "Private confirmation cached");
const summary = {
  next: JSON.parse(readFileSync("node_modules/next/package.json","utf8")).version, cacheComponents: false,
  baselinePrerenderedUrls: before.routes.length,
  baselineNote: "Manifest du build local présent avant modifications ; pas une mesure de production Vercel.",
  prerenderedUrls: staticRoutes.length, families: counts,
  removedUrlPatterns: removedPatterns,
  prioritizedPatterns: Object.fromEntries(["/[locale]", "/[locale]/[section]", "/[locale]/reservation", "/blog/[slug]", "/equipements/[equipement]", "/love-room/[ville]", "/restaurants/[restaurant]"].map(pattern => [pattern, Object.values(manifest.routes).filter(route => route.srcRoute === pattern).length])),
  dynamicPatternsWithISR: Object.keys(manifest.dynamicRoutes),
  routes: staticRoutes.map(route => ({ route, revalidate: manifest.routes[route].initialRevalidateSeconds })),
  routePatterns: routeNames,
};
writeFileSync("reports/fluid-after.json", JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ baselinePrerenderedUrls: summary.baselinePrerenderedUrls, prerenderedUrls: summary.prerenderedUrls, families: counts }));
