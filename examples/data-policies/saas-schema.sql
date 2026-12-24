-- The tables that saas.json is written for: accounts, projects and subscriptions of a SaaS
CREATE TABLE users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  locale text NOT NULL DEFAULT 'en',
  password_hash text NOT NULL,
  is_staff boolean NOT NULL DEFAULT false
);
CREATE TABLE plans (
  id text PRIMARY KEY,
  name text NOT NULL,
  monthly_cents integer NOT NULL
);
CREATE TABLE subscriptions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id),
  plan text NOT NULL REFERENCES plans (id),
  seats integer NOT NULL DEFAULT 1,
  renews_at timestamptz NOT NULL,
  payment_token text
);
CREATE INDEX subscriptions_user ON subscriptions (user_id);
CREATE TABLE projects (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users (id),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_owner ON projects (owner_id);

-- Escale reads with one role and writes with the other: neither sees a secret column
CREATE ROLE saas_read LOGIN PASSWORD 'saas_read';
CREATE ROLE saas_write LOGIN PASSWORD 'saas_write';
GRANT USAGE ON SCHEMA public TO saas_read, saas_write;
GRANT SELECT (id, email, display_name, locale) ON users TO saas_read, saas_write;
GRANT SELECT (id, user_id, plan, seats, renews_at) ON subscriptions TO saas_read, saas_write;
GRANT SELECT ON plans, projects TO saas_read, saas_write;
GRANT UPDATE (display_name, locale) ON users TO saas_write;
GRANT INSERT (owner_id, name, status), UPDATE (name, status) ON projects TO saas_write;
