# Devlog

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
