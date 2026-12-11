// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Layout } from '@/components/Layout';
import ForDataProvidersPage from './page';

vi.mock('next/navigation', () => ({
  usePathname: () => '/for-data-providers',
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: () => ({ user: null, isAuthenticated: false }),
}));

afterEach(cleanup);

describe('ForDataProvidersPage', () => {
  it('renders the approved headline, fee, and storage options', () => {
    render(<ForDataProvidersPage />);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('More exposure, zero cloud lock-in');

    const fee = 'Free to list; 5% only when it sells.';
    expect(within(screen.getByRole('region', { name: 'Simple terms' })).getByText(fee)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'List your data on ai.market' })).getByText(fee)).toBeTruthy();
    expect(screen.getByText('Keep it in your own AWS S3 bucket, your own Cloudflare R2 bucket, or self-hosted on your own infrastructure with the AIM Data Gateway.')).toBeTruthy();
  });

  it('links both primary CTAs to seller registration and the secondary CTA to the steps', () => {
    render(<ForDataProvidersPage />);

    const ctas = screen.getAllByRole('link', { name: 'List your data' });
    expect(ctas.map((link) => link.getAttribute('href'))).toEqual(['/register', '/register']);
    expect(screen.getByRole('link', { name: 'See how it works' }).getAttribute('href')).toBe('#how-it-works');
    expect(screen.getByRole('region', { name: 'How to get started' }).id).toBe('how-it-works');
  });

  it('shows the Databricks export example and instructions for using a new folder', () => {
    render(<ForDataProvidersPage />);

    const exports = within(screen.getByRole('region', { name: 'Already in Snowflake or Databricks?' }));
    expect(exports.getByLabelText('Databricks').textContent).toBe([
      'spark.table("your_catalog.your_schema.your_table") \\',
      '  .write.parquet("s3://your-bucket/your-new-dataset-folder/")',
    ].join('\n'));
    expect(exports.getByText('Commands are examples; adjust names, credentials and paths for your account, and export to a new, empty folder.')).toBeTruthy();
  });

  it('keeps the route out of the shared desktop menu, mobile menu, and footer', () => {
    render(<Layout><ForDataProvidersPage /></Layout>);
    fireEvent.click(screen.getByRole('button', { name: 'Toggle menu' }));

    const header = screen.getByRole('banner');
    const footer = screen.getByRole('contentinfo');
    expect(within(header).getAllByRole('link', { name: 'Sell Data' })).toHaveLength(2);
    expect(within(footer).getByRole('link', { name: 'Sell Data' })).toBeTruthy();

    const links = [...within(header).getAllByRole('link'), ...within(footer).getAllByRole('link')];
    expect(links.map((link) => (link as HTMLAnchorElement).pathname)).not.toContain('/for-data-providers');
  });
});
