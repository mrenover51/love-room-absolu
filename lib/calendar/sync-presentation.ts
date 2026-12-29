export function individualSyncHttpStatus(result: {status: string; decision: string; suspicious?: boolean; protected?: number; conflicts?: number}) {
  if (result.status === "skipped") return 200;
  if (result.status !== "ok") return 502;
  return !result.suspicious && !result.protected && !result.conflicts ? 200 : 207;
}

export function skippedSyncMessage(decision?: string) {
  if (decision === "daily_fetch_limit") return "Quota quotidien atteint : aucun téléchargement effectué. Reprise au prochain jour UTC.";
  if (decision === "fetch_window_expired") return "Fenêtre de téléchargement expirée : aucun téléchargement effectué. Réessayez au nouveau jour UTC.";
  if (decision === "stale_snapshot_ignored") return "Instantané obsolète ignoré : les données plus récentes sont conservées.";
  return "Synchronisation ignorée : aucun changement appliqué.";
}
