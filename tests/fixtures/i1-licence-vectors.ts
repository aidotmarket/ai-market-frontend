import {readFileSync} from 'node:fs';
import record10 from './s1735_license_record.json';
import record11 from './s1735_license_record_1_1.json';

// BQ-LICENSE-AI-EVALUATION-ONLY-MODE §4.1 at f6937be9, with the existing Standard v1.1 fixture as template.
export const standardTrainingClause = 'The Licensee may use the Data to train, fine-tune, test and evaluate artificial-intelligence and machine-learning systems, subject to every other restriction in this licence.';
export const standardEvaluationText = record11.license.text.replace(standardTrainingClause,
  readFileSync('tests/fixtures/i1-standard-evaluation-only-clause.txt', 'utf8').slice(0, -1));
export const riderEvaluationText = readFileSync('tests/fixtures/i1-evaluation-only-rider.txt', 'utf8');
export const covenantText = {
  '1.0': record10.covenant.text,
  '1.1': record11.covenant.text,
  '1.2': readFileSync('tests/fixtures/i1-marketplace-listing-1.2.txt', 'utf8'),
};
