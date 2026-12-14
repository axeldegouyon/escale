# Escale documentation

## Guides

| Path | Content |
| --- | --- |
| [guides/operations.md](guides/operations.md) | Running Escale: installation with Docker Compose, configuration, master key and its rotation, metrics, health probes, using your own PostgreSQL |
| [guides/api.md](guides/api.md) | The REST API's conventions: errors, validation, limits, pagination, request IDs |

Developers start with [CONTRIBUTING.md](../CONTRIBUTING.md) at the root of the repository.

## References

What to build, in what order, and how it is structured. These documents are the shared reference during development. When the code has to diverge from them, the matching document is updated in the same change.

| Path | Content |
| --- | --- |
| [references/backlog.md](references/backlog.md) | Objective statement (problem, roles, interaction model, success criteria, scope, constraints, data and regulation, decisions) and the 51 user stories with acceptance criteria, security and privacy notes, priority and dependencies |
| [references/architecture.md](references/architecture.md) | Architecture overview, the rule that Escale's own web apps are ordinary API clients, patterns and their reasons, technical choices, package layout, critical flow, story-to-class traceability, feasibility findings |
| [references/database.md](references/database.md) | Data model: how the migrations build the database story by story, conventions and their reasons, tables by module, where personal data lives and when it is deleted, decisions |

## Diagrams

| Path | Content |
| --- | --- |
| [diagrams/logical-data-model.puml](diagrams/logical-data-model.puml) | Logical data model: entities, attributes, keys and relationships, grouped by module |
| [diagrams/class-diagram.puml](diagrams/class-diagram.puml) | UML class diagram: clients, layers, ports, adapters, patterns, trust boundaries |
| [diagrams/sequence-chat-to-ticket.puml](diagrams/sequence-chat-to-ticket.puml) | Sequence diagram of the critical flow: sign-in, chat answer, ticket from chat, reply email |

```sh
make diagrams
# or: plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o ../images docs/diagrams/*.puml
```

The size limit is needed because the class diagram is larger than PlantUML's default 4096-pixel cap.
