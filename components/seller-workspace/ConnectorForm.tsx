'use client';
import Link from 'next/link';
import {useId, useLayoutEffect, useRef, useState, type FormEvent} from 'react';
import {createIdempotencyKey, saveConnector, SellerWorkspaceApiError, type ConnectionScope,
  type SellerWorkspaceConnection, type WholeBucketConfirmation} from '@/api/sellerWorkspace';
import {costConsent, storageProfiles, type StorageConnector} from '@/lib/workspaceStorage';
import {storageZh} from '@/lib/workspaceStorageZh';
import ConnectionScopeChoice from './ConnectionScopeChoice';
import StorageDisclosure from './StorageDisclosure';
import {connectorPolicy} from './connectorPolicy';

export default function ConnectorForm({provider, regions, connection, wholeBucketConfirmation, onSaved, onClose}: {
  provider: StorageConnector; regions: string[]; connection?: SellerWorkspaceConnection | null;
  wholeBucketConfirmation?: WholeBucketConfirmation | null;
  onSaved: (connection: SellerWorkspaceConnection) => void; onClose: () => void;
}) {
  const profile = storageProfiles[provider];
  const zh = storageZh(provider).form;
  const helpId = useId();
  const [newAccount, setAccount] = useState('');
  const [newRegion, setRegion] = useState(regions[0]);
  const [newBucket, setBucket] = useState('');
  const [newFolder, setFolder] = useState('');
  const [newScope, setScope] = useState<ConnectionScope>('prefix');
  const account = connection ? connection.provider_account_id ?? '' : newAccount;
  const region = connection ? connection.region ?? '' : newRegion;
  const bucket = connection ? connection.bucket ?? '' : newBucket;
  const folder = connection ? connection.prefix ?? '' : newFolder;
  const scope = connection ? connection.scope ?? 'prefix' : newScope;
  const [wholeConfirmed, setWholeConfirmed] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'security' | 'failed' | ''>('');
  const key = useRef<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const whole = scope === 'whole_bucket';
  const prefix = whole ? '' : folder;
  const policy = (!connection || connection.provider === provider) && regions.includes(region) && (!whole || wholeBucketConfirmation)
    ? connectorPolicy(provider, account, region, bucket, prefix, whole && wholeConfirmed) : null;

  const reset = () => {
    key.current = null;
    setAccepted(false);
    setReadOnly(false);
    setWholeConfirmed(false);
    setError('');
  };
  useLayoutEffect(() => {
    const fields = form.current!.querySelectorAll<HTMLInputElement>('input[type=password]');
    const clear = () => {
      fields.forEach(input => { input.value = ''; });
      key.current = null;
    };
    window.addEventListener('pagehide', clear);
    return () => {
      window.removeEventListener('pagehide', clear);
      clear();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !policy || !accepted || !readOnly || !event.currentTarget.checkValidity()) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    const [id, secret] = event.currentTarget.querySelectorAll<HTMLInputElement>('input[type=password]');
    try {
      key.current ??= createIdempotencyKey(provider + (connection ? '-replace' : '-create'));
      const result = await saveConnector({
        account_id: account, region, bucket, prefix, scope, expected_version: connection?.version ?? 0,
        ...(whole ? {whole_bucket_confirmed: true, confirmation_version: wholeBucketConfirmation!.version} : {}),
        dedicated_bucket_readonly: true, ...costConsent,
        ...(provider === 'alibaba_oss'
          ? {provider, access_key_id: id.value, access_key_secret: secret.value}
          : {provider, secret_id: id.value, secret_key: secret.value}),
      }, key.current, connection?.id);
      id.value = secret.value = '';
      onSaved(result.connection);
    } catch (failure) {
      setError(failure instanceof SellerWorkspaceApiError && failure.code === 'two_factor_required' ? 'security' : 'failed');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const input = 'mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100';
  const help = (field: string, text: string) =>
    <p id={helpId + field} lang="zh-Hans" className="mt-1 text-sm text-gray-700">{text}</p>;
  return <section className="rounded-xl border-2 border-indigo-200 bg-white p-6">
    <h2 className="text-xl font-semibold">{connection ? 'Replace access keys for ' : 'Connect '}{profile.name}</h2>
    <p lang="zh-Hans" className="font-semibold">{connection ? zh.replace : zh.connect}</p>
    <p className="mt-4 text-sm">Use a private bucket dedicated to files for sale. Create a separate sub-user with only the read permissions below.</p>
    <p lang="zh-Hans" className="mb-4 text-sm">{zh.intro}</p>
    <form ref={form} onSubmit={submit} autoComplete="off" className="space-y-4">
      <fieldset disabled={busy} className="space-y-4">
        <fieldset disabled={!!connection} className="grid gap-4 text-sm sm:grid-cols-2" onChange={reset}>
          <div>
            <label>{profile.cloud} {profile.account}
              <input aria-describedby={helpId + 'account'} className={input} required pattern="[0-9]{1,32}" inputMode="numeric" value={account} onChange={event => setAccount(event.target.value)}/>
            </label>
            {help('account', zh.account)}
          </div>
          <div>
            <label>Bucket region
              <select aria-describedby={helpId + 'region'} className={input} value={region} onChange={event => setRegion(event.target.value)}>
                {regions.map(value => <option key={value}>{value}</option>)}
              </select>
            </label>
            {help('region', zh.region)}
          </div>
          <div className="space-y-2 rounded-lg bg-indigo-50 p-4 leading-5 text-gray-800 sm:col-span-2">
            <h3 className="font-semibold text-gray-900">Where your data is and where it goes</h3>
            <p>Your files stay in your bucket in the region you choose. ai.market does not copy or store them, except public sample files you choose to upload. It keeps file names, sizes and listing details.</p>
            <p>Buyers download files directly from your bucket. If a buyer is in another country or region, this can be a cross-border transfer.</p>
            <p>You can connect only in the listed regions. Mainland China regions are unavailable. You can use a Hong Kong or Singapore bucket if its region is listed.</p>
            <p>You must have the right to send your data abroad, including personal data, mapping data and other data restricted by local law. You must follow US and local export control and sanctions rules. See <Link href="/legal/terms" className="text-indigo-700 underline">Terms and Conditions 7.3, 9.1 and 9.3</Link>.</p>
            <p>This is not legal advice. Ask your own adviser if you are unsure.</p>
            <details lang="zh-Hans">
              <summary className="cursor-pointer font-semibold text-indigo-700">{zh.residency.heading}</summary>
              <div className="mt-2 space-y-2 leading-6">
                <p>{zh.residency.files}</p>
                <p>{zh.residency.download}</p>
                <p>{zh.residency.regions}</p>
                <p>{zh.residency.responsibility}<Link href="/legal/terms" className="text-indigo-700 underline">{zh.residency.terms}</Link>。</p>
                <p>{zh.residency.advice}</p>
              </div>
            </details>
          </div>
          <div className="sm:col-span-2">
            <label>{provider === 'alibaba_oss' ? 'Bucket name' : 'Full bucket name including APPID (e.g. data-1234567890)'}
              <input aria-describedby={helpId + 'bucket'} className={input} required value={bucket} onChange={event => setBucket(event.target.value)} spellCheck={false}/>
            </label>
            {help('bucket', zh.bucket)}
          </div>
          {!whole && <div className="sm:col-span-2">
            <label>Folder inside the bucket
              <input aria-describedby={helpId + 'folder'} className={input} required value={folder} onChange={event => setFolder(event.target.value)} placeholder="files-for-sale" spellCheck={false}/>
            </label>
            {help('folder', zh.folder)}
          </div>}
        </fieldset>
        {wholeBucketConfirmation && (!connection || whole) && <div>
          <ConnectionScopeChoice value={scope} confirmation={wholeBucketConfirmation} confirmed={wholeConfirmed}
            onChange={connection ? undefined : value => { reset(); setScope(value); }} onConfirm={checked => { reset(); setWholeConfirmed(checked); }}/>
          {!connection && <p lang="zh-Hans" className="mt-1 text-sm">{zh.scope}</p>}
          {whole && <p lang="zh-Hans" className="mt-1 text-sm">{zh.confirm}</p>}
        </div>}
        {policy ? <details open>
          <summary className="cursor-pointer text-sm font-medium">{provider === 'alibaba_oss' ? 'RAM' : 'CAM'} read-only policy</summary>
          <p className="my-2 break-all whitespace-pre-wrap text-sm">Copy this policy to the sub-user. Access covers {whole ? 'the whole bucket' : prefix + '/'}.</p>
          <p lang="zh-Hans" className="my-2 break-all whitespace-pre-wrap text-sm">{zh.policy}{zh.range(whole ? '' : prefix + '/')}</p>
          <pre className="overflow-x-auto rounded-lg bg-gray-50 p-3 text-xs select-all">{policy}</pre>
        </details> : <div className="text-sm text-gray-700">
          <p>Enter the account number and a lowercase bucket name with letters, digits or hyphens. Use a folder without wildcards, policy variables or leading or trailing slashes, or confirm whole-bucket access.</p>
          <p lang="zh-Hans">{zh.invalid}</p>
        </div>}
        <div className="grid gap-4 sm:grid-cols-2">
          {profile.keys.map((label, index) => <div key={label}>
            <label className="text-sm font-medium">{label}
              <input aria-describedby={helpId + index} className={input} required type="password" autoComplete="new-password" pattern="[A-Za-z0-9]{8,128}"
                spellCheck={false} onChange={() => { key.current = null; setError(''); }}/>
            </label>
            {help(String(index), zh.keys[index])}
          </div>)}
        </div>
        <div>
          <label className="flex items-start gap-2 text-sm">
            <input aria-describedby={helpId + 'readOnly'} required type="checkbox" checked={readOnly} onChange={event => setReadOnly(event.target.checked)} className="mt-1"/>
            These keys have read-only access to this dedicated bucket.
          </label>
          {help('readOnly', zh.readOnly)}
        </div>
        <StorageDisclosure provider={provider} checked={accepted} onChange={setAccepted}/>
      </fieldset>
      <p className="text-sm text-gray-600">Disconnecting stops new download links. Revoke old keys after a successful replacement.</p>
      <p lang="zh-Hans" className="text-sm text-gray-600">{zh.note}</p>
      {error && <div role="alert" className="text-sm text-red-800">
        <p>{error === 'security' ? 'Complete the sign-in security step in seller setup before connecting cloud storage.'
          : 'Check the account, region, bucket and read-only policy. Make sure the scope contains a file and the keys are active. If access was revoked, use new keys.'}</p>
        <p lang="zh-Hans">{zh[error]}</p>
      </div>}
      <div className="flex gap-3">
        <button aria-labelledby={helpId + 'submit'} aria-describedby={helpId + 'submitZh'}
          disabled={busy || !policy || !accepted || !readOnly} className="rounded-lg bg-indigo-700 px-4 py-2 font-medium text-white disabled:opacity-50">
          <span id={helpId + 'submit'}>{busy ? 'Checking connection…' : connection ? 'Verify and replace keys' : 'Verify and connect'}</span>
          <span id={helpId + 'submitZh'} lang="zh-Hans" className="block text-sm">{busy ? zh.checking : connection ? zh.verifyReplace : zh.verifyConnect}</span>
        </button>
        <button aria-labelledby={helpId + 'cancel'} aria-describedby={helpId + 'cancelZh'}
          type="button" disabled={busy} onClick={onClose} className="rounded-lg border px-4 py-2">
          <span id={helpId + 'cancel'}>Cancel</span>
          <span id={helpId + 'cancelZh'} lang="zh-Hans" className="block text-sm">{zh.cancel}</span>
        </button>
      </div>
    </form>
  </section>;
}
