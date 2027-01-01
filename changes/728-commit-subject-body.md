### Changed

- Agents write a commit as a subject of at most 72 characters, a blank line and a body that says
  why. On Claude Code, an agent whose subject is longer is told so and can reword it
  ([commit messages](docs/concepts.md#commit-messages)).
- Source control's commit box has a line for the subject and a field for an optional body, and a
  commit's details in the graph show its body as Markdown
  ([apps/desktop](apps/desktop/README.md#source-control)).
