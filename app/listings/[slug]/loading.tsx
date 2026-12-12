export default function LoadingDataset() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <p className="mb-6 text-sm text-gray-600" role="status">Loading dataset...</p>
      <div aria-hidden="true" className="grid gap-8 motion-safe:animate-pulse lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="h-8 w-3/4 rounded bg-gray-200" />
          <div className="h-4 w-1/2 rounded bg-gray-200" />
          <div className="h-32 rounded-xl bg-gray-100" />
        </div>
        <div className="h-40 rounded-xl bg-gray-100" />
      </div>
    </div>
  );
}
