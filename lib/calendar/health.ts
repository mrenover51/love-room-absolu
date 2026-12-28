export type CalendarHealth = {
  status: string;
  suspicious_snapshot?: boolean;
  reconciliation_blocked?: boolean;
  protected_count?: number;
};

export function calendarHealthLabel(source: CalendarHealth) {
  if (source.status === "error") return "Erreur de synchronisation";
  if (source.reconciliation_blocked || (source.protected_count ?? 0) > 0) return "Réconciliation bloquée";
  if (source.suspicious_snapshot) return "Synchronisation suspecte";
  return source.status === "ok" ? "Synchronisation réussie" : "À configurer";
}

export function isHealthySync(result: {status: string; suspicious?: boolean; protected?: number; conflicts?: number}) {
  return result.status === "ok" && result.suspicious === false && result.protected === 0 && result.conflicts === 0;
}
