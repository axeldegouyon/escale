# Escale documentation

## Guides

| Guide | Content |
| --- | --- |
| [Operations](guides/operations.md) | Run Escale: installation with Docker Compose (Core, Web template, PostgreSQL), configuration, master key and its rotation, health probes, using your own PostgreSQL |
| [API](guides/api.md) | Host developer reference: Core surfaces (API, webhooks, SDK), REST API conventions (errors, validation, limits, pagination, request IDs), authentication, agents, tools and actions |

Developers should start with [CONTRIBUTING.md](../CONTRIBUTING.md) at the root of the repository.

## References

| Reference | Content |
| --- | --- |
| [Backlog](references/backlog.md) | Objective statement (problem, roles, interaction model, success criteria, scope, constraints, data and regulation, decisions) and 63 user stories covering the Core and Web template, with acceptance criteria, security and privacy notes, priority and dependencies |
| [Architecture](references/architecture.md) | Architecture overview, trust boundaries, tool security model (policy pipeline, confirmations, bindings), Escale Core and Web template, template-as-API-client principle, procedures, patterns, technical choices, npm supply chain, package layout, critical flow, story-to-class traceability, feasibility findings |
| [Database](references/database.md) | Data model: how migrations build the database story by story, conventions and their rationale, tables by module, personal data and deletion, design decisions |

## Diagrams

| Diagram | Image | Source |
| --- | --- | --- |
| Architecture | [images/architecture.png](images/architecture.png) | [diagrams/architecture.puml](diagrams/architecture.puml) |
| Logical data model | [images/logical-data-model.png](images/logical-data-model.png) | [diagrams/logical-data-model.puml](diagrams/logical-data-model.puml) |
| Class diagram | [images/class-diagram.png](images/class-diagram.png) | [diagrams/class-diagram.puml](diagrams/class-diagram.puml) |

To render diagrams:

```sh
make diagrams
````

Or:

```sh
plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o ../images/ docs/diagrams/*.puml
```

The size limit is needed because the class diagram is larger than PlantUML's default 4096-pixel cap.
