'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {storageProfiles, type StorageConnector} from '@/lib/workspaceStorage';
import {storageZh} from '@/lib/workspaceStorageZh';

export type StorageProvider = 'aws' | 'r2' | StorageConnector;
const steps = ['Your account', 'Create storage', 'Add your files', 'Connect to ai.market'];
const awsBrowserDownloads = JSON.stringify([{
  AllowedOrigins: ['https://ai.market'],
  AllowedMethods: ['GET'],
  AllowedHeaders: ['If-Match'],
  MaxAgeSeconds: 300,
}], null, 2);
const browserDownloads = `<CORSRule>
  <AllowedOrigin>https://ai.market</AllowedOrigin>
  <AllowedMethod>GET</AllowedMethod>
  <AllowedHeader>If-Match</AllowedHeader>
  <ExposeHeader>ETag</ExposeHeader>
</CORSRule>`;

function connectorGuide(provider: StorageConnector) {
  const profile = storageProfiles[provider];
  const oss = provider === 'alibaba_oss';
  const consoleUrl = oss ? 'https://home.console.alibabacloud.com/' : 'https://console.tencentcloud.com/cos';
  return {
    ...profile, console: consoleUrl, start: consoleUrl, docs: profile.policy,
    account: (oss ? 'Use the UID of your Alibaba Cloud account.' : 'Use the APPID from your Tencent Cloud account. It also appears at the end of your bucket name.') +
      ' Check where your account is registered and whether you can export the data. The bucket region alone cannot establish export compliance.',
    bucket: 'Create a private bucket for files you sell. Choose a region offered in the connection form. ' +
      (oss ? 'Include oss- once in the region name.' : 'Copy the full bucket name, including the hyphen and APPID.'),
    upload: 'Upload your files to a folder in the bucket. Keep the folder name and region handy. If you change a file after approval, save your selection and approve it again.',
    ready: 'Create a separate sub-user. Enter the bucket and folder in the connection form and copy the read-only policy to ' +
      (oss ? 'RAM' : 'CAM') + '. Create new keys for that user. If access is denied, check the policy and folder. If keys were revoked, replace them in Workspace.',
  };
}

const guides = {
  alibaba_oss: connectorGuide('alibaba_oss'),
  tencent_cos: connectorGuide('tencent_cos'),
  aws: {
    name: 'AWS S3', console: 'https://console.aws.amazon.com/s3/',
    start: 'https://aws.amazon.com/',
    docs: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/GetStartedWithS3.html',
    pricing: 'https://aws.amazon.com/s3/pricing/',
    account: 'Create an AWS account, or sign in to the account your business will use. Complete the account and billing steps with AWS, then open S3.',
    bucket: 'In S3, create a general purpose bucket. Give it a unique name and choose a region suitable for your business. Keep Block Public Access enabled and ACLs disabled. Leave encryption enabled.',
    upload: 'Open your bucket and create a folder for the data you want to sell. Upload your files into that folder and wait for the upload to finish. Note the bucket name, region and folder for the connection step.',
    ready: 'Use the AWS connection form to identify your bucket and folder, then follow its authorization instructions in your own AWS account. The connection check happens separately.',
  },
  r2: {
    name: 'Cloudflare R2', console: 'https://dash.cloudflare.com/',
    start: 'https://dash.cloudflare.com/',
    docs: 'https://developers.cloudflare.com/r2/get-started/',
    pricing: 'https://developers.cloudflare.com/r2/pricing/',
    account: 'Create a Cloudflare account, or sign in to your business account. Open Storage & databases, then R2 and Overview. Complete the R2 subscription checkout in Cloudflare.',
    bucket: 'In R2, create a bucket: a named place to keep your files. Choose a name using lowercase letters, numbers and hyphens. Keep the bucket private; you do not need a public website address for your data.',
    upload: 'Open your bucket, create a folder for the files you want to sell, and upload them into that folder. Wait for the upload to finish and check that the files appear. Keep the bucket and folder names handy. For large uploads, use the options in Cloudflare’s upload guide.',
    ready: 'In Cloudflare R2, use Manage API Tokens to create Object Read only keys restricted to this dedicated bucket. Return to Add Cloudflare R2 connection and enter your account ID, bucket, folder and keys. Connection setup does not publish your files.',
  },
};
const button = 'rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50';

export function StorageSetupGuide({ provider, canConnectAWS, onConnectAWS, onClose }: {
  provider: StorageProvider; canConnectAWS: boolean; onConnectAWS: () => void; onClose: () => void;
}) {
  const [step, setStep] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const guide = guides[provider];
  const zh = provider === 'aws' || provider === 'r2' ? null : storageZh(provider).guide;
  useEffect(() => { heading.current?.focus(); }, [step]);
  return (
    <section className="mt-5 rounded-xl border border-indigo-200 bg-white p-5 sm:p-6" aria-label={`${guide.name} setup guide`}>
      <div className="flex items-start justify-between gap-4">
        <div><p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">Guided storage setup</p><h3 className="mt-2 text-xl font-semibold text-gray-900">Get started with {guide.name}</h3></div>
        <button type="button" className={button} onClick={onClose}>Close guide</button>
      </div>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-gray-600">You own the account and the files. Follow along here while you set up storage in another tab. Your cloud provider bills you directly for its services.</p>
      <a href={guide.pricing} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm text-indigo-700 underline">Review {guide.name} pricing (new tab)</a>
      <ol className="my-5 grid gap-2 sm:grid-cols-4" aria-label="Storage setup steps">{steps.map((label, index) => <li key={label}><button type="button" onClick={() => setStep(index)} aria-current={step === index ? 'step' : undefined} className={`w-full rounded-lg p-3 text-left text-sm ${step === index ? 'bg-indigo-50 font-semibold text-indigo-900' : 'bg-gray-50 text-gray-600'}`}>{index + 1}. {label}</button></li>)}</ol>
      <h4 ref={heading} tabIndex={-1} className="text-lg font-semibold text-gray-900">{steps[step]}</h4>
      {zh && <p lang="zh-Hans" className="font-semibold text-gray-900">{zh.titles[step]}</p>}
      <p className="mt-3 max-w-3xl text-sm leading-6 text-gray-700">{[guide.account, guide.bucket, guide.upload, guide.ready][step]}</p>
      {zh && <p lang="zh-Hans" className="mt-1 max-w-3xl text-sm leading-6 text-gray-700">{zh.steps[step]}</p>}
      {step === 3 && provider === 'aws' && <details className="mt-4 rounded-lg border border-gray-200 p-4">
        <summary className="cursor-pointer text-sm font-medium text-gray-900">Allow buyers to download from your private storage</summary>
        <p className="mt-3 text-sm leading-6 text-gray-700">In your S3 bucket, open Permissions, then Cross-origin resource sharing (CORS). For a bucket without existing CORS rules, paste the settings below and save. If you already have rules, add this rule to the existing list so your other applications keep working.</p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-gray-50 p-3 text-xs" aria-label="AWS browser download settings">{awsBrowserDownloads}</pre>
        <p className="mt-3 text-sm leading-6 text-gray-700">These settings allow the ai.market website to make a download request. Keep Block Public Access enabled; buyers still need authorized, temporary access to the files they purchased. Saving these settings does not verify your connection.</p>
        <a href="https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html" target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm text-indigo-700 underline">AWS instructions for browser access (new tab)</a>
      </details>}
      {step === 3 && provider === 'r2' && <details className="mt-4 rounded-lg border border-gray-200 p-4">
        <summary className="cursor-pointer text-sm font-medium text-gray-900">Allow buyers to download from your private R2 bucket</summary>
        <p className="mt-3 text-sm text-gray-700">In your R2 bucket settings, open CORS policy. Add this rule, preserving any existing rules. Keep public access disabled.</p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-gray-50 p-3 text-xs" aria-label="R2 browser download settings">{awsBrowserDownloads}</pre>
        <a href="https://developers.cloudflare.com/r2/buckets/cors/" target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm text-indigo-700 underline">Cloudflare instructions for browser access (new tab)</a>
      </details>}
      {step === 3 && zh && <div className="mt-4 space-y-3 text-sm text-gray-700">
        <p>Buyers download directly over the public internet. Revoking access stops new download links.</p>
        <p lang="zh-Hans">{zh.downloads}</p>
        <p>Unlike Cloudflare R2’s $0 egress, your account pays for outbound data and requests. Check your account’s rates before you connect.</p>
        <p lang="zh-Hans">{zh.cost}</p>
        <p>Add this CORS rule in your bucket settings. Keep the bucket private.</p>
        <p lang="zh-Hans">{zh.cors}</p>
        <pre className="overflow-x-auto rounded-lg bg-gray-50 p-3 text-xs" aria-label={guide.name + ' browser download settings'}>{browserDownloads}</pre>
      </div>}
      {step === 0 && <button type="button" onClick={() => setStep(3)} className="mt-3 text-sm font-medium text-indigo-700 underline">I already have storage and files</button>}
      {step < 3 && <div className="mt-4 flex flex-wrap gap-4">
        <a href={step === 0 ? guide.start : guide.console} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-indigo-700 underline">Open {provider === 'aws' ? 'AWS' : provider === 'r2' ? 'Cloudflare' : storageProfiles[provider].cloud} (new tab)</a>
        <a href={provider === 'r2' && step === 2 ? 'https://developers.cloudflare.com/r2/objects/upload-objects/' : provider === 'r2' && step === 1 ? 'https://developers.cloudflare.com/r2/buckets/create-buckets/' : guide.docs} target="_blank" rel="noopener noreferrer" className="text-sm text-indigo-700 underline">Provider’s step-by-step instructions (new tab)</a>
      </div>}
      {step === 3 && provider === 'aws' && <><button type="button" disabled={!canConnectAWS} onClick={onConnectAWS} className={`mt-4 ${button}`}>Continue to AWS connection</button>{!canConnectAWS && <p className="mt-2 text-sm text-gray-600">AWS setup is not enabled here yet. Your files remain in your AWS account. Manage your existing listings while setup is paused. <Link href="/dashboard/listings" className="underline">Manage listings</Link></p>}</>}
      <div className="mt-6 flex flex-wrap gap-3"><button type="button" disabled={step === 0} onClick={() => setStep(step - 1)} className={button}>Back</button>{step < 3 && <button type="button" onClick={() => setStep(step + 1)} className={button}>Continue guide</button>}</div>
      <p className="mt-4 text-xs text-gray-500">These steps are guidance, not a check of your cloud account. Enter access keys only in the connection form, never in this guide or a message. Guide progress lasts while this page is open.</p>
    </section>
  );
}
