// create_charter: validates, stores version 1 and its first event, and returns
// the permanent registry ID and the verify-page link (MBA-952).
import { createHash } from 'node:crypto';
import { inTransaction, type Db } from './db.ts';
import { newId, verifyUrl } from './ids.ts';
import { validateCharter, type Problem } from './validate.ts';

export interface CreateOptions {
  orgId: string;
  actor: string; // who is saving it, e.g. user:<workos id>
  baseUrl: string; // e.g. https://charters.almma.ai
  // A charter whose document says "active" is saved only when the owner
  // confirmed it in their own words; otherwise it is refused, not downgraded.
  ownerConfirmedActive?: boolean;
}

export type CreateResult =
  | { ok: true; id: string; version: 1; state: string; sha256: string; verifyUrl: string }
  | { ok: false; problems: Problem[] };

export async function createCharter(db: Db, text: string, opts: CreateOptions): Promise<CreateResult> {
  const check = validateCharter(text);
  if (!check.ok) return { ok: false, problems: check.problems };

  const doc = JSON.parse(text) as Record<string, unknown>;
  const state = String(doc.state);
  if (state === 'active' && !opts.ownerConfirmedActive) {
    return {
      ok: false,
      problems: [{
        path: 'state',
        message: 'This charter says "active". Only its owner can activate it: confirm that you want it active, or save it as "draft".',
      }],
    };
  }

  // The hash covers the bytes exactly as received (the census method), not a re-serialization.
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
  const id = newId('chr');
  const binding = (doc.binding ?? null) as Record<string, unknown> | null;

  try {
    await inTransaction(db, async (tx) => {
      await tx.query('INSERT INTO charters (id, org_id, owner_ref) VALUES ($1, $2, $3)', [id, opts.orgId, String(doc.id)]);
      await tx.query(
        `INSERT INTO charter_versions (charter_id, version, spec, document_text, document, document_sha256, state, binding, created_by)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, check.spec, text, doc, sha256, state, binding, opts.actor],
      );
      await tx.query(
        'INSERT INTO charter_events (charter_id, version, type, actor, detail) VALUES ($1, 1, $2, $3, $4)',
        [id, 'created', opts.actor, { state, sha256, bound: binding !== null }],
      );
      if (state === 'active') {
        const activation = (doc.activation ?? {}) as Record<string, unknown>;
        const type = activation.type === 'self_declared' ? 'self_declared' : 'activated';
        await tx.query(
          'INSERT INTO charter_events (charter_id, version, type, actor, detail) VALUES ($1, 1, $2, $3, $4)',
          [id, type, opts.actor, { activation }],
        );
      }
    });
  } catch (e) {
    if ((e as { code?: string; constraint?: string }).code === '23505' && (e as { constraint?: string }).constraint === 'charters_org_id_owner_ref_key') {
      return {
        ok: false,
        problems: [{ path: 'id', message: `Your organization already has a charter with id "${String(doc.id)}". To change it, save a new version of that charter.` }],
      };
    }
    throw e;
  }

  return { ok: true, id, version: 1, state, sha256, verifyUrl: verifyUrl(opts.baseUrl, id) };
}
