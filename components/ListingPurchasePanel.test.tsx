import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VersionSelector, selectDefaultVersion, sortVersions } from './ListingPurchasePanel';
import { hashLicenseComponentBytes } from './ListingLicenseDisclosure';
import type { ListingVersion } from '@/types';

const versions: ListingVersion[] = [
  {
    version_id: 'v1-id',
    version_label: 'v1',
    published_at: '2026-06-01T00:00:00Z',
    object_count: 10,
    total_size_bytes: 1024,
    status: 'superseded',
  },
  {
    version_id: 'v2-id',
    version_label: 'v2',
    published_at: '2026-06-02T00:00:00Z',
    object_count: 20,
    total_size_bytes: 2048,
    status: 'active',
  },
  {
    version_id: 'v3-id',
    version_label: 'v3',
    published_at: '2026-06-03T00:00:00Z',
    object_count: 30,
    total_size_bytes: 4096,
    status: 'quarantined',
  },
];
const filePreviewCopy = 'File-level documentation and previews appear here only when the seller publishes public documentation or a sample.';

describe('VersionSelector', () => {
  it('renders a single active version with metadata', () => {
    const html = renderToStaticMarkup(
      <VersionSelector versions={[versions[1]]} selectedVersionId="v2-id" onSelectVersion={() => undefined} />,
    );

    expect(html).toContain('v2');
    expect(html).toContain('Jun 2, 2026');
    expect(html).toContain('2.05 KB');
    expect(html).toContain('20 files (2.05 KB)');
    expect(html).toContain(filePreviewCopy);
  });

  it.each([
    ['csv', null, 7_885_291, 'CSV · 7.89 MB'],
    ['csv', null, 7_520_000, 'CSV · 7.52 MB'],
    ['tsv', null, 7_520_000, 'TSV · 7.52 MB'],
    [' parquet ', [], 7_520_000, 'Parquet · 7.52 MB'],
    ['json', null, 7_520_000, 'JSON · 7.52 MB'],
    ['jsonl', null, 7_520_000, 'JSONL · 7.52 MB'],
    ['json_lines', null, 7_520_000, 'JSONL · 7.52 MB'],
    ['xlsx', null, 7_520_000, 'XLSX · 7.52 MB'],
    ['avro', null, 7_520_000, 'AVRO · 7.52 MB'],
    ['other', null, 7_520_000, '7.52 MB'],
    ['text/csv', null, 7_520_000, '7.52 MB'],
    ['unknown', null, 7_520_000, '7.52 MB'],
    [null, null, 7_520_000, '7.52 MB'],
    ['  ', null, 7_520_000, '7.52 MB'],
  ])('shows format %j and size for a single upload without a file list', (dataFormat, groups, bytes, details) => {
    const version = { ...versions[1], object_count: 1, total_size_bytes: bytes };
    const html = renderToStaticMarkup(
      <VersionSelector versions={[version]} selectedVersionId={version.version_id} onSelectVersion={() => undefined}
        dataFormat={dataFormat} fileBreakdown={groups} />,
    );

    expect(html).toContain(`1 file (${details})`);
    expect(html).not.toContain('OTHER');
  });

  it('shows count, size and the file preview policy for multiple files without inventory', () => {
    const version = { ...versions[1], object_count: 4 };
    const html = renderToStaticMarkup(
      <VersionSelector versions={[version]} selectedVersionId={version.version_id} onSelectVersion={() => undefined}
        dataFormat="csv" fileBreakdown={null} />,
    );

    expect(html).toContain('4 files (2.05 KB)');
    expect(html).toContain(filePreviewCopy);
    expect(html).not.toContain('per-file list');
    expect(html).not.toContain('CSV');
  });

  it('names the file format when the current inventory identifies the single file', () => {
    const version = { ...versions[1], object_count: 1, total_size_bytes: 7_520_000 };
    const html = renderToStaticMarkup(
      <VersionSelector versions={[version]} selectedVersionId={version.version_id} onSelectVersion={() => undefined}
        fileBreakdown={[{ format: 'parquet', count: 1, size_bytes: 7_520_000 }]} />,
    );

    expect(html).toContain('1 file (Parquet · 7.52 MB)');
  });

  it('shows the public inventory only for the current version', () => {
    const render = (selectedVersionId: string) => renderToStaticMarkup(
      <VersionSelector versions={versions} selectedVersionId={selectedVersionId} onSelectVersion={() => undefined}
        fileBreakdown={[
          { format: 'csv', count: 2, size_bytes: 1200 },
          { format: 'jsonl', count: 1, size_bytes: 800 },
          { format: 'other', count: 1, size_bytes: 48 },
        ]} />,
    );

    const current = render('v2-id');
    expect(current).toContain('Files included');
    expect(current).toContain('CSV tables: 2 files · 1.2 KB');
    expect(current).toContain('20 files (CSV, JSONL · 2.05 KB)');
    expect(current).toContain('JSONL tables: 1 file · 800 B');
    expect(current).toContain('Other files: 1 file · 48 B');
    expect(current).toContain('This list covers 4 of 20 download files.');
    expect(current).toContain(filePreviewCopy);

    const superseded = render('v1-id');
    expect(superseded).not.toContain('Files included');
    expect(superseded).toContain(filePreviewCopy);
  });

  it('uses a neutral download summary and file preview policy when inventory is unavailable', () => {
    const version = { ...versions[1], object_count: 1 };
    const html = renderToStaticMarkup(
      <VersionSelector versions={[version]} selectedVersionId={version.version_id} onSelectVersion={() => undefined} />,
    );

    expect(html).toContain('1 file (2.05 KB)');
    expect(html).toContain(filePreviewCopy);
  });

  it.each([['application/zip', 'ZIP'], ['.tar.gz', 'TAR.GZ']])('describes an explicitly published %s archive and lists its contents', (dataFormat, label) => {
    const version = { ...versions[1], object_count: 1, total_size_bytes: 7_520_000 };
    const html = renderToStaticMarkup(
      <VersionSelector versions={[version]} selectedVersionId={version.version_id} onSelectVersion={() => undefined}
        dataFormat={dataFormat} fileBreakdown={[{ format: 'csv', count: 2, size_bytes: 8_000_000 }]} />,
    );

    expect(html).toContain(`One ${label} archive (7.52 MB)`);
    expect(html).toContain('Files included');
    expect(html).toContain('CSV tables: 2 files · 8 MB');
  });

  it('defaults to the latest active version and keeps superseded versions visible', () => {
    const sorted = sortVersions(versions);

    expect(selectDefaultVersion(sorted)?.version_id).toBe('v2-id');

    const html = renderToStaticMarkup(
      <VersionSelector versions={versions} selectedVersionId="v2-id" onSelectVersion={() => undefined} />,
    );

    expect(html).toContain('v2');
    expect(html).toContain('v1 (superseded)');
    expect(html).toContain('Visible for provenance. Not purchasable.');
  });

  it('hides quarantined versions defensively', () => {
    const sorted = sortVersions(versions);
    const html = renderToStaticMarkup(
      <VersionSelector versions={versions} selectedVersionId="v2-id" onSelectVersion={() => undefined} />,
    );

    expect(sorted.map((version) => version.version_label)).toEqual(['v2', 'v1']);
    expect(html).not.toContain('v3');
    expect(html).not.toContain('quarantined');
  });

  it('honors an explicit selected superseded version without making it latest', () => {
    const selected = selectDefaultVersion(sortVersions(versions), 'v1-id');

    expect(selected?.version_label).toBe('v1');
    expect(selected?.status).toBe('superseded');
  });
});

describe('licence byte hashing', () => {
  it('hashes the fetched bytes inside the domain-separated licence construction', async () => {
    const digest = await hashLicenseComponentBytes(new TextEncoder().encode('exact fetched bytes\n'), {
      kind: 'license', code: 'standard', version: '1.0', params: { ai_training: true },
    });

    expect(digest).toBe('29d65b88da1372f457795712848a16374c3f308147ac93cecae2f16b17fc35e3');
  });
});
