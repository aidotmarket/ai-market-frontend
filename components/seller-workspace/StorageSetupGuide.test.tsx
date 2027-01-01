// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageSetupGuide } from './StorageSetupGuide';

afterEach(cleanup);
describe('storage setup guidance', () => {
  it('lets an existing AWS customer proceed only through the enabled connection action', () => {
    const connect = vi.fn();
    render(<StorageSetupGuide provider="aws" canConnectAWS onConnectAWS={connect} onClose={() => {}} />);
    fireEvent.click(screen.getByText('I already have storage and files'));
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue to AWS connection'));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[lang="zh-Hans"]')).toBeNull();
  });
  it('does not bypass unavailable connections after walking through setup', () => {
    const connect = vi.fn();
    render(<StorageSetupGuide provider="aws" canConnectAWS={false} onConnectAWS={connect} onClose={() => {}} />);
    for (let index = 0; index < 3; index++) fireEvent.click(screen.getByText('Continue guide'));
    fireEvent.click(screen.getByText('Continue to AWS connection'));
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByText(/AWS setup is not enabled here yet/)).toBeTruthy();
  });
  it('keeps R2 setup separate from account verification and opens provider help in another tab', () => {
    render(<StorageSetupGuide provider="r2" canConnectAWS onConnectAWS={vi.fn()} onClose={() => {}} />);
    expect(screen.getByText('Open Cloudflare (new tab)').getAttribute('target')).toBe('_blank');
    fireEvent.click(screen.getByText('I already have storage and files'));
    expect(screen.getByText(/Object Read only keys restricted to this dedicated bucket/)).toBeTruthy();
    expect(screen.queryByText('Continue to AWS connection')).toBeNull();
    expect(document.querySelector('[lang="zh-Hans"]')).toBeNull();
  });
});

it.each(['alibaba_oss','tencent_cos'] as const)('shows a private bucket CORS rule and billing help for %s', provider => {
  const oss = provider === 'alibaba_oss';
  const egress = oss ? '外网流出流量' : '外网下行流量';
  render(<StorageSetupGuide provider={provider} canConnectAWS={false} onConnectAWS={vi.fn()} onClose={vi.fn()}/>);
  expect(screen.getByText(/export compliance/).textContent).toContain(oss ? 'UID' : 'APPID');
  expect(screen.getByText(/数据出境）。.*不能证明数据出境合规/).lang).toBe('zh-Hans');
  expect(screen.getByText(/Open .*\(new tab\)/).getAttribute('href')).toBe(oss
    ? 'https://home.console.alibabacloud.com/' : 'https://console.tencentcloud.com/cos');
  for (const title of [oss ? '创建存储空间' : '创建存储桶', '添加文件', '连接到 ai.market']) {
    fireEvent.click(screen.getByText('Continue guide'));
    expect(screen.getByText(title).lang).toBe('zh-Hans');
    if (title === '添加文件') {
      expect(screen.getByText(/如果在批准后更改了文件，请保存您的选择并重新批准。/).lang).toBe('zh-Hans');
    }
  }
  expect(screen.getByText(/请在 Workspace（工作区）中更换密钥/).lang).toBe('zh-Hans');
  expect(screen.getByText(`Cloudflare R2 的${egress}免费，而您的账号需按${egress}和请求次数付费。连接前请查看您账号适用的费率。`).lang).toBe('zh-Hans');
  expect(screen.getByText(/跨域/).lang).toBe('zh-Hans');
  expect(screen.getByText(/public internet/)).toBeTruthy();
  expect(screen.getByText(/Cloudflare R2’s \$0 egress/)).toBeTruthy();
  expect(screen.getByLabelText(/browser download settings/).textContent).toBe(`<CORSRule>
  <AllowedOrigin>https://ai.market</AllowedOrigin>
  <AllowedMethod>GET</AllowedMethod>
  <AllowedHeader>If-Match</AllowedHeader>
  <ExposeHeader>ETag</ExposeHeader>
</CORSRule>`);
});
