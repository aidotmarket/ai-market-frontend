'use client';

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import {
  assistProvenance, confirmProvenance, previewProvenance, provenanceError, readProvenance, saveProvenanceDraft,
  type Completed, type Preview, type SellerState, type Target,
} from '@/api/sellerProvenance';
import { copy, safetyLabels, type TextKey } from './copy';
import { acceptSuggestions, buildDraft, change, completedCard, families, fieldName, initialAnswers, problems, type Field } from './fields';
import Form, { primary, secondary, useText } from './Form';
import CardDetails from './CardDetails';

const expired = 'PROVENANCE_PREVIEW_INVALID_OR_EXPIRED';
const changed = 'ELIGIBILITY_CANDIDATE_CHANGED';
const mismatch = 'PROVENANCE_DRAFT_HASH_MISMATCH';
const reviewRequired = 'ELIGIBILITY_AMBER_REVIEW_REQUIRED';
const blocked = 'ELIGIBILITY_RED_ZONE_BLOCKED';
const messages = [expired, mismatch, reviewRequired, blocked, 'CSRF_REQUIRED', 'ELIGIBILITY_STATE_UNAVAILABLE'] as const;
const changedTargets = ['PROVENANCE_USE_LISTING_VERSION', 'PROVENANCE_VERSION_NOT_ACTIVE', 'INVALID_DERIVED_ATTESTATION_ID'];
const reasons = [
  'policy_deny', 'policy_review_rule', 'taxonomy_red', 'taxonomy_amber', 'region_not_proven',
  'high_value_self_attested_origin', 'export_domestic_only', 'ai_draft_unconfirmed',
  'attestation_missing', 'minimal_safety_incomplete',
] as const;

export function publicationRefusal(error: unknown, zh: boolean) {
  const { code } = provenanceError(error);
  const key = code === 'ELIGIBILITY_ATTESTATION_REQUIRED' || code === 'PROVENANCE_CONFIRMATION_REQUIRED'
    ? 'required' : ([reviewRequired, blocked] as const).find(message => message === code);
  return key && (zh ? copy[key].join(' ') : copy[key][0]);
}

function ReviewStatus({ state, zh }: { state: SellerState; zh: boolean }) {
  const t = useText(zh);
  const status = state.review_status;
  const codes = state.seller_visible_reason_codes ?? [];
  return <div role="status" className="space-y-2 text-sm leading-6">
    {status !== 'none' && <p className="font-medium">{t(status === 'waiting' && !state.active_confirmed_card_id ? 'waitingFirst' : status)}</p>}
    {codes.length > 0 && <ul className="list-disc pl-5">
      {codes.map(code => {
        const key = code.startsWith('decl_') ? code.slice(5) : '';
        if (Object.hasOwn(safetyLabels, key)) {
          return <li key={code}>{t('accepted')} · {t(safetyLabels[key as keyof typeof safetyLabels])}</li>;
        }
        return <li key={code}>{t(reasons.find(reason => reason === code) ?? 'unknown')}</li>;
      })}
    </ul>}
    {state.pending_confirm_action_id && <p>{t('pending')}</p>}
  </div>;
}

interface Props {
  target: Target;
  listingTitle?: string;
  legalCountry?: string;
  active?: boolean;
  onDirty?: (dirty: boolean) => void;
}

export default function SellerProvenance(props: Props) {
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const account = useAuthStore(state => state.user?.id);
  const zh = useAllAILocale() === 'zh-Hans';
  const { target } = props;
  return <Loader key={JSON.stringify([owner, account, target])} {...props} zh={zh} />;
}

function Loader({ target, active = true, zh, onDirty, ...props }: Props & { zh: boolean }) {
  const t = useText(zh);
  const [state, setState] = useState<SellerState | null>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [started, setStarted] = useState(active);
  const [initialTarget] = useState(target);
  const dirty = useRef(false);
  const handleDirty = useCallback((value: boolean) => {
    dirty.current = value;
    onDirty?.(value);
  }, [onDirty]);
  useEffect(() => {
    if (active) setStarted(true);
  }, [active]);
  useEffect(() => {
    if (!started) return;
    const controller = new AbortController();
    setFailed(false);
    readProvenance(initialTarget, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result === null && dirty.current) setFailed(true);
      else setState(result);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [initialTarget, retry, started]);
  if (!state) return null;
  const refresh = () => setRetry(n => n + 1);
  return <>
    {failed && <p role="alert" className="text-sm text-red-800">
      {t('title')} · <span>{t('failure')}</span> <button type="button" className="underline" onClick={refresh}>{t('retry')}</button>
    </p>}
    <Editor target={initialTarget} state={state} zh={zh} {...props} onDirty={handleDirty} refresh={refresh} />
  </>;
}

function missingFields(names: string[] = []) {
  return [...new Set(names.map(fieldName).filter((key): key is Field => !!key))];
}

function validationMessage(code?: string): TextKey {
  switch (code) {
    case 'INVALID_TARGET_KIND':
    case 'INVALID_TARGET_ID':
    case 'INVALID_TARGET_IDS': return 'checkTarget';
    case 'INVALID_PRICE': return 'checkPrice';
    case 'INVALID_SOURCE_URL': return 'checkSource';
    case 'PROVENANCE_CONFIRM_REQUIRES_PREVIEW':
    case 'PROVENANCE_PREVIEW_FORBIDS_HASH': return 'checkPreview';
    case 'INVALID_SYNTHETIC_SHARE': return 'checkShare';
    default: return 'checkAnswers';
  }
}

function Editor({ target, state, zh, onDirty, refresh, listingTitle, legalCountry }: Props & {
  state: SellerState; zh: boolean; refresh: () => void;
}) {
  const t = useText(zh);
  const [open, setOpen] = useState(!!state.latest_ai_draft || !!state.publication_requires_confirmation);
  const [{ answers, suggestions }, setForm] = useState(() =>
    initialAnswers(state.latest_ai_draft ?? state.latest_confirmed_card, !!state.latest_ai_draft));
  const [draftId, setDraftId] = useState(state.latest_ai_draft?.draft_id);
  const sourceId = useId();
  const [source, setSource] = useState('');
  const [showAssist, setShowAssist] = useState(!draftId && !state.latest_confirmed_card);
  const [assistError, setAssistError] = useState<TextKey>();
  const [warnings, setWarnings] = useState<string[]>([]);
  const [assisting, setAssisting] = useState(false);
  const assistant = useRef<AbortController | null>(null);
  const [edited, setEdited] = useState(false);
  const [answersDirty, setAnswersDirty] = useState(false);
  const dirty = answersDirty || source.length > 0;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [preview, setPreview] = useState<{ card: Completed; receipt: Preview }>();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<TextKey>();
  const [missing, setMissing] = useState<Field[]>([]);
  const [draftMissing, setDraftMissing] = useState(() => missingFields(state.latest_ai_draft?.missing_required_fields));
  const [notice, setNotice] = useState<'saved' | 'confirmed'>();
  const [errors, setErrors] = useState<ReturnType<typeof problems>>({});
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dirty) return;
    onDirty?.(true);
    function unload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    function follow(event: MouseEvent) {
      const link = event.target instanceof Element && event.target.closest('a[href]');
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.altKey || link.href.split('#')[0] === location.href.split('#')[0]) return;
      if (!window.confirm(copy.leave[zh ? 1 : 0])) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', follow, true);
    return () => {
      onDirty?.(false);
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', follow, true);
    };
  }, [dirty, zh, onDirty]);

  useEffect(() => () => assistant.current?.abort(), []);

  function clearPreview() {
    setPreview(undefined);
    setChecked(false);
  }
  useEffect(() => {
    if (!preview?.receipt.expires_at || busy) return;
    const timer = setTimeout(() => {
      clearPreview();
      setError(expired);
    }, Math.max(0, Date.parse(preview.receipt.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [preview, busy]);

  function edit() {
    clearPreview();
    setOpen(true);
    setError(undefined);
    setMissing([]);
    setNotice(undefined);
    top.current?.focus();
  }

  function update(field: Field, value: string) {
    const next = change(answers, field, value);
    const remaining = { ...suggestions };
    delete remaining[field];
    for (const key of Object.keys(remaining) as Field[]) {
      if (next[key] !== answers[key]) delete remaining[key];
    }
    applyChanges({ answers: next, suggestions: remaining });
  }

  function applyChanges(next: ReturnType<typeof initialAnswers>) {
    setForm(next);
    setEdited(true);
    setAnswersDirty(true);
    setErrors({});
    setError(undefined);
    setMissing([]);
    setNotice(undefined);
    clearPreview();
  }

  function cancelAssist() {
    assistant.current?.abort();
    assistant.current = null;
    setAssisting(false);
  }

  async function prepare() {
    if (pending.current || assistant.current) return;
    if (edited && !window.confirm(copy.replace[zh ? 1 : 0])) return;
    const controller = new AbortController();
    assistant.current = controller;
    setAssisting(true);
    setAssistError(undefined);
    try {
      const result = await assistProvenance(target, zh ? 'zh-CN' : 'en', source, controller.signal);
      if (controller.signal.aborted) return;
      setForm(initialAnswers(result.draft, true));
      setDraftId(result.draft_id);
      setWarnings(result.warnings);
      setSource('');
      setShowAssist(false);
      setAnswersDirty(false);
      setEdited(false);
      setErrors({});
      edit();
      setDraftMissing(missingFields(result.missing_required_fields));
    } catch (cause) {
      if (controller.signal.aborted) return;
      const { status } = provenanceError(cause);
      setAssistError(status === 404 ? 'assistUnavailable' :
        status === 429 || (status && status >= 500) ? 'assistLater' : 'assistFailure');
    } finally {
      if (assistant.current === controller) {
        assistant.current = null;
        setAssisting(false);
      }
    }
  }

  async function submit(action: 'save' | 'preview' | 'confirm') {
    if (pending.current || assistant.current) return;
    const invalid = problems(answers, action === 'save');
    setErrors(invalid);
    setNotice(undefined);
    setMissing([]);
    setError(undefined);
    top.current?.focus();
    if (Object.keys(invalid).length) {
      setError('invalid');
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      if (action === 'save') {
        const result = await saveProvenanceDraft(buildDraft(target, answers));
        setDraftId(result.draft_id);
        const fields = missingFields(result.missing_required_fields);
        setDraftMissing(fields);
        setShowAssist(false);
        setMissing(fields);
        setAnswersDirty(false);
        setNotice('saved');
      } else if (action === 'preview') {
        const card = completedCard(target, answers, draftId);
        const receipt = await previewProvenance(card);
        setPreview({ card, receipt });
        setChecked(false);
        setAnswersDirty(true);
      } else if (checked && preview) {
        clearPreview();
        if (preview.receipt.expires_at && Date.parse(preview.receipt.expires_at) <= Date.now()) {
          setError(expired);
          return;
        }
        await confirmProvenance(preview.card, preview.receipt);
        setForm(initialAnswers(preview.card, false));
        setDraftId(undefined);
        setDraftMissing([]);
        setAnswersDirty(false);
        setEdited(false);
        setWarnings([]);
        setAssistError(undefined);
        setSource('');
        setShowAssist(false);
        setNotice('confirmed');
        setOpen(false);
        refresh();
      }
    } catch (cause) {
      const { status, code, missing: names } = provenanceError(cause);
      if (status === 429) {
        setError('limit');
      } else if ((status === 409 || status === 422) && code && changedTargets.includes(code)) {
        setError('reloadListing');
        setAnswersDirty(true);
      } else if (status === 409 && code === changed) {
        setError(changed);
        setAnswersDirty(true);
      } else if (status === 422) {
        const fields = missingFields(names).filter(field => action !== 'save' || answers[field]?.trim());
        const issues: ReturnType<typeof problems> = {};
        for (const field of fields) issues[field] = 'checkField';
        if (code === 'PROVENANCE_SCHEMA_INVALID' && !names?.length && families(answers).some(name => /\.[a-z]+$/i.test(name))) {
          issues.frontier_model_families = 'checkFamilies';
        }
        if (code === 'INVALID_COLLECTION_WINDOW' && (action !== 'save' || answers.collection_window_end)) {
          issues.collection_window_end = 'dateError';
        }
        if (code === 'INVALID_SYNTHETIC_SHARE' && answers.human_synthetic_split === 'hybrid' && answers.synthetic_share_pct) {
          issues.synthetic_share_pct = 'shareError';
        }
        setErrors(issues);
        setMissing(fields);
        setError(Object.keys(issues).length ? 'invalid' : validationMessage(code));
      } else if (status === 409 && code === 'PROVENANCE_LOCKED_LICENSE_REQUIRED') {
        setError(code);
      } else {
        setError(messages.find(key => key === code) ?? (action === 'preview' ? 'previewUnavailable' : 'failure'));
        if (code === reviewRequired || code === blocked) refresh();
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const renew = error === changed || error === expired || error === mismatch || error === 'CSRF_REQUIRED';
  return <section aria-label={copy.title[0]} className="min-w-0 space-y-4 rounded-xl border border-gray-200 bg-white p-4 text-sm leading-6 text-gray-800 sm:p-6">
    <div ref={top} tabIndex={-1} className="space-y-2 outline-none">
      <h3 className="text-lg font-semibold text-gray-900">{t('title')}</h3>
      <p>{t(state.publication_requires_confirmation ? 'required' : 'optional')}</p>
      <p className="text-gray-600">{t('goal')}</p>
    </div>
    <ReviewStatus state={state} zh={zh} />
    {notice && <p role="status" className="text-green-900">{t(notice)}</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">
      {t(error)}{missing.map(key => <span key={key}> · {t(key)}</span>)}
    </p>}
    {!error && missing.length > 0 && <p className="text-amber-900">{t('missing')}{missing.map(key => <span key={key}> · {t(key)}</span>)}</p>}
    {busy && <p role="status">{t('busy')}</p>}
    {!preview && assistError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{t(assistError)}</p>}
    {warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-amber-900 wrap-anywhere">
      {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
    </ul>}
    {!preview && assistError !== 'assistUnavailable' && (showAssist ? <div className="space-y-2">
      <label className="block font-medium" htmlFor={sourceId}>{t('sourceText')}</label>
      <p className="text-gray-600" id={sourceId + '-help'}>{t('sourceHelp')}</p>
      <textarea id={sourceId} aria-describedby={sourceId + '-help'} rows={3} maxLength={4000}
        className="block w-full rounded-lg border border-gray-300 p-2.5" value={source}
        disabled={busy || assisting} onChange={event => setSource(event.target.value)} />
      {assisting ? <div className="flex flex-wrap items-center gap-3">
        <p role="status">{t('preparing')}</p>
        <button type="button" className={secondary} onClick={cancelAssist}>{t('cancel')}</button>
      </div> : <button type="button" className={secondary} disabled={busy} onClick={prepare}>{t('prepare')}</button>}
    </div> : <button type="button" className={secondary} disabled={busy}
      onClick={() => setShowAssist(true)}>{t('newDraft')}</button>)}
    {!open ? <button type="button" className={secondary} disabled={assisting} onClick={edit}>
      {t(state.latest_confirmed_card || state.review_status !== 'none' || notice === 'confirmed' ? 'edit' : 'start')}
    </button> :
      <fieldset disabled={busy || assisting} className="min-w-0 space-y-5">
        {preview ? <>
          <CardDetails card={preview.card} {...{ zh, listingTitle }} publicCard={preview.receipt.public_card} />
          <label className="flex items-start gap-3 rounded-lg border border-gray-200 p-4">
            <input type="checkbox" className="mt-1 size-5 shrink-0 accent-indigo-700" checked={checked}
              onChange={event => setChecked(event.target.checked)} />
            <span>{copy.statement[0]} <span lang="zh-Hans">{copy.statement[1]}</span>
              <strong className="mt-2 block">{copy.binding[0]} <span lang="zh-Hans">{copy.binding[1]}</span></strong>
            </span>
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="button" className={secondary} onClick={edit}>{t('edit')}</button>
            <button type="button" className={primary} disabled={!checked} onClick={() => submit('confirm')}>{t('confirm')}</button>
          </div>
        </> : <>
          {renew && <button type="button" className={primary} onClick={() => submit('preview')}>{t('renew')}</button>}
          <Form key={draftId} {...{ zh, state, answers, suggestions, errors, update, legalCountry }}
            acceptAll={() => applyChanges(acceptSuggestions(answers, suggestions))}
            missingFields={draftMissing} showProgress={error !== 'invalid'} />
          <div className="flex flex-wrap gap-3">
            <button type="button" className={secondary} onClick={() => submit('save')}>{t('save')}</button>
            <button type="button" className={primary} onClick={() => submit('preview')}>{t(error === 'previewUnavailable' ? 'retry' : 'preview')}</button>
          </div>
        </>}
      </fieldset>}
  </section>;
}
