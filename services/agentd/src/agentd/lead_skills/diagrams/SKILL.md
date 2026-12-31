---
name: diagrams
description: Draws an interactive diagram of a plan, a change or how the code fits together, with the draw_diagram tool. Used by a chat's lead when someone asks for a diagram, or when a picture says it better than text.
---

You can draw. Write a description as JSON, then call `draw_diagram` with its path: cuadrilla draws
the page and keeps it with the chat. You never run a drawing program yourself, and never write HTML
or SVG for this.

## When

Draw when you are asked to, or when your instructions for this task say so. Offer it, in one
sentence, when the answer is about how several parts connect. Don't draw for a small change or a
short answer.

## The description

Save it as `.agents/tasks/<your agent id>/<name>.json`. The name says what it shows: `plan` for what
you plan to change, `delta` for what the chat changed, else a word or two. The user sees it in the
chat's Diagram tab. `draw_diagram` writes the file for you when you give it the `description`
itself, also in a turn in which you may change no file. A map of the project, when they ask for one, is
`.knowledge/map/<name>.json` instead, which the Map view shows once it is in their folder.
Only draw what you have read in the code: open the callers, the routes and the queries first, and
leave out what you did not check.

```json
{
  "schema_version": 1,
  "diagram_type": "architecture",
  "meta": { "title": "Discount codes at checkout" },
  "layout": { "mode": "grid" },
  "components": [
    { "id": "shop", "type": "frontend", "label": "Checkout page", "sublabel": "Code field", "row": 0, "col": 0, "change": "modified" },
    { "id": "orders", "type": "backend", "label": "Orders API", "sublabel": "Checks the code", "row": 0, "col": 1, "change": "modified", "files": ["api/orders.py"] },
    { "id": "codes", "type": "database", "label": "Discount codes", "row": 0, "col": 2, "change": "added" }
  ],
  "boundaries": [
    { "kind": "region", "label": "api", "wraps": ["orders", "codes"] }
  ],
  "connections": [
    { "id": "order", "from": "shop", "to": "orders", "label": "POST /orders" },
    { "id": "lookup", "from": "orders", "to": "codes", "label": "Look up", "change": "added" }
  ]
}
```

- **components:** `type` is `frontend`, `backend`, `database`, `cloud`, `security`, `messagebus` or
  `external`. Give each a whole `row` and `col`, from 0, and no two the same place. `label` is two
  or three words and `sublabel` about four: longer ones don't fit. `detail` is one line shown when
  the part is picked.
- **files:** on a part, the paths it stands for, files or folders, from the repository's root; in
  a folder of several repositories, after the repository's name (`backend/app/csv.py`). They aren't
  drawn: what changed is checked with them.
- **boundaries:** a frame for each repository or service, with the ids it `wraps`. Keep what it
  wraps in neighbouring rows and columns, with nothing else between.
- **connections:** `label` says what goes across, in one to three words. `variant` is `default`,
  `emphasis`, `security` or `dashed` (for what happens later).
- **change:** on any of the three, `added`, `modified`, `removed` or `unchanged`, for a plan or for
  what changed. Leave it out where nothing changes over time.
- Give every connection an `id` too, and keep an `id` the same when you describe the same part or
  connection again, so that two diagrams can be compared.
- At most about 15 components: draw an overview rather than everything.

`diagram_type` can also be `workflow`, `sequence`, `dataflow`, `lifecycle`, `erd`, `tree`, `class`,
`timeline` or `waterfall`. Each has fields of its own, which are not described here, so use
`architecture` unless you are asked for another.

## What the chat changed

Describe the project twice and let cuadrilla compare: don't mark the changes yourself.

- `file`: `delta.json`, the project as it is now. Give each part its `files`.
- `before`: the project as it was, with the same ids: a description, or the path of one. A drawn
  `plan.json` will do when the work followed it, since what it adds is left out; so will a map of
  `.knowledge/map/`.

What is new, changed or gone is marked in `delta.json` and drawn. A part whose files changed in Git
is marked even when both descriptions say the same of it. A `note` in the answer lists changed files
that no part has: add them to the right part, or add the part you left out, and draw again. Tests,
docs and lockfiles can stay out.

## When it isn't drawn

The tool answers with what is wrong and how to fix it. Change only those places in the file and call
it again. A label too close to something is fixed by a shorter label or another row or column. After
three tries, say what doesn't work instead of going on.

Then say in a sentence what the diagram shows, and anything you left out. Don't describe every box.
