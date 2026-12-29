// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import record11 from '@/tests/fixtures/s1735_license_record_1_1.json';
import seller11 from '@/tests/fixtures/s1735_license_record_1_1_seller.json';
import terminated11 from '@/tests/fixtures/s1735_license_record_1_1_terminated.json';
import seller10 from '@/tests/fixtures/s1735_license_record_seller.json';
import terminated10 from '@/tests/fixtures/s1735_license_record_terminated.json';
import record from '@/tests/fixtures/s1735_license_record.json';
import LicenseRecordView, {COUNTERPARTY_IDENTITY_HELPER} from './LicenseRecordView';

const records=vi.hoisted(()=>({getLicenseRecord:vi.fn(),downloadLicenseRecordPdf:vi.fn(),confirmLicenseRecordDeletion:vi.fn()}));
vi.mock('@/api/licenseRecords',()=>records);
vi.mock('next/navigation',()=>({useParams:()=>({id:'order-1'})}));
vi.mock('next/link',()=>({default:({children,...props}:React.AnchorHTMLAttributes<HTMLAnchorElement>)=><a {...props}>{children}</a>}));
afterEach(()=>{cleanup();vi.clearAllMocks();vi.unstubAllGlobals();});

it.each(['buyer','seller'] as const)('renders frozen custom text literally for %s and keeps record PDF action',async party=>{
  const text='<script>alert(1)</script> **bold**\n\tCafé\n';
  records.getLicenseRecord.mockResolvedValue({...record,
    license:{...record.license,code:'custom',version:'1',text},
    buyer:party==='buyer'?record.buyer:{reference:'buyer-ref',role:'buyer'},
    seller:party==='seller'?{legal_name:'Seller Ltd',jurisdiction:'GB',party_type:'company'}:record.seller,
  });
  records.downloadLicenseRecordPdf.mockResolvedValue(new Blob(['%PDF-1.4'],{type:'application/pdf'}));
  vi.stubGlobal('URL',{...URL,createObjectURL:vi.fn(()=> 'blob:record'),revokeObjectURL:vi.fn()});
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  render(<LicenseRecordView party={party}/>);
  const disclosure=(await screen.findAllByText('Read exact recorded text'))[0];
  const pre=disclosure.closest('details')!.querySelector('pre')!;
  expect(pre.textContent).toBe(text);
  expect(pre.getAttribute('dir')).toBe('auto');
  expect(document.querySelector('script')).toBeNull();
  expect(screen.getByText(party==='buyer'?'Buyer Ltd (GB)':'Seller Ltd (GB)')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Download PDF'}));
  expect(records.downloadLicenseRecordPdf).toHaveBeenCalledWith('order-1');
});

it.each([
  ['buyer',record],['seller',seller10],['buyer',terminated10],
  ['buyer',record11],['seller',seller11],['buyer',terminated11],
] as const)('renders the exact frozen %s instrument without upgrading its version',async(party,fixture)=>{
  records.getLicenseRecord.mockResolvedValue(fixture);
  render(<LicenseRecordView party={party}/>);
  await screen.findByText(`standard licence v${fixture.license.version}`);
  expect(screen.getByText(`marketplace-listing covenant v${fixture.covenant.version}`)).toBeTruthy();
  const texts=Array.from(document.querySelectorAll('details pre')).map(pre=>pre.textContent);
  expect(texts).toContain(fixture.license.text);
  expect(texts).toContain(fixture.covenant.text);
});

it.each(['buyer','seller'] as const)('renders %s disclosures as styled expandable summaries with a decorative chevron',async party=>{
  records.getLicenseRecord.mockResolvedValue(party==='buyer'?record:seller10);
  render(<LicenseRecordView party={party}/>);
  for(const label of ['Read exact recorded text','Technical details']){
    const matches=await screen.findAllByText(label);
    for(const match of matches){
      const summary=match.closest('summary')!;
      expect(summary.parentElement!.tagName).toBe('DETAILS');
      expect(summary.parentElement!.className).toContain('group/disclosure');
      expect(summary.parentElement!.hasAttribute('open')).toBe(label==='Read exact recorded text');
      expect(summary.className).toMatch(/cursor-pointer/);
      expect(summary.className).toMatch(/rounded-md border/);
      expect(summary.textContent).toBe(label);
      const chevron=summary.querySelector('svg')!;
      expect(chevron.getAttribute('aria-hidden')).toBe('true');
      expect(chevron.getAttribute('class')).toContain('group-open/disclosure:rotate-90');
    }
  }
});

it('explains the withheld counterparty identity on the buyer view using only the licence record read',async()=>{
  records.getLicenseRecord.mockResolvedValue({...record,seller:{reference:'seller-ref',role:'seller'}});
  const fetchSpy=vi.fn(()=>{throw new Error('Unexpected network request');});
  vi.stubGlobal('fetch',fetchSpy);
  render(<LicenseRecordView party="buyer"/>);
  const sellerRef=await screen.findByText('seller-ref');
  const seller=sellerRef.closest('dd')!;
  expect(seller.textContent).toBe('seller-ref'+COUNTERPARTY_IDENTITY_HELPER);
  const buyer=screen.getByText('Buyer Ltd (GB)').closest('dd')!;
  expect(buyer.textContent).not.toContain(COUNTERPARTY_IDENTITY_HELPER);
  expect(screen.getAllByText(COUNTERPARTY_IDENTITY_HELPER)).toHaveLength(1);
  expect(records.getLicenseRecord).toHaveBeenCalledTimes(1);
  expect(records.getLicenseRecord).toHaveBeenCalledWith('order-1');
  expect(fetchSpy).not.toHaveBeenCalled();
});
