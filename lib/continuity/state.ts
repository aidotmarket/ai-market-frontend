import type { submitDataRequestResponse } from '@/api/data-requests';
import { isAnonymousSafeOutcome, type AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import type { ConversationMessage } from '@/types';

type MessageText = ConversationMessage['content'];
type ResponseFields = Parameters<typeof submitDataRequestResponse>[1];

export type RespondDraft = {
  proposal: ResponseFields['proposal'];
  proposedPrice: string;
  timeline: NonNullable<ResponseFields['proposed_timeline']>;
  open: boolean;
};

type TurnResult =
  | { kind: 'answered'; answer: MessageText }
  | { kind: 'fallback'; outcome: AnonymousSafeOutcome }
  | { kind: 'failed' }
  | { kind: 'interrupted' };

type Turn = {
  ordinal: number;
  question: MessageText;
  result: TurnResult | { kind: 'pending' };
};

type Drafts = {
  listing: { question: MessageText };
  respond: RespondDraft;
};

export type Journey = keyof Drafts;
export type Snapshot<K extends Journey = Journey> = {
  [J in K]: {
    kind: J;
    revision: number;
    draftRevision: number;
    draft: Drafts[J];
  } & (J extends 'listing' ? { turns: Turn[] } : Record<never, never>);
}[K];

export type Action =
  | { type: 'edit-question'; question: MessageText }
  | { type: 'begin-turn' }
  | { type: 'finish-turn'; ordinal: number; result: Exclude<TurnResult, { kind: 'interrupted' }> }
  | { type: 'interrupt-turn'; ordinal: number }
  | { type: 'recover-question'; ordinal: number; draftRevision: number }
  | { type: 'edit-response'; draft: RespondDraft };

export function initialSnapshot(kind: Journey): Snapshot {
  const versions = { revision: 0, draftRevision: 0 };
  return kind === 'listing'
    ? { kind, ...versions, draft: { question: '' }, turns: [] }
    : { kind, ...versions, draft: { proposal: '', proposedPrice: '', timeline: '', open: false } };
}

function editQuestion(state: Snapshot<'listing'>, question: string) {
  if (state.draft.question === question) return state;
  return { ...state, draftRevision: state.draftRevision + 1, draft: { question } };
}

function transition(state: Snapshot, action: Action): Snapshot | undefined {
  if (action.type === 'edit-response') {
    if (state.kind !== 'respond') return;
    const { proposal, proposedPrice, timeline, open } = action.draft;
    const draft = { proposal, proposedPrice, timeline, open };
    if (proposal === state.draft.proposal && proposedPrice === state.draft.proposedPrice
      && timeline === state.draft.timeline && open === state.draft.open) return state;
    return { ...state, draftRevision: state.draftRevision + 1, draft };
  }
  if (state.kind !== 'listing') return;
  const last = state.turns.at(-1);
  switch (action.type) {
    case 'edit-question':
      return editQuestion(state, action.question);
    case 'begin-turn': {
      const question = state.draft.question;
      if (!question.trim() || last?.result.kind === 'pending') return;
      const turn: Turn = { ordinal: state.turns.length + 1, question, result: { kind: 'pending' } };
      return { ...editQuestion(state, ''), turns: [...state.turns, turn] };
    }
    case 'interrupt-turn':
    case 'finish-turn': {
      if (last?.ordinal !== action.ordinal || last.result.kind !== 'pending') return;
      const result: unknown = action.type === 'interrupt-turn' ? { kind: 'interrupted' } : action.result;
      if (!validTurnResult(result) || result.kind === 'pending') return;
      // Project only defined fields, even if a caller passes a larger event object.
      const terminal = result.kind === 'answered' ? { kind: result.kind, answer: result.answer }
        : result.kind === 'fallback' ? { kind: result.kind, outcome: result.outcome }
          : { kind: result.kind };
      return { ...state, turns: [...state.turns.slice(0, -1), { ...last, result: terminal }] };
    }
    case 'recover-question': {
      if (state.draftRevision !== action.draftRevision || action.ordinal < 1) return;
      const turn = state.turns[action.ordinal - 1];
      if (!turn || turn.result.kind === 'answered' || turn.result.kind === 'pending') return;
      return editQuestion(state, turn.question);
    }
  }
}

export function applyAction(state: Snapshot, action: Action): Snapshot | undefined {
  const next = transition(state, action);
  return next && next !== state ? { ...next, revision: state.revision + 1 } : next;
}

/** Read-only projection. A later accepted edit can checkpoint the interruption. */
export function interruptOnRestore(state: Snapshot): Snapshot {
  if (state.kind !== 'listing') return state;
  const last = state.turns.at(-1);
  if (!last || last.result.kind !== 'pending') return state;
  return { ...state, turns: [...state.turns.slice(0, -1), { ...last, result: { kind: 'interrupted' } }] };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validTurnResult(value: unknown): value is Turn['result'] {
  if (!record(value)) return false;
  switch (value.kind) {
    case 'answered':
      return typeof value.answer === 'string' && value.answer.trim().length > 0;
    case 'fallback':
      return isAnonymousSafeOutcome(value.outcome);
    case 'pending':
    case 'failed':
    case 'interrupted':
      return true;
    default:
      return false;
  }
}

export function isSnapshot(value: unknown, kind: Journey): value is Snapshot {
  if (!record(value) || value.kind !== kind || !record(value.draft)
    || !isRevision(value.revision) || !isRevision(value.draftRevision)
    || value.draftRevision > value.revision) return false;

  if (kind === 'respond') {
    const { proposal, proposedPrice, timeline, open } = value.draft;
    return typeof proposal === 'string' && typeof proposedPrice === 'string'
      && typeof timeline === 'string' && typeof open === 'boolean';
  }

  const turns = value.turns;
  return typeof value.draft.question === 'string' && Array.isArray(turns)
    && turns.length <= value.revision && turns.every((turn, i) => record(turn)
      && turn.ordinal === i + 1 && typeof turn.question === 'string' && turn.question.trim().length > 0
      && validTurnResult(turn.result) && (turn.result.kind !== 'pending' || i === turns.length - 1));
}
