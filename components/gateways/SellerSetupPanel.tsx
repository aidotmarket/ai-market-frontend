import Link from 'next/link';
import { SELLER_SETUP_STEP_ACTIONS } from '@/lib/seller-setup-steps';

const steps: Record<string, { label: string; href: string }> = SELLER_SETUP_STEP_ACTIONS;

export default function SellerSetupPanel({ missingSteps }: { missingSteps: string[] }) {
  return <section id="gateway-seller-setup" aria-label="Seller setup" className="space-y-3 rounded border bg-white p-4">
    <p>Finish your seller account setup before connecting a gateway.</p>
    <ul className="space-y-2">
      {missingSteps.map((step, index) => {
        const item = Object.hasOwn(steps, step) ? steps[step] : undefined;
        return <li key={`${step}-${index}`}>{item
          ? <Link className="text-indigo-700 underline" href={item.href}>{item.label}</Link>
          : <Link className="text-indigo-700 underline" href="/dashboard">Review seller setup</Link>}</li>;
      })}
    </ul>
    {missingSteps.length === 0 && <Link className="text-indigo-700 underline" href="/dashboard">Review seller setup</Link>}
  </section>;
}
