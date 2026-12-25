-- Applied by the database owner. lx_console has no DDL or bypass privileges.
CREATE SCHEMA IF NOT EXISTS lx;
REVOKE ALL ON SCHEMA lx FROM PUBLIC;
GRANT USAGE ON SCHEMA lx TO lx_console;
SET LOCAL search_path = lx, pg_catalog;
CREATE TABLE IF NOT EXISTS schema_version (version integer PRIMARY KEY, installed_at timestamptz DEFAULT now());
INSERT INTO schema_version(version) VALUES(1),(2),(3),(4) ON CONFLICT DO NOTHING;
ALTER TABLE schema_version ADD COLUMN IF NOT EXISTS installation uuid NOT NULL DEFAULT gen_random_uuid();

-- The identity directory and opaque public addresses are resolved before tenant selection.
CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), login text UNIQUE NOT NULL, display_name text NOT NULL,
  verifier text, created_at timestamptz NOT NULL DEFAULT now(), trial boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), trial boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS members (
  org uuid NOT NULL REFERENCES orgs(id), actor uuid NOT NULL REFERENCES accounts(id),
  role text NOT NULL CHECK (role IN ('admin','ops','agent','employee','auditor')),
  enabled boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org,actor)
);
CREATE INDEX IF NOT EXISTS members_by_actor ON members(actor);
CREATE TABLE IF NOT EXISTS logins (
  digest text PRIMARY KEY, org uuid NOT NULL, actor uuid NOT NULL, membership integer NOT NULL,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(org,actor) REFERENCES members(org,actor)
);
CREATE INDEX IF NOT EXISTS logins_by_actor ON logins(org,actor);
CREATE TABLE IF NOT EXISTS routes (
  token text PRIMARY KEY, org uuid NOT NULL REFERENCES orgs(id), channel text NOT NULL, UNIQUE(org,channel)
);

-- Tenant tables are private by default. Cross-table references include the tenant.
CREATE OR REPLACE FUNCTION current_org() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('livex.org', true), '')::uuid $$;
CREATE TABLE IF NOT EXISTS invitations (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid DEFAULT gen_random_uuid(),
  digest text NOT NULL, role text NOT NULL, issued_by uuid NOT NULL, expires_at timestamptz NOT NULL,
  created_at timestamptz DEFAULT now(), used_by uuid, revoked boolean DEFAULT false,
  PRIMARY KEY(tenant_id,id), UNIQUE (tenant_id,digest)
);
CREATE TABLE IF NOT EXISTS studio (
  tenant_id uuid PRIMARY KEY DEFAULT current_org() REFERENCES orgs(id),
  draft jsonb NOT NULL, revision integer NOT NULL DEFAULT 1, updated_at timestamptz DEFAULT now(),
  previewed integer, settings jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS portraits (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL, medium text NOT NULL CHECK(medium IN ('image','video')),
  reference text NOT NULL, scope text[] NOT NULL, expires_at timestamptz NOT NULL,
  author uuid NOT NULL, reviewer uuid, created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'preparing' CHECK(status IN ('preparing','review','ready','revoked')),
  frame bytea, thumb bytea, prepared_at timestamptz, reviewed_at timestamptz, deleted_at timestamptz,
  PRIMARY KEY(tenant_id,id), CHECK((status IN ('review','ready')) = (frame IS NOT NULL AND thumb IS NOT NULL)),
  CHECK(status <> 'revoked' OR (frame IS NULL AND thumb IS NULL AND deleted_at IS NOT NULL))
);
ALTER TABLE portraits ADD COLUMN IF NOT EXISTS motion jsonb CHECK (
  motion IS NULL OR (status<>'revoked' AND (status<>'ready' OR (reviewer IS NOT NULL AND author<>reviewer)))
);
CREATE TABLE IF NOT EXISTS releases (
  tenant_id uuid NOT NULL DEFAULT current_org(), version integer NOT NULL, config jsonb NOT NULL,
  author uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), note text NOT NULL,
  PRIMARY KEY (tenant_id,version)
);
CREATE TABLE IF NOT EXISTS deployments (
  tenant_id uuid NOT NULL DEFAULT current_org(), channel text NOT NULL,
  version integer, previous integer, generation integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,channel),
  FOREIGN KEY(tenant_id,version) REFERENCES releases(tenant_id,version),
  FOREIGN KEY(tenant_id,previous) REFERENCES releases(tenant_id,version)
);
CREATE TABLE IF NOT EXISTS documents (
  tenant_id uuid NOT NULL DEFAULT current_org(), id text NOT NULL, fingerprint text NOT NULL,
  doc jsonb NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,fingerprint)
);
-- Keep expert media out of text/vector retrieval and historical messages.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS attachment bytea;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS pending boolean NOT NULL DEFAULT false;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS reviewed_by uuid;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
CREATE TABLE IF NOT EXISTS gaps (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid DEFAULT gen_random_uuid(), question text NOT NULL,
  created_at timestamptz DEFAULT now(), occurrences integer NOT NULL DEFAULT 1, resolved text,
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,question)
);
CREATE TABLE IF NOT EXISTS threads (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid DEFAULT gen_random_uuid(),
  channel text NOT NULL, version integer NOT NULL, generation integer NOT NULL,
  agent text NOT NULL, token_hash text, peer text, staff_id uuid, assignee uuid,
  status text NOT NULL DEFAULT 'bot' CHECK (status IN ('bot','waiting','human','closed')),
  state jsonb NOT NULL DEFAULT '{}', rating integer CHECK (rating BETWEEN 1 AND 5), resolved boolean,
  reviewed jsonb, handed boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,token_hash),
  FOREIGN KEY(tenant_id,version) REFERENCES releases(tenant_id,version)
);
CREATE TABLE IF NOT EXISTS leads (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid NOT NULL DEFAULT gen_random_uuid(),
  thread uuid NOT NULL, channel text NOT NULL, generation integer NOT NULL,
  purpose text NOT NULL, contact_type text NOT NULL, sealed bytea, proof text NOT NULL, crm boolean NOT NULL,
  policy text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','qualified','scheduled','converted','lost','withdrawn','expired')),
  revision integer NOT NULL DEFAULT 1, owner uuid, next_at timestamptz, closed_at timestamptz,
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,thread),
  FOREIGN KEY(tenant_id,thread) REFERENCES threads(tenant_id,id),
  CHECK ((closed_at IS NULL) = (sealed IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS recent_leads ON leads(tenant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS expiry_leads ON leads(tenant_id,expires_at) WHERE sealed IS NOT NULL;
CREATE INDEX IF NOT EXISTS recent_threads ON threads(tenant_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS peer_threads ON threads(tenant_id,channel,peer);
CREATE TABLE IF NOT EXISTS messages (
  tenant_id uuid NOT NULL DEFAULT current_org(), id bigint GENERATED ALWAYS AS IDENTITY, thread uuid NOT NULL,
  sender text NOT NULL, body text NOT NULL, cards jsonb NOT NULL DEFAULT '[]', reference jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), nonce text, fingerprint text,
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,thread,nonce), FOREIGN KEY(tenant_id,thread) REFERENCES threads(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS messages_by_thread ON messages(tenant_id,thread,id);
CREATE TABLE IF NOT EXISTS employee_records (
  tenant_id uuid NOT NULL DEFAULT current_org(), actor uuid NOT NULL,
  annual_days integer NOT NULL DEFAULT 10 CHECK (annual_days >= 0), subscription jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(tenant_id,actor), FOREIGN KEY(tenant_id,actor) REFERENCES members(org,actor)
);
CREATE TABLE IF NOT EXISTS cases (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL, author uuid, thread uuid, subject text NOT NULL, data jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending', reviewer uuid, reason text, result jsonb, nonce text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,nonce),
  FOREIGN KEY(tenant_id,thread) REFERENCES threads(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS cases_by_status ON cases(tenant_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS cases_by_date ON cases(tenant_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS connectors (
  tenant_id uuid NOT NULL DEFAULT current_org(), kind text NOT NULL, binding text NOT NULL,
  mode text NOT NULL, status text NOT NULL, detail text NOT NULL DEFAULT '', checked_at timestamptz,
  revision integer NOT NULL DEFAULT 1, target text, PRIMARY KEY(tenant_id,kind)
);
CREATE TABLE IF NOT EXISTS jobs (
  tenant_id uuid NOT NULL DEFAULT current_org(), id uuid DEFAULT gen_random_uuid(), case_id uuid,
  kind text NOT NULL, action text NOT NULL, revision integer NOT NULL, payload jsonb NOT NULL,
  nonce text NOT NULL, status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(),
  receipt jsonb, issue text, lease uuid, actor uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,kind,nonce), FOREIGN KEY(tenant_id,case_id) REFERENCES cases(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS pending_jobs ON jobs(tenant_id,status,next_at);
CREATE TABLE IF NOT EXISTS callbacks (
  tenant_id uuid NOT NULL DEFAULT current_org(), kind text NOT NULL, remote_id text NOT NULL,
  result jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,kind,remote_id)
);
CREATE TABLE IF NOT EXISTS charges (
  tenant_id uuid NOT NULL DEFAULT current_org(), kind text NOT NULL, payment text NOT NULL,
  amount integer NOT NULL CHECK (amount>0), currency text NOT NULL CHECK (currency='CNY'),
  binding text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,kind,payment)
);
-- Do not infer a historical merchant from the current connector. Pre-v3
-- payments stay visible, but require independent financial reconciliation.
ALTER TABLE charges ADD COLUMN IF NOT EXISTS revision integer;
CREATE UNIQUE INDEX IF NOT EXISTS one_appointment ON cases(tenant_id,(data->>'slot'))
  WHERE kind='appointment' AND status NOT IN ('rejected','canceled');
CREATE UNIQUE INDEX IF NOT EXISTS one_meeting ON cases(tenant_id,(data->>'slot'))
  WHERE kind='room' AND status='done';
CREATE UNIQUE INDEX IF NOT EXISTS one_warranty ON cases(tenant_id,(data->>'serial'))
  WHERE kind='warranty' AND status NOT IN ('rejected','canceled');
CREATE TABLE IF NOT EXISTS subscriptions (
  tenant_id uuid NOT NULL DEFAULT current_org(), actor uuid NOT NULL,
  price integer NOT NULL DEFAULT 9900, revision integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active', discount integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,actor),
  FOREIGN KEY(tenant_id,actor) REFERENCES members(org,actor)
);
CREATE TABLE IF NOT EXISTS tags (
  tenant_id uuid NOT NULL DEFAULT current_org(), id text NOT NULL,
  sku text NOT NULL, batch text NOT NULL, title text NOT NULL, store text NOT NULL,
  enabled boolean DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,sku,batch,store)
);
CREATE INDEX IF NOT EXISTS jobs_by_date ON jobs(tenant_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS events (
  tenant_id uuid NOT NULL DEFAULT current_org(), id bigint GENERATED ALWAYS AS IDENTITY,
  channel text NOT NULL, subject text NOT NULL, event text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,channel,subject,event)
);
CREATE INDEX IF NOT EXISTS events_by_time ON events(tenant_id,created_at DESC);
CREATE TABLE IF NOT EXISTS audit (
  tenant_id uuid NOT NULL DEFAULT current_org(), id bigint GENERATED ALWAYS AS IDENTITY,
  actor uuid, action text NOT NULL, subject text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
GRANT SELECT ON schema_version TO lx_console;
GRANT SELECT,INSERT ON orgs,routes,accounts,members,logins TO lx_console;
GRANT UPDATE ON accounts,members TO lx_console;
GRANT DELETE ON logins TO lx_console;
GRANT UPDATE(expires_at) ON logins TO lx_console;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invitations','studio','portraits','releases','deployments','documents','gaps','threads',
    'messages','leads','employee_records','cases','connectors','jobs','callbacks','charges','subscriptions','tags','events','audit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='lx' AND tablename=t AND policyname='org_only') THEN
      EXECUTE format('CREATE POLICY org_only ON %I USING (tenant_id=lx.current_org()) WITH CHECK (tenant_id=lx.current_org())',t);
    END IF;
    EXECUTE format('GRANT SELECT,INSERT ON %I TO lx_console',t);
    IF t NOT IN ('releases','messages','events','audit','charges') THEN
      EXECUTE format('GRANT UPDATE ON %I TO lx_console', t);
    END IF;
  END LOOP;
END $$;
GRANT DELETE ON documents,connectors,invitations TO lx_console;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA lx TO lx_console;
