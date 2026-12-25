declare global {
  interface Window { aimCompanySignInPopup?: Window }
}

// A returned popup must not rotate the refresh cookie while its original
// window restores the session. This marker holds only a window reference.
export function isCompanySignInReturnPopup(): boolean {
  if (!companySignInEnabled()) return false;
  try {
    return !!window.opener && window.opener.aimCompanySignInPopup === window
      && companyReturnAllowed(window.location.pathname) && !window.location.search && !window.location.hash;
  } catch { return false; }
}

export const companySignInEnabled = () => process.env.NEXT_PUBLIC_ORG_SSO_WEB_RETURN_ENABLED === 'true';
export const COMPANY_RETURN = /^\/confirm\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/;
export const companyReturnAllowed = (path: string) => path === '/dashboard/settings' || COMPANY_RETURN.test(path);
