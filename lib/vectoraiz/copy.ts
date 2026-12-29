// Customer copy shared by the vectorAIz pages and the privacy section.
// Checked against aidotmarket/vectoraiz at native-v0.0.32. The app text is unchanged in native-v0.0.33.
// The proof table lives in the pull request evidence. Keep the pages, the
// privacy section and the in-app Network activity panel saying the same thing.

export const VECTORAIZ_REQUIREMENTS = 'A Mac with Apple Silicon (M1 or later) running macOS 13 or later.';
export const SEARCH_MODEL_SIZE = '635 MB';

export const NO_TRACKING =
  'vectorAIz has no analytics, advertising identifiers or usage tracking. It sends nothing to ai.market.';

export const STAYS_ON_MAC =
  'Your documents, the search index and your questions stay on your Mac. vectorAIz connects to other services only in the cases below.';

export const NETWORK_ITEMS = [
  {
    id: 'models',
    title: 'Model downloads',
    text: [
      'When you choose to download a model, vectorAIz downloads it from Hugging Face (huggingface.co). Hugging Face may send the file from its own download servers.',
      'Nothing downloads until you click. The request contains none of your documents.',
    ],
  },
  {
    id: 'updates',
    title: 'Update checks',
    text: [
      'When vectorAIz starts, and when you choose Check for updates, it asks GitHub (github.com) whether a new version exists.',
      'A new version downloads only when you choose Install and restart. These requests contain none of your documents.',
    ],
  },
  {
    id: 'api-key',
    title: 'Your own API key (optional)',
    text: [
      'You can add your own Anthropic or OpenAI API key for written answers. The app shows you what it sends before you confirm.',
      'When you save the key, vectorAIz checks it with that provider. This check contains none of your documents.',
      'When you then ask a question, vectorAIz sends your question and the matching passages from your documents to that provider (api.anthropic.com or api.openai.com). Usage is billed to your account with that provider.',
      'Your key is stored in your Mac’s keychain. You can stop this at any time in Settings. What was already sent can’t be taken back.',
    ],
  },
  {
    id: 'ai-apps',
    title: 'AI apps (optional)',
    text: [
      'If you connect Claude Desktop, Claude searches your library through a local channel on your Mac. Claude can read whole documents in your library, and Anthropic handles what it reads.',
      'You can also connect another app on your Mac that runs a local MCP server. That app can read whole documents in your library, and its provider handles what it reads.',
      'vectorAIz opens no network port for AI apps. You can remove a connection at any time in AI apps. What was already sent can’t be taken back.',
    ],
  },
] as const;

export const PROXY_NOTE = 'Connections use your Mac’s network and proxy settings.';

export const NOT_IN_PUBLIC_APP =
  'Preparing data for sale on ai.market is not part of the public download of vectorAIz.';
