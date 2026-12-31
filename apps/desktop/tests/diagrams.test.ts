// The diagrams' pages (main/diagrams.ts) and what is said beside a drawing (renderer/diagram/).

import { describe, expect, it } from "vitest";

import { allowed } from "../src/main/agentd";
import {
  addressOf,
  asDiagramRef,
  type DiagramRef,
  dressed,
  exportName,
  isDiagramAddress,
  pageRoute,
  policy,
  refOfAddress,
  servePage,
} from "../src/main/diagrams";
import {
  aboutOf,
  basesOf,
  choicesOf,
  countsOf,
  type Diagram,
  entriesOf,
  frameAddress,
  legendOf,
  linkAsked,
  newest,
} from "../src/renderer/diagram/diagrams";

const CHAT: DiagramRef = { kind: "chat", owner: "lead-1a2b", name: "plan" };
const part = (id: string, change: Diagram["parts"][number]["change"], group: string | null = null) => ({
  id,
  label: id.toUpperCase(),
  sublabel: `src/${id}.ts`,
  detail: null as string | null,
  change,
  group,
});
const link = (label: string | null, change: Diagram["links"][number]["change"]) => ({
  from: "A",
  to: "B",
  from_group: "web",
  to_group: "api",
  label,
  detail: null as string | null,
  change,
});
const diagram = (over: Partial<Diagram> = {}): Diagram => ({
  name: "plan",
  title: "Codes",
  file: ".agents/tasks/x/plan.json",
  drawn_at: "2026-01-01T10:00:00+00:00",
  parts: [],
  links: [],
  ...over,
});

describe("the pages", () => {
  it("are named by an address, whatever the names hold", () => {
    for (const ref of [CHAT, { kind: "map", owner: "My app/é?", name: "a#b" } as const]) {
      expect(refOfAddress(addressOf(ref))).toEqual(ref);
      expect(refOfAddress(frameAddress(ref, true, "2026"))).toEqual(ref);
      expect(isDiagramAddress(frameAddress(ref, true, null))).toBe(true);
    }
    expect(frameAddress(CHAT, true, null)).toContain("theme=dark");
    expect(pageRoute(CHAT)).toBe("/api/agents/lead-1a2b/diagrams/plan");
    expect(pageRoute({ kind: "map", owner: "a/b", name: ".." })).toBe("/api/projects/a%2Fb/map/..");
  });

  it("take nothing else for a diagram", () => {
    for (const address of ["diagram://other/chat/a/b", "diagram://page/chat/a", "diagram://page/file/a/b", "diagram://page/chat/a/b/c"]) {
      expect(() => refOfAddress(address)).toThrow();
    }
    for (const value of [null, "plan", { kind: "chat", owner: "a" }, { ...CHAT, name: 3 }]) {
      expect(() => asDiagramRef(value)).toThrow("Not a diagram.");
    }
    expect(isDiagramAddress("https://example.com/diagram://page/")).toBe(false);
  });

  it("are served with a policy that lets nothing out", async () => {
    const deps = { page: async () => "/the/page.html", read: async () => "<html><head><title>x</title></head></html>" };
    const response = await servePage(addressOf(CHAT), deps, true);
    const said = response.headers.get("content-security-policy") ?? "";
    expect(said).toBe(policy(true));
    expect(said).toContain("sandbox allow-scripts;");
    expect(said).toContain("default-src 'none'");
    expect(said).not.toMatch(/connect-src|https?:|allow-(same-origin|popups|top)/);
    expect(await response.text()).toContain("diagramLink");
    expect(policy(false)).not.toContain("sandbox");
  });

  it("answer nothing when the service has no page", async () => {
    const deps = { page: () => Promise.reject(new Error("no")), read: async () => "x" };
    const response = await servePage(addressOf(CHAT), deps, true);
    expect([response.status, await response.text()]).toEqual([404, ""]);
  });

  it("get the app's look in their own head only", () => {
    const html = dressed('<html><head lang="en"><script>"<head>"</script></head>');
    expect(html.match(/diagramLink/g)).toHaveLength(1);
    expect(html.indexOf("<style>")).toBeLessThan(html.indexOf('"<head>"'));
  });

  it("are for the main process: the renderer lists diagrams and never asks for a file", () => {
    expect(allowed("GET", "/api/agents/lead-1a2b/diagrams")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/map")).toBe(true);
    expect(allowed("GET", "/api/agents/lead-1a2b/diagrams/plan")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/map/architecture")).toBe(false);
  });

  it("are saved under a name a file can have", () => {
    expect(exportName("Codes at checkout", "png")).toBe("Codes at checkout.png");
    expect(exportName("../a/b: c?\n", "pdf")).toBe("a b c.pdf");
    expect(exportName(" / ", "pdf")).toBe("diagram.pdf");
  });
});

describe("beside a drawing", () => {
  it("lists what is new, then what changes, then what goes, with the named links", () => {
    const shown = diagram({
      parts: [part("a", "modified", "web"), part("b", "added", "api"), part("c", "unchanged"), part("d", "removed"), part("e", null)],
      links: [link("GET /codes", "added"), link(null, "added"), link("old", "unchanged")],
    });
    expect(entriesOf(shown).map(({ change, label, about }) => [change, label, about])).toEqual([
      ["added", "B", "api · src/b.ts"],
      ["added", "GET /codes", "web → api"],
      ["modified", "A", "web · src/a.ts"],
      ["removed", "D", "src/d.ts"],
    ]);
    expect(legendOf(shown).map(([, word]) => word)).toEqual(["new", "changed", "removed", "unchanged"]);
    expect(countsOf(shown)).toBe("2 repos · 5 parts · 3 links");
  });

  it("says how many lines of a part changed, where that is known", () => {
    const parts = [{ ...part("a", "added"), lines: 41 }, { ...part("b", "added"), lines: 1 }, { ...part("c", "added"), lines: null }];
    expect(entriesOf(diagram({ parts })).map(({ about }) => about)).toEqual(["src/a.ts · 41 lines", "src/b.ts · 1 line", "src/c.ts"]);
  });

  it("has no legend where nothing changes", () => {
    expect(legendOf(diagram({ parts: [part("a", "unchanged"), part("b", null)] }))).toEqual([]);
  });

  it("offers the plan and what changed, then the others by their titles", () => {
    const other = diagram({ name: "login", title: "How login works", drawn_at: "2026-01-02" });
    expect(choicesOf([other]).map(({ text }) => text)).toEqual(["How login works"]);
    expect(choicesOf([diagram(), other]).map(({ text, diagram }) => [text, diagram !== null])).toEqual([
      ["Plan", true],
      ["What changed", false],
      ["How login works", true],
    ]);
    expect(newest([diagram(), other])?.name).toBe("login");
    expect(aboutOf(diagram({ name: "delta" }), "develop")).toContain("before (develop) and after");
    const base = (name: string, commit: string, branch = "develop") => ({ name, branch, commit });
    const about = (...bases: ReturnType<typeof base>[]) => aboutOf(diagram({ name: "delta", bases }), "main");
    expect(about(base("api", "7a1c2e0"))).toContain("before (develop at 7a1c2e0) and after");
    expect(about(base("api", "7a1c2e0"), base("web", "4e9d0b3"))).toContain("before (develop) and after");
    expect(about(base("api", "7a1c2e0"), base("web", "4e9d0b3", "next"))).toContain("before (develop and next) and after");
    const both = diagram({ bases: [base("api", "7a1c2e0"), base("web", "4e9d0b3")] });
    expect(basesOf(both)).toBe("api: develop at 7a1c2e0\nweb: develop at 4e9d0b3");
    expect(basesOf(diagram())).toBeUndefined();
    expect(about()).toContain("before (main) and after");
    expect(aboutOf(other, null)).toBe("How login works");
  });

  it("takes only a web address from a page", () => {
    expect(linkAsked({ diagramLink: "https://example.com/a" })).toBe("https://example.com/a");
    for (const data of [null, "https://example.com", { diagramLink: 1 }, { diagramLink: "file:///etc/hosts" }, { diagramLink: "javascript:1" }, { diagramLink: "/a" }]) {
      expect(linkAsked(data)).toBeNull();
    }
  });
});
