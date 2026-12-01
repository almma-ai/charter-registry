import type { Db } from './db.ts';
import { newId } from './ids.ts';

export async function createOrganization(db: Db, name: string, workosOrgId?: string): Promise<string> {
  const id = newId('org');
  await db.query('INSERT INTO organizations (id, name, workos_org_id) VALUES ($1, $2, $3)', [id, name, workosOrgId ?? null]);
  return id;
}
