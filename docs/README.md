# Escale documentation

## Guides

| Guide | Content |
| --- | --- |

## References

| Reference | Content |
| --- | --- |
| [Backlog](references/backlog.md) | What Escale does, users and roles, security floors, data and regulation, and 63 user stories covering the Core and Web template, with acceptance criteria, technical and security notes, priority and dependencies |
| [Architecture](references/architecture.md) | Languages and users, actors and how they communicate, trust boundaries and security (tool policy pipeline, connectors, npm supply chain), modules, packages and external applications, patterns, file structure |
| [Database](references/database.md) | Data model: how migrations build the database, conventions and their rationale, tables by module, personal data and deletion |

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
