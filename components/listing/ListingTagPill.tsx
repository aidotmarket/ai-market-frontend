import { normalizeListingTags } from '@/lib/listing-tags';

export function ListingTagPills({ tags, className, maxVisible }: {
  tags: readonly string[];
  className: string;
  maxVisible?: number;
}) {
  const uniqueTags = normalizeListingTags(tags);
  const visibleTags = uniqueTags.slice(0, maxVisible);
  const hiddenTagCount = uniqueTags.length - visibleTags.length;

  return (
    <>
      {visibleTags.map(tag => <ListingTagPill key={tag} tag={tag} className={className} />)}
      {hiddenTagCount > 0 && (
        <span title={`${hiddenTagCount} more tags`} className={`rounded-full whitespace-nowrap ${className}`}>
          +{hiddenTagCount}
        </span>
      )}
    </>
  );
}

export default function ListingTagPill({ tag, as: Element = 'span', className }: {
  tag: string;
  as?: 'span' | 'li';
  className: string;
}) {
  return (
    <Element title={tag} className={`min-w-0 max-w-[200px] truncate rounded-full whitespace-nowrap ${className}`}>
      {tag}
    </Element>
  );
}
