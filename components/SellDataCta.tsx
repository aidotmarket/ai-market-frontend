'use client';

import { useId } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import {
  SellerMarketingCta,
  sellerPrimaryClassName as greenPrimaryClassName,
  sellerSecondaryClassName as greenSecondaryClassName,
  sellerSignUpHref,
} from '@/components/SellerMarketingCta';

type SellDataCtaProps = {
  variant: 'hero' | 'inline' | 'final' | 'cloud' | 'self-hosted' | 'homepage';
  className?: string;
  finalCopy?: {
    heading: string;
    description: string;
  };
};

const inlineLinkClassName =
  'inline-flex items-center justify-center rounded-lg border border-[#3F51B5] px-5 py-3 text-sm font-semibold text-[#3F51B5] transition-colors hover:bg-[#E8EAF6] focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:ring-offset-2';
const signedOutInlineClassName = `mt-6 ${inlineLinkClassName}`;

function withClassName(baseClassName: string, className?: string) {
  return className ? `${baseClassName} ${className}` : baseClassName;
}

function AuthenticatedCtas({
  primaryClassName,
  secondaryClassName = greenSecondaryClassName,
}: {
  primaryClassName: string;
  secondaryClassName?: string;
}) {
  return (
    <>
      <Link href="/dashboard/seller-workspace" className={primaryClassName}>
        Open Seller Workspace
      </Link>
      <Link href="/dashboard/gateways" className={secondaryClassName}>
        Set up a gateway
      </Link>
      <Link href="/dashboard/listings" className={secondaryClassName}>
        Your listings
      </Link>
    </>
  );
}

export default function SellDataCta({ variant, className, finalCopy }: SellDataCtaProps) {
  const { isAuthenticated } = useAuthStore();
  const gatewayNoteId = useId();

  if (variant === 'homepage') {
    return (
      <Link
        href={isAuthenticated ? '/dashboard/seller-workspace' : '/register'}
        className={withClassName('inline-flex items-center justify-center rounded-lg bg-[#3F51B5] px-8 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#3545a0]', className)}
      >
        {isAuthenticated ? 'Open Seller Workspace' : 'Create Your Account'}
      </Link>
    );
  }

  if (variant === 'cloud' || variant === 'self-hosted') {
    const isGateway = variant === 'self-hosted';
    const showGatewayNote = isGateway && !isAuthenticated;
    const label = isGateway
      ? isAuthenticated ? 'Set up a gateway' : 'Create a free account'
      : isAuthenticated ? 'Open Seller Workspace' : 'Create Your Account';
    const href = isGateway
      ? isAuthenticated
        ? '/dashboard/gateways'
        : `/register?redirect=${encodeURIComponent('/dashboard/gateways')}`
      : isAuthenticated
        ? '/dashboard/seller-workspace'
        : `/register?redirect=${encodeURIComponent('/dashboard/seller-workspace')}`;

    return (
      <>
        {showGatewayNote && (
          <p id={gatewayNoteId} className="mt-4 mb-2 text-sm text-gray-600">
            Start with a free ai.market account. After you sign up, allAI walks you through setting up the gateway.
          </p>
        )}
        <Link href={href} className={withClassName(greenPrimaryClassName, className)} aria-describedby={showGatewayNote ? gatewayNoteId : undefined}>
          {label}
        </Link>
      </>
    );
  }

  if (variant === 'hero') {
    return (
      <div className={withClassName('mt-8 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center', className)}>
        {isAuthenticated ? (
          <AuthenticatedCtas primaryClassName={greenPrimaryClassName} />
        ) : (
          <Link href={sellerSignUpHref} className={greenPrimaryClassName}>
            Create Your Account
          </Link>
        )}
        <Link href="#how-it-works" className={greenSecondaryClassName}>
          How it works
        </Link>
      </div>
    );
  }

  if (variant === 'final') {
    return (
      <SellerMarketingCta
        className={className}
        heading={finalCopy?.heading ?? (isAuthenticated ? 'List your data' : 'Create Your Account')}
        description={finalCopy?.description ?? (isAuthenticated
          ? 'Connect your cloud bucket or set up an AIM Data gateway. Manage your listing, prices, licences, and payouts here.'
          : 'Start as a seller. List free and pay nothing until a sale clears.')}
      >
        {isAuthenticated ? (
          <div className="mt-6 flex flex-wrap gap-3">
            <AuthenticatedCtas primaryClassName={greenPrimaryClassName} />
          </div>
        ) : (
          <Link href={sellerSignUpHref} className={`mt-6 ${greenPrimaryClassName}`}>
            Create Your Account
          </Link>
        )}
      </SellerMarketingCta>
    );
  }

  if (isAuthenticated) {
    return (
      <div className={withClassName('mt-6 flex flex-wrap gap-3', className)}>
        <AuthenticatedCtas
          primaryClassName={inlineLinkClassName}
          secondaryClassName={inlineLinkClassName}
        />
      </div>
    );
  }

  return (
    <Link href="/register" className={withClassName(signedOutInlineClassName, className)}>
      Create Your Account
    </Link>
  );
}
