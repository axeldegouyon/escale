# Quick start

This guide starts Escale on one machine, first with a demo store, then for your own app.

You need Docker with Compose, and `openssl`. Until the images are published, clone both repositories next to each other: Compose then builds them.

```sh
git clone https://github.com/axeldegouyon/escale.git
git clone https://github.com/axeldegouyon/escale-web-template.git
cd escale
cp .env.example .env
```

Fill the three required values of `.env`:

| Variable | Command |
|---|---|
| `ESCALE_MASTER_KEY` | `openssl rand -base64 32` |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `ESCALE_DATABASE_PASSWORD` | `openssl rand -hex 24` |

## Try the demo store

The demo store has two customers, a few orders, and a scripted model that stands in for a language model. It costs nothing and sends nothing outside of your machine. Its passwords are public: keep it on your own machine.

```sh
export COMPOSE_FILE=compose.yaml:examples/compose.yaml
docker compose up -d --build --wait
docker compose run --rm setup "$(docker compose exec core node src/cli.ts setup-link)"
```

The last command prints the address and the password of the admin app. Then:

1. Open <http://localhost:8090>, choose **Alice**, and open the chat in the corner.
2. Write `Where is my order S-1001?`: the agent reads the order.
3. Write `Send order S-1001 to 7 quai Rambaud, Lyon`: the agent proposes the change, and nothing happens until you confirm.
4. Write `Refund order S-1002`: a person of the team has to approve it, in **Approvals** of the admin app at <http://localhost:8081/admin/>.

The same conversation works in a terminal, with the SDK alone:

```sh
docker compose run --rm headless
```

The scripted model only knows a few sentences. To use a real one, set these variables in `.env` before the setup:

| Variable | Example |
|---|---|
| `DEMO_MODEL_KIND` | `openai` (any OpenAI-compatible server) or `anthropic` |
| `DEMO_MODEL_URL` | `https://api.anthropic.com` |
| `DEMO_MODEL_KEY` | The API key |
| `DEMO_MODEL_NAME` | The name of the model |

`docker compose down -v` stops the demo and deletes its data.

## Start with your own app

```sh
unset COMPOSE_FILE
docker compose up -d --wait
docker compose exec core node src/cli.ts setup-link
```

Open the link to create the first administrator. It works once. The admin app then lists what is left to set up:

1. **Settings → Models**: connect a provider and choose a model for the `agent`, `guard` and `summary` tasks. The `embedding` task is optional: without it, the knowledge is searched by words only.
2. **Knowledge**: write or import the first documents.
3. **Connectors**: connect the API or the database of your app, then its tools. See [Tools](tools.md).
4. **Settings → Host app**: share a secret, so that your app signs its customers in. See [Host integration](host-integration.md).
5. **Agents**: choose the tools, the documents and the procedures of each agent, run the simulations, then publish.

Before real customers use it, read [Operating Escale](operating.md): HTTPS, backups and updates.
