import { useId, type ReactNode } from 'react';
import { safetyKeys, type SellerState } from '@/api/sellerProvenance';
import { copy, explanations, safetyLabels, type TextKey } from './copy';
import { fieldName, needsFamilies, optionLabel, options, optional, required, type Answers, type Field, type SelectField } from './fields';

export function useText(zh: boolean) {
  return (key: TextKey) => {
    const [en, cn] = copy[key];
    return zh ? <>{en} <span lang="zh-Hans">{cn}</span></> : en;
  };
}

export const primary = 'min-h-11 rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white disabled:opacity-50';
export const secondary = 'min-h-11 rounded-lg border border-indigo-200 bg-white px-4 py-2 font-medium text-indigo-800 disabled:opacity-50';
const control = 'block w-full min-w-0 rounded-lg border border-gray-300 bg-white p-2.5 text-gray-900';
const heading = 'text-base font-semibold text-gray-900';
const help = 'text-sm leading-6 text-gray-600';

interface Props {
  showProgress: boolean;
  zh: boolean;
  answers: Answers;
  suggestions: Answers;
  errors: Partial<Record<Field, TextKey>>;
  state: SellerState;
  update: (key: Field, value: string) => void;
}

export function Progress({ answers, zh, state }: Pick<Props, 'answers' | 'zh' | 'state'>) {
  const t = useText(zh);
  const missing: Field[] = required.filter(key => !answers[key]);
  for (const name of state.latest_ai_draft?.missing_required_fields ?? []) {
    const field = fieldName(name);
    if (field && !answers[field] && !missing.includes(field)) missing.push(field);
  }
  if (answers.human_synthetic_split === 'hybrid' && !answers.synthetic_share_pct) missing.push('synthetic_share_pct');
  if (needsFamilies(answers) && !answers.frontier_model_families?.trim()) missing.push('frontier_model_families');
  if (answers.rights_attestation_status === 'documented' && !answers.rights_evidence_ref?.trim()) missing.push('rights_evidence_ref');
  const more = optional.filter(key => !answers[key] || answers[key] === 'unspecified');
  const licence = state.model_weight_and_commercial_rights?.ai_rights_scope === 'unspecified';
  const fields: TextKey[] = missing.length ? missing : [...more, ...(licence ? ['aiRights' as const] : [])];
  return <p role="status" className="rounded-lg bg-indigo-50 p-3 leading-6 text-indigo-950">
    {fields.length ? <><strong>{t(missing.length ? 'missing' : 'more')}</strong>
      <span className="block">{fields.map((key, index) =>
        <span key={key}>{index > 0 && ' · '}{t(safetyLabels[key as keyof typeof safetyLabels] ?? key)}</span>)}</span>
    </> : t('complete')}
  </p>;
}

export default function Form({ zh, answers, suggestions, errors, update, state, showProgress }: Props) {
  const id = useId();
  const t = useText(zh);
  function hint(field: Field) {
    const value = suggestions[field];
    const error = errors[field];
    return <div id={id + field + '-hint'} className="space-y-1">
      {value && <div className="text-sm text-indigo-800">
        <span>{t('ai')}</span>
        {!answers[field] && <span className="block font-medium wrap-anywhere">
          {field === 'entity_jurisdiction' ? value : t(optionLabel(field, value))}
        </span>}
        {field !== 'export_attestation' && !safetyKeys.some(key => key === field) &&
          <button type="button" className="ml-2 min-h-11 underline" onClick={() => update(field, value)}>{t('accept')}</button>}
      </div>}
      {error && <p className="font-medium text-red-800">{t(error)}</p>}
    </div>;
  }
  function radio(field: Field, choices: TextKey[], description?: TextKey) {
    return <fieldset key={field} className="min-w-0 border-b border-gray-200 pb-4" aria-describedby={id + field + '-hint'}>
      <legend className="font-medium">{t(field)}</legend>
      {description && <p className={help}>{t(description)}</p>}
      {hint(field)}
      <div className={field === 'export_attestation' ? 'mt-2 space-y-2' : 'mt-2 flex gap-3'}>
        {choices.map(value => <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 has-checked:border-indigo-700 has-checked:bg-indigo-50">
          <input type="radio" name={id + field} value={value} checked={answers[field] === value}
            onChange={() => update(field, value)} className="size-4 shrink-0 accent-indigo-700" />
          <span>{t(value)}</span>
        </label>)}
      </div>
    </fieldset>;
  }
  function field(key: Field, controlNode: ReactNode, description?: TextKey) {
    return <div className="min-w-0 space-y-1">
      <label htmlFor={id + key} className="font-medium">{t(key)}</label>
      {description && <p className={help}>{t(description)}</p>}
      {controlNode}
      {hint(key)}
    </div>;
  }
  function props(key: Field) {
    return { id: id + key, className: control, value: answers[key] ?? '',
      'aria-invalid': !!errors[key], 'aria-describedby': id + key + '-hint' };
  }
  function select(key: SelectField) {
    const label = (name: TextKey) => zh ? copy[name].join(' ') : copy[name][0];
    return field(key, <select {...props(key)} onChange={event => update(key, event.target.value)}>
      <option value="">{label('unspecified')}</option>
      {options[key].map(value => <option key={value} value={value}
        disabled={key === 'frontier_model_mixing' && answers.human_synthetic_split === 'human_only' && value !== 'none'}>
        {label(optionLabel(key, value))}
      </option>)}
    </select>);
  }
  function input(key: Field, description?: TextKey, type = 'text') {
    return field(key, <input {...props(key)} type={type} autoComplete="off"
      inputMode={key === 'synthetic_share_pct' ? 'numeric' : undefined}
      onChange={event => update(key, key === 'entity_jurisdiction' ? event.target.value.toUpperCase() : event.target.value)} />, description);
  }
  function area(key: Field, description: TextKey) {
    return field(key, <textarea {...props(key)} rows={3} onChange={event => update(key, event.target.value)} />, description);
  }
  return <>
    {showProgress && <Progress {...{ answers, zh, state }} />}
    <section className="space-y-4">
      <div><h4 className={heading}>{t('safety')}</h4><p className={help}>{t('private')}</p></div>
      {safetyKeys.map(key => radio(key, ['yes', 'no'], explanations[key]))}
      {input('entity_jurisdiction', 'countryHelp')}
      {radio('export_attestation', ['confirmed_export_lawful', 'domestic_only'])}
    </section>
    <section className="space-y-5 border-t border-gray-200 pt-5">
      <div><h4 className={heading}>{t('details')}</h4><p className={help}>{t('detailHelp')}</p></div>
      <div className="space-y-3">
        <h5 className={heading}>{t('source')}</h5>
        {select('origin_kind')}
        {select('human_synthetic_split')}
        {answers.human_synthetic_split === 'hybrid' && input('synthetic_share_pct', 'shareError')}
        {select('frontier_model_mixing')}
        {needsFamilies(answers) && input('frontier_model_families', 'familiesHelp')}
      </div>
      <div className="space-y-3">
        <h5 className={heading}>{t('privacy')}</h5>
        {select('privacy_consent_status')}
      </div>
      <div className="space-y-3">
        <h5 className={heading}>{t('freshness')}</h5>
        <div className="grid gap-3 sm:grid-cols-2">
          {input('collection_window_start', undefined, 'date')}
          {input('collection_window_end', undefined, 'date')}
        </div>
        {select('refresh_cadence')}
        {select('public_web_exposure')}
        {select('contamination_attestation')}
        {area('benchmark_exclusions', 'exclusionsHelp')}
      </div>
      <div className="space-y-3">
        <h5 className={heading}>{t('declaration')}</h5>
        {select('rights_attestation_status')}
        {answers.rights_attestation_status === 'documented' && input('rights_evidence_ref', 'referenceHelp')}
        {area('seller_notes', 'notesHelp')}
      </div>
    </section>
  </>;
}
