import type { ReactNode } from 'react';

export const sellerSignUpHref = '/register';

export const sellerPrimaryClassName =
  'inline-flex items-center justify-center rounded-lg bg-[#0F6E56] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#0c5a47] focus:outline-none focus:ring-2 focus:ring-[#0F6E56] focus:ring-offset-2';

export const sellerSecondaryClassName =
  'inline-flex items-center justify-center rounded-lg border border-[#0F6E56] px-5 py-3 text-sm font-semibold text-[#0F6E56] transition-colors hover:bg-[#E1F5EE] focus:outline-none focus:ring-2 focus:ring-[#0F6E56] focus:ring-offset-2';

export function SellerMarketingCta({
  heading,
  description,
  children,
  className,
}: {
  heading: string;
  description: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-2xl border border-[#D8EEE6] bg-white p-6 shadow-sm sm:p-8${className ? ` ${className}` : ''}`}>
      <h2 id="final-cta-heading" className="text-2xl font-bold tracking-tight text-gray-900">
        {heading}
      </h2>
      <p className="mt-4 max-w-3xl text-base leading-7 text-gray-600">
        {description}
      </p>
      {children}
    </div>
  );
}
