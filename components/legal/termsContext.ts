'use client';

import type { TermsAcceptanceContext, TermsAcceptanceStatus, TermsPartyContext, TermsPurpose } from '@/api/legal';
import type { User } from '@/types';

type UserWithOrganization = User & {
  org_id?: string | null;
  organization_id?: string | null;
};

export function getTermsPartyContext(user: User | null | undefined): TermsPartyContext | null {
  if (!user) return null;

  const userWithOrganization = user as UserWithOrganization;
  const orgId = userWithOrganization.org_id || userWithOrganization.organization_id || undefined;
  const scope = user.company_name || orgId ? 'organization' : 'individual';

  return {
    scope,
    party_id: user.id,
    ...(orgId ? { org_id: orgId } : {}),
  };
}

export function isTermsGateEnforced() {
  return process.env.NEXT_PUBLIC_TERMS_GATE_ENFORCE === 'true';
}

/** Who signs a new acceptance recorded for this action. */
export const TERMS_PURPOSE_ACCEPTANCE_CONTEXT: Record<TermsPurpose, TermsAcceptanceContext> = {
  seller_publication: 'seller',
  seller_listing_create: 'seller',
  buyer_checkout: 'buyer',
  order_download: 'buyer',
  order_confirm_receipt: 'buyer',
  order_mark_delivered: 'seller',
};

/** True when the answer came from a server that evaluated the purpose, rather than the old scope query. */
export function isPurposeTermsStatus(status: TermsAcceptanceStatus): boolean {
  return typeof status.terms_required === 'boolean';
}
