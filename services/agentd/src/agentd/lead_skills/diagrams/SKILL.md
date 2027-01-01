---
name: diagrams
description: Draws an interactive diagram of a plan, a change or how the code fits together, with the draw_diagram tool, and the project's map with draw_map. Used by a chat's lead when someone asks for a diagram or the map, or when a picture says it better than text.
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
itself, also in a turn in which you may change no file. A map of the
whole project is drawn another way: see *The project map*.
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
## The project map

The map shows every repository of the project and how they connect. The user sees it in the Map
view, and every lead reads it. When you are asked to draw it, or to bring it up to date:

1. Read the code: each repository's entry points, routes, pages and stores, and above all the calls
   from one repository to another. Read it at its work branch, at the commit you are told, if any.
2. Write each view as `.agents/notes/map/<view>.json` in your working directory, in the form above. These
   notes are yours to write also where you may change no other file. The first view is
   `architecture`: the parts, one frame for each repository with the repository's name as its `label`,
   and the links between them. Add at most three more, only where they help, each about one thing that
   crosses repositories: a request (`request-export`) or some data (`data-invoices`).
3. Give each component a `source`: the one file that says most about it, as a path from the
   project's folder (`app/routers/orders.py`; with several repositories, `api/app/routers/orders.py`).
   Every `frontend` and `backend` part needs one. A store or an outside service has one only where a
   file defines it. Leave `change` out, and fill in `detail`: a sentence on what the part does.
4. Name a link between repositories by what goes across, as the code has it: `GET /orders`.
5. Call `draw_map` with the path of each file. It checks that the files are in the code, draws the
   view and saves it in the project's `.knowledge/map/`, where you never write yourself.

To bring a map up to date, start from the views that are there, read what changed since, and keep the
`id` of every part that stays. Draw every view again, also one that didn't change, so that all are
as of the same commits.

## When it isn't drawn

The tool answers with what is wrong and how to fix it. Change only those places in the file and call
it again. A label too close to something is fixed by a shorter label or another row or column. After
three tries, say what doesn't work instead of going on.

Then say in a sentence what the diagram shows, and anything you left out. Don't describe every box.
