import type { ListingSellerContactOutcome } from '@/lib/continuity/listing';
import type { AnonymousAllAILocale } from './anonymous-allai';

type ContactCopy = {
  contact: string;
  passQuestion: string;
  question: string;
  enterQuestion: string;
  send: string;
  mediation: string;
  authConsent: string;
  google: string;
  email: string;
  emailSignup: string;
  emailSignIn: string;
  verification: string;
  signIn: string;
  createAccount: string;
  disabled: string;
  status: Record<ListingSellerContactOutcome, string>;
};

export const listingSellerContactCopy: Record<AnonymousAllAILocale, ContactCopy> = {
  en: {
    contact: 'Contact seller',
    passQuestion: 'Pass this question to the seller',
    question: 'Question for the seller',
    enterQuestion: 'Enter your question above.',
    send: 'Send to seller',
    mediation: 'ai.market will review and mediate this question before it reaches the seller.',
    authConsent: 'Completing signup or sign-in through one of these options will send this question to the seller through ai.market mediation.',
    google: 'Continue with Google',
    email: 'Email address',
    emailSignup: 'Create a free account and send to seller',
    emailSignIn: 'Sign in by email and send to seller',
    verification: 'Keep this listing open and open the email link in a separate tab in this browser.',
    signIn: 'Already have an account? Sign in',
    createAccount: 'Create a free account instead',
    disabled: 'Seller contact is disabled.',
    status: {
      pending: 'Waiting for seller thread delivery confirmation.',
      delivered: 'Sent to seller',
      held: 'Your question is on hold.',
      unavailable: 'Seller contact is currently unavailable.',
      interrupted: 'Sending was interrupted. You can try again.',
      unknown: 'Delivery to the seller is unconfirmed.',
      failed: 'Your question could not be sent. You can edit it and try again.',
    },
  },
  es: {
    contact: 'Contactar con el vendedor',
    passQuestion: 'Pasar esta pregunta al vendedor',
    question: 'Pregunta para el vendedor',
    enterQuestion: 'Escribe tu pregunta arriba.',
    send: 'Enviar al vendedor',
    mediation: 'ai.market revisará y mediará esta pregunta antes de que llegue al vendedor.',
    authConsent: 'Al completar el registro o iniciar sesión mediante una de estas opciones, tu pregunta se enviará al vendedor a través de la mediación de ai.market.',
    google: 'Continuar con Google',
    email: 'Correo electrónico',
    emailSignup: 'Crear una cuenta gratis y enviar al vendedor',
    emailSignIn: 'Iniciar sesión por correo y enviar al vendedor',
    verification: 'Mantén abierto este anuncio y abre el enlace del correo en otra pestaña de este navegador.',
    signIn: '¿Ya tienes una cuenta? Inicia sesión',
    createAccount: 'Crear una cuenta gratis',
    disabled: 'El contacto con el vendedor está desactivado.',
    status: {
      pending: 'A la espera de la confirmación de entrega en la conversación con el vendedor.',
      delivered: 'Enviada al vendedor',
      held: 'Tu pregunta está retenida.',
      unavailable: 'El contacto con el vendedor no está disponible en este momento.',
      interrupted: 'El envío se ha interrumpido. Puedes volver a intentarlo.',
      unknown: 'La entrega al vendedor está sin confirmar.',
      failed: 'No se pudo enviar tu pregunta. Puedes editarla y volver a intentarlo.',
    },
  },
  'zh-Hans': {
    contact: '联系卖家',
    passQuestion: '将此问题转给卖家',
    question: '给卖家的问题',
    enterQuestion: '请在上方输入你的问题。',
    send: '发送给卖家',
    mediation: 'ai.market 会在问题送达卖家前审核并协调处理。',
    authConsent: '通过以下任一方式完成注册或登录后，ai.market 将通过平台协调流程把此问题发送给卖家。',
    google: '使用 Google 继续',
    email: '电子邮箱',
    emailSignup: '创建免费账户并发送给卖家',
    emailSignIn: '通过邮箱登录并发送给卖家',
    verification: '请保持此商品页面打开，并在同一浏览器的另一个标签页中打开邮件链接。',
    signIn: '已有账户？登录',
    createAccount: '改为创建免费账户',
    disabled: '联系卖家的功能已停用。',
    status: {
      pending: '正在等待确认问题已送达与卖家的会话。',
      delivered: '已发送给卖家',
      held: '你的问题已暂缓发送。',
      unavailable: '暂时无法联系卖家。',
      interrupted: '发送中断。你可以重试。',
      unknown: '尚未确认问题已送达卖家。',
      failed: '无法发送你的问题。你可以编辑后重试。',
    },
  },
};
