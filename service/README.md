# Charter Registry service

The hosted registry behind `https://charters.almma.ai`: it validates Delegation Charters, stores every version permanently, and gives each charter a registry ID and a public verify page. This folder is the open-source core (Apache-2.0); anyone can run their own.

The rest of this repository is the GitHub-based public listing of products and their charters. This service is separate and does not read or change it.

Work is tracked in Jira epic MBA-950. Built so far:

| Piece | Ticket | Status |
| --- | --- | --- |
| Data model and storage | MBA-951 | Built, tests pass |
| Validate and create charters | MBA-952 | Built, tests pass |
| Verify page, MCP server, sign-in, hosting, monitoring, plans | MBA-953 to MBA-958 | Not started |

## What it guarantees

- **History can't be rewritten.** Charter versions, events, fingerprint checks and assurance opinions are append-only. The service's database role has no UPDATE or DELETE on them, and a trigger refuses UPDATE, DELETE and TRUNCATE for every role, the owner included. `test/db.test.ts` proves both.
- **IDs are permanent and unique.** Each charter gets `chr_` + a ULID, unique across every organization (spec v0.1.3). The ID the owner wrote inside the document (for example `chr_estimate_intake`) is kept as `owner_ref`, unique within the organization.
- **The bytes are what's hashed.** A version stores the document exactly as received, and its SHA-256 covers those bytes, as the census does.
- **The registry never computes a fingerprint.** A `binding` is stored exactly as supplied, with who attested it. Fingerprints come from the platform, never from what an agent says about itself.
- **Owners decide.** A charter whose document says `active` is refused unless the owner confirmed it; it is never silently saved as active or downgraded.
- **No secrets in public charters.** Keys, tokens, passwords and connection strings in any field stop the save. The problem names the field and the kind of secret, never the secret.

## Layout

| Path | What it is |
| --- | --- |
| `migrations/001_init.sql` | Tables, the append-only triggers and the `registry_app` role |
| `src/validate.ts` | Schema check (v0.1.2 and v0.1.3) with plain-language problems |
| `src/secrets.ts` | Credential detection |
| `src/charters.ts` | `createCharter`: validate, store version 1 and its first events |
| `src/db.ts` | Connection, transactions, migrations |
| `src/ids.ts` | Registry IDs and verify-page links |
| `schemas/` | Published JSON Schemas, copied unchanged (see `schemas/SOURCE.md`) |

## Running the tests

Needs Node.js 22.18 or later (it runs TypeScript directly) and, for the database tests, PostgreSQL 14 or later installed (not running).

```bash
npm ci
npm run typecheck
npm test          # validation tests; database tests are skipped
npm run test:db   # starts a throwaway Postgres, runs every test, removes it
```

## Database roles

Run migrations as the owner role. The service connects as a separate login role that is a member of `registry_app`:

```sql
CREATE ROLE charter_registry LOGIN PASSWORD '…' IN ROLE registry_app;
```
