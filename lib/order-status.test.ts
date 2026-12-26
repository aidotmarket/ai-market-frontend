import { describe, expect, it } from 'vitest';
import { formatBuyerOrderRef } from './order-status';

describe('formatBuyerOrderRef', () => {
  it('prefers the trimmed backend order number without a leading #', () => {
    expect(formatBuyerOrderRef({ id: '7d662d0e-aaaa', order_number: ' ORD-2026-E2EB01D1 ' })).toBe('ORD-2026-E2EB01D1');
  });

  it('distinguishes orders that share an 8-character UUID prefix', () => {
    const a = formatBuyerOrderRef({ id: '7d662d0e-0000-4000-8000-00000000d1d1', order_number: 'ORD-2026-E2EB01D1' });
    const b = formatBuyerOrderRef({ id: '7d662d0e-0000-4000-8000-00000000c1c1', order_number: 'ORD-2026-E2EB01C1' });
    expect(a).not.toBe(b);
  });

  it.each([undefined, null, '', '   '])('falls back to the short UUID prefix for order_number %j', (order_number) => {
    expect(formatBuyerOrderRef({ id: '7d662d0e-0000-4000-8000-00000000d1d1', order_number })).toBe('#7d662d0e');
  });
});
