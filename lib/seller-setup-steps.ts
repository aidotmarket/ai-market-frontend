import type { CapabilityStep } from '@/api/capabilities';

export const CAPABILITIES_CHANGED_EVENT = 'capabilities:changed';

export const SELLER_SETUP_STEPS: Array<{ id: CapabilityStep; label: string; href?: string }> = [
  { id: 'profile_name', label: 'Profile name', href: '/dashboard/settings#profile' },
  { id: 'company_name', label: 'Company name', href: '/dashboard/settings#company' },
  { id: 'totp_enabled', label: '2FA', href: '/dashboard/settings#security' },
  { id: 'stripe_payouts_live', label: 'Stripe payouts' },
];

// The link that solves each missing step, worded as an action.
export const SELLER_SETUP_STEP_ACTIONS: Record<CapabilityStep, { label: string; href: string }> = {
  profile_name: { label: 'Add your name', href: '/dashboard/settings#profile' },
  company_name: { label: 'Add your company name', href: '/dashboard/settings#company' },
  totp_enabled: { label: 'Turn on two-step sign-in', href: '/dashboard/settings#security' },
  stripe_payouts_live: { label: 'Finish Stripe payouts setup', href: '/dashboard' },
};

type SellerSetupStep = (typeof SELLER_SETUP_STEPS)[number];
type StepLabelUser = { totp_enabled?: boolean; two_factor_setup_reason?: string | null } | null | undefined;

// The server marks `totp_enabled` done when the current session is ready for
// seller actions, which does not always mean a second factor is on. Only call
// the done step "2FA" when the account really has 2FA enabled.
export function sellerSetupStepLabel(step: SellerSetupStep, done: boolean, user: StepLabelUser): string {
  if (step.id !== 'totp_enabled' || user?.totp_enabled) return step.label;
  if (user?.two_factor_setup_reason === 'two_factor_managed_by_provider') return 'Provider sign-in';
  return done ? 'Sign-in security' : step.label;
}
