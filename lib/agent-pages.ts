export function agentPagesEnabled(
  value = typeof process === 'undefined' ? undefined : process.env.NEXT_PUBLIC_PROVISIONAL_AGENTS_UI_ENABLED,
) {
  return value === 'true';
}

export function sellerQuestionsEnabled(
  value = typeof process === 'undefined' ? undefined : process.env.NEXT_PUBLIC_PROVISIONAL_RELAY_UI_ENABLED,
) {
  return value === 'true';
}

export function isAgentPage(path: string | null) {
  return !!path && /^\/(?:agent-claims\/[^/]+|dashboard\/agents)\/?$/.test(path);
}
