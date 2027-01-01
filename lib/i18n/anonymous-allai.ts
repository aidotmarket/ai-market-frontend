export const ANONYMOUS_ALLAI_LOCALES = ['en', 'es', 'zh-Hans'] as const;

export type AnonymousAllAILocale = (typeof ANONYMOUS_ALLAI_LOCALES)[number];

export type AnonymousSafeOutcome =
  | 'no_matches'
  | 'retrieval_unavailable'
  | 'answer_unverified'
  | 'surface_disabled'
  | 'rate_limited'
  | 'message_too_long'
  | 'unsupported_language';

interface AnonymousAllAIResources {
  assistantLabel: string;
  openAssistant: string;
  closeAssistant: string;
  greeting: string;
  emptyPrompt: string;
  inputPlaceholder: string;
  sendMessage: string;
  languageLabel: string;
  historicalAnswer: string;
  accountRequired: string;
  genericError: string;
  homepageFallbackGuidance: string;
  pricingRecoveryGuidance: string;
  aimDataSetupGuide: string;
  evaluation: { button: string; noPublicSample: string; notice: string; draft: string };
  listingRecovery: {
    error: string;
    timeout: string;
    guidance: string;
    search: string;
    sellerGuidance: string;
    askSeller: string;
    sendSeller: string;
    sellerAuth: string;
    sellerSignUp: string;
    sellerSignIn: string;
    sellerAuthPending: string;
    sellerAuthCanceling: string;
    cancel: string;
    sellerDraft: string;
    sellerAuthUnavailable: string;
    writerConflict: string;
    writerConflictSignedIn: string;
    writerConflictReloaded: string;
    writerConflictReloadedSignedIn: string;
    copyOwnQuestion: string;
    ownQuestionCopied: string;
    qaEndedWithDraft: string;
    qaEnded: string;
    qaUnavailableWithText: string;
    qaUnavailable: string;
    ownQuestionSelected: string;
    publicListingDetails: string;
    signInNotStarted: string;
    askQuestionTitle: string;
    privateQaLabel: string;
    questionLabel: string;
    questionPlaceholder: string;
    askAllAI: string;
    checkingPublicInformation: string;
    turnInterrupted: string;
    turnStillAnswering: string;
    turnBusy: string;
    useThisQuestion: string;
    openingQa: string;
    changeNotSaved: string;
    retrySavingResult: string;
    keepInterrupted: string;
    browseDataRequests: string;
    dataRequestsAccess: string;
    sellerTooLong: string;
    sellerTooShort: string;
    sellerOverLimit: string;
    sellerSent: string;
    sellerSendFailed: string;
    sellerNotSent: string;
    sellerModeration: string;
    sellerAlreadyExists: string;
    inquiryTitle: string;
    unsentQuestion: string;
    viewInquiry: string;
    viewInquiries: string;
    sellerUnconfirmed: string;
    signIn: string;
    noAnswer: string;
    answerUnverified: string;
    retrievalUnavailable: string;
    schema: string;
    documentation: string;
    sample: string;
  };
  recoveryLinks: {
    searchListings: string;
    postRequest: string;
    postRequestWithSellers: string;
  };
  safeOutcomes: Record<AnonymousSafeOutcome, string>;
}

export const ANONYMOUS_ALLAI_RESOURCES: Record<
  AnonymousAllAILocale,
  AnonymousAllAIResources
> = {
  en: {
    assistantLabel: 'allAI · AI assistant',
    openAssistant: 'Open allAI · AI assistant',
    closeAssistant: 'Close allAI · AI assistant',
    greeting: "Hi! I'm allAI, the ai.market AI assistant. How can I help?",
    emptyPrompt: 'How can I help you today?',
    inputPlaceholder: 'Ask allAI anything…',
    sendMessage: 'Send message',
    languageLabel: 'Language',
    historicalAnswer: 'Earlier session — facts will be checked again when you ask a new question.',
    accountRequired: 'You only need an account for the option below.',
    genericError: 'Sorry, something went wrong. Please try again.',
    homepageFallbackGuidance: "I couldn't verify that answer against current listings. Try asking about a specific sector.",
    pricingRecoveryGuidance: 'General guidance for forecasting seasonal demand. Look for historical weather data, holiday or local event calendars, and weekly sales data or public retail sales indices. Listing prices are one-time payments. Check the individual listing for its displayed price and terms.',
    aimDataSetupGuide: 'AIM Data setup guide',
    evaluation: {
      button: "Ask about an evaluation",
      noPublicSample: "No public sample.",
      notice: "No public sample. You can ask the seller about an evaluation.",
      draft: "I'm considering this dataset and would like to evaluate it before buying. Could you tell me what evaluation or sample you can offer, in which format, and on what terms?",
    },
    listingRecovery: {
      error: "We couldn't get an answer.",
      timeout: 'This is taking longer than expected.',
      guidance: 'Try a narrower question about the listing description, data format, or license.',
      search: 'Search the catalogue',
      sellerGuidance: "allAI answers using public listing information. You can also ask the seller directly.",
      askSeller: "Ask the seller",
      sendSeller: "Send to seller",
      sellerAuth: "Sign in with a password in this tab to keep your question. If you create a free account, verify your email in another tab, then return here to sign in. You can then review the question and choose to send it to the seller.",
      sellerSignUp: "Create a free account",
      sellerSignIn: "Sign in",
      sellerAuthPending: "Sign-in or registration is pending.",
      sellerAuthCanceling: "Canceling sign-in or registration…",
      cancel: "Cancel",
      sellerDraft: "Question for the seller",
      sellerAuthUnavailable: "Sign-in from this listing is unavailable. You can keep editing your question here.",
      writerConflict: "This question was changed in another tab, so changes here will not be kept when you sign in. Your text stays in this tab: copy it before you close the tab, or continue in the other tab.",
      writerConflictSignedIn: "This question was changed in another tab, so changes here are no longer saved. Your text stays in this tab: copy it before you close the tab, or continue in the other tab.",
      writerConflictReloaded: "This question was changed in another tab. The text below is what you wrote in this tab. It will not be kept when you sign in, so copy it before you close the tab, or continue in the other tab.",
      writerConflictReloadedSignedIn: "This question was changed in another tab. The text below is what you wrote in this tab. It is not saved, so copy it before you close the tab, or continue in the other tab.",
      copyOwnQuestion: "Copy my question",
      qaEndedWithDraft: "Your private Q&A for this listing has ended. Your unsent question is still in the box below for now. Copy it if you want to keep it, because it will not be saved.",
      qaEnded: "Your private Q&A for this listing has ended. You can still read the public listing information on this page.",
      qaUnavailableWithText: "Private Q&A for this listing is not available in this tab right now, so the text below is not saved. Copy it if you want to keep it.",
      qaUnavailable: "Private Q&A for this listing is not available in this tab right now. You can still read the public listing information on this page.",
      ownQuestionCopied: "Your question is copied.",
      ownQuestionSelected: "We could not copy your question automatically. It is selected now: press Ctrl+C, or Command+C on a Mac, to copy it.",
      publicListingDetails: "Read the public listing details",
      signInNotStarted: "Sign-in or registration did not start. Your question is still here. Choose an option below to try again.",
      askQuestionTitle: "Ask a Question",
      privateQaLabel: "Private listing Q&A",
      questionLabel: "Your question",
      questionPlaceholder: "What would you like to know about this dataset?",
      askAllAI: "Ask allAI",
      checkingPublicInformation: "Checking public information…",
      turnInterrupted: "allAI did not finish answering this question.",
      turnStillAnswering: "allAI is still answering this question. Wait a moment, then ask it again.",
      turnBusy: "allAI is answering another question for this listing. Wait a moment, then ask again.",
      useThisQuestion: "Use this question",
      openingQa: "Opening Listing Q&A…",
      changeNotSaved: "Your last change could not be saved.",
      retrySavingResult: "Retry saving result",
      keepInterrupted: "Keep question as interrupted",
      browseDataRequests: 'Browse Data Requests (new tab)',
      dataRequestsAccess: 'Public board. Sign in to post.',
      sellerTooLong: "Shorten this question before sending it to the seller.",
      sellerTooShort: 'Use at least 10 characters before sending this question to the seller.',
      sellerOverLimit: 'Shorten this question to 5,000 characters or fewer before sending it to the seller.',
      sellerSent: "Your question was passed to the seller.",
      sellerSendFailed: "We couldn't send your question. Try sending it again.",
      sellerNotSent: "We couldn't send this question to the seller.",
      sellerModeration: 'Please revise your message before sending it again.',
      sellerAlreadyExists: "You already have an inquiry for this listing.",
      inquiryTitle: "Your Inquiry",
      unsentQuestion: "Unsent question",
      viewInquiry: "View full conversation",
      viewInquiries: "View your inquiries",
      sellerUnconfirmed: "Delivery could not be confirmed. Check your inquiries to see if the question arrived.",
      signIn: 'Sign in to ask the seller.',
      noAnswer: 'allAI couldn’t find a reliable answer in the public listing information.',
      answerUnverified: 'I couldn’t verify that answer against the public listing information, so I won’t guess.',
      retrievalUnavailable: 'allAI couldn’t check the public listing information right now.',
      schema: 'View field names and types',
      documentation: 'View public documentation',
      sample: 'View the public sample',
    },
    recoveryLinks: {
      searchListings: 'Search listings directly',
      postRequest: 'Post a request',
      postRequestWithSellers: 'Post a request and sellers will come to you',
    },
    safeOutcomes: {
      no_matches: 'No listings match yet. Try different words, or post a request so sellers can find you.',
      retrieval_unavailable: "I couldn't check the marketplace results right now, so I won't guess. You can search listings directly, or post a request and sellers will come to you.",
      answer_unverified: "I couldn't check that answer against current listings, so I won't guess. You can search listings directly, or post a request and sellers will come to you.",
      surface_disabled: 'The AI assistant is temporarily unavailable.',
      rate_limited: "You've reached the chat limit for now. Please try again later. Meanwhile you can search listings directly, or post a request and sellers will come to you.",
      message_too_long: 'That message is too long. Please shorten it and send it again.',
      unsupported_language: "That language isn't supported yet. Please choose English, Spanish, or Simplified Chinese.",
    },
  },
  es: {
    assistantLabel: 'allAI · Asistente de IA',
    openAssistant: 'Abrir allAI · Asistente de IA',
    closeAssistant: 'Cerrar allAI · Asistente de IA',
    greeting: 'Hola. Soy allAI, el asistente de IA de ai.market. ¿En qué puedo ayudarte?',
    emptyPrompt: '¿En qué puedo ayudarte hoy?',
    inputPlaceholder: 'Pregunta a allAI…',
    sendMessage: 'Enviar mensaje',
    languageLabel: 'Idioma',
    historicalAnswer: 'Sesión anterior: los datos se comprobarán de nuevo cuando hagas una pregunta nueva.',
    accountRequired: 'Solo necesitas una cuenta para la opción de abajo.',
    genericError: 'Ha ocurrido un error. Inténtalo de nuevo.',
    homepageFallbackGuidance: 'No pude contrastar esa respuesta con los anuncios actuales. Prueba a preguntar por un sector concreto.',
    pricingRecoveryGuidance: 'Orientación general para prever la demanda estacional. Busca datos históricos del tiempo, calendarios de festivos o eventos locales y datos de ventas semanales o índices públicos de ventas minoristas. Los precios de los anuncios se abonan en un único pago. Consulta el precio indicado y las condiciones en la ficha de cada anuncio.',
    aimDataSetupGuide: 'Guía de configuración de AIM Data',
    evaluation: {
      button: "Preguntar por una evaluación",
      noPublicSample: "No hay una muestra pública.",
      notice: "No hay una muestra pública. Puedes preguntar al vendedor por una evaluación.",
      draft: "Me interesa este conjunto de datos y quisiera evaluarlo antes de comprarlo. ¿Qué opciones de evaluación o muestras puede ofrecerme, en qué formato y bajo qué condiciones?",
    },
    listingRecovery: {
      error: 'No pudimos obtener una respuesta.',
      timeout: 'La respuesta está tardando más de lo esperado.',
      guidance: 'Prueba con una pregunta más concreta sobre la descripción del anuncio, el formato de los datos o la licencia.',
      search: 'Buscar en el catálogo',
      sellerGuidance: "allAI responde con información pública del anuncio. También puedes preguntar directamente al vendedor.",
      askSeller: "Preguntar al vendedor",
      sendSeller: "Enviar al vendedor",
      sellerAuth: "Inicia sesión con contraseña en esta pestaña para conservar tu pregunta. Si creas una cuenta gratuita, verifica tu correo en otra pestaña y vuelve aquí para iniciar sesión. Después podrás revisar la pregunta y decidir si se la envías al vendedor.",
      sellerSignUp: "Crear una cuenta gratuita",
      sellerSignIn: "Iniciar sesión",
      sellerAuthPending: "El inicio de sesión o el registro está pendiente.",
      sellerAuthCanceling: "Cancelando el inicio de sesión o el registro…",
      cancel: "Cancelar",
      sellerDraft: "Pregunta para el vendedor",
      sellerAuthUnavailable: "No puedes iniciar sesión desde este anuncio en este momento. Puedes seguir editando tu pregunta aquí.",
      writerConflict: "Esta pregunta se modificó en otra pestaña, así que los cambios de aquí no se conservarán al iniciar sesión. Tu texto sigue en esta pestaña: cópialo antes de cerrarla o continúa en la otra pestaña.",
      writerConflictSignedIn: "Esta pregunta se modificó en otra pestaña, así que los cambios de aquí ya no se guardan. Tu texto sigue en esta pestaña: cópialo antes de cerrarla o continúa en la otra pestaña.",
      writerConflictReloaded: "Esta pregunta se modificó en otra pestaña. El texto de abajo es lo que escribiste en esta pestaña. No se conservará al iniciar sesión, así que cópialo antes de cerrar la pestaña o continúa en la otra pestaña.",
      writerConflictReloadedSignedIn: "Esta pregunta se modificó en otra pestaña. El texto de abajo es lo que escribiste en esta pestaña. No se guarda, así que cópialo antes de cerrar la pestaña o continúa en la otra pestaña.",
      copyOwnQuestion: "Copiar mi pregunta",
      qaEndedWithDraft: "La sesión privada de preguntas sobre este anuncio ha terminado. Tu pregunta sin enviar sigue en el cuadro de abajo por ahora. Cópiala si quieres conservarla, porque no se guardará.",
      qaEnded: "La sesión privada de preguntas sobre este anuncio ha terminado. Puedes seguir consultando la información pública del anuncio en esta página.",
      qaUnavailableWithText: "Las preguntas privadas sobre este anuncio no están disponibles en esta pestaña en este momento, así que el texto de abajo no se guarda. Cópialo si quieres conservarlo.",
      qaUnavailable: "Las preguntas privadas sobre este anuncio no están disponibles en esta pestaña en este momento. Puedes seguir consultando la información pública del anuncio en esta página.",
      ownQuestionCopied: "Tu pregunta está copiada.",
      ownQuestionSelected: "No pudimos copiar tu pregunta automáticamente. Ya está seleccionada: pulsa Ctrl+C, o Comando+C en un Mac, para copiarla.",
      publicListingDetails: "Leer los detalles públicos del anuncio",
      signInNotStarted: "El inicio de sesión o el registro no ha comenzado. Tu pregunta sigue aquí. Elige una de las opciones de abajo para intentarlo de nuevo.",
      askQuestionTitle: "Haz una pregunta",
      privateQaLabel: "Preguntas privadas sobre el anuncio",
      questionLabel: "Tu pregunta",
      questionPlaceholder: "¿Qué te gustaría saber sobre este conjunto de datos?",
      askAllAI: "Preguntar a allAI",
      checkingPublicInformation: "Consultando la información pública…",
      turnInterrupted: "allAI no terminó de responder a esta pregunta.",
      turnStillAnswering: "allAI todavía está respondiendo a esta pregunta. Espera un momento y vuelve a hacerla.",
      turnBusy: "allAI está respondiendo a otra pregunta sobre este anuncio. Espera un momento y vuelve a intentarlo.",
      useThisQuestion: "Usar esta pregunta",
      openingQa: "Abriendo las preguntas sobre el anuncio…",
      changeNotSaved: "No se pudo guardar tu último cambio.",
      retrySavingResult: "Reintentar guardar el resultado",
      keepInterrupted: "Mantener la pregunta como interrumpida",
      browseDataRequests: 'Ver solicitudes de datos (nueva pestaña)',
      dataRequestsAccess: 'Tablón público. Inicia sesión para publicar.',
      sellerTooLong: "Acorta la pregunta antes de enviársela al vendedor.",
      sellerTooShort: 'Usa al menos 10 caracteres antes de enviar esta pregunta al vendedor.',
      sellerOverLimit: 'Reduce la pregunta a 5000 caracteres como máximo antes de enviársela al vendedor.',
      sellerSent: "Tu pregunta se ha enviado al vendedor.",
      sellerSendFailed: "No pudimos enviar tu pregunta. Inténtalo de nuevo.",
      sellerNotSent: "No pudimos enviar esta pregunta al vendedor.",
      sellerModeration: 'Revisa tu mensaje antes de volver a enviarlo.',
      sellerAlreadyExists: "Ya tienes una consulta para este anuncio.",
      inquiryTitle: "Tu consulta",
      unsentQuestion: "Pregunta sin enviar",
      viewInquiry: "Ver la conversación completa",
      viewInquiries: "Ver tus consultas",
      sellerUnconfirmed: "No se pudo confirmar el envío. Revisa tus consultas para ver si se envió la pregunta.",
      signIn: 'Inicia sesión para preguntar al vendedor.',
      noAnswer: 'allAI no pudo encontrar una respuesta fiable en la información pública del anuncio.',
      answerUnverified: 'No pude verificar esa respuesta con la información pública del anuncio, así que no voy a adivinar.',
      retrievalUnavailable: 'allAI no pudo consultar la información pública del anuncio en este momento.',
      schema: 'Ver nombres y tipos de campos',
      documentation: 'Ver documentación pública',
      sample: 'Ver la muestra pública',
    },
    recoveryLinks: {
      searchListings: 'Buscar anuncios directamente',
      postRequest: 'Publicar una solicitud',
      postRequestWithSellers: 'Publicar una solicitud para que los vendedores contacten contigo',
    },
    safeOutcomes: {
      no_matches: 'Todavía no hay anuncios que coincidan. Prueba con otras palabras o publica una solicitud para que los vendedores te encuentren.',
      retrieval_unavailable: 'No pude comprobar los resultados del mercado ahora mismo, así que no voy a adivinar. Puedes buscar anuncios directamente o publicar una solicitud para que los vendedores contacten contigo.',
      answer_unverified: 'No pude contrastar esa respuesta con los anuncios actuales, así que no voy a adivinar. Puedes buscar anuncios directamente o publicar una solicitud para que los vendedores contacten contigo.',
      surface_disabled: 'El asistente de IA no está disponible temporalmente.',
      rate_limited: 'Has alcanzado el límite del chat por ahora. Inténtalo de nuevo más tarde. Mientras tanto, puedes buscar anuncios directamente o publicar una solicitud para que los vendedores contacten contigo.',
      message_too_long: 'Ese mensaje es demasiado largo. Acórtalo y envíalo de nuevo.',
      unsupported_language: 'Ese idioma aún no es compatible. Elige inglés, español o chino simplificado.',
    },
  },
  'zh-Hans': {
    assistantLabel: 'allAI · AI 助手',
    openAssistant: '打开 allAI · AI 助手',
    closeAssistant: '关闭 allAI · AI 助手',
    greeting: '你好！我是 allAI，ai.market 的 AI 助手。需要什么帮助？',
    emptyPrompt: '今天需要什么帮助？',
    inputPlaceholder: '向 allAI 提问…',
    sendMessage: '发送消息',
    languageLabel: '语言',
    historicalAnswer: '较早的会话——提出新问题时会重新核对事实。',
    accountRequired: '仅下方选项需要账户。',
    genericError: '抱歉，出现了问题。请重试。',
    homepageFallbackGuidance: '无法根据当前商品核实该回答。请尝试询问具体行业。',
    pricingRecoveryGuidance: '预测季节性需求的一般建议。可以查找历史天气数据、节假日或本地活动日历，以及每周销售数据或公开的零售销售指数。商品标价为一次性付款。请在具体商品页面查看所显示的价格和条款。',
    aimDataSetupGuide: 'AIM Data 设置指南',
    evaluation: {
      button: "咨询评估事宜",
      noPublicSample: "没有公开样本。",
      notice: "没有公开样本。你可以向卖家咨询评估事宜。",
      draft: "我对这个数据集感兴趣，想在购买前进行评估。请问您能提供哪些评估方式或样本？有哪些格式和条件？",
    },
    listingRecovery: {
      error: '暂时无法获取答案。',
      timeout: '回答所需的时间比预期更长。',
      guidance: '请尝试就商品描述、数据格式或许可提出更具体的问题。',
      search: '搜索目录',
      sellerGuidance: "allAI 根据商品的公开信息回答。你也可以直接向卖家提问。",
      askSeller: "向卖家提问",
      sendSeller: "发送给卖家",
      sellerAuth: "请在此标签页使用密码登录，以保留你的问题。如果你创建免费账户，请在另一个标签页验证邮箱，然后回到此处登录。登录后，你可以查看问题，再决定是否发送给卖家。",
      sellerSignUp: "创建免费账户",
      sellerSignIn: "登录",
      sellerAuthPending: "正在等待登录或注册。",
      sellerAuthCanceling: "正在取消登录或注册…",
      cancel: "取消",
      sellerDraft: "发给卖家的问题",
      sellerAuthUnavailable: "暂时无法从此商品页面登录。你可以在这里继续编辑问题。",
      writerConflict: "此问题已在另一个标签页中更改，因此这里的更改在你登录后不会保留。你的文字仍保留在此标签页中：关闭前请复制，或在另一个标签页中继续。",
      writerConflictSignedIn: "此问题已在另一个标签页中更改，因此这里的更改不再保存。你的文字仍保留在此标签页中：关闭前请复制，或在另一个标签页中继续。",
      writerConflictReloaded: "此问题已在另一个标签页中更改。下面是你在此标签页中写的文字，登录后不会保留。请在关闭标签页前复制，或在另一个标签页中继续。",
      writerConflictReloadedSignedIn: "此问题已在另一个标签页中更改。下面是你在此标签页中写的文字，它不会被保存。请在关闭标签页前复制，或在另一个标签页中继续。",
      copyOwnQuestion: "复制我的问题",
      qaEndedWithDraft: "此商品的私密问答会话已结束。你未发送的问题暂时仍在下方的输入框中。如需保留，请复制，因为它不会被保存。",
      qaEnded: "此商品的私密问答会话已结束。你仍可以在此页面查看商品的公开信息。",
      qaUnavailableWithText: "此标签页目前无法使用此商品的私密问答，因此下方文字不会被保存。如需保留，请复制。",
      qaUnavailable: "此标签页目前无法使用此商品的私密问答。你仍可以在此页面查看商品的公开信息。",
      ownQuestionCopied: "已复制你的问题。",
      ownQuestionSelected: "无法自动复制你的问题。问题现已选中，请按 Ctrl+C（Mac 上按 Command+C）进行复制。",
      publicListingDetails: "查看商品的公开详情",
      signInNotStarted: "登录或注册未开始。你的问题仍在这里。请选择下方的一个选项重试。",
      askQuestionTitle: "提出问题",
      privateQaLabel: "商品私密问答",
      questionLabel: "你的问题",
      questionPlaceholder: "你想了解这个数据集的哪些信息？",
      askAllAI: "询问 allAI",
      checkingPublicInformation: "正在查看公开信息…",
      turnInterrupted: "allAI 未能答完这个问题。",
      turnStillAnswering: "allAI 仍在回答这个问题。请稍等片刻，然后再问一次。",
      turnBusy: "allAI 正在回答关于此商品的另一个问题。请稍等片刻，然后重试。",
      useThisQuestion: "使用此问题",
      openingQa: "正在打开商品问答…",
      changeNotSaved: "未能保存你最近的更改。",
      retrySavingResult: "重试保存结果",
      keepInterrupted: "将问题保留为已中断",
      browseDataRequests: '浏览数据需求（在新标签页打开）',
      dataRequestsAccess: '公开浏览，登录后可发布。',
      sellerTooLong: "请缩短问题后再发送给卖家。",
      sellerTooShort: '请将问题写到至少 10 个字符后再发送给卖家。',
      sellerOverLimit: '请将问题缩短至 5000 个字符以内，再发送给卖家。',
      sellerSent: "你的问题已转交给卖家。",
      sellerSendFailed: "未能发送你的问题，请重试。",
      sellerNotSent: "未能将此问题发送给卖家。",
      sellerModeration: '请修改消息后再发送。',
      sellerAlreadyExists: "你已对这件商品发起过咨询。",
      inquiryTitle: "你的咨询",
      unsentQuestion: "未发送的问题",
      viewInquiry: "查看完整对话",
      viewInquiries: "查看你的咨询记录",
      sellerUnconfirmed: "无法确认是否已送达。请查看咨询记录，确认问题是否已发送。",
      signIn: '登录后向卖家提问。',
      noAnswer: 'allAI 未能从商品公开信息中找到可靠答案。',
      answerUnverified: '我无法根据商品的公开信息核实该回答，因此不会猜测。',
      retrievalUnavailable: 'allAI 暂时无法查看商品的公开信息。',
      schema: '查看字段名称和类型',
      documentation: '查看公开文档',
      sample: '查看公开样本',
    },
    recoveryLinks: {
      searchListings: '直接搜索商品',
      postRequest: '发布需求',
      postRequestWithSellers: '发布需求，让卖家联系你',
    },
    safeOutcomes: {
      no_matches: '暂时没有匹配的商品。请尝试其他关键词，或发布需求，让卖家找到你。',
      retrieval_unavailable: '目前无法核实市场搜索结果，所以我不会猜测。你可以直接搜索商品，或发布需求，让卖家联系你。',
      answer_unverified: '无法根据当前商品核实该回答，所以我不会猜测。你可以直接搜索商品，或发布需求，让卖家联系你。',
      surface_disabled: 'AI 助手暂时不可用。',
      rate_limited: '你目前已达到聊天使用上限，请稍后重试。在此期间，你可以直接搜索商品，或发布需求，让卖家联系你。',
      message_too_long: '这条消息太长了。请缩短后重新发送。',
      unsupported_language: '暂不支持该语言。请选择英语、西班牙语或简体中文。',
    },
  },
};

export function anonymousAllAIResources(locale: AnonymousAllAILocale) {
  return ANONYMOUS_ALLAI_RESOURCES[locale];
}

export function isAnonymousSafeOutcome(value: unknown): value is AnonymousSafeOutcome {
  return typeof value === 'string' && Object.hasOwn(ANONYMOUS_ALLAI_RESOURCES.en.safeOutcomes, value);
}

export function preferredAnonymousAllAILocale(language?: string): AnonymousAllAILocale {
  const normalized = language?.toLowerCase() ?? '';
  if (normalized.startsWith('es')) return 'es';
  if (normalized.startsWith('zh')) return 'zh-Hans';
  return 'en';
}

export function isListingSellerFallback(outcome: unknown): outcome is 'no_matches' | 'retrieval_unavailable' | 'answer_unverified' {
  return outcome === 'no_matches' || outcome === 'retrieval_unavailable' || outcome === 'answer_unverified';
}
