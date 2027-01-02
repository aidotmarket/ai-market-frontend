// @vitest-environment jsdom
import { StrictMode } from 'react';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import ListingPurchasePanel from './ListingPurchasePanel';
import OrderVersionAccessSummary from './orders/OrderVersionAccessSummary';
import {id} from '@/tests/fixtures/seller-authority';
import type {ListingVersion} from '@/types';

const locale = vi.hoisted(()=>vi.fn());
vi.mock('@/components/allai/AllAIContext',()=>({useAllAILocale:locale}));
vi.mock('./BuyButton',()=>({default:({versionLabel}:{versionLabel?:string})=><output>{versionLabel}</output>}));
vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));

const listing_id = id(1);
const base = {object_count:1,total_size_bytes:42,status:'superseded' as const};
const versions: ListingVersion[] = [
  {...base,version_id:id(2),version_label:id(2),published_at:'2026-03-01T00:00:00Z'},
  {...base,version_id:id(3),version_label:'redacted',published_at:'2026-04-01T00:00:00Z'},
  {...base,version_id:id(4),version_label:'Spring 2',published_at:'2026-05-01T00:00:00Z',status:'active'},
];
const history = {listing_id, edition_model:'annual_updates',annual_update_price_cents:500,
  versions:versions.map((row,index)=>({...row,release_channel:'stable',supersedes_version_id:versions[index-1]?.version_id ?? null,
    release_notes:index===2?'<b>New rows</b>\nRevised totals':null}))};
const panel = <StrictMode><ListingPurchasePanel listingId={listing_id} slug="sales" price={25} pricingType="fixed"
  versions={versions} accessWindowDays={null} /></StrictMode>;
const order = {listing_id,purchased_version:versions[0],newer_version_available:true};
const fetchHistory = vi.fn();

beforeEach(()=>{
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','true');
  vi.stubGlobal('fetch',fetchHistory);
  locale.mockReturnValue('en');
  fetchHistory.mockResolvedValue({ok:true,json:async()=>history});
});
afterEach(()=>{cleanup();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();});

it('keeps the existing list and order line without a request when disabled',()=>{
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','false');
  render(<>{panel}<OrderVersionAccessSummary order={order}/></>);
  expect(screen.getByText('Newer version available')).toBeTruthy();
  expect(screen.queryByText('What changed')).toBeNull();
  expect(fetchHistory).not.toHaveBeenCalled();
});

it('reads once, keeps selection by ID and shows plain notes and safe names',async()=>{
  const {container} = render(panel);
  await screen.findByText('What changed');
  expect(fetchHistory).toHaveBeenCalledOnce();
  expect(fetchHistory.mock.calls[0][0]).toContain(`/api/v1/public/listings/${listing_id}/editions`);
  expect(container.textContent).toContain('<b>New rows</b>\nRevised totals');
  expect(container.querySelector('b')).toBeNull();
  expect(container.textContent).not.toMatch(/annual|redacted|00000000|500/);
  expect(screen.getByText('Version of Mar 1, 2026')).toBeTruthy();
  expect(screen.getByText('Version of Apr 1, 2026')).toBeTruthy();
  const select = screen.getByRole<HTMLSelectElement>('combobox');
  fireEvent.change(select,{target:{value:id(2)}});
  expect(select.value).toBe(id(2));
  expect(fetchHistory).toHaveBeenCalledOnce();
});

it.each([null,{...history,listing_id:id(8)},{...history,versions:[{...history.versions[0],release_notes:{}}]},
  {...history,versions:[history.versions[0],history.versions[0]]}])('keeps the original markup for missing or invalid history',async body=>{
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','false');
  const before = render(panel).container.innerHTML;
  cleanup();
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','true');
  fetchHistory.mockResolvedValue({ok:!!body,status:body?200:404,json:async()=>body});
  const {container} = render(panel);
  await waitFor(()=>expect(fetchHistory).toHaveBeenCalledOnce());
  expect(container.innerHTML).toBe(before);
});

it.each([['Spring 2','Spring 2'],['redacted','Version of May 1, 2026'],[id(4),'Version of May 1, 2026']])(
  'shows the newest active version for %s and keeps the purchased files',async (version_label,expected)=>{
    fetchHistory.mockResolvedValue({ok:true,json:async()=>({...history,versions:history.versions.map(row=>
      row.status==='active'?{...row,version_label}:row)})});
    render(<OrderVersionAccessSummary order={order}/>);
    expect(await screen.findByRole('link',{name:'Newer version available · '+expected})).toBeTruthy();
    expect(screen.getByText('This order keeps the files you bought.')).toBeTruthy();
  });

it('uses Simplified Chinese for notes, dates and the order message',async()=>{
  locale.mockReturnValue('zh-Hans');
  render(<>{panel}<OrderVersionAccessSummary order={order}/></>);
  await screen.findByText('更新内容');
  expect(screen.getByRole('link',{name:'有新版本可用 · Spring 2'})).toBeTruthy();
  expect(screen.getByText('此订单保留你购买时的文件。')).toBeTruthy();
  expect(screen.getAllByText('2026年3月1日的版本').length).toBeGreaterThan(0);
});
