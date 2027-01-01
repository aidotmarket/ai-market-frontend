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
  render(<StorageSetupGuide provider={provider} canConnectAWS={false} onConnectAWS={vi.fn()} onClose={vi.fn()}/>);
  expect(screen.getByText(/export compliance/).textContent).toContain(provider==='alibaba_oss' ? 'UID' : 'APPID');
  expect(screen.getByText(/能否导出数据/).lang).toBe('zh-Hans');
  expect(screen.getByText(/Open .*\(new tab\)/).getAttribute('href')).toBe(provider==='alibaba_oss'
    ? 'https://home.console.alibabacloud.com/' : 'https://console.tencentcloud.com/cos');
  for (const title of ['创建存储空间', '添加文件', '连接到 ai.market']) {
    fireEvent.click(screen.getByText('Continue guide'));
    expect(screen.getByText(title).lang).toBe('zh-Hans');
  }
  expect(screen.getByText(/外网下行流量/).lang).toBe('zh-Hans');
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
