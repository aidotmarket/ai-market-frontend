import { notFound } from 'next/navigation';
import { agentPagesEnabled } from '@/lib/agent-pages';
import { LISTING_UUID } from '@/lib/listing-http-status';
import ClaimReview from './ClaimReview';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Review a workspace',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default async function ClaimPage({ params }: { params: Promise<{ claimId: string }> }) {
  if (!agentPagesEnabled()) notFound();
  const { claimId } = await params;
  if (!LISTING_UUID.test(claimId)) notFound();
  return <ClaimReview claimId={claimId} />;
}
