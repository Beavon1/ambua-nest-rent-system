/** Shared DTOs for the platform-billing UI (mirrors the API routes). */

export interface PlatformInvoiceIntentSummary {
  reference: string;
  status: string;
  method: string;
  checkoutRequestId: string;
  phone: string;
  expiresAt: string;
  paidAt: string;
  createdAt: string;
}

export interface PlatformInvoice {
  id: string;
  reference: string;
  agencyId: string;
  kind: string;
  description: string;
  planTier: string;
  months: number;
  billingPeriod: string;
  amount: number;
  currency: string;
  status: string;
  dueAt: string;
  paidAt: string;
  receiptNumber: string;
  mpesaReceiptNumber: string;
  latestIntent: PlatformInvoiceIntentSummary | null;
}

export interface PlatformReceiptData {
  receiptNumber: string;
  invoiceReference: string;
  paymentReference: string;
  agencyName: string;
  agencySlug: string;
  kind: string;
  description: string;
  planTier: string;
  months: number;
  amount: number;
  currency: string;
  status: string;
  till: string;
  tillOwner: string;
  mpesaReceiptNumber: string;
  phone: string;
  paidAt: string;
  generatedAt: string;
}

export interface ReconciliationTransaction {
  id: string;
  mpesaReceiptNumber: string;
  agencyId: string | null;
  invoiceId: string | null;
  amount: number;
  phone: string;
  senderName: string;
  billRefNumber: string;
  businessShortCode: string;
  transactionType: string;
  transTime: string;
  matchStatus: string;
  matchReason: string;
  reconciledByName: string;
  reconciledAt: string;
  matchedBy: string;
  matchedAt: string;
  reconciliationNote: string;
  reversedAt: string;
  reversalReason: string;
  notes: string;
  createdAt: string;
  agencyName: string;
  candidateInvoices: Array<{
    id: string;
    reference: string;
    agencyName: string;
    amount: number;
    kind: string;
  }>;
}
