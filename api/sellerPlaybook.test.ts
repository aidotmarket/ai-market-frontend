import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSellerPlaybook } from './sellerPlaybook';

const { get, nativeRead, session } = vi.hoisted(() => ({
  get: vi.fn(),
  nativeRead: vi.fn(),
  session: { token: null as string | null },
}));
vi.mock('./client', () => ({ api: { get } }));
vi.mock('./connector-seller-settings', () => ({ nativeRead }));
vi.mock('@/store/auth', () => ({ useAuthStore: { getState: () => session } }));

describe('getSellerPlaybook', () => {
  beforeEach(() => {
    session.token = null;
    vi.resetAllMocks();
  });

  it('uses the selected profile and preserves the generated text for copying', async () => {
    session.token = 'signed-in';
    const { signal } = new AbortController();
    nativeRead.mockResolvedValue({
      floors_available: true,
      prompts: { daily_triage: 'First', deal_prep: 'Second', validation_monitoring: 'Third' },
      skill_md: '# Seller\n',
      python_recipe: 'import time\n',
    });
    expect(await getSellerPlaybook('openai', signal)).toEqual({
      available: true,
      floorsAvailable: true,
      prompts: { dailyTriage: 'First', dealPrep: 'Second', validationMonitoring: 'Third' },
      skillMarkdown: '# Seller\n',
      pythonRecipe: 'import time\n',
    });
    expect(nativeRead).toHaveBeenCalledWith('/seller/playbook', expect.objectContaining({
      params: { profile: 'openai' }, signal,
    }));
    expect(get).not.toHaveBeenCalled();
  });

  it('loads the guide without forcing sign-in and holds pricing when settings are missing', async () => {
    get.mockResolvedValue({ data: { skill_md: '# Seller', python_recipe: null } });
    const result = await getSellerPlaybook('claude');
    expect(get).toHaveBeenCalledWith('/seller/playbook', expect.objectContaining({
      params: { profile: 'claude' }, skipAuthReplay: true,
    }));
    expect(result.floorsAvailable).toBe(false);
    expect(result.pythonRecipe).toBeNull();
    expect(result.prompts.dealPrep).toContain('Leave prices open');
  });

  it.each([
    { response: { status: 404 } },
    new Error('Offline'),
    { response: { status: 503 } },
  ])('returns general instructions when the service is unavailable', async (error) => {
    get.mockRejectedValue(error);
    const result = await getSellerPlaybook();
    expect(result).toMatchObject({ available: false, floorsAvailable: false, pythonRecipe: null });
    expect(JSON.stringify(result)).not.toMatch(/\$\d|\d+ cents|get_seller_action_queue|draft_private_offer/);
    expect(result.skillMarkdown).toContain('Leave prices open');
  });

  it('does not trust an incomplete response claiming prices are available', async () => {
    get.mockResolvedValue({ data: { floors_available: true, skill_md: ' ', python_recipe: 'disabled' } });
    expect(await getSellerPlaybook()).toMatchObject({ available: false, floorsAvailable: false, pythonRecipe: null });
  });
});
