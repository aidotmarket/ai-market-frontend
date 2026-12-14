import type { PrivateInquiryHistory } from '@/api/inquiry-private-history';
import type { AnonymousAllAILocale } from './anonymous-allai';

type Outcome = PrivateInquiryHistory[number]['turns'][number]['outcome'];
type Copy = {
  heading: string;
  description: string;
  question: string;
  answer: string;
  outcomes: Record<Exclude<Outcome, 'answer'>, string>;
};

export const inquiryPrivateHistoryCopy: Record<AnonymousAllAILocale, Copy> = {
  en: {
    heading: 'Private allAI history',
    description: 'Only you can see these earlier questions and allAI answers.',
    question: 'Your question',
    answer: 'allAI answer',
    outcomes: {
      interrupted: 'The question was interrupted.',
      failed: 'allAI couldn’t answer this question.',
      no_matches: 'No matches were found.',
      retrieval_unavailable: 'Listing information was unavailable.',
      answer_unverified: 'allAI couldn’t verify an answer.',
      surface_disabled: 'allAI was unavailable.',
      rate_limited: 'The chat limit was reached.',
      unsupported_language: 'The language was unsupported.',
    },
  },
  es: {
    heading: 'Historial privado de allAI',
    description: 'Solo tú puedes ver estas preguntas anteriores y las respuestas de allAI.',
    question: 'Tu pregunta',
    answer: 'Respuesta de allAI',
    outcomes: {
      interrupted: 'La consulta se interrumpió.',
      failed: 'allAI no pudo responder a esta pregunta.',
      no_matches: 'No se encontraron coincidencias.',
      retrieval_unavailable: 'La información del anuncio no estaba disponible.',
      answer_unverified: 'allAI no pudo verificar una respuesta.',
      surface_disabled: 'allAI no estaba disponible.',
      rate_limited: 'Se alcanzó el límite del chat.',
      unsupported_language: 'El idioma no era compatible.',
    },
  },
  'zh-Hans': {
    heading: 'allAI 私密历史记录',
    description: '只有你可以查看这些先前的问题和 allAI 的回答。',
    question: '你的问题',
    answer: 'allAI 的回答',
    outcomes: {
      interrupted: '提问已中断。',
      failed: 'allAI 未能回答这个问题。',
      no_matches: '未找到匹配结果。',
      retrieval_unavailable: '商品信息当时无法获取。',
      answer_unverified: 'allAI 未能核实答案。',
      surface_disabled: 'allAI 当时不可用。',
      rate_limited: '已达到聊天次数上限。',
      unsupported_language: '当时不支持该语言。',
    },
  },
};
