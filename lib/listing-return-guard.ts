// Own one guard per mounted listing page, above replaceable purchase children.
// A fresh page visit gets a fresh guard. Existing purchase and confirmation checks still apply.
export function createListingReturnGuard() {
  const outstanding = new Set<string>();

  return {
    requireReturn(buyerId: string, listingId: string) {
      outstanding.add(JSON.stringify([buyerId, listingId]));
    },
    isReturnRequired(buyerId: string, listingId: string) {
      return outstanding.has(JSON.stringify([buyerId, listingId]));
    },
  };
}
