import type { Metadata } from 'next';
import Link from 'next/link';

const title = 'Accepting data and reporting a problem';

export const metadata: Metadata = {
  title,
  alternates: { canonical: '/legal/acceptance-and-disputes' },
};

export default function AcceptanceAndDisputesPage() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-16 lg:py-24">
      <h1 className="mb-6 text-3xl font-bold text-gray-900">{title}</h1>
      <div className="space-y-4 leading-7 text-gray-700 [&>h2]:pt-6 [&>h2]:text-xl [&>h2]:font-semibold [&>h2]:text-gray-900">
        <p>
          The <Link href="/legal/terms" className="text-[#3F51B5] underline">Terms and Conditions</Link> decide
          your rights. This summary adds no new rights.
        </p>

        <h2>Check the data after delivery</h2>
        <p>
          Check that the data matches the listing. The seller must not deliver a dataset that differs
          in any important way from the one described (Terms 9.2). ai.market never stores or hosts
          the data you buy.
        </p>
        <p>
          If the order page offers “Confirm Receipt”, use it after checking the data. If you do nothing
          and automatic confirmation is scheduled, the order is confirmed automatically, normally
          7 days after delivery.
        </p>

        <h2>Report a problem</h2>
        <p>
          If you find a problem, use “Report a problem” on the order page before you confirm,
          while the option is available. For Gateway files, check the problem window on the order page.
        </p>
        <p>
          For disputes about data quality, delivery or the licence, the buyer and seller must first
          try in good faith to resolve the issue directly with each other (Terms 12.1).
        </p>
        <p>
          ai.market does not decide the merits of the licence. It may process or contest card refunds
          and chargebacks through Stripe and hold or adjust the seller’s proceeds (Terms 12.2).
          A dispute may be recorded and may affect a quality score (Terms 12.3).
        </p>

        <h2>Seller payout holds</h2>
        <p>
          For standard Stripe payouts, the usual hold is 48 hours from confirmation. ai.market may
          hold the seller’s proceeds for up to 90 days while it reviews a refund, chargeback, dispute,
          fraud, sanctions or a legal matter (Terms 5.3).
        </p>
        <p>
          The 90 days give ai.market time to review the issue. Buyers do not get a 90-day right to a refund.
        </p>
      </div>
    </div>
  );
}
