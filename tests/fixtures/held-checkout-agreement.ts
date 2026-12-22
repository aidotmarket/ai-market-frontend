import { createHash } from 'node:crypto';

export function syntheticHeldAgreement(version = 'synthetic-1', text = 'Synthetic agreement <img src="/fixture">\nReview café.\n') {
  return {
    version,
    text,
    sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
    checkbox: 'I accept the synthetic agreement <strictly>.',
  };
}
