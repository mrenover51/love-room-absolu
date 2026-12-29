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

export function simpleReconciliationMessage(decision?: string | null) {
  switch (decision) {
    case "snapshot_accepted": return "Occupations externes actualisées";
    case "empty_snapshot_review": return "Flux vide : occupations précédentes conservées";
    case "technical_variation_review": return "Retrait technique important : preuve et décision requises";
    case "independent_snapshot_pending": return "Retrait technique en attente d’un second constat quotidien indépendant";
    case "external_reservation_review": return "Réservation externe absente ou déplacée : occupation conservée";
    case "reservation_overlap_review": return "Chevauchement de réservations à vérifier : occupations conservées";
    case "owner_decision_conflict": return "Événement incompatible avec une décision manuelle : protection conservée";
    default: return null;
  }
}
