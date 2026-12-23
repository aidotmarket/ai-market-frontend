'use client';

import {useEffect, useState} from 'react';
import {evaluationOnlyStockDocuments, hasEvaluationOnlySelection, type LicenseSelection} from '@/api/listingLicenses';
import {evaluationOnlyLicenceEnabled, fetchVerifiedStockLicense, type StockLicenseDocument} from '@/lib/licenseStock';
import {getSellerWorkspaceCapabilities} from '@/api/sellerWorkspace';

export function useEvaluationOnlyStockVerification(selection: LicenseSelection | null | undefined, enabled: boolean) {
  const evaluationOnly = hasEvaluationOnlySelection(selection);
  const documents = enabled && evaluationOnly && selection ? evaluationOnlyStockDocuments(selection) : null;
  const key = documents && JSON.stringify(documents);
  const [result, setResult] = useState<{key: string; texts: Record<string, string> | null}>();

  if (result && result.key !== key) setResult(undefined);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const references: StockLicenseDocument[] = JSON.parse(key);
    void Promise.all(references.map(async document =>
      [document.path, await fetchVerifiedStockLicense(document, controller.signal)] as const
    )).then(entries => {
      if (!controller.signal.aborted) setResult({key, texts: Object.fromEntries(entries)});
    }).catch(() => {
      if (!controller.signal.aborted) setResult({key, texts: null});
    });
    return () => controller.abort();
  }, [key]);

  const texts = key && result?.key === key ? result.texts : undefined;
  return {ready: !evaluationOnly || !!texts, failed: texts === null, texts};
}

export function useEvaluationOnlyLicenceCapability(read: boolean): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!read) return;
    let active = true;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void getSellerWorkspaceCapabilities().then(capabilities => {
        if (active && generation === current) setEnabled(evaluationOnlyLicenceEnabled(capabilities));
      }).catch(() => { if (active && generation === current) setEnabled(false); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {active = false; window.removeEventListener('focus', refresh); setEnabled(false);};
  }, [read]);
  return read && enabled;
}
