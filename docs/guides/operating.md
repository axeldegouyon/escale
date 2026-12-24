# Operating Escale

## What runs

| Service | Role | Keeps data |
|---|---|---|
| `core` | API, agents, jobs, MCP endpoint | Attachments in `/data`, unless they go to S3 |
| `web` | Static files of the three apps | No |
| `database` | PostgreSQL 17 with the `vector` extension | Everything else |

The Core applies its database migrations when it starts. Its role owns its database but is not a superuser: `deploy/postgres/` creates the extension and the role.

## Configuration

`.env.example` lists every variable. Any `NAME` can also be given as `NAME_FILE`, the path of a file that holds the value, such as a Docker secret in `/run/secrets`. The Core refuses to start when a value is missing or wrong, and names the variable.

Everything else (email, models, theme, privacy, budget) is in the settings of the admin app.

## HTTPS and the reverse proxy

Compose opens the ports on `127.0.0.1` only. Put a reverse proxy that speaks HTTPS in front of the two services, for example with Caddy:

```
support.example.com {
	reverse_proxy 127.0.0.1:8081
}
support-api.example.com {
	reverse_proxy 127.0.0.1:8080 {
		flush_interval -1
	}
}
```

Then set:

| Variable | Value |
|---|---|
| `ESCALE_CORE_URL` | `https://support-api.example.com` |
| `ESCALE_INITIAL_WEB_URL` | `https://support.example.com`, before the first start; later, change it in **Settings → General** |
| `ESCALE_WIDGET_ORIGINS` | The sites that show the widget, separated by spaces |
| `ESCALE_TRUSTED_PROXIES` | `1`, the number of proxies in front of the Core |

- Set `ESCALE_TRUSTED_PROXIES` to the exact number: too low and every client shares one rate limit, too high and a client can choose its own address.
- The proxy must not buffer the answers, or the chat appears all at once. Leave idle connections open for a minute at least.
- To keep the admin app private, restrict `/admin/` in the proxy to your network. The Core still checks every request by itself.

## Health and logs

| Path | Answer |
|---|---|
| `/healthz` | 200 when the process runs |
| `/readyz` | 200 when the database answers, 503 otherwise |

Logs are JSON lines on the standard output. Each request has an ID, which the API also gives in its errors. The logs hold no message, no personal data and no secret.

## Several instances

Run as many `core` containers as you need against the same database: jobs, sessions, live updates and the budget are shared. Two things to know:

- Attachments must be shared: use S3 (`ESCALE_FILES_DRIVER=s3`), or a folder that every instance mounts.
- Rate limits count per instance.

`ESCALE_JOB_CONCURRENCY=0` makes an instance that only answers requests; keep at least one that runs jobs. The connections of all the instances (`ESCALE_DATABASE_POOL` each, 10 by default) must fit in `max_connections` of PostgreSQL.

`npm run test:load` sends 60 requests a second to three instances on one machine, 150 times the average of a million requests a month, and fails above 0.1% of errors.

## Backup and restore

Back up three things, together:

1. The database: `docker compose exec -T database pg_dump -U postgres -Fc escale > escale.dump`
2. The attachments: the `files` volume or the bucket.
3. The master key, **in another place** than the backups. Without it, the secrets and the attachments of a backup cannot be read. With it, whoever has the backup can read them.

To restore into an empty installation, stop the Core, then:

```sh
docker compose exec -T database pg_restore -U postgres -d escale --clean --if-exists < escale.dump
```

A backup also holds the people erased since then. Note the erasures in the audit log before the restore, and ask for them again after it.

## Update

Read the notes of the version, back up, then:

```sh
docker compose pull
docker compose up -d --wait
```

Migrations only go forward. To go back to an older version, restore the backup.

## Change the master key

1. Put the current key in `ESCALE_MASTER_KEY_PREVIOUS` and a new one in `ESCALE_MASTER_KEY`.
2. Restart every instance. The Core seals the secrets and the keys of the attachments again when it starts, and writes how many in its logs.
3. Remove `ESCALE_MASTER_KEY_PREVIOUS` and restart.

Sessions stay open. An action that waited for a confirmation during the change has to be asked for again.

## Personal data

- **Settings → Privacy** sets how long tickets are kept (24 months by default). A job deletes what is older every night at 03:00 UTC.
- A customer's data can be exported or erased from the admin app, or by your app with a key that has the `privacy:manage` scope. The archive of an export is deleted after seven days.
- Keys, tokens, card numbers and bank accounts are removed from what the models receive. The names, emails and orders a conversation is about are sent: check the agreement with your model provider.

## Escale does not

- read a mailbox: emails go out only, and customers answer in the app;
- end HTTPS by itself;
- back itself up.
