# Running Escale

How to install, configure and maintain an Escale server. The quick start is in the [main README](../../README.md); the design is in [architecture.md](../references/architecture.md).

## Install with Docker Compose

Requirements: Docker with Compose v2, on a server with at least 1 vCPU and 1 GB of RAM.

```sh
git clone https://github.com/axeldegouyon/escale.git
cd escale
cp .env.example .env
# In .env, set POSTGRES_PASSWORD and ESCALE_DB_PASSWORD (for example: openssl rand -hex 24)
# and ESCALE_MASTER_KEY (openssl rand -hex 32), then back up the master key.
docker compose up -d --build --wait
curl http://127.0.0.1:8080/readyz
```

Docker Compose starts PostgreSQL (with pgvector) and Escale, applies the database migrations, then serves on `127.0.0.1:8080`. Before opening Escale to the Internet, put a reverse proxy that terminates TLS in front of it.

Stop the stack with `docker compose down`; the data stays in the `postgres-data` volume.

## First administrator

On a first start, no one can sign in, and Escale logs a warning saying so. Create the first administrator from the server, with the `setup-link` command of the binary:

```sh
docker compose exec escale escale setup-link -email ana@example.com -name "Ana Martin" -url https://support.example.com
```

`-url` is the address where staff open Escale (`http://localhost:8080` by default); `-language` sets the administrator's language, `en` (default) or `fr`. The command prints a link, valid 24 hours and usable once, that sets the administrator's password. Running it again gives a new link and voids the previous ones, even one made for another email after a typo. Once an administrator can sign in, the command refuses and every setup link stops working: administrators create the other accounts, each with an invitation link valid 7 days, and can issue a new link to a member who lost their password.

Until the admin app is available, set the password from the link with the API: send the part after `#token=` as the token.

```sh
curl -X POST https://support.example.com/v1/staff/invitations/accept \
  -H 'Content-Type: application/json' \
  -d '{"token": "TOKEN", "password": "a passphrase of 12 characters or more"}'
```

Escale keeps at least one active administrator who can sign in: removing the last one, by a role change or a deactivation, is refused.

## Configuration

Escale reads its configuration from environment variables and checks all of them at startup: a missing or invalid variable stops it with a message that names the variable.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `ESCALE_DATABASE_URL` | Yes | | PostgreSQL connection URL, such as `postgres://escale:PASSWORD@db:5432/escale`. It is never written to the logs. |
| `ESCALE_MASTER_KEY` | Yes | | Key that encrypts the secrets Escale stores: 64 hexadecimal characters, generated with `openssl rand -hex 32`. See [Master key](#master-key). |
| `ESCALE_PREVIOUS_MASTER_KEYS` | No | | Only while replacing the master key: the keys it replaced, comma-separated. |
| `ESCALE_HTTP_ADDR` | No | `:8080` | Address the HTTP server listens on. |
| `ESCALE_METRICS_ADDR` | No | off | Address of the Prometheus metrics listener, such as `127.0.0.1:9090`, on another port than the API. See [Metrics](#metrics). |
| `ESCALE_LOG_LEVEL` | No | `info` | Minimum log level: `debug`, `info`, `warn` or `error`. |

With Docker Compose, set the variables of [`.env.example`](../../.env.example) in `.env` instead; Compose builds `ESCALE_DATABASE_URL` from them.

## Master key

Escale encrypts every secret it stores, such as LLM provider keys and mail server passwords, with AES-256-GCM, under a key derived from `ESCALE_MASTER_KEY`. The database only holds ciphertext, so a copy of the database does not reveal the secrets.

- **Back up the master key apart from the database backups.** Without it, the stored secrets cannot be read and must be entered again; stored next to a backup, it would unlock it.
- **Keep it out of version control**, like the passwords. Escale never writes it to the logs.

To replace the master key, for example when someone who knew it leaves:

1. Generate a new key with `openssl rand -hex 32`.
2. Set the new key as `ESCALE_MASTER_KEY`, and the old one as `ESCALE_PREVIOUS_MASTER_KEYS`.
3. Restart Escale. Before it serves traffic, it re-encrypts every stored secret with the new key, then logs that the previous keys can be removed. With several instances, stop them all before starting them with the new configuration: an instance still on the old key alone cannot read what the new key encrypted.
4. Remove `ESCALE_PREVIOUS_MASTER_KEYS` and restart.
5. Keep the old key as long as the database backups made before the change: restoring one needs it back in `ESCALE_PREVIOUS_MASTER_KEYS`.

Replacing the key also renews the key that signs the staff access tokens, which is derived from it: each signed-in client gets a 401 on its next request and refreshes its tokens, which keeps the member signed in.

Replacing the key does not change the secrets themselves. If the old key may have leaked together with a copy of the database, also replace the secrets at their source, such as the LLM provider keys.

If Escale finds a stored secret encrypted with a key it does not have, it refuses to start and names the variable to set, instead of running with secrets it cannot read.

## Metrics

Escale can export [Prometheus](https://prometheus.io/) metrics: requests by method, route and status with their duration, the database connection pool, memory, CPU and goroutines, and the running version. They are off by default. Set `ESCALE_METRICS_ADDR` to turn them on: Escale then serves `GET /metrics` on that address only, never on the public port.

The metrics endpoint has no authentication, so bind it to a private address, such as `127.0.0.1:9090` or an internal network, never to the Internet. Its labels hold route patterns, never request paths, so the metrics carry no personal data.

With Docker Compose, set `ESCALE_METRICS_ADDR=:9090` in `.env`: a Prometheus server on the same Docker network can then scrape `escale:9090`, and the port stays unpublished on the host.

## Health probes

`GET /healthz` answers 200 while the process runs; `GET /readyz` answers 503 when the database is unreachable. Every response carries an `X-Request-ID` header, also written in the JSON logs.

## Background jobs

Work that does not belong to a request, such as sending emails, building the search index or delivering webhooks, runs as background jobs. They are stored in the `jobs` table of the database, so they survive a restart, and every instance runs them: each job goes to one instance only, and no extra service is needed.

- **Retries.** A job that fails is tried again after 30 seconds, then 1, 2, 4 minutes and so on, up to 1 hour between tries. After its last try (8 by default, about an hour after the first), it is marked as failed and kept, with its last error, for you to inspect. A job that succeeds is deleted.
- **Stops and crashes.** On stop, running jobs get 10 seconds to finish. A job cut short by a crash runs again once its lease ends, at most 6 minutes later.
- **Several instances.** Leases are times, so keep the instances' clocks synchronized, as NTP does by default.

To list the failed jobs:

```sql
SELECT id, kind, attempts, last_error, updated_at FROM jobs WHERE status = 'failed' ORDER BY updated_at DESC;
```

Once the cause is fixed, such as a mail server that refused the connection, run a failed job again with its tries counted from zero:

```sql
UPDATE jobs SET status = 'queued', attempts = 0, run_at = now(), last_error = NULL, updated_at = now() WHERE id = '...';
```

The update fails with a unique violation when the same work is already queued; delete the failed job instead. A job's payload holds IDs only, and the handlers keep personal data out of their errors.

## Using your own PostgreSQL

Escale needs PostgreSQL 16 or later with the [pgvector](https://github.com/pgvector/pgvector) extension. Escale's role needs no superuser rights, but pgvector is not a trusted extension, so a superuser creates it once:

```sql
CREATE ROLE escale LOGIN PASSWORD 'change-me';
CREATE DATABASE escale OWNER escale;
\connect escale
CREATE EXTENSION vector;
```

Escale then creates and upgrades its own tables at startup. When several instances start together, one applies the migrations while the others wait.

To run the binary without Docker, set `ESCALE_DATABASE_URL` to that database and `ESCALE_MASTER_KEY`, then start `escale` (or `make run` from a clone).
