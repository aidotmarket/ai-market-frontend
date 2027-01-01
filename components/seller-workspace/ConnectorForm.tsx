'use client';
import {useLayoutEffect, useRef, useState, type FormEvent} from 'react';
import {createIdempotencyKey, saveConnector, SellerWorkspaceApiError, type ConnectionScope,
  type SellerWorkspaceConnection, type WholeBucketConfirmation} from '@/api/sellerWorkspace';
import {costConsent, storageProfiles, type StorageConnector} from '@/lib/workspaceStorage';
import ConnectionScopeChoice from './ConnectionScopeChoice';
import StorageDisclosure from './StorageDisclosure';
import {connectorPolicy} from './connectorPolicy';

export default function ConnectorForm({provider, regions, connection, wholeBucketConfirmation, onSaved, onClose}: {
  provider: StorageConnector; regions: string[]; connection?: SellerWorkspaceConnection | null;
  wholeBucketConfirmation?: WholeBucketConfirmation | null;
  onSaved: (connection: SellerWorkspaceConnection) => void; onClose: () => void;
}) {
  const profile = storageProfiles[provider];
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
  const [error, setError] = useState('');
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
      setError(failure instanceof SellerWorkspaceApiError && failure.code === 'two_factor_required'
        ? 'Complete the sign-in security step in seller setup before connecting cloud storage.'
        : 'Check the account, region, bucket and read-only policy. Make sure the scope contains a file and the keys are active. If access was revoked, use new keys.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const input = 'mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100';
  return <section className="rounded-xl border-2 border-indigo-200 bg-white p-6">
    <h2 className="text-xl font-semibold">{connection ? 'Replace access keys for ' : 'Connect '}{profile.name}</h2>
    <p className="my-4 text-sm">Use a private bucket dedicated to files for sale. Create a separate sub-user with only the read permissions below.</p>
    <form ref={form} onSubmit={submit} autoComplete="off" className="space-y-4">
      <fieldset disabled={busy} className="space-y-4">
        <fieldset disabled={!!connection} className="grid gap-4 text-sm sm:grid-cols-2" onChange={reset}>
          <label>{profile.cloud} {profile.account}
            <input className={input} required pattern="[0-9]{1,32}" inputMode="numeric" value={account} onChange={event => setAccount(event.target.value)}/>
          </label>
          <label>Bucket region
            <select className={input} value={region} onChange={event => setRegion(event.target.value)}>
              {regions.map(value => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="sm:col-span-2">{provider === 'alibaba_oss' ? 'Bucket name' : 'Full bucket name including APPID (e.g. data-1234567890)'}
            <input className={input} required value={bucket} onChange={event => setBucket(event.target.value)} spellCheck={false}/>
          </label>
          {!whole && <label className="sm:col-span-2">Folder inside the bucket
            <input className={input} required value={folder} onChange={event => setFolder(event.target.value)} placeholder="files-for-sale" spellCheck={false}/>
          </label>}
        </fieldset>
        {(!connection || whole) && <ConnectionScopeChoice value={scope} confirmation={wholeBucketConfirmation} confirmed={wholeConfirmed}
          onChange={connection ? undefined : value => { reset(); setScope(value); }} onConfirm={checked => { reset(); setWholeConfirmed(checked); }}/>}
        {policy ? <details open>
          <summary className="cursor-pointer text-sm font-medium">{provider === 'alibaba_oss' ? 'RAM' : 'CAM'} read-only policy</summary>
          <p className="my-2 break-all whitespace-pre-wrap text-sm">Copy this policy to the sub-user. Access covers {whole ? 'the whole bucket' : prefix + '/'}.</p>
          <pre className="overflow-x-auto rounded-lg bg-gray-50 p-3 text-xs select-all">{policy}</pre>
        </details> : <p className="text-sm text-gray-700">Enter the account number and a lowercase bucket name with letters, digits or hyphens. Use a folder without wildcards, policy variables or leading or trailing slashes, or confirm whole-bucket access.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          {profile.keys.map(label => <label key={label} className="text-sm font-medium">{label}
            <input className={input} required type="password" autoComplete="new-password" pattern="[A-Za-z0-9]{8,128}"
              spellCheck={false} onChange={() => { key.current = null; setError(''); }}/>
          </label>)}
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input required type="checkbox" checked={readOnly} onChange={event => setReadOnly(event.target.checked)} className="mt-1"/>
          These keys have read-only access to this dedicated bucket.
        </label>
        <StorageDisclosure provider={provider} checked={accepted} onChange={setAccepted}/>
      </fieldset>
      <p className="text-sm text-gray-600">Disconnecting stops new download links. Revoke old keys after a successful replacement.</p>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div className="flex gap-3">
        <button disabled={busy || !policy || !accepted || !readOnly} className="rounded-lg bg-indigo-700 px-4 py-2 font-medium text-white disabled:opacity-50">
          {busy ? 'Checking connection…' : connection ? 'Verify and replace keys' : 'Verify and connect'}
        </button>
        <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border px-4 py-2">Cancel</button>
      </div>
    </form>
  </section>;
}
