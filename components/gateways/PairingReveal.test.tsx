// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPairingReceipt, trackPairingReceiptOwner, writePairingReceipt } from '@/lib/gateway-access';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { generatePairingCode } from './PairingReveal';

afterEach(() => vi.unstubAllGlobals());

describe('browser pairing code', () => {
  it.each([
    [Array(12).fill(0), '000000000000'],
    [Array.from({ length: 12 }, (_, index) => index), '0123456789AB'],
    [Array(12).fill(255), 'ZZZZZZZZZZZZ'],
  ])('maps fixed bytes to %s', (vector, expected) => {
    const source = vi.fn((bytes: Uint8Array) => {
      bytes.set(vector);
      return bytes;
    });
    expect(generatePairingCode(source)).toBe(expected);
    expect(source).toHaveBeenCalledOnce();
    expect(source.mock.calls[0][0]).toHaveLength(12);
  });

  it('uses the browser secure source and fails closed when it is missing', () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255));
    vi.stubGlobal('crypto', { getRandomValues });
    expect(generatePairingCode()).toBe('ZZZZZZZZZZZZ');
    expect(getRandomValues).toHaveBeenCalledWith(new Uint8Array(12).fill(255));
    vi.stubGlobal('crypto', {});
    expect(() => generatePairingCode()).toThrow('This browser cannot create a secure pairing code.');
  });
});

it('retains only canonical receipt locators and clears the previous account on switch or logout', () => {
  const request = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
  const attempt = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
  const first = { id: 'seller-one' } as User;
  const second = { id: 'seller-two' } as User;
  useAuthStore.setState({ user: first, token: 'fixture' });
  trackPairingReceiptOwner(first.id);
  const receipt = { request_id: request, attempt_id: attempt, code: 'PRIVATE' };
  writePairingReceipt(first.id, receipt);
  expect(readPairingReceipt(first.id)).toEqual({ request_id: request, attempt_id: attempt });
  expect(Object.values(localStorage)).toEqual([JSON.stringify({ request_id: request, attempt_id: attempt })]);
  expect(Object.values(sessionStorage)).toEqual([]);
  localStorage.setItem('aim-gateway-pairing:seller-two', JSON.stringify({ request_id: request }));
  useAuthStore.setState({ user: second, token: 'other-fixture' });
  expect(readPairingReceipt(first.id)).toBeNull();
  expect(readPairingReceipt(second.id)).toBeNull();
  writePairingReceipt(first.id, receipt);
  expect(readPairingReceipt(first.id)).toBeNull();
  writePairingReceipt(second.id, { request_id: request, attempt_id: 'INVALID' });
  expect(readPairingReceipt(second.id)).toBeNull();
  writePairingReceipt(second.id, { request_id: request });
  expect(readPairingReceipt(second.id)).toEqual({ request_id: request });
  useAuthStore.setState({ user: null, token: null });
  expect(readPairingReceipt(second.id)).toBeNull();
});

it('moves a previous visit receipt to shared storage', () => {
  const owner = 'seller';
  const key = 'aim-gateway-pairing:' + owner;
  const receipt = { request_id: '916794c2-f4b4-4bd0-94c9-e6b84dea1ded' };
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  sessionStorage.setItem(key, JSON.stringify(receipt));
  expect(readPairingReceipt(owner)).toEqual(receipt);
  expect(localStorage.getItem(key)).toBe(JSON.stringify(receipt));
  expect(sessionStorage.getItem(key)).toBeNull();
  useAuthStore.setState({ user: null, token: null });
});

it('keeps a replacement receipt if another tab reports the previous attempt ended', () => {
  const owner = 'seller';
  const oldRequest = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
  const replacement = { request_id: '647e1fc6-0926-4bdf-b564-b8b5a7b3b706' };
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  writePairingReceipt(owner, replacement);
  writePairingReceipt(owner, null, oldRequest);
  expect(readPairingReceipt(owner)).toEqual(replacement);
  useAuthStore.setState({ user: null, token: null });
});
