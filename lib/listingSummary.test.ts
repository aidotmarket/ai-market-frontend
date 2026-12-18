import { describe, expect, it } from 'vitest';
import { buildListingSummary } from './listingSummary';

describe('buildListingSummary', () => {
  it('uses public facts and ignores descriptions and sample rows', () => {
    const listing = {
      title: 'Hourly Transit Ridership',
      publisher: { display_name: ' Transit Research ' },
      data_format: 'CSV',
      row_count: 1250,
      file_breakdown: [{ format: 'csv' as const, size_bytes: 2_500_000, count: 1 }],
      license: 'CC BY 4.0',
      update_frequency: 'weekly',
      pricing: { price: 29, pricing_type: 'one_time' as const },
      description: 'Unstructured seller prose',
      sample_rows: [{ passenger: 'private value' }],
    };
    expect(buildListingSummary(listing)).toBe(
      '“Hourly Transit Ridership” is a dataset from Transit Research. The listing specifies CSV format, 1,250 rows, 2.5 MB in size, CC BY 4.0 as the licence, weekly updates, and a price of $29.00.',
    );
  });

  it('omits placeholder phrases, punctuation-only fields and placeholder licence display labels', () => {
    expect(buildListingSummary({ title: 'Traffic Counts', publisher: { display_name: '—' },
      data_format: 'unknown format', update_frequency: 'none', license: 'Unknown license' })).toBe('“Traffic Counts” is a dataset.');
    expect(buildListingSummary({ data_format: '-', license: 'Superseded Licence', license_display: { license_label: 'Unknown' } })).toBe('');
  });

  it.each([['model_access', 'model access'], ['pipeline_invocation', 'pipeline access']] as const)(
    'describes %s and omits fractional row counts', (fulfillment_type, access) => {
      expect(buildListingSummary({ title: 'Weather Forecasts', fulfillment_type, row_count: 12.5, update_frequency: 'one_time' }))
        .toBe(`“Weather Forecasts” offers ${access}. The listing specifies a one-time publication.`);
    },
  );

  it('omits missing fields, placeholder text and values marked absent', () => {
    expect(buildListingSummary({
      title: 'Traffic Counts', publisher: { display_name: ' ' }, data_format: 'Unknown', row_count: null,
      license: null, update_frequency: 'N/A', pricing: {},
      at_a_glance: {
        profile: 'aim-listing-enrichment-profile-v2',
        size_bytes: { value: 42, provenance: 'absent', authority: 'seller_entered', source_reference: '', source_revision: '' },
      },
    })).toBe('“Traffic Counts” is a dataset.');
    expect(buildListingSummary({})).toBe('');
  });

  it('keeps explicit zero rows and free pricing', () => {
    expect(buildListingSummary({ title: 'Station Inventory', row_count: 0, pricing: { price: 0 } })).toBe(
      '“Station Inventory” is a dataset. The listing specifies 0 rows and free access.',
    );
  });

  it('uses the verified public source publisher and licence', () => {
    expect(buildListingSummary({
      title: 'Weather Observations', publisher: { display_name: 'Old Seller' }, license: 'Old License',
      fulfillment_type: 'reference', pricing: { price: 0 },
    }, {
      publisher: 'Weather Office', label: 'Download', url: 'https://example.test/data',
      license_url: 'https://example.test/licence', metadata_url: 'https://example.test/metadata',
    })).toBe('“Weather Observations” is a dataset. Indexed public source. Source: Weather Office. The listing specifies licence terms at https://example.test/licence and free access.');
  });

  it('omits the licence and avoids claiming free access when seller terms are pending', () => {
    expect(buildListingSummary({ title: 'Street Network', license: 'Legacy License', license_status: 'pending_seller_terms', pricing: { price: 0 } }))
      .toBe('“Street Network” is a dataset.');
  });

  it('uses the listed subscription amount and billing interval when supplied', () => {
    expect(buildListingSummary({ pricing: { price: 99, pricing_type: 'subscription', subscription_price_monthly: 15 } }))
      .toBe('The listing specifies a subscription price of $15.00 per month.');
  });
});
