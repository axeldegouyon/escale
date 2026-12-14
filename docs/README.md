# Escale documentation

## Guides

| Guide | Content |
| --- | --- |
| [Operations](guides/operations.md) | Install with Docker Compose, configure, rotate the master key, read metrics and health probes, use your own PostgreSQL |
| [API](guides/api.md) | Errors, validation, limits, pagination, request IDs |

## References

| Reference | Content |
| --- | --- |
| [Backlog](references/backlog.md) | Objective statement (problem, roles, interaction model, success criteria, scope, constraints, data and regulation, decisions) and 51 user stories with acceptance criteria, security and privacy notes, priority and dependencies |
| [Architecture](references/architecture.md) | Overview, web apps as ordinary API clients, patterns and their reasons, technical choices, package layout, critical flow, story-to-class traceability, feasibility findings |
| [Database](references/database.md) | Logical data model: migrations story by story, conventions, tables by module, personal data and its deletion, decisions |

## Diagrams

| Diagram | Image | Source |
| --- | --- | --- |
| Class diagram | [images/class-diagram.png](images/class-diagram.png) | [diagrams/class-diagram.puml](diagrams/class-diagram.puml) |
| Logical data model | [images/logical-data-model.png](images/logical-data-model.png) | [diagrams/logical-data-model.puml](diagrams/logical-data-model.puml) |
| Sequence chat to ticket | [images/sequence-chat-to-ticket.png](images/sequence-chat-to-ticket.png) | [diagrams/sequence-chat-to-ticket.puml](diagrams/sequence-chat-to-ticket.puml) |

To render diagrams:

```sh
make diagrams
```

Or:

```sh
plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o docs/images/ docs/diagrams/*.puml
```

The size limit is needed because the class diagram is larger than PlantUML's default 4096-pixel cap.
