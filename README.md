<div align="center">

# Escale

**The self-hosted support engine that answers first.**

A chatbot answers your customers instantly from your knowledge base,<br>
real problems become tracked tickets, and announcements keep everyone informed.

[![CI](https://github.com/axeldegouyon/escale/actions/workflows/ci.yml/badge.svg)](https://github.com/axeldegouyon/escale/actions/workflows/ci.yml)
[![Go version](https://img.shields.io/github/go-mod/go-version/axeldegouyon/escale)](go.mod)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Quick start](#quick-start) · [Documentation](#documentation) · [Contributing](CONTRIBUTING.md)

</div>

> [!IMPORTANT]
> Escale is in early development and not ready for production. The features below are being built story by story, in the order of the [backlog](docs/backlog.md).

## Why Escale

Small SaaS teams need support that answers most questions at once and handles real problems reliably, without a heavy helpdesk or a price per agent. Open-source helpdesks are often heavy to run, or keep SLAs, audit logs and AI in paid editions.

Escale puts an AI assistant first, keeps tickets and announcements in the same place, and gives developers everything they need to build their own front end. It is MIT-licensed and runs as one container next to PostgreSQL.

## Features

- 💬 **Assistant chat**: instant, streamed answers from your knowledge base, with their sources, clearly labelled as AI. When it cannot answer reliably, it says so.
- 🎫 **Tickets**: opened by signed-in customers, or proposed by the assistant when it detects an important problem, with files, replies, close and reopen.
- 📣 **Announcements**: incidents and news on a public page and as a banner.
- ✉️ **Email**: reply notifications, alerts for agents, and replies by email.
- 🤖 **Bring your own LLM**: any OpenAI-compatible or Anthropic-compatible provider, chosen per task, with a fallback and a budget cap.
- 🧩 **Headless by design**: a REST API described by OpenAPI, a typed JavaScript SDK and signed webhooks.
- 🔒 **Privacy built in**: minimal personal data, encrypted secrets and files, GDPR export and erasure.
- 🌍 **Yours to brand**: Multilingual, light and dark modes, your logo and colours.

## Quick start

You need Docker with Compose v2, on a server with at least 1 vCPU and 1 GB of RAM.

```sh
git clone https://github.com/axeldegouyon/escale.git
cd escale
cp .env.example .env   # then set the passwords and the master key it lists
docker compose up -d --build --wait
```

Escale serves on `http://127.0.0.1:8080`. The [operations guide](docs/operations.md) covers the first administrator, the configuration, TLS, backups of the master key and metrics.

## Documentation

| Guide | For |
| --- | --- |
| [Running Escale](docs/operations.md) | Installing, configuring and maintaining a server |
| [API](docs/api.md) | Building on Escale's REST API |
| [Design documents](docs/README.md) | The objective, the backlog, the architecture and the data model |
| [Contributing](CONTRIBUTING.md) | Setting up a development environment and opening a pull request |

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License

Escale is released under the [MIT License](LICENSE).
