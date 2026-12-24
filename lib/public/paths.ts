import { isLocale } from "@/lib/i18n/config";
export function isCroExcludedPath(pathname: string): boolean {
  const first = pathname.split("/")[1];
  const path = isLocale(first) ? pathname.slice(first.length + 1) || "/" : pathname;
  return pathname.startsWith("/admin") || path === "/reservation" ||
    path.startsWith("/reservation/") || path === "/maintenance";
}
