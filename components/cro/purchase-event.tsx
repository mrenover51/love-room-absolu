"use client";

import { useEffect } from "react";
import { trackConversion } from "@/lib/analytics/conversion";

export function PurchaseEvent({
  reference,
  amount,
}: {
  reference: string;
  amount: number;
}) {
  useEffect(() => {
    const key = `absolu-purchase-${reference}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "tracked");
    const anonymousKey=`absolu-anonymous-purchase-${reference}`;
    const transactionId=sessionStorage.getItem(anonymousKey)??`anon-${crypto.randomUUID()}`;
    sessionStorage.setItem(anonymousKey,transactionId);
    trackConversion("purchase", {
      transaction_id: transactionId,
      value: amount / 100,
      currency: "EUR",
    });
  }, [amount, reference]);
  return null;
}
