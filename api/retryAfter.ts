import type { AxiosResponse } from 'axios';

const IMF_FIXDATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/i;
const RFC850_DATE_PATTERN =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/i;
const ASCTIME_DATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4}$/i;

function isHttpDate(value: string): boolean {
  return (
    IMF_FIXDATE_PATTERN.test(value) ||
    RFC850_DATE_PATTERN.test(value) ||
    ASCTIME_DATE_PATTERN.test(value)
  );
}

export function retryAfterDelaySeconds(headers?: AxiosResponse['headers']): number | undefined {
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;

  const value = String(raw).trim();
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isFinite(seconds * 1000) ? seconds : undefined;
  }
  if (!isHttpDate(value)) return undefined;

  const retryAt = Date.parse(ASCTIME_DATE_PATTERN.test(value) ? `${value} GMT` : value);
  if (Number.isFinite(retryAt)) return Math.ceil((retryAt - Date.now()) / 1000);
}
