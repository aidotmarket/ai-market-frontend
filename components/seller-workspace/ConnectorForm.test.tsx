// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {saveConnector} from '@/api/sellerWorkspace';
import {storageProfiles} from '@/lib/workspaceStorage';
import {guidedConnection} from '@/tests/guidedListingFixture';
import ConnectorForm from './ConnectorForm';
import StorageDisclosure from './StorageDisclosure';

vi.mock('@/api/sellerWorkspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/sellerWorkspace')>(),
  saveConnector: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each([
  ['alibaba_oss', 'create'], ['alibaba_oss', 'replace'],
  ['tencent_cos', 'create'], ['tencent_cos', 'replace'],
] as const)('shows both languages and keeps the v1 request for %s on %s', async (provider, action) => {
  const {cloud, account, keys, regions} = storageProfiles[provider];
  const oss = provider === 'alibaba_oss';
  const bucket = oss ? 'seller-data' : 'seller-data-123';
  const saved = {...guidedConnection, provider, provider_account_id: '123', region: regions[0], bucket, prefix: 'data'};
  const connection = action === 'replace' ? saved : null;
  const onSaved = vi.fn();
  vi.mocked(saveConnector).mockResolvedValue({connection: saved, replayed: false});
  render(<ConnectorForm provider={provider} regions={[regions[0]]} connection={connection} onSaved={onSaved} onClose={vi.fn()}/>);

  const heading = screen.getByRole('heading', {name: 'Where your data is and where it goes'});
  const notice = within(heading.parentElement!);
  expect(screen.getByLabelText('Bucket region').compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(heading.compareDocumentPosition(screen.getByText('Disclosure version v1')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(notice.getByText('Your files stay in your bucket in the region you choose. ai.market does not copy or store them, except public sample files you choose to upload. It keeps file names, sizes and listing details.')).toBeTruthy();
  expect(notice.getByText('Buyers download files directly from your bucket. If a buyer is in another country or region, this can be a cross-border transfer.')).toBeTruthy();
  expect(notice.getByText(/if its region is listed/)).toBeTruthy();
  expect(notice.getByText(/This is not legal advice/)).toBeTruthy();
  expect(notice.getByRole('link', {name: 'Terms and Conditions 7.3, 9.1 and 9.3'}).getAttribute('href')).toBe('/legal/terms');
  const chinese = notice.getByText('您的数据存在哪里，传到哪里').closest('details')!;
  expect(chinese.lang).toBe('zh-Hans');
  chinese.open = true;
  const name = oss ? '存储空间' : '存储桶';
  expect(within(chinese).getByText(`您的文件保留在您所选地域的自有${name}中。除您选择上传的公开样本文件外，ai.market 不复制或存储这些文件。ai.market 会保留文件名、文件大小和上架信息。`)).toBeTruthy();
  expect(within(chinese).getByText(`买家直接从您的${name}下载文件。如果买家在另一个国家或地区，这可能构成数据跨境传输。`)).toBeTruthy();
  expect(within(chinese).getByText(`只能连接列表中的地域。不提供中国大陆地域。香港或新加坡的地域在列表中时，您可以使用该地域的${name}。`)).toBeTruthy();
  expect(within(chinese).getByText(/^您必须有权将您的数据传到境外，.*出口管制及制裁规定。/)).toBeTruthy();
  expect(within(chinese).getByText(/这不是法律建议/)).toBeTruthy();
  expect(within(chinese).getByRole('link', {name: '《条款和条件》第 7.3、9.1 和 9.3 条'}).getAttribute('href')).toBe('/legal/terms');

  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});
  if (!connection) {
    fill(cloud + ' ' + account, '123');
    fill(oss ? 'Bucket name' : 'Full bucket name including APPID (e.g. data-1234567890)', bucket);
    fill('Folder inside the bucket', 'data');
  }
  fill(keys[0], 'syntheticId');
  fill(keys[1], 'syntheticSecret');
  const checks = screen.getAllByRole('checkbox');
  expect(checks).toHaveLength(2);
  checks.forEach(check => fireEvent.click(check));
  fireEvent.click(screen.getByRole('button', {name: connection ? 'Verify and replace keys' : 'Verify and connect'}));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
  expect(saveConnector).toHaveBeenCalledWith({
    provider, account_id: '123', region: regions[0], bucket, prefix: 'data', scope: 'prefix',
    expected_version: connection?.version ?? 0, dedicated_bucket_readonly: true,
    bandwidth_cost_acknowledged: true, disclosure_version: 'v1',
    ...(oss ? {access_key_id: 'syntheticId', access_key_secret: 'syntheticSecret'}
      : {secret_id: 'syntheticId', secret_key: 'syntheticSecret'}),
  }, expect.any(String), connection?.id);
});

it.each(['alibaba_oss', 'tencent_cos'] as const)('describes the English controls in Chinese for %s', provider => {
  const {regions, cloud, account, keys} = storageProfiles[provider];
  render(<ConnectorForm provider={provider} regions={regions} onSaved={vi.fn()} onClose={vi.fn()}
    wholeBucketConfirmation={{version: 'v1', text: 'Confirm access'}}/>);
  const oss = provider === 'alibaba_oss';
  const bucket = oss ? 'Bucket name' : 'Full bucket name including APPID (e.g. data-1234567890)';
  for (const label of [cloud + ' ' + account, 'Bucket region', bucket, 'Folder inside the bucket', ...keys,
    'These keys have read-only access to this dedicated bucket.']) {
    const field = screen.getByLabelText(label);
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.lang).toBe('zh-Hans');
  }
  expect(screen.getByRole('button', {name: 'Verify and connect', description: '验证并连接'})).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', {name: 'The whole bucket'}));
  const name = oss ? '存储空间' : '存储桶';
  expect(screen.getByText(new RegExp(`^请输入${account}和${name}名称。`)).lang).toBe('zh-Hans');
  expect(screen.getByText(/请禁用或删除旧密钥。/).lang).toBe('zh-Hans');
  if (oss) {
    expect(screen.getByText(/单独创建一个 RAM 用户/).lang).toBe('zh-Hans');
    expect(screen.getByText('输入该 RAM 用户的 AccessKey ID。').lang).toBe('zh-Hans');
  }
  expect(screen.getByText(`选择连接${name}内的一个文件夹或整个${name}。`).lang).toBe('zh-Hans');
  expect(screen.getByText(`请阅读上方说明，确认允许访问整个${name}。`).lang).toBe('zh-Hans');
});

it.each(['alibaba_oss', 'tencent_cos'] as const)('keeps the binding English disclosure and v1 for %s', provider => {
  const oss = provider === 'alibaba_oss';
  const bucket = oss ? '存储空间' : '存储桶';
  const egress = oss ? '外网流出流量' : '外网下行流量';
  const cloud = oss ? 'Alibaba Cloud' : 'Tencent Cloud';
  render(<StorageDisclosure provider={provider} checked={false} onChange={vi.fn()}/>);
  expect(screen.getByText('Use your own bucket with direct billing. Requester-pays and third-party billing are excluded. AI Market verifies read access only.')).toBeTruthy();
  expect(screen.getByText(`You confirm that you own this bucket and your account pays ${cloud} directly for public outbound data transfer (egress) and requests, including GET and HEAD. Buyer downloads use your bandwidth. AI Market takes no margin on these charges.`)).toBeTruthy();
  expect(screen.getByText('Cloud validation is a future feature. Validation reads may incur additional charges. The terms will be shown before you enable it.')).toBeTruthy();
  expect(screen.getByLabelText('I confirm ownership and accept these charges to my cloud account.')).toBeTruthy();
  expect(screen.getByText('Disclosure version v1')).toBeTruthy();
  expect(screen.getByText(/以英文为准/).lang).toBe('zh-Hans');
  expect(screen.getByText(`请使用您自己的${bucket}，由您的账号直接付费。不支持请求者付费和第三方付费。AI Market 仅验证读取权限。`).lang).toBe('zh-Hans');
  expect(screen.getByText(`您确认：您拥有此${bucket}，并由您的账号直接向${oss ? '阿里云' : '腾讯云'}支付${egress}和请求（包括 GET 和 HEAD 请求）产生的费用。买家下载会占用您的带宽。AI Market 不从这些费用中赚取差价。`).lang).toBe('zh-Hans');
  expect(screen.getByText(`我确认拥有此${bucket}，并同意由我的云账号承担这些费用。`).lang).toBe('zh-Hans');
});
