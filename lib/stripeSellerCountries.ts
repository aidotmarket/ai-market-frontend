// General, public-safe copy about where Stripe can pay sellers. Seller pages and
// public pages share these constants so the two can never differ. Nothing here is
// about a particular seller; seller-only country data lives elsewhere.
export const STRIPE_SELLER_COUNTRIES =
  'the US, Canada, the UK, Switzerland, Norway, Liechtenstein, Australia, Singapore and the European Union';

export const STRIPE_PAYS_SELLERS = `Stripe pays sellers in ${STRIPE_SELLER_COUNTRIES}.`;

// A request is not an approval: promise nothing beyond the request itself.
export const PUBLIC_PAYOUT_COUNTRIES = `${STRIPE_PAYS_SELLERS} Sellers elsewhere can request an international payout.`;
