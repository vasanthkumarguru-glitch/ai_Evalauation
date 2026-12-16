/**
 * Runtime contract check of the eval service's responses against `config/schema/eval-api.schema.json`
 * (exported from the Python models), so a drift between the two sides fails with a clear message.
 */
import { readFileSync } from 'node:fs';

import { Ajv2020 } from 'ajv/dist/2020.js';

import { fromRepoRoot } from '../env';
import type { CaptureRecord, EvaluateResponse, HealthResponse } from '../eval-api.types';

const SCHEMA_PATH = 'config/schema/eval-api.schema.json';

interface Contract {
  EvaluateResponse: EvaluateResponse;
  HealthResponse: HealthResponse;
  CaptureRecord: CaptureRecord;
}

let ajv: Ajv2020 | undefined;

function validator(): Ajv2020 {
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: true });
    ajv.addSchema(JSON.parse(readFileSync(fromRepoRoot(SCHEMA_PATH), 'utf8')) as object, 'eval-api');
  }
  return ajv;
}

export class ContractError extends Error {
  override name = 'ContractError';
}

/** Returns `data` typed as the contract type, or throws `ContractError` listing every mismatch. */
export function checkContract<K extends keyof Contract>(name: K, data: unknown): Contract[K] {
  const validate = validator().getSchema(`eval-api#/$defs/${name}`);
  if (!validate) throw new ContractError(`${SCHEMA_PATH} has no definition ${name}`);
  if (!validate(data)) {
    const details = validator().errorsText(validate.errors, { separator: '\n  ', dataVar: name });
    throw new ContractError(
      `The eval service returned a ${name} that does not match ${SCHEMA_PATH}:\n  ${details}\n` +
        'Regenerate the contract (`make generate`) and restart the eval service.',
    );
  }
  return data as Contract[K];
}
