function canonicalIp(value: string) {
  if (value.includes(':')) {
    if (!/^[\da-f:.]+$/i.test(value)) return null;
    try {
      const hex = new URL(`http://[${value}]/`).hostname.slice(1, -1);
      // IPv4 and its mapped IPv6 spelling share one budget.
      const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(hex);
      if (!mapped) return hex;
      const upper = Number.parseInt(mapped[1], 16);
      const lower = Number.parseInt(mapped[2], 16);
      return [upper >> 8, upper & 255, lower >> 8, lower & 255].join('.');
    } catch { return null; }
  }
  const parts = value.split('.');
  return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255) ? value : null;
}

// Railway's edge is the only ingress and preserves the caller as the first XFF address.
export function trustedClientIp(headers: Headers): string | null {
  const value = headers.get('x-forwarded-for')?.split(',')[0].trim();
  return value && canonicalIp(value) ? value : null;
}

export function canonicalRailwayClientIp(headers: Headers): string | null {
  // The Railway public ingress overwrites XFF with "caller, edge".
  if (!process.env.RAILWAY_PROJECT_ID) return null;
  const forwarded = headers.get('x-forwarded-for')?.split(',').map(ip => ip.trim());
  if (forwarded?.length !== 2 || !canonicalIp(forwarded[1])) return null;
  return canonicalIp(forwarded[0]);
}
