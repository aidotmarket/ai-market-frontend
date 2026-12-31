import { notFound } from 'next/navigation';
import { agentPagesEnabled } from '@/lib/agent-pages';
import AgentInvites from './AgentInvites';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'AI agents',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default function AgentsPage() {
  if (!agentPagesEnabled()) notFound();
  return <AgentInvites />;
}
