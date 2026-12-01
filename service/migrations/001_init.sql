-- Charter Registry: initial schema (MBA-951).
--
-- Two roles:
--   the owner role (whoever runs this file) owns the tables;
--   registry_app is what the service connects as. It may read everything,
--   insert into every table, and update only the few mutable columns of
--   organizations, members and agents. It can never update or delete a
--   charter version, event, binding check or assurance opinion.
-- A trigger blocks UPDATE and DELETE on those four tables for every role,
-- the owner included, so the history cannot be rewritten even by mistake.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
  id               text PRIMARY KEY CHECK (id ~ '^org_[0-9A-HJKMNP-TV-Z]{26}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  workos_org_id    text UNIQUE,
  plan             text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'enterprise')),
  -- Why Pro costs nothing, when it does: education, nonprofit, religious, open_source.
  free_pro_reason  text CHECK (free_pro_reason IN ('education', 'nonprofit', 'religious', 'open_source')),
  show_owner_names boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  org_id         text NOT NULL REFERENCES organizations(id),
  workos_user_id text NOT NULL,
  email          text NOT NULL,
  role           text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, workos_user_id)
);

CREATE TABLE agents (
  id                text PRIMARY KEY CHECK (id ~ '^agt_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES organizations(id),
  -- The platform's own identifier, as in the charter's binding.agent_ref, e.g. librechat:agent_abc.
  agent_ref         text NOT NULL,
  name              text,
  monitored         boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, agent_ref)
);

-- A charter's identity. Everything about it lives in its versions and events.
CREATE TABLE charters (
  id         text PRIMARY KEY CHECK (id ~ '^chr_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text NOT NULL REFERENCES organizations(id),
  agent_id   text REFERENCES agents(id),
  -- The id the owner wrote inside the document (e.g. chr_estimate_intake), kept for search.
  owner_ref  text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, owner_ref)
);

CREATE TABLE charter_versions (
  charter_id      text NOT NULL REFERENCES charters(id),
  version         integer NOT NULL CHECK (version >= 1),
  spec            text NOT NULL,
  -- The document exactly as received: the bytes are what the hash covers.
  document_text   text NOT NULL,
  document        jsonb NOT NULL,
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  state           text NOT NULL CHECK (state IN ('draft', 'pending_approval', 'active', 'suspended', 'retired')),
  -- Stored exactly as supplied. The registry never computes or changes a fingerprint.
  binding         jsonb,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (charter_id, version)
);

CREATE TABLE charter_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  charter_id text NOT NULL REFERENCES charters(id),
  version    integer NOT NULL,
  type       text NOT NULL CHECK (type IN ('created', 'submitted', 'approved', 'activated', 'self_declared',
                                           'suspended', 'retired', 'agent_changed', 'agent_rebound')),
  actor      text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (charter_id, version) REFERENCES charter_versions(charter_id, version)
);

CREATE TABLE binding_checks (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  charter_id  text NOT NULL REFERENCES charters(id),
  version     integer NOT NULL,
  method      text NOT NULL,
  expected    text NOT NULL,
  observed    text,
  result      text NOT NULL CHECK (result IN ('match', 'mismatch', 'agent_missing', 'method_unsupported')),
  attested_by text NOT NULL CHECK (attested_by IN ('platform', 'third_party', 'owner')),
  attester    text NOT NULL,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (charter_id, version) REFERENCES charter_versions(charter_id, version)
);

CREATE TABLE assurance_opinions (
  id                 text PRIMARY KEY,
  charter_id         text NOT NULL REFERENCES charters(id),
  version            integer NOT NULL,
  document_text      text NOT NULL,
  document           jsonb NOT NULL,
  signature_verified boolean NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (charter_id, version) REFERENCES charter_versions(charter_id, version)
);

CREATE INDEX charters_org ON charters (org_id);
CREATE INDEX charter_events_charter ON charter_events (charter_id, id);
CREATE INDEX binding_checks_charter ON binding_checks (charter_id, checked_at DESC);

-- History is append-only, for every role.
CREATE FUNCTION refuse_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER charter_versions_append_only BEFORE UPDATE OR DELETE ON charter_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_history_change();
CREATE TRIGGER charter_events_append_only BEFORE UPDATE OR DELETE ON charter_events
  FOR EACH ROW EXECUTE FUNCTION refuse_history_change();
CREATE TRIGGER binding_checks_append_only BEFORE UPDATE OR DELETE ON binding_checks
  FOR EACH ROW EXECUTE FUNCTION refuse_history_change();
CREATE TRIGGER assurance_opinions_append_only BEFORE UPDATE OR DELETE ON assurance_opinions
  FOR EACH ROW EXECUTE FUNCTION refuse_history_change();
CREATE TRIGGER charters_append_only BEFORE UPDATE OR DELETE ON charters
  FOR EACH ROW EXECUTE FUNCTION refuse_history_change();

-- TRUNCATE skips row triggers, so it is refused separately.
CREATE FUNCTION refuse_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only: TRUNCATE on % is not allowed', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER charter_versions_no_truncate BEFORE TRUNCATE ON charter_versions
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();
CREATE TRIGGER charter_events_no_truncate BEFORE TRUNCATE ON charter_events
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();
CREATE TRIGGER binding_checks_no_truncate BEFORE TRUNCATE ON binding_checks
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();
CREATE TRIGGER assurance_opinions_no_truncate BEFORE TRUNCATE ON assurance_opinions
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();
CREATE TRIGGER charters_no_truncate BEFORE TRUNCATE ON charters
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();

-- The service's own role: no UPDATE or DELETE on history tables at all.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'registry_app') THEN
    CREATE ROLE registry_app NOLOGIN;
  END IF;
END $$;

GRANT SELECT, INSERT ON organizations, members, agents, charters,
  charter_versions, charter_events, binding_checks, assurance_opinions TO registry_app;
GRANT UPDATE (name, workos_org_id, plan, free_pro_reason, show_owner_names) ON organizations TO registry_app;
GRANT UPDATE (email, role) ON members TO registry_app;
GRANT DELETE ON members TO registry_app;
GRANT UPDATE (name, monitored) ON agents TO registry_app;
GRANT SELECT ON schema_migrations TO registry_app;
