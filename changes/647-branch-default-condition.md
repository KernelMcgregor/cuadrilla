### Fixed

- A branch added in the workflow editor, or a case drawn on its canvas, starts on a condition a
  chat can run: the result of the step before it, else `no_new_dependencies`, instead of
  `checks_pass`, which a chat refuses in a branch. The editor's check now also says why a chat
  would not start on a workflow, without stopping the save
  ([apps/desktop](apps/desktop/README.md#the-workflows-panel)).
