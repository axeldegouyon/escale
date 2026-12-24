# Escale documentation

## Guides

| Guide | Content |
| --- | --- |
| [Quick start](guides/quick-start.md) | Start Escale on one machine, with a demo store or with your own app |
| [Host integration](guides/host-integration.md) | Widget, signed-in customers, client tools, SDK, API keys, webhooks, MCP |
| [Tools](guides/tools.md) | Connect an API or a database, the checks of each call, procedures |
| [Operating Escale](guides/operating.md) | HTTPS, health, several instances, backups, updates, master key |
| [Developing Escale](guides/development.md) | Run it from the sources, checks, tests, conventions, releases |

## References

| Reference | Content |
| --- | --- |
| [Backlog](references/Backlog.md) | What Escale does, and 63 user stories covering the Core and Web template, with acceptance criteria, technical and security notes, priority and dependencies |
| [Architecture](references/Architecture.md) | Languages and users, actors and how they communicate, trust boundaries and their controls, modules and their classes, packages, patterns, file structure |
| [Database](references/Database.md) | Data model: tables by module, personal data and its deletion, access rights, conventions and their reasons |

## Diagrams

| Diagram | Image | Source |
| --- | --- | --- |
| Architecture | [images/architecture.png](images/architecture.png) | [diagrams/architecture.puml](diagrams/architecture.puml) |
| Logical data model | [images/logical-data-model.png](images/logical-data-model.png) | [diagrams/logical-data-model.puml](diagrams/logical-data-model.puml) |
| Class diagram | [images/class-diagram.png](images/class-diagram.png) | [diagrams/class-diagram.puml](diagrams/class-diagram.puml) |

Render diagrams with:

```sh
plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o ../images/ docs/diagrams/*.puml
```

The size limit is needed because the class diagram is larger than PlantUML's default 4096-pixel cap.
