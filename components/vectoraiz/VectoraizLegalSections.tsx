import { NETWORK_ITEMS, NO_TRACKING, NOT_IN_PUBLIC_APP, PROXY_NOTE, STAYS_ON_MAC } from '@/lib/vectoraiz/copy';

// These sections sit outside the dated Privacy Notice and outside the
// versioned, hash-checked Terms. Changing them never changes those texts.

const linkClassName = 'text-[#3F51B5] underline';

export function VectoraizPrivacySection() {
  return (
    <section id="vectoraiz" aria-labelledby="vectoraiz-privacy-heading" className="mt-16 scroll-mt-24 border-t border-gray-200 pt-10">
      <h2 id="vectoraiz-privacy-heading" className="text-2xl font-bold text-gray-900">vectorAIz desktop app (macOS)</h2>
      <p className="mt-3 text-sm text-gray-500">
        This section is about the vectorAIz app for Mac. It is separate from the Privacy Notice above.
      </p>
      <div className="mt-6 space-y-4 text-gray-700">
        <p>
          vectorAIz is a desktop app made by AIMARKET LLC. It runs on your Mac and needs no account.
          It stores your index, models and settings in the vectorAIz folder in your home folder.
        </p>
        <p>{STAYS_ON_MAC}</p>
        {NETWORK_ITEMS.map(item => (
          <div key={item.id}>
            <h3 className="font-semibold text-gray-900">{item.title}</h3>
            {item.text.map(line => <p key={line} className="mt-1">{line}</p>)}
          </div>
        ))}
        <p>{PROXY_NOTE}</p>
        <p>{NO_TRACKING} We receive no information from the app.</p>
        <p>{NOT_IN_PUBLIC_APP}</p>
        <p>
          The app and its updates download from GitHub. Models download from Hugging Face.
          Those services handle those downloads under their own privacy terms.
        </p>
        <p>
          Questions: <a href="mailto:privacy@ai.market" className={linkClassName}>privacy@ai.market</a>.
        </p>
      </div>
    </section>
  );
}

export function VectoraizTermsSection() {
  return (
    <section id="vectoraiz" aria-labelledby="vectoraiz-terms-heading" className="mt-16 scroll-mt-24 border-t border-gray-200 pt-10 text-gray-700">
      <h2 id="vectoraiz-terms-heading" className="text-2xl font-semibold text-gray-900">vectorAIz desktop app</h2>
      <p className="mt-3 text-sm text-gray-500">
        This section is about the vectorAIz app for Mac. It is not part of the versioned Terms and Conditions above and does not change them.
      </p>
      <div className="mt-6 space-y-4">
        <p>
          vectorAIz is free. It is source-available under the{' '}
          <a href="/legal/vectoraiz-license" className={linkClassName}>Elastic License 2.0</a>.
          That licence governs your use of the app. As the licence says, the software comes as is, without any warranty or condition, as far as the law allows.
        </p>
        <p>
          Using vectorAIz needs no ai.market account. If you buy or sell data on ai.market, the Terms and Conditions and the licence of each listing apply to that transaction.
        </p>
        <p>
          How the app handles your data is described in the{' '}
          <a href="/legal/privacy#vectoraiz" className={linkClassName}>privacy notice</a>.
        </p>
      </div>
    </section>
  );
}
