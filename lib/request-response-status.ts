const RESPONSE_STATUS_LABELS: Record<string, string> = {
  submitted: 'Submitted',
  under_review: 'Under review',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

export function responseStatusLabel(status: string): string {
  const known = RESPONSE_STATUS_LABELS[status];
  if (known) return known;
  const words = status.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Unknown';
}

export function formatQuotePrice(price: number | string | null | undefined): string | null {
  if (price == null || price === '') return null;
  const value = Number(price);
  if (!Number.isFinite(value)) return null;
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}
