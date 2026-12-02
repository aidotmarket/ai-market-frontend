// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pairingApi from '@/api/sellerGateways';
import { readPairingReceipt, trackPairingReceiptOwner, withPairingReceipt, writePairingReceipt } from '@/lib/gateway-access';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import type { PairingAttempt } from '@/types/sellerGateway';
import PairingReveal, { generatePairingCode } from './PairingReveal';

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (name: string, options: LockOptions | (() => unknown), operation?: (lock: { name: string }) => unknown) =>
        Promise.resolve().then(() => typeof options === 'function' ? options() : operation?.({ name })),
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null, token: null });
  Reflect.deleteProperty(navigator, 'locks');
  localStorage.clear();
  sessionStorage.clear();
});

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

it('retains only canonical receipt locators and clears the previous account on switch or logout', async () => {
  const request = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
  const attempt = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
  const first = { id: 'seller-one' } as User;
  const second = { id: 'seller-two' } as User;
  useAuthStore.setState({ user: first, token: 'fixture' });
  trackPairingReceiptOwner(first.id);
  const receipt = { request_id: request, attempt_id: attempt, code: 'PRIVATE' };
  await withPairingReceipt(first.id, (_, save) => save(receipt));
  expect(await readPairingReceipt(first.id)).toEqual({ request_id: request, attempt_id: attempt });
  expect(Object.values(localStorage)).toEqual([JSON.stringify({ request_id: request, attempt_id: attempt })]);
  expect(Object.values(sessionStorage)).toEqual([]);
  localStorage.setItem('aim-gateway-pairing:seller-two', JSON.stringify({ request_id: request }));
  useAuthStore.setState({ user: second, token: 'other-fixture' });
  expect(await readPairingReceipt(first.id)).toBeNull();
  expect(await readPairingReceipt(second.id)).toBeNull();
  await withPairingReceipt(first.id, (_, save) => save(receipt));
  expect(await readPairingReceipt(first.id)).toBeNull();
  await withPairingReceipt(second.id, (_, save) => save({ request_id: request, attempt_id: 'INVALID' }));
  expect(await readPairingReceipt(second.id)).toBeNull();
  await withPairingReceipt(second.id, (_, save) => save({ request_id: request }));
  expect(await readPairingReceipt(second.id)).toEqual({ request_id: request });
  useAuthStore.setState({ user: null, token: null });
  expect(await readPairingReceipt(second.id)).toBeNull();
});

it('moves a previous visit receipt to shared storage', async () => {
  const owner = 'seller';
  const key = 'aim-gateway-pairing:' + owner;
  const receipt = { request_id: '916794c2-f4b4-4bd0-94c9-e6b84dea1ded' };
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  sessionStorage.setItem(key, JSON.stringify(receipt));
  expect(await readPairingReceipt(owner)).toEqual(receipt);
  expect(localStorage.getItem(key)).toBe(JSON.stringify(receipt));
  expect(sessionStorage.getItem(key)).toBeNull();
  useAuthStore.setState({ user: null, token: null });
});

it('keeps a replacement receipt if another tab reports the previous attempt ended', async () => {
  const owner = 'seller';
  const oldRequest = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
  const replacement = { request_id: '647e1fc6-0926-4bdf-b564-b8b5a7b3b706' };
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  await withPairingReceipt(owner, (_, save) => save({ request_id: oldRequest }));
  const replace = withPairingReceipt(owner, (current, save) => {
    expect(current?.request_id).toBe(oldRequest);
    save(replacement);
  });
  const cleanUp = writePairingReceipt(owner, null, oldRequest);
  await Promise.all([replace, cleanUp]);
  expect(await readPairingReceipt(owner)).toEqual(replacement);
  useAuthStore.setState({ user: null, token: null });
});

const waitingAttempt: PairingAttempt = {
  request_id: '916794c2-f4b4-4bd0-94c9-e6b84dea1ded',
  attempt_id: '647e1fc6-0926-4bdf-b564-b8b5a7b3b706',
  state: 'waiting',
  created_at: '2026-03-19T13:00:00Z', server_time: '2026-03-19T13:00:00Z', expires_at: '2026-03-19T13:15:00Z',
  paired_at: null, gateway_id: null, remaining_creations: 4, creation_reset_at: null, retry_after_seconds: 2,
};
const owner = 'seller';
const pairing = () => <PairingReveal owner={owner} closed={false} canCreate onModeChange={vi.fn()}
  onPaired={vi.fn()} projectedAttempt={null} />;

it('resumes the shared attempt when an already-open tab clicks Create', async () => {
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  let activeAttempt = waitingAttempt;
  const create = vi.spyOn(pairingApi, 'createPairingAttempt').mockImplementation(async input => {
    activeAttempt = { ...waitingAttempt, request_id: input.request_id };
    return { data: activeAttempt, retryAfter: 2 };
  });
  const recover = vi.spyOn(pairingApi, 'getPairingAttemptByRequest').mockImplementation(async () => ({ data: activeAttempt, retryAfter: 2 }));
  const cancel = vi.spyOn(pairingApi, 'cancelPairingAttempt').mockImplementation(async () => ({
    data: { ...activeAttempt, state: 'cancelled' }, retryAfter: null,
  }));
  const first = render(pairing());
  const second = render(pairing());
  const createButton = (tab: typeof first) => within(tab.container).getByRole('button', { name: 'Create pairing code' });
  await waitFor(() => expect((createButton(second) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(createButton(first));
  await within(first.container).findByRole('region', { name: 'Pairing code' });
  const receipt = { request_id: activeAttempt.request_id, attempt_id: activeAttempt.attempt_id };
  expect(await readPairingReceipt(owner)).toEqual(receipt);

  fireEvent.click(createButton(second));
  await within(second.container).findByRole('button', { name: 'Replace pairing code' });
  expect(within(second.container).queryByRole('region', { name: 'Pairing code' })).toBeNull();
  expect(recover).toHaveBeenCalledWith(receipt.request_id, expect.any(AbortSignal));
  expect(create).toHaveBeenCalledOnce();
  expect(await readPairingReceipt(owner)).toEqual(receipt);

  first.unmount();
  second.unmount();
  render(pairing());
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel pairing code' }));
  await screen.findByText(/You cancelled this pairing code/);
  expect(cancel).toHaveBeenCalledWith(receipt.attempt_id, expect.any(AbortSignal));
  expect(await readPairingReceipt(owner)).toBeNull();
});

it('preserves a newer receipt when a pending request returns a terminal retry', async () => {
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  const replacement = { request_id: '9a2c2d74-36ae-4a29-a1ca-e0aa527a21a2' };
  const create = vi.spyOn(pairingApi, 'createPairingAttempt').mockImplementation(async input => {
    await writePairingReceipt(owner, replacement, input.request_id);
    return { data: { ...waitingAttempt, request_id: input.request_id, state: 'retry' }, retryAfter: null };
  });
  const recover = vi.spyOn(pairingApi, 'getPairingAttemptByRequest').mockResolvedValue({
    data: { ...waitingAttempt, request_id: replacement.request_id }, retryAfter: 2,
  });
  render(pairing());
  await waitFor(() => expect((screen.getByRole('button', { name: 'Create pairing code' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Create pairing code' }));
  await screen.findByRole('button', { name: 'Replace pairing code' });
  expect(create).toHaveBeenCalledOnce();
  expect(recover).toHaveBeenCalledWith(replacement.request_id, expect.any(AbortSignal));
  expect((await readPairingReceipt(owner))?.request_id).toBe(replacement.request_id);
});

it.each(['Create', 'Replace'])('keeps an overlapping %s claim through recovery 404s', async action => {
  useAuthStore.setState({ user: { id: owner } as User, token: 'fixture' });
  const replacing = action === 'Replace';
  if (replacing) {
    await withPairingReceipt(owner, (_, save) => save({
      request_id: waitingAttempt.request_id, attempt_id: waitingAttempt.attempt_id,
    }));
  }
  const attemptId = '647e1fc6-0926-4bdf-b564-b8b5a7b3b707';
  let activeAttempt = replacing ? waitingAttempt : null;
  let releasePost!: () => void;
  const postGate = new Promise<void>(resolve => { releasePost = resolve; });
  const create = vi.spyOn(pairingApi, 'createPairingAttempt').mockImplementation(async input => {
    await postGate;
    activeAttempt = { ...waitingAttempt, request_id: input.request_id, attempt_id: attemptId };
    return { data: activeAttempt, retryAfter: 2 };
  });
  const recover = vi.spyOn(pairingApi, 'getPairingAttemptByRequest').mockImplementation(async requestId => {
    if (activeAttempt?.request_id !== requestId) throw { response: { status: 404 } };
    return { data: activeAttempt, retryAfter: 2 };
  });
  const readOlder = vi.spyOn(pairingApi, 'getPairingAttempt').mockResolvedValue({ data: waitingAttempt, retryAfter: 2 });
  const first = render(pairing());
  const second = render(pairing());
  const button = (tab: typeof first) => within(tab.container).getByRole('button', { name: action + ' pairing code' }) as HTMLButtonElement;
  await waitFor(() => {
    expect(button(first).disabled).toBe(false);
    expect(button(second).disabled).toBe(false);
  });

  fireEvent.click(button(first));
  fireEvent.click(button(second));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  const requestId = create.mock.calls[0][0].request_id;
  await waitFor(() => expect(recover).toHaveBeenCalledWith(requestId, expect.any(AbortSignal)));
  expect(await readPairingReceipt(owner)).toEqual({
    request_id: requestId, pending_until: expect.any(Number),
    ...(replacing ? { attempt_id: waitingAttempt.attempt_id } : {}),
  });
  expect(readOlder).not.toHaveBeenCalled();
  expect(within(second.container).getByText(/Checking your previous pairing request/)).toBeTruthy();

  releasePost();
  await within(first.container).findByRole('region', { name: 'Pairing code' });
  const fresh = render(pairing());
  await waitFor(() => {
    expect((within(second.container).getByRole('button', { name: 'Replace pairing code' }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(fresh.container).getByRole('button', { name: 'Replace pairing code' })).toBeTruthy();
  }, { timeout: 3000 });
  expect(create).toHaveBeenCalledOnce();
  expect(await readPairingReceipt(owner)).toEqual({ request_id: requestId, attempt_id: attemptId });
});
