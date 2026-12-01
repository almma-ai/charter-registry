// Registry IDs: a short prefix plus a ULID (26 characters, Crockford base32,
// sortable by creation time). Charter IDs match the spec's pattern
// ^chr_[A-Za-z0-9_.-]+$ and are unique across every organization (spec v0.1.3).
import { monotonicFactory } from 'ulid';

const ulid = monotonicFactory();
const ULID = '[0-9A-HJKMNP-TV-Z]{26}';

export type IdPrefix = 'chr' | 'org' | 'agt';

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`;
}

export function isRegistryId(prefix: IdPrefix, value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^${prefix}_${ULID}$`).test(value);
}

export function verifyUrl(baseUrl: string, charterId: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/c/${charterId}`;
}
