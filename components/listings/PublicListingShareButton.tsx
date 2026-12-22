'use client';

import { useEffect, useId, useRef, useState } from 'react';

interface PublicListingShareButtonProps {
  url: string;
  title: string;
}

export function publicShareLinks(url: string, title: string) {
  const encodedUrl = encodeURIComponent(url);
  return {
    x: `https://x.com/intent/post?url=${encodedUrl}&text=${encodeURIComponent(`${title} on ai.market`)}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`,
  };
}

/** Lightweight visitor share menu for public listing pages. */
export default function PublicListingShareButton({ url, title }: PublicListingShareButtonProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const resetTimer = useRef<number | undefined>(undefined);
  const links = publicShareLinks(url, title);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      // Focus inside the menu would be lost when it closes.
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  async function copyLink() {
    window.clearTimeout(resetTimer.current);
    try {
      await navigator.clipboard.writeText(url);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
    resetTimer.current = window.setTimeout(() => setCopied('idle'), 2000);
  }

  const itemClass = 'block w-full rounded-md px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 focus-visible:bg-gray-100 focus-visible:outline-none';

  return (
    <div
      ref={root}
      className="relative inline-block"
      onBlur={(event) => {
        // Tabbing out closes the menu. A click on an item that does not take focus has no related target.
        const next = event.relatedTarget;
        if (open && next instanceof Node && !root.current?.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
          <path d="M13 4a3 3 0 1 1 .9 2.14L7.94 9.12a3.02 3.02 0 0 1 0 1.76l5.96 2.98A3 3 0 1 1 13 16c0-.3.04-.59.12-.86l-5.96-2.98a3 3 0 1 1 0-4.32l5.96-2.98A3 3 0 0 1 13 4Z" />
        </svg>
        Share
      </button>
      {/* Below sm the menu flows under the button so it cannot extend past the screen edge. */}
      {open && (
        <div id={menuId} role="group" aria-label="Share this listing"
          className="z-20 mt-2 w-52 rounded-lg border border-gray-200 bg-white p-1 shadow-lg sm:absolute sm:right-0">
          <button type="button" onClick={() => void copyLink()} className={itemClass}>
            {copied === 'copied' ? 'Link copied' : copied === 'failed' ? 'Could not copy link' : 'Copy link'}
          </button>
          <a href={links.x} target="_blank" rel="noopener noreferrer" className={itemClass} onClick={() => setOpen(false)}>
            Share on X
          </a>
          <a href={links.linkedin} target="_blank" rel="noopener noreferrer" className={itemClass} onClick={() => setOpen(false)}>
            Share on LinkedIn
          </a>
          <span role="status" className="sr-only">
            {copied === 'copied' ? 'Link copied to clipboard' : copied === 'failed' ? 'Could not copy link to clipboard' : ''}
          </span>
        </div>
      )}
    </div>
  );
}
