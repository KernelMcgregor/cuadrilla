### Changed

- The desktop app's workflow editor matches its design: the steps on a canvas with gates,
  sub-agents, loops and the end as drawn, and an inspector made for the step you pick. The Form view
  is gone; the inspector and the YAML hold all it did
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)).
- A chat on a workflow other than Default shows its run over the conversation: a card per step with
  its agent, the agents it started, the checklist of the one at work and what the end will do, and
  **Edit workflow** in its header.
