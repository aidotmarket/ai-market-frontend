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
