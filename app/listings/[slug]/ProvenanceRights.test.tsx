// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fullCard, minimalCard, nullEligibility, chineseNotes, hostileNotes } from '@/tests/provenanceFixture';
import ProvenanceRights from './ProvenanceRights';

const listingId = 'c766453c-7478-46a1-ba75-812796bdeaf4';
const ready = 'Enterprise Procurement Ready';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function show(card = fullCard) {
  return render(<ProvenanceRights card={card} listingId={listingId} slug="retail-sales"
    hashCount={card.platform_checked_facts.file_hashes.length} />);
}

function value(label: string) {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling!;
}

it('displays the public facts and separates seller declarations from technical checks', () => {
  const { container } = show();
  expect(screen.getByText(ready)).toBeTruthy();
  expect(screen.getByText(/complete and passed screening.*legal clearance/)).toBeTruthy();
  for (const name of ['Source and creation', 'Privacy and consent', 'Model weights and commercial rights',
    'Freshness and public exposure', 'What the seller declares', 'What ai.market checked']) {
    const section = screen.getByRole('region', { name });
    expect(within(section).getByRole('heading', { name })).toBeTruthy();
    expect(section.querySelector('h3 + p')?.textContent).toBeTruthy();
  }
  for (const [label, expected] of Object.entries({
    Origin: 'Mixed sources', 'Human and synthetic data': 'Human and synthetic',
    'Share of the data': '75% human, 25% synthetic', 'Includes output from large AI models': 'Yes, mixed with other data',
    'Privacy status': 'Consent obtained', 'AI rights': 'AI training allowed',
    'Commercial training allowed': 'Yes', 'Keep trained model weights permanently': 'Yes',
    'Licence code': 'standard', 'Licence version': '1.1',
    'Licence SHA-256': fullCard.model_weight_and_commercial_rights.license_sha256,
    'Collection start': '2025-01-01', 'Collection end': '2025-12-31', 'Refresh schedule': 'Quarterly',
    Edition: '2025 edition', 'Public web exposure': 'Partly public', 'Benchmark overlap': 'Seller reports no overlap',
    'Attested by': 'Seller', 'Attested on': '12 Jan 2026, 10:30 UTC',
    'Rights assurance': fullCard.seller_declaration.rights_assurance_label,
    'Seller notes': fullCard.seller_declaration.seller_notes,
    'Schema and row scan': 'Verified', 'Verified organisation domain': 'retail.example',
    'Licence signature verified': 'Yes', 'Storage region verified': 'No',
  })) expect(value(label).textContent).toBe(expected);
  const seller = screen.getByRole('region', { name: 'What the seller declares' });
  const checks = screen.getByRole('region', { name: 'What ai.market checked' });
  expect(seller.contains(value('Rights assurance'))).toBe(true);
  expect(seller.querySelector('svg')).toBeNull();
  expect(checks.contains(value('Licence signature verified'))).toBe(true);
  expect(checks.parentElement?.textContent).toContain(fullCard.platform_checked_facts.disclaimer);
  expect(container.innerHTML).not.toContain(fullCard.seller_declaration.attestation_id);
  expect(container.innerHTML).not.toContain(fullCard.seller_declaration.card_sha256);
  expect(container.innerHTML).not.toContain(fullCard.schema_version);
});

it.each([
  [fullCard, 'Eligible under our screening rules'],
  [{ ...nullEligibility, completeness_state: 'partial' as const,
    privacy_and_consent: { ...fullCard.privacy_and_consent, cross_border_eligibility: 'amber_reviewed' as const } },
    'Reviewed by ai.market under our screening rules'],
  [nullEligibility, 'Not yet evaluated'],
] as const)('shows the screening result and adjacent disclaimer for %s', (card, label) => {
  show(card);
  const status = value('Cross-border eligibility');
  expect(status.firstChild?.textContent).toBe(label);
  expect(status.querySelector('p')?.textContent).toBe(card.privacy_and_consent.eligibility_disclaimer);
  if (!card.enterprise_procurement_ready) {
    expect(screen.queryByText(ready)).toBeNull();
    expect(screen.getByText(card.completeness_state === 'partial' ? 'Partly complete' : 'Complete')).toBeTruthy();
  }
});

it('distinguishes an unspecified statement, a null, and an explicit refusal', () => {
  show(minimalCard);
  expect(screen.getByText('Basic safety information only')).toBeTruthy();
  expect(screen.queryByText(ready)).toBeNull();
  expect(value('Origin').textContent).toBe('Not stated by the seller');
  expect(value('Share of the data').textContent).toBe('Not stated');
  expect(value('Commercial training allowed').textContent).toBe('No');
  expect(value('Keep trained model weights permanently').textContent).toBe('Not stated');
  expect(value('Schema and row scan').textContent).toBe('Not run');
  expect(value('Rights assurance').textContent).toBe('Seller self-attested');
  expect(value('File hashes (SHA-256)').textContent).toBe('Not stated');
});

it.each([chineseNotes, hostileNotes])('renders notes as text only', notes => {
  show({ ...fullCard, seller_declaration: { ...fullCard.seller_declaration, seller_notes: notes } });
  expect(value('Seller notes').textContent).toBe(notes);
  expect(value('Seller notes').querySelector('script,img,a')).toBeNull();
});

it('collapses long lists and copies only the requested hash', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  show();
  for (const name of ['model families', 'exclusions', 'file hashes']) {
    const summary = screen.getByText(`More ${name} (1)`);
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(details.querySelectorAll('li')).toHaveLength(1);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Copy file hash 4' }));
  expect(writeText).toHaveBeenCalledWith(fullCard.platform_checked_facts.file_hashes[3]);
  expect(await screen.findByText('Copied')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy file hash 1' }));
  expect(await screen.findByText('Select the hash to copy it manually.')).toBeTruthy();
});

it.each([
  ['PDF', 'pdf', 'attachment; filename="Sales report.pdf"', 'Sales report.pdf'],
  ['Markdown', 'md', "attachment; filename=report.md; filename*=UTF-8''ventes%20%C3%A9t%C3%A9.md", 'ventes été.md'],
  ['JSON', 'json', '', 'retail-sales-procurement-sheet.json'],
  ['PDF', 'pdf', "attachment; filename*=UTF-8''%ZZ; filename=sheet.pdf", 'sheet.pdf'],
  ['PDF', 'pdf', 'attachment; filename="../sheet.pdf"', 'retail-sales-procurement-sheet.pdf'],
])('downloads %s without credentials using %s and %s', async (name, format, disposition, expected) => {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.ai.market/');
  const fetch = vi.fn().mockResolvedValue(new Response('sheet', {
    headers: disposition ? { 'Content-Disposition': disposition } : {},
  }));
  vi.stubGlobal('fetch', fetch);
  const createObjectURL = vi.fn().mockReturnValue('blob:sheet');
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  show();
  const link = screen.getByRole('link', { name });
  const url = `https://api.ai.market/api/v1/public/listings/${listingId}/procurement-sheet?format=${format}`;
  expect(link.getAttribute('href')).toBe(url);
  fireEvent.click(link);
  expect(fetch).toHaveBeenCalledWith(url, { credentials: 'omit', cache: 'no-store' });
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe(expected);
  expect(createObjectURL).toHaveBeenCalledOnce();
});

const code = 'PROCUREMENT_PDF_UNSUPPORTED_SCRIPT';
const retry = 'The sheet could not be downloaded. Please try again.';
it.each([
  [422, { detail: { code, message: 'Unsupported script', fallback_formats: ['md', 'json'] } }, "The PDF is not available for this listing's language yet. Use Markdown or JSON."],
  [422, { detail: code }, retry],
  [422, { code }, retry],
  [422, { error: { code } }, retry],
  [404, {}, 'This sheet is no longer available.'],
  [429, {}, 'The sheet could not be downloaded. Please try again.'],
  [503, {}, 'The sheet could not be downloaded. Please try again.'],
  [422, { detail: 'private error' }, 'The sheet could not be downloaded. Please try again.'],
] as const)('handles HTTP %i with public copy and usable alternatives', async (status, body, message) => {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body, { status })));
  const { container } = show({ ...fullCard, seller_declaration: { ...fullCard.seller_declaration, seller_notes: chineseNotes } });
  fireEvent.click(screen.getByRole('link', { name: 'PDF' }));
  expect((await screen.findByText(message)).getAttribute('role')).toBe('status');
  expect(container.textContent).not.toContain('private error');
  expect(screen.getByRole('link', { name: 'Markdown' }).getAttribute('href')).toBe(`https://api.example/api/v1/public/listings/${listingId}/procurement-sheet?format=md`);
  expect(screen.getByRole('link', { name: 'JSON' }).getAttribute('href')).toContain('format=json');
});
