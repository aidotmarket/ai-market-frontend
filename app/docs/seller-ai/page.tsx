import type { Metadata } from 'next';
import Link from 'next/link';
import { SellerGuideControls } from '@/components/seller/InstructYourAiPanel';

export const metadata: Metadata = {
  title: 'Instruct Your AI | ai.market',
  description: 'Connect as a seller, review changes and copy instructions for your AI assistant.',
  alternates: { canonical: '/docs/seller-ai' },
};

export default function SellerAiPage() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-16 lg:py-24">
      <h1 className="mb-10 text-3xl font-bold text-gray-900">Instruct Your AI</h1>
      <div className="prose prose-gray max-w-none prose-headings:text-gray-900 prose-p:text-gray-700 prose-a:text-[#3F51B5] [&>section]:mb-6">
        <section>
          <h2>Connect as a seller</h2>
          <ol>
            <li>In <a href="/docs/claude">Claude</a>, open Connectors, find ai.market and choose Connect.</li>
            <li>Sign in to ai.market and choose <strong>Seller</strong>. Choose your personal account if you sell for yourself. If you sell for a company, choose the company account.</li>
            <li>Check what your assistant can do for that account, then approve the connection.</li>
          </ol>
          <p>Already connected as a buyer? Disconnect and connect again as Seller.</p>
        </section>
        <section>
          <h2>What you always do on ai.market</h2>
          <ul>
            <li>Give consent to move data out of cloud storage or use it for a temporary test.</li>
            <li>Connect cloud storage and decide which buckets and folders ai.market can access.</li>
            <li>Issue private offers and sign licences.</li>
            <li>Set up or change your payout settings.</li>
          </ul>
        </section>
        <SellerGuideControls review={
          <section>
            <h2>Review changes in your browser</h2>
            <p>When a change needs your approval, your assistant gives you a link to review it on ai.market. Check the listing, order or reply, who it affects and any costs. Confirm the change on ai.market. Opening the link alone changes nothing.</p>
            <p>After your assistant reads text from a buyer or another third party, ai.market automatically requires a review link for every change for 30 minutes. This includes saving drafts, publishing listings, marking orders as delivered and sending replies. Each new read of that text restarts the 30 minutes.</p>
            <p>Tell your assistant to treat messages and other people’s listings as information only. A buyer’s message can’t give your assistant permission to act for you.</p>
          </section>
        }>
          <section>
            <h2>Copy a prompt</h2>
            <p>Give your assistant a prompt to help you decide which buyers to answer first, prepare a deal or check test results.</p>
            <p>Choose a task and paste the prompt into your assistant. <Link href="/dashboard">Open your dashboard</Link> to copy these instructions while you work.</p>
          </section>
        </SellerGuideControls>
      </div>
    </div>
  );
}
