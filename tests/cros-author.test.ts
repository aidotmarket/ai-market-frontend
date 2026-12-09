import { expect, it } from 'vitest';
import { getPostBySlug } from '@/lib/blog';
import { generateMetadata } from '@/app/blog/[slug]/page';

it('attributes the CROs post and its OpenGraph author to Max Robbins', async () => {
  const post = getPostBySlug('CROs');
  expect(post?.author).toBe('Max Robbins');
  expect(post?.content).toContain('Max Robbins, CEO, ai.market');
  expect(post?.content).toContain('For most contract research organizations, data has always been treated as an overhead cost: something to store, govern and archive after a study closes.');
  const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'CROs' }) });
  expect(metadata.openGraph).toMatchObject({ authors: ['Max Robbins'] });
});
