// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {AxiosError} from 'axios';
import {primaryButtonClass} from './ui/button-styles';
import ListingLicenseDisclosure from './ListingLicenseDisclosure';
import {hashLicenseComponentBytes,sha256} from '@/lib/customLicenseVerification';
import type {ListingLicenseDetails} from '@/types';
const get=vi.hoisted(()=>vi.fn());
vi.mock('@/api/client',()=>({api:{get}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.clearAllMocks();});
it.each([[false,false],[true,false],[false,true],[true,true]])('buyer renders verified source and reads only on opening (tampered: %s, plain: %s)',async(tampered,plain)=>{
 vi.stubGlobal('crypto',webcrypto);
 const createObjectURL=vi.fn((_blob:Blob)=> 'blob:verified');
 vi.stubGlobal('URL',Object.assign(URL,{createObjectURL,revokeObjectURL:vi.fn()}));
 const entities='&copy; &#x1F600; &#x1D504; &#x4E2D; &#x202E; &#8238; &rlm;';
 const source=plain?'Plain   terms\n\\*literal\\* '+entities+'\n\tCafé 🦊 é\n':'# Terms\n\n**Café** and *rights '+entities+'*\n\n![image](https://evil.test/a) [link](javascript:alert(1))\n\n[ref]: https://evil.test/a\n\n<script>alert(1)</script>\n';
 const bytes=new TextEncoder().encode(source);
 const source_sha256=await sha256(bytes);
 const params={ai_training:true,source_sha256};
 const hash=await hashLicenseComponentBytes(bytes,{kind:'license',code:'custom',version:'1',params});
 const covenant=new TextEncoder().encode('Plain **stock** covenant\n');
 const covenantHash=await hashLicenseComponentBytes(covenant,{kind:'covenant',code:'marketplace-listing',version:'1.0',params:{}});
 const licence:ListingLicenseDetails={code:'custom',version:'1',params,sha256:hash,covenant_version:'1.0',covenant_sha256:covenantHash,rider_sha256:null,summary:[],full_text_url:'/api/v1/listings/id/license-document',download_url:'/api/v1/listings/id/license-document?download=1'};
 get.mockResolvedValue({data:tampered?new TextEncoder().encode(source+'altered').buffer:bytes.buffer,headers:{'content-type':'text/plain; charset=utf-8','x-content-type-options':'nosniff','cache-control':'private, no-store','content-disposition':'attachment; filename="listing-id-licence.txt"','x-license-source-sha256':source_sha256,'x-license-sha256':hash}});
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(covenant,{headers:{'content-type':'text/plain'}})));
 const verified=vi.fn();
 render(<ListingLicenseDisclosure license={licence} onVerificationChange={verified}/>);
 if (tampered) {
  await screen.findByText('We couldn’t confirm that the licence documents match the seller’s signed terms.');
  expect(screen.queryByText('Verified licence')).toBeNull();
  expect(screen.queryByRole('link', {name: 'Download copy'})).toBeNull();
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(verified).toHaveBeenLastCalledWith(false);
  expect(verified).not.toHaveBeenCalledWith(true);
 } else {
  await waitFor(()=>expect(verified).toHaveBeenLastCalledWith(true));
 }
 const trigger = screen.getByRole('button', {name: 'Read licence'});
 trigger.focus();
 fireEvent.click(trigger);
 const dialog = screen.getByRole('dialog', {name: 'Read licence'});
 const reader = within(dialog);
 const content = reader.getByRole('region', {name: 'Read licence'});
 expect(content.classList.contains('overflow-y-auto')).toBe(true);
 expect(content.classList.contains('max-h-[75dvh]')).toBe(true);
 expect(content.tabIndex).toBe(0);
 expect(document.activeElement).toBe(content);
 if (tampered) {
  expect(reader.getByText('The verified licence text is unavailable.')).toBeTruthy();
  expect(reader.queryByText(/Café/)).toBeNull();
  expect(reader.queryByRole('link', {name: 'Open in new tab'})).toBeNull();
 } else {
  if(plain){
   expect(dialog.querySelector('.whitespace-pre-wrap')?.textContent).toBe(source);
   expect(dialog.querySelector('h1,strong,em')).toBeNull();
  }else{
   expect(dialog.querySelector('h1')?.textContent).toBe('Terms');
   expect(dialog.querySelector('strong')?.textContent).toBe('Café');
   expect(dialog.querySelector('em')?.textContent).toBe('rights '+entities);
   expect(dialog.textContent).toContain('[ref]: https://evil.test/a');
  }
  expect(dialog.querySelector('img,script')).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  const blob=createObjectURL.mock.calls[0]?.[0] as Blob;
  expect(blob.size).toBe(bytes.length);
  expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(Array.from(bytes));
 }
 const fingerprint = reader.getByText('Technical details');
 const lastControl = tampered ? fingerprint : reader.getByRole('link', {name: 'Open in new tab'});
 const close = reader.getByRole('button', {name: 'Close'});
 close.focus();
 fireEvent.keyDown(close,{key:'Tab',shiftKey:true});
 expect(document.activeElement).toBe(lastControl);
 fireEvent.keyDown(lastControl,{key:'Tab'});
 expect(document.activeElement).toBe(close);
 const covenantSummary = reader.getByText('ai.market Marketplace Listing Covenant v1.0', {selector: 'summary'});
 fireEvent.click(covenantSummary);
 const covenantDetails = covenantSummary.closest('details')!;
 expect(covenantDetails.open).toBe(true);
 expect(covenantDetails.querySelector('strong')).toBeNull();
 expect(within(covenantDetails).getByText('Plain **stock** covenant')).toBeTruthy();
 fireEvent.keyDown(close,{key:'Escape'});
 expect(screen.queryByRole('dialog')).toBeNull();
 expect(document.activeElement).toBe(trigger);
 expect(licence.sha256).toBe(hash);
});


it.each(['api', 'fetch'] as const)('handles custom licence refusals through %s without verifying or exposing bytes', async (transport) => {
 vi.stubGlobal('crypto', webcrypto);
 const covenant = new TextEncoder().encode('Public covenant\n');
 const covenantHash = await hashLicenseComponentBytes(covenant, {kind: 'covenant', code: 'marketplace-listing', version: '1.0', params: {}});
 const licence: ListingLicenseDetails = {
  code: 'custom', version: '1', params: {ai_training: true, source_sha256: 'a'.repeat(64)},
  sha256: 'b'.repeat(64), covenant_version: '1.0', covenant_sha256: covenantHash, rider_sha256: null, summary: [],
  full_text_url: '/licenses/custom/' + 'b'.repeat(64),
  download_url: transport === 'api' ? '/api/v1/listings/id/license-document?download=1' : 'https://api.ai.market/api/v1/listings/id/license-document?download=1',
 };
 const originalPath = window.location.pathname + window.location.search + window.location.hash;
 const listingPath = '/listings/seller-example?from=search#licence';
 window.history.replaceState(null, '', listingPath);
 try {
  for (const failure of [401, 403, 500, 'network'] as const) {
   const verified = vi.fn();
   const error = failure === 'network' ? new TypeError('Failed to fetch') : new AxiosError('Document refused', undefined, undefined, undefined, {
    status: failure, statusText: 'Refused', data: {}, headers: {}, config: {} as never,
   });
   get.mockRejectedValue(error);
   const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('marketplace-listing')) return new Response(covenant, {headers: {'content-type': 'text/plain'}});
    if (failure === 'network') throw error;
    return new Response(null, {status: failure});
   });
   vi.stubGlobal('fetch', fetchMock);
   const view = render(<ListingLicenseDisclosure license={licence} onVerificationChange={verified} />);
   const signIn = failure === 401 || failure === 403;
   const status = await screen.findByText(signIn ? "Sign in to verify the licence." : 'We couldn’t verify the licence.');
   expect(status.className.includes('text-red-800')).toBe(!signIn);
   expect(verified).toHaveBeenLastCalledWith(false);
   expect(verified).not.toHaveBeenCalledWith(true);
   expect(screen.queryByText('Verified licence')).toBeNull();
   expect(screen.queryByRole('link', {name: 'Download copy'})).toBeNull();
   expect(screen.queryByRole('link', {name: licence.full_text_url})).toBeNull();
   if (signIn) {
    const link = screen.getByRole('link', {name: 'Sign in'});
    expect(link.getAttribute('href')).toBe(`/login?redirect=${encodeURIComponent(listingPath)}`);
    expect(link.className).toBe(primaryButtonClass);
   } else {
    expect(screen.queryByRole('link', {name: 'Sign in'})).toBeNull();
   }
   expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/licenses/custom/'))).toBe(false);
   view.unmount();
  }
 } finally {
  window.history.replaceState(null, '', originalPath);
 }
});

it.each(['1.0','1.1'])('verifies and links the backend standard/covenant version %s',async version=>{
 vi.stubGlobal('crypto',webcrypto);
 const text='Full versioned standard text';
 const covenant='Full versioned covenant text';
 const params={ai_training:false};
 const hash=await hashLicenseComponentBytes(new TextEncoder().encode(text),{kind:'license',code:'standard',version,params});
 const covenantHash=await hashLicenseComponentBytes(new TextEncoder().encode(covenant),{kind:'covenant',code:'marketplace-listing',version,params:{}});
 const fetched=vi.fn(async(input:RequestInfo|URL)=>new Response(String(input).includes('marketplace-listing')?covenant:text,{headers:{'content-type':'text/plain'}}));
 vi.stubGlobal('fetch',fetched);
 const verified=vi.fn();
 render(<ListingLicenseDisclosure license={{code:'standard',version,params,sha256:hash,covenant_version:version,covenant_sha256:covenantHash,rider_sha256:null,summary:[],full_text_url:`/licenses/standard/${version}/no-ai-training`,download_url:`/licenses/standard/${version}/no-ai-training?download=1`}} onVerificationChange={verified}/>);
 await waitFor(()=>expect(verified).toHaveBeenLastCalledWith(true));
 expect(screen.getByRole('heading', {name: `ai.market Standard Data Licence v${version}`})).toBeTruthy();
 expect(screen.getByText('AI/ML training is not permitted for this listing.')).toBeTruthy();
 expect(screen.getByRole('link', {name: 'Download copy'}).getAttribute('href')).toBe(`/licenses/standard/${version}/no-ai-training?download=1`);
 expect(screen.queryByText(/Marketplace Listing Covenant|SHA-256|\/licenses\//)).toBeNull();
 expect(screen.queryByText(hash)).toBeNull();
 fireEvent.click(screen.getByRole('button', {name: 'Read licence'}));
 const reader = within(screen.getByRole('dialog', {name: 'Read licence'}));
 expect(reader.getByText(text)).toBeTruthy();
 const covenantSummary = reader.getByText(`ai.market Marketplace Listing Covenant v${version}`, {selector: 'summary'});
 fireEvent.click(covenantSummary);
 const covenantDetails = covenantSummary.closest('details')!;
 expect(covenantDetails.open).toBe(true);
 const covenantReader = within(covenantDetails);
 expect(covenantReader.getByText(covenant)).toBeTruthy();
 expect(covenantReader.getByRole('link', {name: 'Open covenant in new tab'}).getAttribute('href')).toBe(`/licenses/marketplace-listing/${version}`);
 const fingerprint = reader.getByText('Technical details');
 const fingerprints = fingerprint.closest('details')!;
 expect(fingerprints.open).toBe(false);
 fireEvent.click(fingerprint);
 expect(fingerprints.open).toBe(true);
 expect(within(fingerprints).getByText('These are the SHA-256 values of our licence records. They are different from the checksum of a downloaded file.')).toBeTruthy();
 expect(within(fingerprints).getByText(hash)).toBeTruthy();
 expect(within(fingerprints).getByText(covenantHash)).toBeTruthy();
 expect(fetched).toHaveBeenCalledWith(`/licenses/marketplace-listing/${version}?download=1`,expect.anything());
});
