const VISIBLE_TAG_LIMIT = 4;

export function ListingTagPills({ tags, className }: { tags: readonly string[]; className: string }) {
  const uniqueTags = new Map<string, string>();
  for (const storedTag of tags) {
    for (const part of storedTag.split(/[,;\r\n]/)) {
      const tag = part.trim().replace(/\s+/g, ' ');
      const key = tag.toLowerCase();
      if (tag && !uniqueTags.has(key)) uniqueTags.set(key, tag);
    }
  }
  const visibleTags = Array.from(uniqueTags.values()).slice(0, VISIBLE_TAG_LIMIT);
  const hiddenTagCount = uniqueTags.size - visibleTags.length;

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
