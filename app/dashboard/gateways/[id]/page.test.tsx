// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import GatewayPage from './page';
import { bodies, file, gateway } from '../fixtures';
import { dateLabel, DESCRIPTION_CONFIRMATION } from '@/components/gateways/presentation';
import type { SellerGateway } from '@/types/sellerGateway';

const api = vi.hoisted(() => ({
  capabilities: vi.fn(), list: vi.fn(), get: vi.fn(), files: vi.fn(), file: vi.fn(), received: vi.fn(),
  patch: vi.fn(), door: vi.fn(), ack: vi.fn(), revoke: vi.fn(), describe: vi.fn(), createDraft: vi.fn(), saveSource: vi.fn(), push: vi.fn(),
}));
const route = vi.hoisted(() => ({ id: 'gateway-1' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: route.id }), useRouter: () => ({ push: api.push }) }));
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock('@/api/capabilities', () => ({ getCapabilities: api.capabilities }));
vi.mock('@/api/listings', () => ({ createDraftListing: api.createDraft }));
vi.mock('@/api/sellerGateways', async (original) => ({
  ...await original<typeof import('@/api/sellerGateways')>(),
  listSellerGateways: api.list, getSellerGateway: api.get, listGatewayFiles: api.files, getGatewayFile: api.file,
  listReceivedMessages: api.received, patchSellerGateway: api.patch, startDoorCheck: api.door,
  acknowledgeGatewayIdentity: api.ack, revokeSellerGateway: api.revoke, describeGatewayFile: api.describe,
  saveGatewayListingSource: api.saveSource,
  gatewayErrorDetails: (error: { response?: { data?: { error?: { details?: object } } } }) => error.response?.data?.error?.details ?? null,
}));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  vi.clearAllMocks();
  route.id = 'gateway-1';
  api.capabilities.mockResolvedValue({ seller: { effective_status: 'active' } });
  api.list.mockResolvedValue([gateway]); api.get.mockResolvedValue(gateway);
  api.files.mockResolvedValue({ files: [file], next_cursor: null });
  api.file.mockResolvedValue({ data: file, retryAfter: null });
  api.received.mockResolvedValue({ messages: [], next_cursor: null });
  api.patch.mockResolvedValue(gateway); api.ack.mockResolvedValue({ ...gateway, identity_ack_at: '2026-01-01T00:00:00Z' });
  api.door.mockResolvedValue({ data: { door_check: { state: 'pending', checked_at: '2026-01-01T00:00:00Z', failure_code: null, certificate_flags: [] } }, retryAfter: 2 });
  api.describe.mockResolvedValue({ data: { ...file, description: { ...file.description, state: 'requested' } }, retryAfter: 10 });
  api.createDraft.mockResolvedValue({ id: 'listing-1', status: 'draft' });
  api.saveSource.mockResolvedValue({ type: 'gateway', gateway_id: 'gateway-1', file_ids: [file.file_id] });
  useAuthStore.setState({ hydrated: true, isAuthenticated: true, isLoading: false });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.useRealTimers(); });
async function ready() { render(<GatewayPage />); await screen.findByText('Test gateway', { selector: 'h1' }); }

const describedFile = { ...file, offerable: true, description: { ...file.description, state: 'described' as const, row_count: 2, columns: [{ name: 'safe', type: 'integer', null_rate_pct: 0, distinct_bucket: '2-10' }] } };

const amountFormat = 'Enter a USD amount. Use a dot or comma for up to two decimal places and omit thousands separators.';
const privateDraftMinimum = 'Enter 0 or at least US$25 for this private draft.';
const privateDraftNotice = 'You can save this price in a private draft. To publish a public commercial listing, set the price to at least US$250.';
const publicationNotice = 'Publishing a public commercial listing requires at least US$250. You can save a lower draft price.';
const legacyDraftNotice = 'Enter $0 for a free listing, or set a price of at least $25.';
const draftAdmissionModes = [
  { flag: 'true', priceLabel: 'Price (USD)', otherPriceLabel: 'Price', invalidPriceAlert: privateDraftMinimum },
  { flag: 'false', priceLabel: 'Price', otherPriceLabel: 'Price (USD)',
    invalidPriceAlert: 'Select 1 to 200 files that are ready to list. Enter a title of 3–255 characters, a description of at least 10 characters, and a price of $0 or at least $25.' },
] as const;
const draftFields = { title: 'Safe data', description: 'A useful data set', model_provider: 'anthropic', listing_type: 'raw' };
const safeColumns = [{ name: 'safe', type: 'integer' }];

it.each([undefined, 'false', 'true'].flatMap(flag => [
  { flag, entered: '99,50', amount: 99.5 },
  { flag, entered: '1000000.00', amount: 1_000_000 },
]))('retains invalid gateway prices and submits $entered as $amount with flag $flag', async ({ flag, entered, amount }) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  const price = screen.getByLabelText<HTMLInputElement>(flag === 'true' ? 'Price (USD)' : 'Price', { exact: true });
  const create = screen.getByRole('button', { name: 'Create draft' });
  for (const value of ['99,', '1,000', '1,000.00', '250.001']) {
    fireEvent.change(price, { target: { value } });
    fireEvent.click(create);
    expect(api.createDraft).not.toHaveBeenCalled();
    expect(price.value).toBe(value);
    expect(price.getAttribute('aria-invalid')).toBe('true');
    const guidance = screen.getByRole('alert');
    expect(price.getAttribute('aria-describedby')).toBe(guidance.id);
    expect(guidance.textContent).toBe(flag === 'true' ? amountFormat : amountFormat + ' Enter 0 for a free listing.');
  }
  fireEvent.change(price, { target: { value: entered } });
  fireEvent.click(create);
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price: amount, data_format: 'csv', schema_info: { row_count: 2, columns: safeColumns },
  });
  expect(price.value).toBe(entered);
});

it.each(draftAdmissionModes)('creates a raw draft from selected offerable files, saves its source, then opens the editor with flag $flag', async ({ flag, priceLabel }) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  const second = { ...describedFile, file_id: 'second', display_name: 'second.csv', description: { ...describedFile.description, row_count: 3 } };
  api.files.mockResolvedValue({ files: [describedFile, second], next_cursor: null });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByLabelText('Select second.csv'));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  fireEvent.change(screen.getByLabelText(priceLabel, { exact: true }), { target: { value: '25' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price: 25, data_format: 'csv', schema_info: { row_count: 5, columns: safeColumns },
  });
  expect(api.saveSource).toHaveBeenCalledWith('listing-1', { type: 'gateway', gateway_id: 'gateway-1', file_ids: [describedFile.file_id, 'second'] });
  expect(api.createDraft.mock.invocationCallOrder[0]).toBeLessThan(api.saveSource.mock.invocationCallOrder[0]);
  expect(api.saveSource.mock.invocationCallOrder[0]).toBeLessThan(api.push.mock.invocationCallOrder[0]);
});

it.each(draftAdmissionModes.flatMap(mode => [
  { value: '0', price: 0, floorGuidance: privateDraftNotice },
  { value: '10', price: undefined, floorGuidance: privateDraftMinimum },
  { value: '24.99', price: undefined, floorGuidance: privateDraftMinimum },
  { value: '25', price: 25, floorGuidance: privateDraftNotice },
  { value: '249.99', price: 249.99, floorGuidance: privateDraftNotice },
  { value: '250', price: 250, floorGuidance: publicationNotice },
].map(amount => ({ ...mode, ...amount }))))('uses draft admission for gateway guidance and submission at USD $value with flag $flag', async ({
  flag, priceLabel, otherPriceLabel, invalidPriceAlert, value, price, floorGuidance,
}) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  const field = screen.getByLabelText<HTMLInputElement>(priceLabel, { exact: true });
  expect(screen.queryByLabelText(otherPriceLabel, { exact: true })).toBeNull();
  fireEvent.change(field, { target: { value } });
  const guidance = flag === 'true' ? floorGuidance : legacyDraftNotice;
  expect(screen.getByText(guidance, { exact: true })).toBeTruthy();
  for (const otherGuidance of [privateDraftNotice, privateDraftMinimum, publicationNotice, legacyDraftNotice]) {
    if (otherGuidance !== guidance) expect(screen.queryByText(otherGuidance, { exact: true })).toBeNull();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  if (price === undefined) {
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(invalidPriceAlert);
    expect(field.getAttribute('aria-invalid')).toBe(flag === 'true' ? 'true' : null);
    expect(field.getAttribute('aria-describedby')).toBe(flag === 'true' ? alert.id : null);
    expect(api.createDraft).not.toHaveBeenCalled();
    expect(api.saveSource).not.toHaveBeenCalled();
    expect(api.push).not.toHaveBeenCalled();
    expect(field.value).toBe(value);
    return;
  }
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price, data_format: 'csv', schema_info: { row_count: 2, columns: safeColumns },
  });
  expect(field.value).toBe(value);
});

it('preserves the entered draft amount when the writer refuses an invalid USD price', async () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce({ response: { status: 422, data: { detail: {
    code: 'public_price_invalid', field: 'price', currency: 'USD', minimum_cents: 25000,
    message: 'Enter a valid USD price with at most two decimal places.',
  } } } });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  const price = screen.getByLabelText<HTMLInputElement>('Price (USD)');
  fireEvent.change(price, { target: { value: '25,50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  expect((await screen.findByRole('alert')).textContent).toBe(amountFormat);
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price: 25.5, data_format: 'csv', schema_info: { row_count: 2, columns: safeColumns },
  });
  expect(price.value).toBe('25,50');
  expect(price.getAttribute('aria-invalid')).toBe('true');
  expect(api.saveSource).not.toHaveBeenCalled();
  expect(api.push).not.toHaveBeenCalled();
});

it.each([
  ['text/csv', 'csv'],
  ['text/tab-separated-values', 'tsv'],
  ['application/x-ndjson', 'jsonl'],
  ['application/vnd.apache.parquet', 'parquet'],
])('sends the common table format %s as %s', async (mediaType, dataFormat) => {
  const table = { ...describedFile, media_type: mediaType };
  api.files.mockResolvedValue({ files: [table], next_cursor: null });
  await ready();
  await createFrom([table.display_name]);
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price: 0, data_format: dataFormat, schema_info: { row_count: 2, columns: safeColumns },
  });
});

async function createFrom(names: string[]) {
  names.forEach(name => fireEvent.click(screen.getByLabelText(`Select ${name}`)));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
}

it.each(['name', 'type'] as const)('accepts tables with different column %ss without claiming a common schema', async key => {
  const different = { ...describedFile, file_id: 'different', display_name: 'different.csv', description: { ...describedFile.description, columns: [{ ...describedFile.description.columns[0], [key]: 'different' }] } };
  api.files.mockResolvedValue({ files: [describedFile, different], next_cursor: null });
  await ready();
  await createFrom([describedFile.display_name, different.display_name]);
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price: 0, data_format: 'csv', schema_info: { row_count: 4, columns: [] },
  });
  expect(api.saveSource.mock.calls[0][1].file_ids).toEqual([describedFile.file_id, different.file_id]);
});

const opaqueFile = { ...describedFile, file_id: 'opaque', display_name: 'file-12345678.bin', media_type: 'application/octet-stream', size_bytes: 17, description: { ...describedFile.description, row_count: 0, columns: [] } };

it.each([false, true])('accepts mixed tables and other files (other first: %s)', async otherFirst => {
  api.files.mockResolvedValue({ files: [describedFile, opaqueFile], next_cursor: null });
  await ready();
  await createFrom(otherFirst ? [opaqueFile.display_name, describedFile.display_name] : [describedFile.display_name, opaqueFile.display_name]);
  expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({
    ...draftFields, price: 0, data_format: 'csv', schema_info: { row_count: 2, columns: safeColumns },
  });
  expect(api.saveSource.mock.calls[0][1].file_ids).toEqual(otherFirst ? [opaqueFile.file_id, describedFile.file_id] : [describedFile.file_id, opaqueFile.file_id]);
});

it('creates an all-other-files listing without claiming a table format or rows', async () => {
  api.files.mockResolvedValue({ files: [opaqueFile], next_cursor: null });
  await ready();
  await createFrom([opaqueFile.display_name]);
  expect(api.createDraft.mock.calls).toStrictEqual([[{
    ...draftFields, price: 0, schema_info: { row_count: 0, columns: [] },
  }]]);
});

it('creates mixed table formats with shared columns and no single data_format', async () => {
  const second = { ...describedFile, file_id: 'ndjson', display_name: 'table.bin', media_type: 'application/x-ndjson' };
  api.files.mockResolvedValue({ files: [opaqueFile, second, describedFile], next_cursor: null });
  await ready();
  await createFrom([opaqueFile.display_name, second.display_name, describedFile.display_name]);
  expect(api.createDraft.mock.calls).toStrictEqual([[{
    ...draftFields, price: 0, schema_info: { row_count: 4, columns: safeColumns },
  }]]);
});

it('labels other files with their type and size without an empty column table', async () => {
  api.files.mockResolvedValue({ files: [opaqueFile], next_cursor: null });
  await ready();
  const description = screen.getByRole('heading', { name: opaqueFile.display_name }).parentElement!;
  expect(within(description).getByText(/File · <0.1 KB/)).toBeTruthy();
  expect(within(description).queryByRole('table')).toBeNull();
  expect(description.textContent).not.toContain('application/octet-stream');
  expect(description.textContent).not.toContain('Rows:');
});

it('still renders row counts for tables with all columns dropped', async () => {
  const table = { ...describedFile, description: { ...describedFile.description, columns: [] } };
  api.files.mockResolvedValue({ files: [table], next_cursor: null });
  await ready();
  expect(screen.getByText(/Rows: 2/)).toBeTruthy();
  expect(screen.queryByText(/File \(not a table\)/)).toBeNull();
});

it('does not select a non-offerable file or show creation on a revoked gateway', async () => {
  api.files.mockResolvedValue({ files: [file], next_cursor: null });
  await ready();
  expect((screen.getByLabelText(`Select ${file.display_name}`) as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Create listing' })).toBeNull();
  cleanup();
  api.get.mockResolvedValue({ ...gateway, status: 'revoked' });
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  await ready();
  expect(screen.queryByLabelText(`Select ${describedFile.display_name}`)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Create listing' })).toBeNull();
});

it('shows backend errors and stays on the gateway page', async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce({ response: { data: { detail: { error: 'capability_required', missing_steps: ['totp_enabled'] } } } });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  expect((await screen.findByRole('alert')).textContent).toContain('We could not save the draft.');
  expect(api.saveSource).not.toHaveBeenCalled();
  expect(api.push).not.toHaveBeenCalled();
  api.createDraft.mockRejectedValueOnce({ response: { status: 403, data: { detail: { code: 'TERMS_ACCEPTANCE_REQUIRED', terms_url: '/legal/terms', acceptance_url: '/legal/terms' } } } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  expect((await screen.findByRole('link', { name: 'Review and accept Terms' })).getAttribute('href')).toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Fgateways%2Fgateway-1');
  expect(api.push).not.toHaveBeenCalled();
});

const termsRequired = { response: { status: 403, data: { detail: { code: 'TERMS_ACCEPTANCE_REQUIRED', terms_url: 'https://evil.test/terms',
  acceptance_url: 'https://evil.test/accept', web_path: '//evil.test/legal/terms/accept?context=seller' } } } };
const termsUnavailable = { response: { status: 503, data: { detail: { code: 'TERMS_CHECK_UNAVAILABLE', retryable: true } } } };
async function submitDraft(title = 'Safe data') {
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: title } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
}

it('says nothing is saved yet when Terms block draft creation, and keeps the form for the return', async () => {
  const initialUser = useAuthStore.getState().user;
  useAuthStore.setState({ user: { id: 'seller-1' } as never });
  try {
    api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
    api.createDraft.mockRejectedValueOnce(termsRequired);
    await ready();
    await submitDraft('Kept title');
    const message = await screen.findByText('Accept the current Terms to create this draft. Nothing is saved yet. What you entered here stays on this page for when you come back.');
    const alert = message.closest('[role="alert"]') as HTMLElement;
    expect(within(alert).getByRole('link', { name: 'Review and accept Terms' }).getAttribute('href'))
      .toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Fgateways%2Fgateway-1');
    expect(document.body.innerHTML).not.toContain('evil.test');
    expect(screen.queryByText(/Your draft is saved/)).toBeNull();
    expect(api.saveSource).not.toHaveBeenCalled();
    cleanup();

    // Back from the acceptance page: the same form is filled in and the draft is created.
    await ready();
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Kept title');
    expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('A useful data set');
    expect((screen.getByLabelText('Price (USD)', { exact: true }) as HTMLInputElement).value).toBe('0');
    expect((screen.getByLabelText(`Select ${describedFile.display_name}`) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
    expect(api.createDraft).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Kept title', price: 0 }));
    cleanup();
    await ready();
    expect(screen.queryByLabelText('Title')).toBeNull();
  } finally { useAuthStore.setState({ user: initialUser }); sessionStorage.clear(); }
});

it('offers a retry when the Terms check is unavailable during draft creation', async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(termsUnavailable);
  await ready();
  await submitDraft();
  const alert = (await screen.findByText("We couldn't check your Terms acceptance. Nothing is saved yet. Try again.")).closest('[role="alert"]') as HTMLElement;
  expect(within(alert).queryByRole('link')).toBeNull();
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(api.createDraft).toHaveBeenCalledTimes(2);
});

it.each([
  ['another 403', { response: { status: 403, data: { detail: { code: 'SELLER_SUSPENDED' } } } }],
  ['the Terms code without a status', { response: { data: { detail: { code: 'TERMS_ACCEPTANCE_REQUIRED' } } } }],
  ['another 503', { response: { status: 503, data: { detail: 'Listing publication is unavailable' } } }],
  ['the outage code on a 403', { response: { status: 403, data: { detail: { code: 'TERMS_CHECK_UNAVAILABLE' } } } }],
])('keeps the generic draft error for %s', async (_name, error) => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(error);
  await ready();
  await submitDraft();
  expect((await screen.findByRole('alert')).textContent).toBe('We could not save the draft. Check your file selection and try again.');
  expect(screen.queryByRole('link', { name: 'Review and accept Terms' })).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

const draftStashKey = 'seller-terms-gateway-draft:seller-1:gateway-1';
async function asSeller(test: () => Promise<void>) {
  const initialUser = useAuthStore.getState().user;
  useAuthStore.setState({ user: { id: 'seller-1' } as never });
  try { await test(); } finally { useAuthStore.setState({ user: initialUser }); sessionStorage.clear(); }
}

it('removes the kept draft input once the draft is created in the same tab', () => asSeller(async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(termsRequired);
  await ready();
  await submitDraft('Kept title');
  await screen.findByRole('link', { name: 'Review and accept Terms' });
  expect(sessionStorage.getItem(draftStashKey)).not.toBeNull();
  // Terms accepted in another tab; the seller finishes here.
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(sessionStorage.getItem(draftStashKey)).toBeNull();
}));

it.each([
  ['title', () => fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Changed title' } }), { title: 'Changed title' }],
  ['description', () => fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A changed data set' } }), { description: 'A changed data set' }],
  ['price', () => fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '30' } }), { price: '30' }],
  ['file selection', () => fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`)), { fileIds: [] }],
])('stores the %s the seller changes after a Terms refusal in place of the kept one', (_field, change, changed) => asSeller(async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(termsRequired);
  await ready();
  await submitDraft('Kept title');
  await screen.findByRole('link', { name: 'Review and accept Terms' });
  const kept = { title: 'Kept title', description: 'A useful data set', price: '0', fileIds: [describedFile.file_id] };
  expect(JSON.parse(sessionStorage.getItem(draftStashKey)!)).toEqual(kept);
  change();
  expect(JSON.parse(sessionStorage.getItem(draftStashKey)!)).toEqual({ ...kept, ...changed });
}));

it('brings back the input the seller edited after a Terms refusal', () => asSeller(async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(termsRequired);
  await ready();
  await submitDraft('Kept titel');
  await screen.findByRole('link', { name: 'Review and accept Terms' });
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Kept title' } });
  fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '30' } });
  cleanup();

  // Back from the acceptance page: the latest edits are on the form.
  await ready();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Kept title');
  expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('A useful data set');
  expect((screen.getByLabelText('Price (USD)', { exact: true }) as HTMLInputElement).value).toBe('30');
  expect((screen.getByLabelText(`Select ${describedFile.display_name}`) as HTMLInputElement).checked).toBe(true);
}));

it('stores nothing when the seller edits after a Terms check outage', () => asSeller(async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(termsUnavailable);
  await ready();
  await submitDraft();
  await screen.findByText("We couldn't check your Terms acceptance. Nothing is saved yet. Try again.");
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Changed title' } });
  expect(sessionStorage.length).toBe(0);
}));

it('says when some kept file selections could not be restored on return', () => asSeller(async () => {
  const laterFile = { ...describedFile, file_id: 'later-file', display_name: 'later.csv' };
  sessionStorage.setItem(draftStashKey, JSON.stringify({ title: 'Kept title', description: 'A useful data set', price: '0', fileIds: [describedFile.file_id, laterFile.file_id] }));
  api.files.mockImplementation((_id: string, cursor?: string) => Promise.resolve(cursor ? { files: [laterFile], next_cursor: null } : { files: [describedFile], next_cursor: 'next' }));
  await ready();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Kept title');
  expect((screen.getByLabelText(`Select ${describedFile.display_name}`) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText('Some of the files you selected need to be selected again.').getAttribute('role')).toBe('status');
}));

it('says nothing about file selections when all of them were restored', () => asSeller(async () => {
  sessionStorage.setItem(draftStashKey, JSON.stringify({ title: 'Kept title', description: 'A useful data set', price: '0', fileIds: [describedFile.file_id] }));
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  await ready();
  expect((screen.getByLabelText(`Select ${describedFile.display_name}`) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText('Some of the files you selected need to be selected again.')).toBeNull();
}));

it('keeps the Terms notice and focus on its disabled retry while draft creation is retried', async () => {
  let settle: (value: unknown) => void = () => {};
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce(termsUnavailable).mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  await ready();
  await submitDraft();
  const alert = (await screen.findByText("We couldn't check your Terms acceptance. Nothing is saved yet. Try again.")).closest('[role="alert"]') as HTMLElement;
  const retry = within(alert).getByRole('button', { name: 'Try again' }) as HTMLButtonElement;
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(api.createDraft).toHaveBeenCalledTimes(2));
  expect(retry.isConnected).toBe(true);
  expect(retry.disabled).toBe(true);
  expect(document.activeElement).toBe(retry);
  await act(async () => { settle({ id: 'listing-1' }); });
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(screen.queryByText(/Terms acceptance/)).toBeNull();
});

it('shows a plain-string detail without crashing', async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.createDraft.mockRejectedValueOnce({ response: { data: { detail: 'Invalid listing details' } } });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  expect((await screen.findByRole('alert')).textContent).toContain('We could not save the draft.');
  expect(screen.queryByRole('link', { name: 'Review and accept Terms' })).toBeNull();
});

it('keeps the created draft for a retry when saving the source fails', async () => {
  api.files.mockResolvedValue({ files: [describedFile], next_cursor: null });
  api.saveSource.mockRejectedValueOnce({ response: { data: { error: { code: 'file_not_found' } } } });
  await ready();
  fireEvent.click(screen.getByLabelText(`Select ${describedFile.display_name}`));
  fireEvent.click(screen.getByRole('button', { name: 'Create listing' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Safe data' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A useful data set' } });
  fireEvent.change(screen.getByLabelText('Price (USD)', { exact: true }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  expect((await screen.findByRole('alert')).textContent).toContain('We could not save the draft.');
  expect(api.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/dashboard/listings/listing-1/edit'));
  expect(api.createDraft).toHaveBeenCalledTimes(1);
});

it('hides gateway content when the list is unavailable', async () => {
  api.list.mockRejectedValue({ response: { data: { error: { code: 'gateway_disabled' } } } });
  render(<GatewayPage />);
  await screen.findByRole('button', { name: 'Reload gateway' });
  expect(screen.queryByText('Files', { selector: 'h2' })).toBeNull();
});

it('renders every blocker, a file name, and unknown status and blocker fallbacks', async () => {
  const codes = ['gateway_offline', 'version_below_minimum', 'egress_open', 'egress_unknown', 'door_url_missing', 'door_check_not_passed', 'door_check_stale', 'identity_ack_missing', 'file_not_described', 'file_stale', 'file_missing', 'new_blocker'];
  api.get.mockResolvedValue({ ...gateway, status_reason: 'new_reason', blockers: codes.map(code => ({ code, file_id: code.startsWith('file_') ? file.file_id : undefined })) });
  await ready();
  expect(screen.getByText(/needs attention. Check its status/)).toBeTruthy();
  const list = screen.getByRole('heading', { name: 'Readiness' }).nextElementSibling!;
  expect(within(list as HTMLElement).getAllByRole('listitem')).toHaveLength(codes.length);
  expect(list.textContent).toContain('file-01234567.csv needs a current description');
  expect(list.textContent).toContain('file-01234567.csv changed');
  expect(list.textContent).toContain('file-01234567.csv is missing');
  expect(list.textContent).toContain("We are still checking that this gateway's outbound connection is locked down. If this stays unverified for more than 15 minutes, ask your IT team to run the preflight check or contact ai.market support.");
  expect(list.textContent).toContain('This gateway needs attention. Check its setup');
});

it('shows only the removed message when a revoked gateway still has readiness checks', async () => {
  api.get.mockResolvedValue({ ...gateway, status: 'revoked', blockers: [
    { code: 'gateway_revoked' }, { code: 'egress_unknown' }, { code: 'door_url_missing' },
  ] });
  render(<GatewayPage />);
  const readiness = (await screen.findByRole('heading', { name: 'Readiness' })).parentElement!;
  expect(readiness.textContent).toBe('ReadinessThis connection was removed. Connect a new gateway to deliver future purchases.');
});

it('edits the name and door URL with inline validation', async () => {
  await ready();
  fireEvent.change(screen.getByLabelText('Gateway name'), { target: { value: 'Renamed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('gateway-1', { name: 'Renamed' }));
  fireEvent.change(screen.getByLabelText('Public download address'), { target: { value: 'http://door.example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save download address' }));
  expect(screen.getByText('Use an https URL.')).toBeTruthy();
  api.patch.mockRejectedValueOnce({ response: { data: { error: { code: 'door_url_invalid' } } } });
  fireEvent.change(screen.getByLabelText('Public download address'), { target: { value: 'https://bad.example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save download address' }));
  expect(await screen.findByText('Enter a valid public download address.')).toBeTruthy();
  api.patch.mockRejectedValueOnce({ response: { data: { error: { code: 'door_url_not_https' } } } });
  fireEvent.click(screen.getByRole('button', { name: 'Save download address' }));
  expect(await screen.findByText('Use an https URL.')).toBeTruthy();
  expect(screen.getByText(/wait for the new check before publishing/)).toBeTruthy();
});

it('shows the D-A notice, certificate warnings, and saves acknowledgement', async () => {
  api.get.mockResolvedValue({ ...gateway, door_check: { ...gateway.door_check, certificate_flags: ['organization_in_subject', 'extra_subject_alt_names'] } });
  await ready();
  expect(screen.getByText(/buyers see your download address/)).toBeTruthy();
  expect(screen.getByText(/subject names an organization/)).toBeTruthy();
  expect(screen.getByText(/names hosts besides this address/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText('I have read the identity notice.'));
  fireEvent.click(screen.getByRole('button', { name: 'Acknowledge notice' }));
  await waitFor(() => expect(api.ack).toHaveBeenCalledWith('gateway-1'));
  expect(await screen.findByText(/Acknowledged:/)).toBeTruthy();
});

it('revokes directly and retries with confirmed open orders', async () => {
  await ready();
  api.get.mockResolvedValueOnce({ ...gateway, status: 'revoked', status_reason: null, blockers: [{ code: 'gateway_revoked' }], can_publish: false });
  fireEvent.click(screen.getByRole('button', { name: 'Revoke gateway' }));
  expect(screen.getByText(/Orders with undelivered files become blocked/)).toBeTruthy();
  api.revoke.mockRejectedValueOnce({ response: { data: { error: { code: 'gateway_has_open_orders', details: { open_order_count: 3 } } } } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  expect(await screen.findByText(/3 open orders/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  await waitFor(() => expect(api.revoke).toHaveBeenCalledWith('gateway-1', true));
  expect(await screen.findByText('Connection removed')).toBeTruthy();
});

it('revokes without open orders after one confirmation', async () => {
  await ready();
  api.get.mockResolvedValueOnce({ ...gateway, status: 'revoked', status_reason: null, blockers: [{ code: 'gateway_revoked' }], can_publish: false });
  fireEvent.click(screen.getByRole('button', { name: 'Revoke gateway' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  await waitFor(() => expect(api.revoke).toHaveBeenCalledWith('gateway-1', false));
  expect(await screen.findByText('Connection removed')).toBeTruthy();
});

it('renders authoritative status, reason, blockers and controls after revoke', async () => {
  api.get.mockResolvedValueOnce({ ...gateway, status: 'unsupported', status_reason: 'egress_open', blockers: [], can_publish: true })
    .mockResolvedValueOnce({ ...gateway, status: 'revoked', status_reason: null, blockers: [{ code: 'gateway_revoked' }], can_publish: false });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Revoke gateway' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  expect(await screen.findByText('Connection removed')).toBeTruthy();
  expect(screen.getByText('This connection was removed. Connect a new gateway to deliver future purchases.')).toBeTruthy();
  expect(screen.queryByText(/network can reach more/)).toBeNull();
  expect(screen.queryByText('No blockers.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save name' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check download address' })).toBeNull();
  expect(api.get).toHaveBeenCalledTimes(2);
});

it('shows safe revoked state when the post-revoke refresh fails', async () => {
  api.get.mockResolvedValueOnce({ ...gateway, status: 'unsupported', status_reason: 'egress_open', blockers: [], can_publish: true })
    .mockRejectedValueOnce(new Error('network'));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Revoke gateway' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  expect(await screen.findByText('Connection removed')).toBeTruthy();
  expect(screen.getByText('This connection was removed. Connect a new gateway to deliver future purchases.')).toBeTruthy();
  expect(screen.queryByText(/network can reach more/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save name' })).toBeNull();
});

it('confirms exact description text, polls to described, and renders columns', async () => {
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Describe' }));
  expect(screen.getByText(DESCRIPTION_CONFIRMATION).textContent).toBe(DESCRIPTION_CONFIRMATION);
  expect(screen.getByText(`aim-gateway preview ${file.file_id}`).closest('details')?.open).toBe(false);
  api.file.mockResolvedValueOnce({ data: { ...file, description: { ...file.description, state: 'described', row_count: 2, sha256: 'a'.repeat(64), columns: [{ name: 'safe', type: 'integer', null_rate_pct: 0, distinct_bucket: '2-10' }] } }, retryAfter: null });
  api.describe.mockResolvedValueOnce({ data: { ...file, description: { ...file.description, state: 'requested' } }, retryAfter: 3 });
  // Install fake timers before the response schedules its polling timeout.
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm describe' })); });
  expect(api.describe).toHaveBeenCalledWith('gateway-1', file.file_id);
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(screen.getByText('safe')).toBeTruthy();
  expect(screen.getByText(/Rows: 2/)).toBeTruthy();
});

it.each([['gateway_offline', 'offline'], ['already_described', 'description already exists'], ['confirmation_required', 'Confirm the description']])('shows describe error %s', async (code, text) => {
  api.describe.mockRejectedValue({ response: { data: { error: { code } } } });
  await ready(); fireEvent.click(screen.getByRole('button', { name: 'Describe' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm describe' }));
  expect(await screen.findByText(new RegExp(text))).toBeTruthy();
});

it('renders failed and stale descriptions', async () => {
  api.files.mockResolvedValue({ files: [{ ...file, description: { ...file.description, state: 'failed', failure_code: 'read_error' } }, { ...file, file_id: 'another', display_name: 'another.csv', description: { ...file.description, state: 'stale' } }], next_cursor: null });
  await ready();
  expect(screen.getByText(/gateway could not read this file/)).toBeTruthy();
  expect(screen.getByText(/File changed. Describe it again/)).toBeTruthy();
});

it.each([['unsupported_format', 'could not be described'], ['read_error', 'could not read'], ['gateway_timeout', 'did not finish'], ['future_failure', 'could not be described']])('renders description failure %s', async (code, text) => {
  api.files.mockResolvedValue({ files: [{ ...file, description: { ...file.description, state: 'failed', failure_code: code } }], next_cursor: null });
  await ready();
  expect(screen.getByText(new RegExp(text))).toBeTruthy();
});

it('loads the next file page without showing a path', async () => {
  api.files.mockResolvedValueOnce({ files: [file], next_cursor: file.file_id })
    .mockResolvedValueOnce({ files: [{ ...file, file_id: 'second', display_name: 'second.csv' }], next_cursor: null });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Load more files' }));
  expect(await screen.findByText('second.csv')).toBeTruthy();
  expect(api.files).toHaveBeenCalledWith('gateway-1', file.file_id);
  expect(document.body.textContent).not.toContain('/private/source/data.csv');
});

it('clears files, cursors and messages while loading a different route id', async () => {
  api.files.mockResolvedValueOnce({ files: [file], next_cursor: file.file_id })
    .mockResolvedValueOnce({ files: [], next_cursor: null });
  api.received.mockResolvedValueOnce({ messages: [{ seq: 1, received_at: '2026-01-01T00:00:00Z', message_type: 'hello', body: bodies.hello }], next_cursor: '1' })
    .mockResolvedValueOnce({ messages: [], next_cursor: null });
  const view = render(<GatewayPage />);
  await screen.findByText('file-01234567.csv');
  await screen.findByText(/test-only-nonce/);
  fireEvent.click(screen.getByLabelText('I have read the identity notice.'));
  expect((screen.getByLabelText('I have read the identity notice.') as HTMLInputElement).checked).toBe(true);
  route.id = 'gateway-2';
  api.get.mockResolvedValueOnce({ ...gateway, name: 'Second gateway' });
  view.rerender(<GatewayPage />);
  expect(screen.getByText('Loading…')).toBeTruthy();
  expect(await screen.findByText('Second gateway')).toBeTruthy();
  expect((screen.getByLabelText('I have read the identity notice.') as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByText('file-01234567.csv')).toBeNull();
  expect(screen.queryByText(/test-only-nonce/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Load more files' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Load more messages' })).toBeNull();
});

it('ignores a revoke refresh for the previous route id', async () => {
  let resolveRefresh!: (value: SellerGateway) => void;
  const view = render(<GatewayPage />);
  await screen.findByText('Test gateway', { selector: 'h1' });
  api.get.mockImplementationOnce(() => new Promise<SellerGateway>(resolve => { resolveRefresh = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Revoke gateway' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  route.id = 'gateway-2';
  api.get.mockResolvedValueOnce({ ...gateway, name: 'Second gateway' });
  view.rerender(<GatewayPage />);
  expect(await screen.findByText('Second gateway')).toBeTruthy();
  await act(async () => { resolveRefresh({ ...gateway, name: 'First gateway revoked', status: 'revoked' }); });
  expect(screen.getByText('Second gateway', { selector: 'h1' })).toBeTruthy();
  expect(screen.queryByText('First gateway revoked')).toBeNull();
});

it('paginates received messages, filters, shows gaps, and formats vector bodies', async () => {
  api.received.mockResolvedValueOnce({ messages: [{ seq: 1, received_at: '2026-01-01T00:00:00Z', message_type: 'hello', body: bodies.hello }], next_cursor: '1' })
    .mockResolvedValueOnce({ messages: [{ seq: 3, received_at: '2026-01-01T00:00:00Z', message_type: 'inventory', body: bodies.inventory }], next_cursor: null })
    .mockResolvedValueOnce({ messages: [{ seq: 4, received_at: '2026-01-01T00:00:00Z', message_type: 'receipt', body: bodies.receipt }], next_cursor: null });
  await ready();
  expect(screen.getByText(/test-only-nonce/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Load more messages' }));
  expect(await screen.findByText('Messages 2 to 2 missing')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Message type'), { target: { value: 'receipt' } });
  await waitFor(() => expect(api.received).toHaveBeenCalledWith('gateway-1', undefined, 100, 'receipt'));
  expect(screen.getByText(/blocks_verified/)).toBeTruthy();
  expect(screen.queryByText(/buyer_identifier/)).toBeNull();
});

it('renders each contract vector message body as formatted JSON', async () => {
  api.received.mockResolvedValue({ messages: Object.entries(bodies).map(([message_type, body], index) => ({ seq: index + 1, received_at: '2026-01-01T00:00:00Z', message_type, body })), next_cursor: null });
  await ready();
  const log = screen.getByText('Show support log').closest('details')!;
  expect(log.open).toBe(false);
  expect(within(log).getAllByRole('listitem')).toHaveLength(9);
  for (const body of Object.values(bodies)) expect(log.textContent).toContain(JSON.stringify(body, null, 2));
  expect(document.body.textContent).not.toContain('buyer_identifier');
});

it.each(['dns_failed', 'address_not_public', 'tls_failed', 'redirect_refused', 'timeout', 'bad_signature', 'gateway_mismatch', 'response_too_large', 'future_failure'])('shows door failure %s', async (code) => {
  api.get.mockResolvedValue({ ...gateway, door_check: { state: 'failed', checked_at: '2026-01-01T00:00:00Z', failure_code: code, certificate_flags: [] } } satisfies SellerGateway);
  await ready();
  const messages: Record<string, string> = {
    dns_failed: 'could not find the public download address', address_not_public: 'is not publicly reachable', tls_failed: 'could not make a secure connection',
    redirect_refused: 'redirected the check', timeout: 'did not respond in time', bad_signature: 'could not confirm the response came from your gateway',
    gateway_mismatch: 'different gateway', response_too_large: 'was too large', future_failure: 'could not verify the download address',
  };
  expect(screen.getByRole('alert').textContent).toContain(messages[code]);
});

const resetAt = '2026-12-03T08:12:34Z';
it.each([
  ['door_check_rate_limited', undefined, 'Wait before requesting another check.'],
  ['door_check_rate_limited', resetAt, `Please wait until ${dateLabel(resetAt)} before requesting another check.`],
  ['door_url_missing', undefined, 'Add a public download address'],
])('shows door start error %s with reset time %s', async (code, reset_at, text) => {
  api.door.mockRejectedValue({ response: { data: { error: { code, details: { reset_at } } } } });
  await ready(); fireEvent.click(screen.getByRole('button', { name: 'Check download address' }));
  expect(await screen.findByText(content => content.includes(text))).toBeTruthy();
});

it.each(['passed', 'failed'])('polls door check to %s', async (state) => {
  await ready();
  api.get.mockResolvedValue({ ...gateway, door_check: { state, checked_at: '2026-01-01T00:00:00Z', failure_code: state === 'failed' ? 'dns_failed' : null, certificate_flags: [] } });
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Check download address' }));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.getByText(state === 'passed' ? /Address reachable/ : /Address needs attention/)).toBeTruthy();
});

const pendingGateway = { ...gateway, door_check: { ...gateway.door_check, state: 'pending' as const } };
async function readyWithFakeTimers() {
  vi.useFakeTimers();
  await act(async () => { render(<GatewayPage />); });
  expect(screen.getByText('Test gateway', { selector: 'h1' })).toBeTruthy();
}

it('polls an initially pending door check once after two seconds and renders passed', async () => {
  api.get.mockResolvedValueOnce(pendingGateway).mockResolvedValueOnce({ ...gateway, door_check: { ...gateway.door_check, state: 'passed' } });
  await readyWithFakeTimers();
  expect(api.get).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1_999); });
  expect(api.get).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Address reachable/)).toBeTruthy();
});

it('keeps polling a pending check after Run door check is rate limited', async () => {
  api.get.mockResolvedValueOnce(pendingGateway).mockResolvedValueOnce({ ...gateway, door_check: { ...gateway.door_check, state: 'passed' } });
  api.door.mockRejectedValueOnce({ response: { data: { error: { code: 'door_check_rate_limited' } } } });
  await readyWithFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Check download address' }));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText(/Wait before requesting another check/)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Address reachable/)).toBeTruthy();
  expect(screen.queryByText(/Wait before requesting another check/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(api.get).toHaveBeenCalledTimes(2);
});

it('polls a pending door URL PATCH and renders the failure code message', async () => {
  api.patch.mockResolvedValueOnce(pendingGateway);
  api.get.mockResolvedValueOnce(gateway).mockResolvedValueOnce({ ...gateway, door_check: { ...gateway.door_check, state: 'failed', failure_code: 'dns_failed' } });
  await readyWithFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Save download address' }));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Address needs attention/)).toBeTruthy();
  expect(screen.getByText(/could not find the public download address/)).toBeTruthy();
});

it('stops a pending door check at thirty seconds', async () => {
  api.get.mockResolvedValue(pendingGateway);
  await readyWithFakeTimers();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(api.get).toHaveBeenCalledTimes(16);
  expect(screen.getByText(/still pending/)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(api.get).toHaveBeenCalledTimes(16);
});

it('continues after one failed refresh and clears the error when the check resolves', async () => {
  api.get.mockResolvedValueOnce(pendingGateway).mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ ...gateway, door_check: { ...gateway.door_check, state: 'failed', failure_code: 'dns_failed' } });
  await readyWithFakeTimers();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/could not be refreshed/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(api.get).toHaveBeenCalledTimes(3);
  expect(screen.getByText(/Address needs attention/)).toBeTruthy();
  expect(screen.queryByText(/could not be refreshed/)).toBeNull();
});

it('shows still pending after a failed refresh followed by successful pending refreshes', async () => {
  api.get.mockResolvedValueOnce(pendingGateway).mockRejectedValueOnce(new Error('network')).mockResolvedValue(pendingGateway);
  await readyWithFakeTimers();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText(/still pending/)).toBeTruthy();
  expect(screen.queryByText(/could not be refreshed/)).toBeNull();
});

it('shows a refresh error only after the deadline if refreshes keep failing', async () => {
  api.get.mockResolvedValueOnce(pendingGateway).mockRejectedValue(new Error('network'));
  await readyWithFakeTimers();
  await act(async () => { await vi.advanceTimersByTimeAsync(28_000); });
  expect(screen.queryByText(/could not be refreshed/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.getByText(/could not be refreshed/)).toBeTruthy();
});

it('cancels the existing door loop when Run door check starts a new one', async () => {
  api.get.mockResolvedValue(pendingGateway);
  await readyWithFakeTimers();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  fireEvent.click(screen.getByRole('button', { name: 'Check download address' }));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(api.get).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(api.get).toHaveBeenCalledTimes(2);
});

it('makes no more door requests after unmount', async () => {
  api.get.mockResolvedValue(pendingGateway);
  vi.useFakeTimers();
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<GatewayPage />); });
  expect(api.get).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(api.get).toHaveBeenCalledTimes(1);
});

it.each([
  [['totp_enabled', 'stripe_payouts_live']],
  [['stripe_payouts_live']],
  [['future_step']],
])('guides seller setup for %j', async (missing_steps) => {
  api.capabilities.mockResolvedValue({ seller: { persisted_status: 'active', effective_status: 'provisioning', missing_steps } });
  api.list.mockRejectedValue({ response: { status: 403, data: { detail: {
    error: 'capability_required', capability: 'seller', persisted_status: 'active',
    effective_status: 'provisioning', missing_steps, reason: 'readiness_gap',
  } } } });
  render(<GatewayPage />);
  await screen.findByText('Finish your seller account setup before connecting a gateway.');
  expect(screen.getAllByRole('listitem')).toHaveLength(missing_steps.length);
  if (missing_steps.includes('totp_enabled')) expect(screen.getByRole('link', { name: 'Turn on two-step sign-in' }).getAttribute('href')).toBe('/dashboard/settings#security');
  if (missing_steps.includes('stripe_payouts_live')) expect(screen.getByRole('link', { name: 'Finish Stripe payouts setup' }).getAttribute('href')).toBe('/dashboard');
  if (missing_steps.includes('future_step')) {
    expect(screen.getByRole('link', { name: 'Review seller setup' }).getAttribute('href')).toBe('/dashboard');
  }
  expect(screen.queryByText('Gateways are not available.')).toBeNull();
});

it('gives the platform switch precedence over missing seller steps', async () => {
  api.capabilities.mockResolvedValue({ seller: { persisted_status: 'provisioning', effective_status: 'provisioning', missing_steps: ['totp_enabled'] } });
  api.list.mockRejectedValue({ response: { status: 404, data: { error: { code: 'gateway_disabled' } } } });
  render(<GatewayPage />);
  await screen.findByRole('button', { name: 'Reload gateway' });
  expect(screen.queryByRole('region', { name: 'Seller setup' })).toBeNull();
});

it.each([
  ['network failure', new Error('network')],
  ['HTTP 500', { response: { status: 500, data: {} } }],
])('shows a load error for a provisioning seller after %s', async (_label, error) => {
  api.capabilities.mockResolvedValue({ seller: { effective_status: 'provisioning', missing_steps: ['totp_enabled'] } });
  api.list.mockRejectedValue(error);
  render(<GatewayPage />);
  await screen.findByRole('alert');
  expect(screen.queryByRole('region', { name: 'Seller setup' })).toBeNull();
  expect(screen.queryByText('Gateways are not available.')).toBeNull();
});

it('uses fresh readiness from a capability-required response', async () => {
  api.capabilities.mockResolvedValue({ seller: { persisted_status: 'active', effective_status: 'active', missing_steps: [] } });
  api.list.mockRejectedValue({ response: { status: 403, data: { detail: {
    error: 'capability_required', capability: 'seller', persisted_status: 'active',
    effective_status: 'provisioning', missing_steps: ['stripe_payouts_live'], reason: 'readiness_gap',
  } } } });
  render(<GatewayPage />);
  await screen.findByRole('link', { name: 'Finish Stripe payouts setup' });
  expect(screen.queryByRole('link', { name: 'Turn on two-step sign-in' })).toBeNull();
});
