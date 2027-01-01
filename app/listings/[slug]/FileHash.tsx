'use client';

import { useState } from 'react';

export default function FileHash({ hash, index }: { hash: string; index: number }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(hash);
      setMessage('Copied');
    } catch {
      setMessage('Select the hash to copy it manually.');
    }
  }

  return <li className="flex flex-wrap items-center gap-x-3 py-1">
    <code className="min-w-0 flex-1 select-all break-all text-xs leading-5 text-gray-800">{hash}</code>
    <button type="button" aria-label={`Copy file hash ${index + 1}`} onClick={copy}
      className="min-h-11 px-2 font-medium text-indigo-700 underline">Copy</button>
    <span role="status" className="w-full text-gray-700">{message}</span>
  </li>;
}
