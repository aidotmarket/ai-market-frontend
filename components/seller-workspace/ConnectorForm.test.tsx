// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {storageProfiles} from '@/lib/workspaceStorage';
import ConnectorForm from './ConnectorForm';
import StorageDisclosure from './StorageDisclosure';

afterEach(cleanup);

it.each(['alibaba_oss', 'tencent_cos'] as const)('describes the English controls in Chinese for %s', provider => {
  const {regions, cloud, account, keys} = storageProfiles[provider];
  render(<ConnectorForm provider={provider} regions={regions} onSaved={vi.fn()} onClose={vi.fn()}
    wholeBucketConfirmation={{version: 'v1', text: 'Confirm access'}}/>);
  const bucket = provider === 'alibaba_oss' ? 'Bucket name' : 'Full bucket name including APPID (e.g. data-1234567890)';
  for (const label of [cloud + ' ' + account, 'Bucket region', bucket, 'Folder inside the bucket', ...keys,
    'These keys have read-only access to this dedicated bucket.']) {
    const field = screen.getByLabelText(label);
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.lang).toBe('zh-Hans');
  }
  expect(screen.getByRole('button', {name: 'Verify and connect', description: '验证并连接'})).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', {name: 'The whole bucket'}));
  expect(screen.getByText(/请阅读上方说明/).lang).toBe('zh-Hans');
});

it.each(['alibaba_oss', 'tencent_cos'] as const)('keeps the binding English disclosure and v1 for %s', provider => {
  const cloud = provider === 'alibaba_oss' ? 'Alibaba Cloud' : 'Tencent Cloud';
  render(<StorageDisclosure provider={provider} checked={false} onChange={vi.fn()}/>);
  expect(screen.getByText('Use your own bucket with direct billing. Requester-pays and third-party billing are excluded. AI Market verifies read access only.')).toBeTruthy();
  expect(screen.getByText(`You confirm that you own this bucket and your account pays ${cloud} directly for public outbound data transfer (egress) and requests, including GET and HEAD. Buyer downloads use your bandwidth. AI Market takes no margin on these charges.`)).toBeTruthy();
  expect(screen.getByText('Cloud validation is a future feature. Validation reads may incur additional charges. The terms will be shown before you enable it.')).toBeTruthy();
  expect(screen.getByLabelText('I confirm ownership and accept these charges to my cloud account.')).toBeTruthy();
  expect(screen.getByText('Disclosure version v1')).toBeTruthy();
  expect(screen.getByText(/以英文为准/).lang).toBe('zh-Hans');
  expect(screen.getByText(/外网下行流量/).lang).toBe('zh-Hans');
});
