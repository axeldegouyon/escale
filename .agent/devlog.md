# Devlog

## 2026-12-24 (review)

**Done**

- Review of the whole Core and web template: bugs, coherence, speed and SOLID principles.
- Every value that may differ between two stores is an environment variable, listed in `.env.example`
  and passed by `compose.yaml`. A test compares the code, `.env.example` and `compose.yaml`.
- Settings of the store can be fixed by a variable. The admin app then shows the field as fixed.
- Emails through SMTP or any HTTP service (`ESCALE_EMAIL_DRIVER`).
- Analytics in the web template: Umami, any HTTP service, or none.
- Migration `0011_review.sql`. Guides, architecture, backlog and diagrams updated. `.agent/to-do.md`.

**Findings**

| Severity | Finding | State |
|---|---|---|
| High | A server stopped by a job made it start again without end, and a job longer than five minutes ran twice | Fixed: the lease is renewed while the job runs, and each stop counts as a try. Tested |
| High | An answer of the model cut by the network was taken as complete (Responses API) | Fixed: it fails, then retries or falls back. Tested |
| Medium | A one-time code could be used again while it was valid | Fixed: each step is accepted once. Tested |
| Medium | An email could be sent twice, or shown as failed although it was sent | Fixed: same ID for every try, and what follows the sending cannot fail it. The ID is tested |
| Medium | Merged tickets were never deleted by the retention | Fixed. Tested |
| Medium | A ticket could be merged into a closed one, where nobody can answer | Fixed: refused. Tested |
| Medium | A system message stopped a silent ticket from being solved by itself | Fixed. Tested |
| Medium | The count of repeated calls was never reset, so long conversations went to a person for nothing | Fixed. Tested |
| Low | Reopening a ticket failed when its category was off; changed ratings counted twice; the agent missed the oldest open tickets; some writes were not atomic | Fixed. The first two are tested |
| Low | `compose.yaml` did not pass the sign-in page, the CAPTCHA origins and most of the variables | Fixed. Tested |
| Low | The answers to a wrong password differ once an account is locked, and somebody can keep an account locked for up to an hour | Accepted: it slows a guess of the password |
| Low | Rate limits count per instance | Accepted, documented in the operating guide |

**Decisions**

- A constant stays in the code only when another value would break something: formats, algorithms,
  protection floors, pace of the internal work.
- `LLMProvider` is made of three interfaces, so that each service only knows what it calls.
- Each port with several adapters has one factory, the only place that knows them.
- A variable wins over the admin app. The API refuses to change its field, and names the variable.
- `compose.yaml` names each variable rather than using `env_file`, which would give the Core the
  password of the PostgreSQL administrator.
- The analytics run in the browser and hold no ID, name or text. No script of a third party runs.
- Batches replace the loops of queries: vectors, runs, messages, resources of the data policies.

**Verified**

- Lint, and 211 tests: 191 of the server, 15 of the SDK, 5 of the examples.
- 51 end-to-end tests of the web template on the new images.
- Load test: 2,700 requests at 60 a second on three instances, no failure, 95% within 22 ms.
- A real Umami received the views and the events of the customer app.
- `npm audit`, Semgrep, Trivy, actionlint, hadolint, documentation site.

**Open / next**: see [to-do.md](to-do.md).

## 2026-12-24

**Done**

- The whole v1 of the Core: 63 stories. Server (`core/server`), SDK (`core/sdk`), contract
  (`api/openapi.yaml`, 142 operations), MCP endpoint, ten SQL migrations.
- Examples: demo store, headless client, scripted model, two data policies, load test.
- Images, `compose.yaml`, demo stack (`examples/compose.yaml`), `.env.example`.
- Pipelines: `ci.yml` (lint, test, audit, build, install on a new machine, docs) and `release.yml`
  (image and SDK, on a tag).
- Site of the documentation with TypeDoc: guides, references, API of the SDK.
- Guides: quick start, host integration, tools, operating, development.
- Architecture, backlog and diagrams corrected to say what the code does.

**Decisions**

- npm replaces pnpm: `min-release-age`, `strict-allow-scripts`, `allow-git` and `allow-remote` cover
  the rules of US-01, and `scripts/check-supply-chain.ts` keeps them there.
- The web template lives in its own repository, `../escale-web-template/`.
- TypeScript stays on 5.9.3.
- An API key only sees the built-in tools that read; running the support is the work of a person.
- Drafting tools never publish: they save a draft and give the link of its review screen.
- The test bench shows each request as sent, with the credential and the assertion masked.
- The rules of a procedure hold even when the model follows another procedure or none.
- Arguments of a finished action are deleted, so its card only says what was done.
- Vector search is an exact scan: enough for the documents of one support team, no index to tune.
- Data model: price columns on `llm_task_models`, `simulation_cases.customer`,
  `knowledge_documents` unique on `(external_ref, language)`, `schema_migrations`.
- Added packages: `ajv-formats` and `yaml` at run time; `prettier`, `eslint`, `typescript-eslint`,
  `typedoc` for development.

**Security review**

| Severity | Finding | State |
|---|---|---|
| High | With a policy that lets customers write the column that says who owns a row, a customer could give a row to another one | Fixed: the row is read again within the scope after the change, and the change is undone. Tested |
| Medium | The source address of a document accepted `javascript:` | Fixed in the contract and in the page. Tested |
| Medium | Vulnerable system packages in the base image | Fixed: newer base image; Trivy finds nothing high or critical with a fix |
| Low | Two moderate advisories in `minimatch`, through `typedoc`: development only | Accepted until `typedoc` updates it |
| Low | A link with a valid host token signs in whoever opens it (login CSRF) | Accepted: the token lives a minute, and leaves the address at once |
| Low | Rate limits count per instance | Accepted, documented in the operating guide |

Semgrep: no finding left; one false positive silenced in `ticket-repository.ts`, with its reason.

**Verified**

- `npm run lint`, and 198 tests: 178 of the server, 15 of the SDK, 5 of the examples.
- Load test: 2,700 requests at 60 a second on three instances, no failure, 95% within 21 ms.
- The demo stack starts from the images, and the end-to-end tests of the web template pass on it.
- A new master key opens every stored secret and the attachments.
- actionlint, hadolint, Semgrep, Trivy, `npm audit`.

**Open / next**

1. Nothing has run on GitHub: the workflows are only checked by actionlint.
2. No real model was called: the tests and the demo use a scripted one. Run the simulations with the
   chosen model before real customers use it.
3. Real SMTP, S3, ClamAV and CAPTCHA services were not reached, only stand-ins.
4. GitHub settings: Pages from GitHub Actions, the `release` environment, npm trusted publishing.
5. Once `@escale/sdk` is on npm, the web template can drop its `vendor/` copy.
6. No licence is chosen.
