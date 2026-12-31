# ADR 0040: diagrams are shown as pages that can reach nothing

**Status:** accepted, 2026-12-31; extends [ADR 0035](0035-codebase-agent.md)

## Context

The Diagrams capability draws a description as one HTML page with scripts of its own (#788). The app
shows it in a chat's Diagram tab and in the Map view (#789). An agent wrote the description, or, for the
map, whoever wrote the repository you opened, so the page is not to be trusted. The app's own window
allows no inline script, and its scripts can reach your files and the service.

## Options

1. **A native view over the window,** as the Preview's. It covers menus and dialogs, and has to follow
   the layout.
2. **The page's SVG, in the app's own page.** No scripts, so nothing traces a box, and markup from
   outside is in the app's own document.
3. **A frame with an address and a policy of its own.**

## Decision

- **A frame with `sandbox="allow-scripts"`,** which loads `diagram://page/<chat or map>/<whose>/<name>`.
  Only the app's windows know the scheme. The main process asks the service which file that is, so the
  renderer never names one.
- **The policy lets a page run its scripts and show what it holds.** No request, form, window or
  navigation gets out, and it can't read the app. The service writes the same policy into each page as
  it is drawn, so it also holds when you open one in your browser.
- **A link asks first.** The page tells the app its address, the app shows it, and your browser opens it
  only if you say so. Only `http` and `https`.
- **Exports run in a hidden window** with a session that reaches no network: the page's own PNG export,
  and for PDF, which it lacks, the page printed.
- **Diagram and Map show once there is something to show.** The tab is there once the chat's lead drew,
  and Map joins the left bar once the project has a map. The command palette always opens Map.
- **Showing a map installs nothing.** Its page is drawn when you open it, only while Diagrams is on.

## Consequences

- The drawing looks as its program draws it, in the app's colours, and not exactly as screens 57 and 58.
- A page that leads itself elsewhere shows an error in its frame until it is opened again.
- What an exported picture shows is up to the page, as what the frame shows is: a page that means harm can
  save a picture of something else, under the name and in the folder you chose, and nothing more.
- A new version of the program has to keep what the app relies on: `?embed`, `?theme`, its PNG button and
  the class names of its drawing (`src/main/diagrams.ts`, `src/main/diagramExport.ts`).
