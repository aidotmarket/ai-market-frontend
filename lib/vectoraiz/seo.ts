import type { Metadata } from 'next';

export const VECTORAIZ_TITLE = 'vectorAIz by ai.market | Private Local File Search for Mac';
export const VECTORAIZ_DESCRIPTION =
  'Search folders of PDFs, Office files, Markdown and HTML on your Mac. Your documents stay on your Mac unless you connect an AI app or service. Free beta for Apple Silicon.';

export const vectoraizMetadata: Metadata = {
  alternates: { canonical: '/vectoraiz' },
  title: { absolute: VECTORAIZ_TITLE },
  description: VECTORAIZ_DESCRIPTION,
  openGraph: {
    title: VECTORAIZ_TITLE,
    description: VECTORAIZ_DESCRIPTION,
    url: 'https://ai.market/vectoraiz',
    siteName: 'ai.market',
    images: ['/og/home.png'],
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: VECTORAIZ_TITLE,
    description: VECTORAIZ_DESCRIPTION,
    images: ['/og/home.png'],
  },
};

export const VECTORAIZ_JSONLD = [
  {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'vectorAIz',
    alternateName: 'vectorAIz by ai.market',
    url: 'https://ai.market/vectoraiz',
    downloadUrl: 'https://ai.market/vectoraiz/download',
    description: VECTORAIZ_DESCRIPTION,
    applicationCategory: 'ProductivityApplication',
    operatingSystem: 'macOS 13 or later (Apple Silicon)',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    license: 'https://ai.market/legal/vectoraiz-license',
    codeRepository: 'https://github.com/aidotmarket/vectoraiz',
    softwareHelp: 'https://ai.market/vectoraiz/docs',
    publisher: { '@type': 'Organization', name: 'AIMARKET LLC', url: 'https://ai.market' },
  },
  {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://ai.market/' },
      { '@type': 'ListItem', position: 2, name: 'vectorAIz', item: 'https://ai.market/vectoraiz' },
    ],
  },
];
