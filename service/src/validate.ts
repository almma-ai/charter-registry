// validate_charter: checks a charter against the published JSON Schema for its
// spec version and explains each problem in plain language, field by field.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import formatsPlugin from 'ajv-formats';
import { findSecrets } from './secrets.ts';

// Schemas are copied from almma-ai/delegation-charter at commit 5e50e52
// (the merge of v0.1.3). See schemas/SOURCE.md.
export const SUPPORTED_SPECS = ['delegation-charter/0.1.2', 'delegation-charter/0.1.3'] as const;
export type Spec = (typeof SUPPORTED_SPECS)[number];

const here = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(here, '..', 'schemas');

const ajv = new Ajv2020({ allErrors: true, strict: false });
// ajv-formats is CommonJS: its default export arrives wrapped under ESM.
const addFormats = ((formatsPlugin as unknown as { default?: unknown }).default ?? formatsPlugin) as (a: Ajv2020) => Ajv2020;
addFormats(ajv);

const validators = new Map<Spec, ValidateFunction>();
for (const spec of SUPPORTED_SPECS) {
  const version = spec.split('/')[1];
  const schema = JSON.parse(readFileSync(join(schemaDir, `charter-${version}.schema.json`), 'utf8'));
  validators.set(spec, ajv.compile(schema));
}

export interface Problem {
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  spec: Spec | null;
  problems: Problem[];
}

// Accepts the charter as text (what the owner pasted) or as parsed JSON.
export function validateCharter(input: string | unknown): ValidationResult {
  let doc: unknown = input;
  if (typeof input === 'string') {
    try {
      doc = JSON.parse(input);
    } catch (e) {
      return fail(null, '(document)', `This is not valid JSON: ${(e as Error).message}`);
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return fail(null, '(document)', 'A charter must be a JSON object.');
  }
  const spec = (doc as Record<string, unknown>).spec;
  if (typeof spec !== 'string') {
    return fail(null, 'spec', `The "spec" field is missing. Use one of: ${SUPPORTED_SPECS.join(', ')}.`);
  }
  if (!(SUPPORTED_SPECS as readonly string[]).includes(spec)) {
    return fail(null, 'spec', `"${spec}" is not a version this registry accepts. Use one of: ${SUPPORTED_SPECS.join(', ')}.`);
  }
  const validate = validators.get(spec as Spec)!;
  const problems: Problem[] = [];
  if (!validate(doc)) {
    for (const err of simplify(validate.errors ?? [])) problems.push(explain(err));
  }
  for (const s of findSecrets(doc)) {
    problems.push({
      path: s.path,
      message: `This looks like ${s.kind}. A charter is public; remove it, and rotate the credential if it was real.`,
    });
  }
  return { ok: problems.length === 0, spec: spec as Spec, problems: dedupe(problems) };
}

function fail(spec: Spec | null, path: string, message: string): ValidationResult {
  return { ok: false, spec, problems: [{ path, message }] };
}

// Ajv reports every branch of a oneOf/anyOf and the "if" of if/then. Keep the errors a person can act on.
function simplify(errors: ErrorObject[]): ErrorObject[] {
  return errors.filter((e) => !['if', 'oneOf', 'anyOf', 'allOf'].includes(e.keyword));
}

function fieldPath(err: ErrorObject): string {
  const base = err.instancePath
    .split('/')
    .slice(1)
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((acc, part) => (/^\d+$/.test(part) ? `${acc}[${part}]` : acc ? `${acc}.${part}` : part), '');
  return base || '(document)';
}

function explain(err: ErrorObject): Problem {
  const path = fieldPath(err);
  const p = err.params as Record<string, unknown>;
  switch (err.keyword) {
    case 'required': {
      const field = String(p.missingProperty);
      return { path: path === '(document)' ? field : `${path}.${field}`, message: `"${field}" is required and missing.` };
    }
    case 'additionalProperties':
      return { path, message: `"${String(p.additionalProperty)}" is not a field the specification defines here.` };
    case 'enum':
      return { path, message: `Must be one of: ${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(', ')}.` };
    case 'const':
      return { path, message: `Must be ${JSON.stringify(p.allowedValue)}.` };
    case 'type':
      return { path, message: `Must be ${String(p.type).replace(',', ' or ')}.` };
    case 'minItems':
      return { path, message: `Needs at least ${String(p.limit)} item${p.limit === 1 ? '' : 's'}; it can't be empty.` };
    case 'minLength':
      return { path, message: 'Can\'t be empty.' };
    case 'pattern':
      return { path, message: `Doesn't have the expected form (${String(p.pattern)}).` };
    case 'format':
      return { path, message: `Must be a valid ${String(p.format)}${p.format === 'date' ? ' (YYYY-MM-DD)' : ''}.` };
    case 'minimum':
      return { path, message: `Must be ${String(p.limit)} or more.` };
    default:
      return { path, message: err.message ?? 'Does not match the specification.' };
  }
}

function dedupe(problems: Problem[]): Problem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const key = `${p.path}\u0000${p.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
