// @vitest-environment jsdom
import * as storageTerms from '@/lib/workspaceStorage';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/components/seller-workspace/VectoraizImport',()=>({default:()=>null}));
import type { ConnectionMutationResponse, SellerWorkspaceConnection } from '@/api/sellerWorkspace';
import { connectorPolicy } from '@/components/seller-workspace/connectorPolicy';

const api = vi.hoisted(() => ({
  getSellerWorkspaceCapabilities: vi.fn(), listSellerWorkspaceConnections: vi.fn(),
  saveConnector: vi.fn(), saveR2Connection: vi.fn(), createIdempotencyKey: vi.fn(),
  disconnectSellerWorkspaceConnection: vi.fn(),
}));
vi.mock('@/api/sellerWorkspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/sellerWorkspace')>(), ...api,
}));
// Keep the actual workspace, provider controls, overview navigation and R2 form mounted.
// Unrelated listing panels never call a backend in this suite.
vi.mock('@/api/sellerListingAssistant', () => ({ createListingAssistant: () => ({}) }));
vi.mock('@/components/seller-workspace/WorkspaceBatchSigning', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/WorkspaceData', () => ({ WorkspaceData: () => null }));
vi.mock('@/components/seller-workspace/SavedWorkspaceData', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/SellerReview', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/SellerPublications', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/SellerListingEditor', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/SavedListingEditor', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/SellerListingDraftStore', () => ({
  SellerListingDraftProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/seller-workspace/GuidedListingFlow', () => ({
  GuidedListingFlow: ({ children, navigate }: { children: ReactNode; navigate: (view: 'storage' | 'data') => void }) => <>
    <button onClick={() => navigate('data')}>Checklist files</button>
    <button onClick={() => navigate('storage')}>Checklist storage</button>
    {children}
  </>,
  StepNext: () => null,
}));
vi.mock('@/components/seller-workspace/SavedLicenseStep', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/GuidedPublishStep', () => ({ default: () => null }));
import SellerWorkspacePage from './page';

const ready = { enabled: true, status: 'available', reason: 'enabled' };
const off = { enabled: false, status: 'unavailable', reason: 'not_implemented' };
const capabilities = { master: ready, providers: {
  aws: { connect: off, profile: off, publish: off, delivery: off },
  r2: { connect: ready, profile: off, publish: off, delivery: off },
} };
const connection: SellerWorkspaceConnection = {
  id: 'r2-a', provider: 'r2', status: 'verified', rotation_substate: 'none', version: 1,
  provider_account_id: 'd'.repeat(32), role_arn: null, bucket: 'synthetic-a', prefix: 'sale', region: 'default',
  authorization_expires_at: '2099-01-01T00:00:00Z', rotation_deadline: null,
  verified_at: '2026-10-01T00:00:00Z', rotated_at: null, revoked_at: null, disabled_at: null,
  expired_at: null, last_verification_status: 'verified', redacted_error_code: null,
};
function deferred() {
  let resolve!: (value: ConnectionMutationResponse) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ConnectionMutationResponse>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function result(version = 2, id = connection.id): ConnectionMutationResponse {
  return { connection: { ...connection, id, version }, replayed: false };
}
function input(label: string) { return screen.getByLabelText(label) as HTMLInputElement; }
function change(label: string, value: string) { fireEvent.change(input(label), { target: { value } }); }
function add() { fireEvent.click(screen.getByRole('button', { name: 'Add Cloudflare R2 connection' })); }
function replace() { fireEvent.click(screen.getByRole('button', { name: 'Replace access keys' })); }
function submit() {
  change('Access Key ID', 'a'.repeat(32));
  change('Secret Access Key', 'b'.repeat(64));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.submit(input('Access Key ID').closest('form')!);
}
async function setup(create = false) {
  render(<SellerWorkspacePage />);
  await screen.findByRole('button', { name: 'Replace access keys' });
  if (create) {
    add();
    change('Cloudflare account ID', 'd'.repeat(32));
    change('Bucket name', 'synthetic-created');
    change('Folder inside the bucket', 'sale');
  } else replace();
  submit();
  expect(api.saveR2Connection).toHaveBeenCalledTimes(1);
}
function expectDraft(bucket = 'synthetic-new-draft') {
  expect(screen.getByRole('heading', { name: 'Connect Cloudflare R2' })).toBeTruthy();
  expect(input('Bucket name').value).toBe(bucket);
}
beforeEach(() => {
  vi.resetAllMocks();
  api.getSellerWorkspaceCapabilities.mockResolvedValue(capabilities);
  api.listSellerWorkspaceConnections.mockResolvedValue([connection]);
  let key = 0;
  api.createIdempotencyKey.mockImplementation(operation => `synthetic-${operation}-${++key}`);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('closes the current successful replacement and reconciles its version', async () => {
  const save = deferred(); api.saveR2Connection.mockReturnValue(save.promise);
  await setup();
  await act(async () => save.resolve(result()));
  expect(screen.queryByRole('heading', { name: 'Replace Cloudflare access keys' })).toBeNull();
  replace(); submit();
  expect(api.saveR2Connection.mock.calls[1][0].expected_version).toBe(2);
});

it('preserves a new draft when an older replacement succeeds, while retaining the saved row', async () => {
  const save = deferred(); api.saveR2Connection.mockReturnValueOnce(save.promise).mockReturnValue(new Promise(() => {}));
  await setup();
  expect((screen.getByRole('button', { name: 'Add Cloudflare R2 connection' }) as HTMLButtonElement).disabled).toBe(false);
  add(); change('Bucket name', 'synthetic-new-draft');
  await act(async () => save.resolve(result()));
  expectDraft();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  replace(); submit();
  expect(api.saveR2Connection.mock.calls[1][0].expected_version).toBe(2);
});

it.each(['switch target', 'overview navigation', 'checklist navigation'])('preserves a same-target revisit after %s', async route => {
  const save = deferred(); api.saveR2Connection.mockReturnValueOnce(save.promise).mockReturnValue(new Promise(() => {}));
  await setup();
  if (route === 'switch target') add();
  else if (route === 'overview navigation') {
    fireEvent.click(screen.getByRole('button', { name: 'Choose your files' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect your storage' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Checklist files' }));
    fireEvent.click(screen.getByRole('button', { name: 'Checklist storage' }));
  }
  replace();
  change('Access Key ID', 'c'.repeat(32));
  change('Secret Access Key', 'e'.repeat(64));
  fireEvent.click(screen.getByRole('checkbox'));
  await act(async () => save.resolve(result()));
  expect(screen.getByRole('heading', { name: 'Replace Cloudflare access keys' })).toBeTruthy();
  expect(input('Access Key ID').value).toBe('c'.repeat(32));
  expect(input('Secret Access Key').value).toBe('e'.repeat(64));
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole('button', { name: 'Verify and replace keys' }) as HTMLButtonElement).disabled).toBe(false);
  expect(api.saveR2Connection).toHaveBeenCalledTimes(1);
  fireEvent.submit(input('Access Key ID').closest('form')!);
  expect(api.saveR2Connection).toHaveBeenCalledTimes(2);
  expect(api.saveR2Connection.mock.calls[1][0]).toMatchObject({
    expected_version: 2, access_key_id: 'c'.repeat(32), secret_access_key: 'e'.repeat(64),
  });
  expect(api.saveR2Connection.mock.calls[1][2]).toBe('r2-a');
});

it('preserves a closed and reopened create visit after an earlier create succeeds', async () => {
  const save = deferred(); api.saveR2Connection.mockReturnValueOnce(save.promise).mockReturnValue(new Promise(() => {}));
  await setup(true);
  replace(); add(); // Leave the busy create form before closing/reopening a fresh create form.
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  add(); change('Bucket name', 'synthetic-new-draft');
  await act(async () => save.resolve(result(1, 'r2-created')));
  expectDraft();
  expect(screen.getAllByRole('button', { name: 'Replace access keys' })).toHaveLength(2);
});

it.each(['replacement', 'creation'])('retains the idle %s child and typed keys on same-target re-click', async target => {
  render(<SellerWorkspacePage />);
  await screen.findByRole('button', { name: 'Replace access keys' });
  const open = target === 'replacement' ? replace : add;
  open();
  expect(screen.queryByText('Where your data is and where it goes')).toBeNull();
  expect(screen.queryByText('您的数据存在哪里，传到哪里')).toBeNull();
  change('Access Key ID', 'c'.repeat(32));
  change('Secret Access Key', 'e'.repeat(64));
  fireEvent.click(screen.getByRole('checkbox'));
  const field = input('Access Key ID');
  open(); open();
  expect(input('Access Key ID')).toBe(field);
  expect(field.value).toBe('c'.repeat(32));
  expect(input('Secret Access Key').value).toBe('e'.repeat(64));
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  expect(api.saveR2Connection).not.toHaveBeenCalled();
});

it.each(['replacement', 'creation'])('keeps the pending %s child busy on same-target re-click and completes normally', async target => {
  const save = deferred(); api.saveR2Connection.mockReturnValue(save.promise);
  await setup(target === 'creation');
  const form = input('Access Key ID').closest('form')!;
  const open = target === 'replacement' ? replace : add;
  open(); open();
  expect(input('Access Key ID').closest('form')).toBe(form);
  expect((form.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Checking connection…' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(form); fireEvent.submit(form);
  expect(api.saveR2Connection).toHaveBeenCalledTimes(1);
  expect(api.createIdempotencyKey).toHaveBeenCalledTimes(1);
  await act(async () => save.resolve(target === 'creation' ? result(1, 'r2-created') : result()));
  expect(screen.queryByRole('heading', { name: target === 'creation' ? 'Connect Cloudflare R2' : 'Replace Cloudflare access keys' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Replace access keys' })).toHaveLength(target === 'creation' ? 2 : 1);
});

it('an old failure leaves a newer pending form busy and untouched', async () => {
  const old = deferred(), current = deferred();
  api.saveR2Connection.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  await setup(); add(); change('Bucket name', 'synthetic-new-draft'); submit();
  await act(async () => old.reject(new Error('synthetic-private-provider-detail')));
  expectDraft();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(input('Secret Access Key').value).toBe('b'.repeat(64));
  expect((screen.getByRole('button', { name: 'Checking connection…' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => current.resolve(result(1, 'r2-created')));
  expect(screen.queryByRole('heading', { name: 'Connect Cloudflare R2' })).toBeNull();
});

it('keeps current errors safe, blocks duplicate submissions, and reuses only unchanged retry keys', async () => {
  const first = deferred(), retry = deferred(), edited = deferred();
  api.saveR2Connection.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise).mockReturnValueOnce(edited.promise);
  await setup();
  const form = input('Access Key ID').closest('form')!;
  fireEvent.submit(form); fireEvent.submit(form);
  expect(api.saveR2Connection).toHaveBeenCalledTimes(1);
  expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => first.reject(new Error('synthetic-private-provider-detail')));
  expect(screen.getByRole('alert').textContent).toContain('Connection could not be confirmed');
  expect(screen.getByRole('alert').textContent).not.toContain('synthetic-private-provider-detail');
  expect(input('Secret Access Key').value).toBe('b'.repeat(64));
  replace();
  expect(input('Access Key ID').closest('form')).toBe(form);
  expect(screen.getByRole('alert').textContent).toContain('Connection could not be confirmed');
  fireEvent.submit(form);
  expect(api.saveR2Connection.mock.calls[1]).toEqual(api.saveR2Connection.mock.calls[0]);
  await act(async () => retry.reject(new Error('synthetic-retry-failure')));
  change('Access Key ID', 'c'.repeat(32)); fireEvent.submit(form);
  expect(api.saveR2Connection.mock.calls[2][1]).not.toBe(api.saveR2Connection.mock.calls[0][1]);
  await act(async () => edited.resolve(result()));
  expect(screen.queryByRole('heading', { name: 'Replace Cloudflare access keys' })).toBeNull();
});

it.each(['older first', 'newer first'])('keeps the highest saved row version when responses resolve %s', async order => {
  const old = deferred(), current = deferred();
  api.saveR2Connection.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise).mockReturnValue(new Promise(() => {}));
  await setup(); add(); replace(); submit();
  expect(api.saveR2Connection.mock.calls[1][1]).not.toBe(api.saveR2Connection.mock.calls[0][1]);
  if (order === 'older first') {
    await act(async () => old.resolve(result(2)));
    expect(screen.getByRole('button', { name: 'Checking connection…' })).toBeTruthy();
    await act(async () => current.resolve(result(3)));
  } else {
    await act(async () => current.resolve(result(3)));
    await act(async () => old.resolve(result(2)));
  }
  expect(screen.queryByRole('heading', { name: 'Replace Cloudflare access keys' })).toBeNull();
  replace(); submit();
  expect(api.saveR2Connection.mock.calls[2][0].expected_version).toBe(3);
  expect(api.saveR2Connection.mock.calls[2][2]).toBe('r2-a');
});

const connectorStages = {connect: ready, discovery: ready, profile: off, publish: ready, delivery: ready};
const withConnectors = {
  master: ready, whole_bucket_confirmation: {text:'Confirm entire bucket', version:'v1'},
  providers: {
    aws: capabilities.providers.aws, r2: {...capabilities.providers.r2, connect: off},
    alibaba_oss: {...connectorStages, regions:['oss-cn-hongkong', 'oss-cn-beijing', 'OSS-US-WEST-1']},
    tencent_cos: {...connectorStages, regions:['ap-singapore', 'ap-shanghai']},
  },
};
const cost = 'I confirm ownership and accept these charges to my cloud account.';
const check = () => screen.getByLabelText(cost) as HTMLInputElement;

it('hides disabled providers without a saved connection', async () => {
  api.getSellerWorkspaceCapabilities.mockResolvedValue({...capabilities, providers:{...capabilities.providers,
    alibaba_oss:{...connectorStages,connect:off,regions:['oss-cn-hongkong']},
    tencent_cos:{...connectorStages,regions:[]}}});
  api.listSellerWorkspaceConnections.mockResolvedValue([]);
  render(<SellerWorkspacePage/>);
  await screen.findByText('Cloudflare R2');
  expect(document.body.textContent).not.toMatch(/Alibaba|Tencent|Replace access keys/);
});

it.each([
  ['alibaba_oss','oss-cn-hongkong','sales'],
  ['tencent_cos','ap-singapore','sales-0012'],
] as const)('allows disconnect of saved %s when connect is off or its region is withdrawn', async (provider,region,bucket) => {
  const saved = {...connection, provider, region, bucket, provider_account_id:'0012'};
  api.listSellerWorkspaceConnections.mockResolvedValue([saved]);
  api.disconnectSellerWorkspaceConnection.mockResolvedValue({connection:{...saved,status:'revoked'}});
  for (const stage of [{...connectorStages,connect:off,regions:[region]}, {...connectorStages,regions:[]}]) {
    api.getSellerWorkspaceCapabilities.mockResolvedValue({...capabilities, providers:{...capabilities.providers,[provider]:stage}});
    const view=render(<SellerWorkspacePage/>);
    await screen.findByText(bucket);
    expect(document.body.textContent).not.toMatch(/Add (Alibaba|Tencent)|Help me set up (Alibaba|Tencent)|Replace access keys/);
    fireEvent.click(screen.getByRole('button',{name:'Disconnect'}));
    await act(async () => fireEvent.click(screen.getByText('Confirm disconnect')));
    expect(api.disconnectSellerWorkspaceConnection).toHaveBeenLastCalledWith(saved.id,expect.any(String));
    expect(screen.getByText('Previous connections (1)')).toBeTruthy();
    view.unmount();
  }
});

it.each([
  ['alibaba_oss','oss-cn-hongkong','sales'],
  ['tencent_cos','ap-singapore','sales-0012'],
] as const)('locks the saved %s binding and requires fresh consent on replacement', async (provider,region,bucket) => {
  const [id,secret]=storageTerms.storageProfiles[provider].keys;
  api.getSellerWorkspaceCapabilities.mockResolvedValue(withConnectors);
  for (const scope of ['prefix','whole_bucket'] as const) {
    const whole=scope==='whole_bucket';
    const prefix=whole ? '' : 'sales';
    const saved={...connection,provider,region,bucket,provider_account_id:'0012',scope,prefix};
    api.listSellerWorkspaceConnections.mockResolvedValue([saved]);
    api.saveConnector.mockResolvedValue({connection:saved});
    const view=render(<SellerWorkspacePage/>);
    await screen.findByText('Replace access keys');
    replace();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(input(id).value).toBe('');
    expect(input(secret).value).toBe('');
    expect(check().checked).toBe(false);
    if (whole) {
      expect(document.querySelector('pre')).toBeNull();
      fireEvent.click(screen.getByText('Confirm entire bucket'));
    } else {
      expect(input('Folder inside the bucket').matches(':disabled')).toBe(true);
      expect(screen.queryByText('Confirm entire bucket')).toBeNull();
    }
    expect(document.querySelector('pre')?.textContent).toBe(connectorPolicy(provider,'0012',region,bucket,prefix,whole));
    change(id,'Private01');
    change(secret,'Private02');
    fireEvent.click(screen.getByText(/These keys have read-only/));
    const submit=screen.getByRole('button',{name:'Verify and replace keys'}) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(check());
    await act(async () => fireEvent.click(submit));
    const keys=provider==='alibaba_oss' ? {access_key_id:'Private01',access_key_secret:'Private02'} : {secret_id:'Private01',secret_key:'Private02'};
    expect(api.saveConnector).toHaveBeenLastCalledWith({provider,account_id:'0012',region,bucket,prefix,scope,expected_version:1,
      ...keys,dedicated_bucket_readonly:true,...storageTerms.costConsent,
      ...(whole && {whole_bucket_confirmed:true,confirmation_version:'v1'})},expect.any(String),saved.id);
    view.unmount();
  }
});

it.each([
  ['Alibaba Cloud OSS','Alibaba Cloud UID','oss-cn-hongkong','sales','AccessKey ID','AccessKey Secret'],
  ['Tencent Cloud COS','Tencent Cloud APPID','ap-singapore','sales-0012','SecretId','SecretKey'],
])('connects %s with fresh, scoped consent and clears both keys', async (name, account, region, bucket, id, secret) => {
  api.getSellerWorkspaceCapabilities.mockResolvedValue(withConnectors);
  api.listSellerWorkspaceConnections.mockResolvedValue([]);
  const provider = name.startsWith('Alibaba') ? 'alibaba_oss' : 'tencent_cos';
  api.saveConnector.mockResolvedValue({connection:{...connection, provider, bucket, region, provider_account_id:'0012'}});
  render(<SellerWorkspacePage/>);
  fireEvent.click(await screen.findByText('Add ' + name + ' connection'));
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([region]);
  expect(check().checked).toBe(false);
  expect(check().required).toBe(true);
  change(account,'0012');
  fireEvent.change(screen.getByLabelText(/bucket name/i),{target:{value:bucket}});
  change('Folder inside the bucket','sale');
  const first = input(id), second = input(secret);
  expect(first.type).toBe('password');
  expect(second.type).toBe('password');
  change(id,'Private01');
  change(secret,'Private02');
  expect(document.querySelector('pre')?.textContent).not.toContain('Private');
  fireEvent.click(check());
  change('Folder inside the bucket','other');
  expect(check().checked).toBe(false);
  fireEvent.click(check());
  fireEvent.click(screen.getByText('The whole bucket'));
  expect(check().checked).toBe(false);
  expect(document.querySelector('pre')).toBeNull();
  fireEvent.click(screen.getByText('Confirm entire bucket'));
  expect(document.querySelector('pre')?.textContent).toContain(bucket + '/*');
  fireEvent.click(screen.getByText('A folder in the bucket'));
  change('Folder inside the bucket','sale');
  fireEvent.click(screen.getByText(/These keys have read-only/));
  fireEvent.click(check());
  await act(async () => fireEvent.click(screen.getByText('Verify and connect')));
  const keys = provider==='alibaba_oss' ? {access_key_id:'Private01',access_key_secret:'Private02'} : {secret_id:'Private01',secret_key:'Private02'};
  expect(api.saveConnector).toHaveBeenCalledExactlyOnceWith({provider,bucket,region,account_id:'0012',scope:'prefix',prefix:'sale',
    expected_version:0,dedicated_bucket_readonly:true,bandwidth_cost_acknowledged:true,disclosure_version:'v1',...keys},expect.any(String),undefined);
  expect([first.value,second.value]).toEqual(['','']);
  expect(document.body.textContent).not.toContain('Private0');
  replace();
  expect(check().checked).toBe(false);
  expect(input(id).value).toBe('');
  expect(input(account).matches(':disabled')).toBe(true);
  change(id,'Private03');
  change(secret,'Private04');
  fireEvent.click(screen.getByText(/These keys have read-only/));
  fireEvent.click(check());
  await act(async () => fireEvent.click(screen.getByText('Verify and replace keys')));
  expect(api.saveConnector).toHaveBeenLastCalledWith(expect.objectContaining({provider,expected_version:1,bandwidth_cost_acknowledged:true}),expect.any(String),connection.id);
});

it('clears secrets on provider switch, cancel and navigation', async () => {
  api.getSellerWorkspaceCapabilities.mockResolvedValue(withConnectors);
  const page = render(<SellerWorkspacePage/>);
  const open = () => fireEvent.click(screen.getByText('Add Alibaba Cloud OSS connection'));
  await screen.findByText('Add Alibaba Cloud OSS connection');
  open();
  fireEvent.click(check());
  const version = vi.spyOn<{disclosureVersion:string},'disclosureVersion'>(storageTerms,'disclosureVersion','get').mockReturnValue('v2');
  page.rerender(<SellerWorkspacePage/>);
  expect(check().checked).toBe(false);
  version.mockRestore();
  page.rerender(<SellerWorkspacePage/>);
  fireEvent.click(check());
  const first = input('AccessKey ID');
  change('AccessKey ID','Private01');
  fireEvent.click(screen.getByText('Add Tencent Cloud COS connection'));
  expect(first.value).toBe('');
  expect(check().checked).toBe(false);
  const second = input('SecretKey');
  change('SecretKey','Private02');
  fireEvent.click(screen.getByText('Cancel'));
  expect(second.value).toBe('');
  open();
  const third = input('AccessKey Secret');
  change('AccessKey Secret','Private03');
  fireEvent.click(screen.getByText('Checklist files'));
  expect(third.value).toBe('');
});
