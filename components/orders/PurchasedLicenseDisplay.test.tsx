// @vitest-environment jsdom
import {act,render,screen,cleanup,waitFor,within} from '@testing-library/react';
import {it,expect,vi,afterEach} from 'vitest';
import wire from '@/tests/fixtures/s1922-backend-wire.json';
import PurchasedLicenseDisplay,{LEGACY_HEADING,LEGACY_HEADING_NO_LICENCE,LEGACY_RETAINED_NOTICE,LEGACY_RETAINED_TITLE,ORIGINAL_SNAPSHOT_KEPT,TODAYS_LISTING} from './PurchasedLicenseDisplay';
import {AxiosError} from 'axios';
const client=vi.hoisted(()=>({get:vi.fn()}));
vi.mock('@/api/client',()=>({api:client}));
vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('silently omits a missing deployment endpoint through the real API reader',async()=>{
 const f=wire.purchased[0];
 client.get.mockRejectedValue(new AxiosError('missing',undefined,undefined,undefined,{status:404} as never));
 const view=render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 await waitFor(()=>expect(view.container.innerHTML).toBe(''));
 expect(client.get).toHaveBeenCalledTimes(1);
});
it.each([401,403,500])('retains the unavailable notice for HTTP %s',async status=>{
 const f=wire.purchased[0];
 client.get.mockRejectedValue(new AxiosError('error',undefined,undefined,undefined,{status} as never));
 render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 await screen.findByText(/We could not load your purchased licence summary/);
 expect(screen.queryByTitle('Original seller evidence for purchased version')).toBeNull();
});
it.each(['private, max-age=900','public, no-store'])('keeps malformed/cacheable evidence visible as an error: %s',async policy=>{
 const f=wire.purchased[0];
 client.get.mockResolvedValue({data:f,headers:{'cache-control':policy}});
 render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 await screen.findByText(/We could not load your purchased licence summary/);
 expect(screen.queryByTitle('Original seller evidence for purchased version')).toBeNull();
});
it.each(wire.purchased)('shows purchased $instrument_display.license_version separately from original seller evidence and current public display',async f=>{
 client.get.mockResolvedValue({data:f,headers:{'cache-control':'private, no-store'}});
 const before=JSON.stringify(f);
 render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 await screen.findByRole('region',{name:'Purchased licence display'});
 expect(screen.getByText(f.instrument_display!.license_label!)).toBeTruthy();
 expect(screen.getByText('Purchased instrument display; original accepted evidence retained.')).toBeTruthy();
 expect(screen.getByText('Original seller evidence for the purchased version; not a checkout receipt.')).toBeTruthy();
 expect(screen.getByTitle('Original seller evidence for purchased version').getAttribute('srcdoc')).toContain('ai.market Standard Data Licence v1.0');
 const listingLink = screen.getByRole('link',{name:'Current public display (may differ from this purchase)'});
 expect(listingLink.getAttribute('href')).toBe(`/listings/${f.listing_id}`);
 expect(listingLink.getAttribute('data-prefetch')).toBe('false');
 expect(screen.queryByRole('checkbox')).toBeNull();
 expect(screen.queryByRole('button')).toBeNull();
 expect(JSON.stringify(f)).toBe(before);
});
it.each(wire.purchased)('renders gated $retained_presentation.presentation.presentation_version metadata without a preview',async f=>{
 const gated={...f,retained_presentation:{...f.retained_presentation!,presentation:{...f.retained_presentation!.presentation,rendered_html:null}}};
 client.get.mockResolvedValue({data:gated,headers:{'cache-control':'private, no-store'}});
 const view=render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 await screen.findByRole('region',{name:'Purchased licence display'});
 expect(screen.getByText(f.instrument_display!.license_label!)).toBeTruthy();
 expect(screen.getByText(f.instrument_display!.notice)).toBeTruthy();
 expect(screen.getByText(f.retained_presentation!.notice)).toBeTruthy();
 expect(screen.getByText(ORIGINAL_SNAPSHOT_KEPT)).toBeTruthy();
 const technical=screen.getByText('Technical details').closest('details')!;
 expect(technical.open).toBe(false);
 expect(within(technical).getByText(f.original_snapshot_hash)).toBeTruthy();
 expect(view.container.querySelector('iframe')).toBeNull();
 expect(screen.queryByText('We could not load your purchased licence summary just now. Open the original licence record on this order for your terms.')).toBeNull();
});
it('never renders unverified retained HTML and aborts the prior order read',async()=>{
 const f=wire.purchased[0];
 client.get.mockResolvedValue({data:{...f,retained_presentation:{...f.retained_presentation,presentation:wire.public[2].corrected}},headers:{'cache-control':'private, no-store'}});
 const view=render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 await screen.findByText(/We could not load your purchased licence summary/);
 expect(screen.queryByTitle('Original seller evidence for purchased version')).toBeNull();
 const signal=client.get.mock.calls[0][1].signal;
 view.unmount();expect(signal.aborted).toBe(true);
});
it('does not install an old response after changing orders',async()=>{
 let finish!:(v:unknown)=>void;
 client.get.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const first=wire.purchased[0],second=wire.purchased[1];
 const view=render(<PurchasedLicenseDisplay orderId={first.order_id} listingId={first.listing_id}/>);
 client.get.mockResolvedValue({data:second,headers:{'cache-control':'private, no-store'}});
 view.rerender(<PurchasedLicenseDisplay orderId={second.order_id} listingId={second.listing_id}/>);
 await screen.findByText(second.instrument_display!.license_label!);
 finish({data:first,headers:{'cache-control':'private, no-store'}});
 await waitFor(()=>expect(screen.queryByText(first.instrument_display!.license_label!)).toBeNull());
});

// Orders placed before licence acceptances were recorded: the backend sends no instrument and no licence record.
const INTERNAL_WORDING=[/purchased instrument/i,/snapshot licence/i,/No original licence label/i,/seller evidence/i,/checkout receipt/i,/Current public display/i,/Purchased licence and original evidence/i,/Original seller presentation/i];
const legacy=(original_license:unknown,retained=true)=>{
 const f=wire.purchased[0];
 return {...f,instrument_display:null,license_record_url:null,original_license,retained_presentation:retained?f.retained_presentation:null};
};
function expectPlainLegacyWording(text:string){for(const internal of INTERNAL_WORDING)expect(text).not.toMatch(internal);}
it.each([
 [wire.purchased[0].original_license,'ai.market Standard Data Licence v1.0'],
 [{code:'standard',version:'1.1'},'ai.market Standard Data Licence v1.1'],
 [{code:'custom-commercial',version:'2'},'custom-commercial 2'],
 ['CC-BY-4.0','CC-BY-4.0'],
])('shows an old order in plain wording on the order page: %j',async(original,label)=>{
 const f=legacy(original);
 client.get.mockResolvedValue({data:f,headers:{'cache-control':'private, no-store'}});
 const sink=vi.fn();
 // The section can appear before the effect publishes its hash to the page.
 await act(async()=>{
  render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id} omitOriginalEvidence onTechnicalDetails={sink}/>);
 });
 const section=screen.getByRole('region',{name:LEGACY_HEADING});
 expect(within(section).getByRole('heading',{level:2}).textContent).toBe('Your licence and the listing when you bought');
 expect(within(section).getByText(`Licence you accepted when you bought: ${label}`)).toBeTruthy();
 expect(within(section).getByText(ORIGINAL_SNAPSHOT_KEPT)).toBeTruthy();
 expect(within(section).getByText(LEGACY_RETAINED_NOTICE)).toBeTruthy();
 const today=within(section).getByRole('link',{name:TODAYS_LISTING});
 expect(today.textContent).toBe("Today's listing page (it may have changed since you bought)");
 expect(today.getAttribute('href')).toBe(`/listings/${f.listing_id}`);
 expect(today.getAttribute('data-prefetch')).toBe('false');
 expect(within(section).getAllByRole('link')).toHaveLength(1);
 expect(section.querySelector('iframe')).toBeNull();
 expect(sink).toHaveBeenLastCalledWith([{label:'Listing snapshot at purchase SHA-256',value:f.original_snapshot_hash}]);
 expectPlainLegacyWording(section.textContent!);
});
it.each([null,undefined,{},{code:'standard'},'  '])('leaves out the licence line and the licence heading when an old order kept no licence label: %j',async original=>{
 const f=legacy(original,false);
 client.get.mockResolvedValue({data:f,headers:{'cache-control':'private, no-store'}});
 render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id} omitOriginalEvidence onTechnicalDetails={vi.fn()}/>);
 const section=await screen.findByRole('region',{name:LEGACY_HEADING_NO_LICENCE});
 expect(within(section).getByRole('heading',{level:2}).textContent).toBe('The listing when you bought');
 expect(within(section).getByRole('heading',{level:2}).textContent).not.toMatch(/licen[cs]e/i);
 expect(screen.queryByRole('region',{name:LEGACY_HEADING})).toBeNull();
 expect(within(section).queryByText(/Licence you accepted/)).toBeNull();
 expect(within(section).queryByText(LEGACY_RETAINED_NOTICE)).toBeNull();
 expect(within(section).getByText(ORIGINAL_SNAPSHOT_KEPT)).toBeTruthy();
 expect(within(section).getByRole('link',{name:TODAYS_LISTING})).toBeTruthy();
 expectPlainLegacyWording(section.textContent!);
});
it('names the retained seller description in plain wording where it is shown',async()=>{
 const f=legacy(wire.purchased[0].original_license,true);
 client.get.mockResolvedValue({data:f,headers:{'cache-control':'private, no-store'}});
 render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 const section=await screen.findByRole('region',{name:LEGACY_HEADING});
 expect(screen.getByTitle(LEGACY_RETAINED_TITLE).getAttribute('srcdoc')).toContain('ai.market Standard Data Licence v1.0');
 expect(LEGACY_RETAINED_TITLE).toBe("Seller's description of the version you bought");
 expectPlainLegacyWording(section.textContent!);
});
it('omits the missing-presentation line for an old order without a retained description',async()=>{
 const f={...legacy(wire.purchased[0].original_license,false),retained_presentation_status:'unavailable'};
 client.get.mockResolvedValue({data:f,headers:{'cache-control':'private, no-store'}});
 render(<PurchasedLicenseDisplay orderId={f.order_id} listingId={f.listing_id}/>);
 const section=await screen.findByRole('region',{name:LEGACY_HEADING});
 expectPlainLegacyWording(section.textContent!);
 expect(section.textContent).not.toMatch(/unavailable|not retained/);
});
