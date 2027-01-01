'use client';

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { LISTING_DETAILS_ID } from '@/lib/listing-details-anchor';

const tabs = [
  { id: 'listing-overview', label: 'Overview', anchors: [LISTING_DETAILS_ID, 'listing-key-fields', 'listing-summary', 'scan-findings-full-report'] },
  { id: 'listing-samples', label: 'Schema & samples', anchors: ['listing-schema', 'listing-sample-files', 'listing-sample-preview', 'listing-documentation', 'technical-documentation'] },
  { id: 'listing-licence', label: 'Licence', anchors: [] },
  { id: 'provenance-rights', label: 'Provenance & Rights', anchors: [] },
] as const;

type Tab = typeof tabs[number]['id'];

function tabFor(hash: string) {
  const id = hash.slice(1);
  return tabs.find(tab => tab.id === id || tab.anchors.some(anchor => anchor === id))?.id;
}

export default function ListingTabs({ overview, samples, licence, provenance }: {
  overview: ReactNode;
  samples: ReactNode;
  licence: ReactNode;
  provenance: ReactNode;
}) {
  const [active, setActive] = useState<Tab | null>(null);
  const bar = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    function followHash() {
      const tab = tabFor(location.hash);
      if (tab) setActive(tab);
    }
    function followLink(event: MouseEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const link = event.target instanceof Element && event.target.closest('a[href^="#"]');
      if (!(link instanceof HTMLAnchorElement) || link.target) return;
      const tab = tabFor(link.hash);
      // Reveal the destination before the link's own focus handler and native fragment scroll.
      if (tab) flushSync(() => setActive(tab));
    }
    setActive(tabFor(location.hash) ?? 'listing-overview');
    window.addEventListener('hashchange', followHash);
    document.addEventListener('click', followLink, true);
    return () => {
      window.removeEventListener('hashchange', followHash);
      document.removeEventListener('click', followLink, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    const selected = bar.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (selected && bar.current) {
      const { left, right } = selected.getBoundingClientRect();
      const bounds = bar.current.getBoundingClientRect();
      bar.current.scrollLeft += Math.min(0, left - bounds.left) + Math.max(0, right - bounds.right);
    }
    if (tabFor(location.hash) !== active) return;
    const target = document.getElementById(location.hash.slice(1));
    if (target) {
      target.scrollIntoView?.({ block: 'start' });
      return;
    }
    // The sample preview gains its anchor only after the manifest and keys load.
    if (location.hash !== '#listing-sample-preview') return;
    const observer = new MutationObserver(() => {
      const preview = document.getElementById('listing-sample-preview');
      if (!preview) return;
      if (location.hash === '#listing-sample-preview') preview.scrollIntoView?.({ block: 'start' });
      observer.disconnect();
    });
    observer.observe(document.getElementById(active)!, { subtree: true, childList: true, attributes: true, attributeFilter: ['id'] });
    return () => observer.disconnect();
  }, [active]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1;
    const destinations = new Map([
      ['ArrowRight', index === last ? 0 : index + 1],
      ['ArrowLeft', index === 0 ? last : index - 1],
      ['Home', 0],
      ['End', last],
    ]);
    const next = destinations.get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    setActive(tabs[next].id);
    bar.current?.querySelectorAll('button')[next]?.focus();
  }

  return <>
    {/* React streams the listing behind the loading boundary. With scripting off,
        expose the completed segments in document order without running its reveal script. */}
    <noscript><style>{`
      body { display: flex; flex-direction: column; }
      body > div:has(> main.marketplace-main) { display: contents; }
      main.marketplace-main, footer { order: 1; }
      main > template[id^="B:"] + div:has(> p[role="status"]) { display: none; }
      @layer base {
        body > div[hidden][id^="S:"] { display: contents !important; }
      }
    `}</style></noscript>
    <div ref={bar} role="tablist" aria-label="Listing information" hidden={active === null}
      className="max-w-full overflow-x-auto border-b border-gray-200">
      <div className="flex w-max min-w-full">
        {tabs.map(({ id, label }, index) => <button key={id} type="button" role="tab"
          id={`${id}-tab`} aria-controls={id} aria-selected={active === id} tabIndex={active === id ? 0 : -1}
          onClick={() => setActive(id)} onKeyDown={event => onKeyDown(event, index)}
          className="min-h-12 flex-1 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-semibold text-gray-600 hover:text-indigo-700 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-indigo-700 aria-selected:border-indigo-700 aria-selected:text-indigo-700 sm:px-4">
          {label}
        </button>)}
      </div>
    </div>
    {tabs.map(({ id, label }, index) => <section key={id} role="tabpanel" id={id} aria-labelledby={`${id}-tab`}
      tabIndex={0} hidden={active !== null && active !== id} className="min-w-0 scroll-mt-24 space-y-8">
      {active === null && <h2 className="text-xl font-semibold">{label}</h2>}
      {[overview, samples, licence, provenance][index]}
    </section>)}
  </>;
}
