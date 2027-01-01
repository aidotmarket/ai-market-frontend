import {disclosureVersion, storageProfiles, type StorageConnector} from '@/lib/workspaceStorage';

export default function StorageDisclosure({provider, checked, onChange}: {
  provider: StorageConnector; checked: boolean; onChange: (checked: boolean) => void;
}) {
  return <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
    <p>Use your own bucket with direct billing. Requester-pays and third-party billing are excluded. AI Market verifies read access only.</p>
    <p>You confirm that you own this bucket and your account pays {storageProfiles[provider].cloud} directly for public outbound data transfer (egress) and requests, including GET and HEAD. Buyer downloads use your bandwidth. AI Market takes no margin on these charges.</p>
    <p>Cloud validation is a future feature. Validation reads may incur additional charges. The terms will be shown before you enable it.</p>
    <label className="flex items-start gap-2 font-semibold">
      <input type="checkbox" required checked={checked} onChange={event => onChange(event.target.checked)} className="mt-1"/>
      I confirm ownership and accept these charges to my cloud account.
    </label>
    <p className="text-xs">Disclosure version {disclosureVersion}</p>
  </div>;
}
