import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSellerPlaybook } from './sellerPlaybook';

const { get, nativeRead } = vi.hoisted(() => ({ get: vi.fn(), nativeRead: vi.fn() }));
vi.mock('./client', () => ({ api: { get } }));
vi.mock('./connector-seller-settings', () => ({ nativeRead }));
vi.mock('@/store/auth', () => ({ useAuthStore: { getState: () => ({ token: 'signed-in' }) } }));

describe('getSellerPlaybook', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('uses the public endpoint even when signed in and preserves generated text for copying', async () => {
    const { signal } = new AbortController();
    get.mockResolvedValue({ data: {
      tools: { get_seller_action_queue: {} },
      floors: { pricing_hold: false },
      '/dashboard': { 'Copy-Prompts': {
        'Daily triage': 'First', 'Deal prep': 'Second', 'Validation monitoring': 'Third',
      } },
      'SKILL.md': '# Seller\n',
      polling_recipe: 'import time\n',
    } });
    expect(await getSellerPlaybook('openai', signal)).toEqual({
      status: 'ready',
      floorsAvailable: true,
      prompts: { dailyTriage: 'First', dealPrep: 'Second', validationMonitoring: 'Third' },
      skillMarkdown: '# Seller\n',
      pythonRecipe: 'import time\n',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith('/seller/playbook', {
      params: { profile: 'openai' }, signal, timeout: 30_000, skipAuthReplay: true, refreshAuthWithoutReplay: true,
    });
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('uses the default profile and falls back only for omitted prompts during a pricing hold', async () => {
    get.mockResolvedValue({ data: {
      tools: { get_inquiry_thread: {} },
      floors: { pricing_hold: true },
      'SKILL.md': '# Seller',
      '/dashboard': { 'Copy-Prompts': { 'Daily triage': 'Read approved turns' } },
      polling_recipe: null,
    } });
    expect(await getSellerPlaybook()).toMatchObject({
      status: 'ready',
      floorsAvailable: false,
      pythonRecipe: null,
      prompts: {
        dailyTriage: 'Read approved turns',
        dealPrep: expect.stringContaining('Leave prices open'),
        validationMonitoring: expect.stringContaining('permission'),
      },
    });
    expect(get).toHaveBeenCalledWith('/seller/playbook', {
      params: undefined, signal: undefined, timeout: 30_000, skipAuthReplay: true, refreshAuthWithoutReplay: true,
    });
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('treats a missing endpoint and an empty tool map as not offered', async () => {
    get.mockRejectedValueOnce({ isAxiosError: true, response: { status: 404 } })
      .mockResolvedValueOnce({ data: { tools: {}, 'SKILL.md': '# Seller' } });
    expect(await getSellerPlaybook()).toEqual({ status: 'not_offered' });
    expect(await getSellerPlaybook()).toEqual({ status: 'not_offered' });
  });

  it.each([
    new Error('Offline'),
    new Error('Timeout'),
    { isAxiosError: true, response: { status: 503 } },
  ])('reports transient failures as errors', async (error) => {
    get.mockRejectedValue(error);
    expect(await getSellerPlaybook()).toEqual({ status: 'error' });
  });

  it.each([undefined, '  '])('rejects missing or blank instructions with enabled tools', async (skill) => {
    get.mockResolvedValue({ data: { tools: { get_my_listing: {} }, 'SKILL.md': skill } });
    expect(await getSellerPlaybook()).toEqual({ status: 'error' });
  });
});
