---
description: Produce an unambiguous SYSTEM_DESIGN.md by first checking requirements and asking clarifying questions
argument-hint: "[requirements-path]"
---

Resolve the requirements path: use the user's first argument, or default to `docs/requirements.md`.

1. Read the requirements file. If it does not exist, ask the user to create it and stop.
2. Run the analyzer: `npx tsx .pi/tools/design-analyzer.ts --json <requirements-path>`.
3. Parse the JSON output.
4. If `ok` is `false`, print a clear header such as:

   ```
   The requirements document has ambiguities. Please answer the following questions before I write SYSTEM_DESIGN.md:
   ```

   Then print the analyzer's report. Stop and wait for the user's answers. Do not write `docs/SYSTEM_DESIGN.md` yet.
5. If `ok` is `true`, read the requirements in full, then write `docs/SYSTEM_DESIGN.md` (relative to the project root).

The design document must be unambiguous. Include at least these sections:

- `# System Design`
- `## Context`
- `## Goals and Non-Goals`
- `## Functional Requirements`
- `## Non-Functional Requirements`
- `## Architecture` (components, interfaces, data flow)
- `## Data Model` (if applicable)
- `## Error Handling and Edge Cases`
- `## Testing Strategy`
- `## Traceability Matrix` (map each requirement to design elements)
- `## Open Questions` (empty if none remain)

Every design decision must be justified and traceable to a requirement. Do not introduce scope not in requirements. Do not write the design doc until the analyzer says it is safe to proceed. You must ask clarifying questions before writing the design doc.

After writing the design doc, report success and summarize the design in a few sentences.
