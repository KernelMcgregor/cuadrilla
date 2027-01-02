// The IDE's way to agentd. The renderer can't fetch it itself (its CSP, and agentd's LocalOnly
// check of the Origin), so the main process calls the few routes the IDE uses on its behalf,
// and reads the live state (`/api/live`) for every window. Fetch and sleep are injected, so
// the tests run without a service.

import { type DiagramRef, pageRoute } from "./diagrams";
import type { RunCommand } from "./terminals";

export interface AgentdDeps {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export type Method = "GET" | "POST";

/** What agentd pushes of a chat (web/live.py): `record`, `{entries, more}` when the stream
 *  opens and then `{entries}`, the new and changed ones; and `checklists`, `{checklists}`. */
export interface ChatPush {
  event: "record" | "checklists";
  data: Record<string, unknown>;
}

// An agent id is `<slug>-<4 hex>` (agentd's `create_agent`); anything else is refused here.
const AGENT = "[A-Za-z0-9][A-Za-z0-9._-]*";
// A query string as URLSearchParams writes it.
const QUERY = "(\\?[A-Za-z0-9=&%+._~-]*)?";
// A project's name as encodeURIComponent writes it.
const PROJECT = "[A-Za-z0-9%._~!*'()-]+";
const ROUTES: [Method, RegExp][] = [
  ["GET", /^\/api\/state$/],
  ["GET", /^\/api\/ledger$/],
  ["POST", /^\/api\/ledger\/limit$/],
  ["GET", /^\/api\/usage\?since=\d{4}-\d{2}-\d{2}$/],
  ["POST", /^\/api\/budgets(\/remove)?$/],
  ["GET", /^\/api\/overnight$/],
  ["POST", /^\/api\/overnight(\/seen)?$/],
  ["GET", /^\/api\/cost\?by=model(&since=\d{4}-\d{2}-\d{2})?$/],
  ["GET", new RegExp(`^/api/memory${QUERY}$`)],
  ["POST", /^\/api\/memory\/(add|edit|validate|move|delete)$/],
  ["GET", new RegExp(`^/api/inventory(/skill|/instruction)?${QUERY}$`)],
  ["POST", /^\/api\/inventory\/skill\/(save|copy)$/],
  ["GET", /^\/api\/diagrams$/],
  ["POST", /^\/api\/diagrams$/],
  // The pages' files are for the main process alone (diagramPage).
  ["GET", new RegExp(`^/api/agents/${AGENT}/diagrams$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/map$`)],
  ["GET", new RegExp(`^/api/automation${QUERY}$`)],
  ["POST", /^\/api\/automation$/],
  ["GET", new RegExp(`^/api/workflows${QUERY}$`)],
  ["GET", /^\/api\/workflows\/schema$/],
  ["POST", /^\/api\/workflows\/(check|save|convert|copy)$/],
  ["GET", new RegExp(`^/api/roles${QUERY}$`)],
  ["POST", /^\/api\/roles\/save$/],
  ["POST", /^\/api\/decisions\/\d+\/(answer|plan|title|draft)$/],
  ["GET", /^\/api\/decisions\/\d+\/plan$/],
  ["POST", /^\/api\/agents$/],
  [
    "POST",
    new RegExp(`^/api/agents/${AGENT}/(stop|compact|archive|model|messages|inbox|cleanup|restore)$`),
  ],
  ["GET", new RegExp(`^/api/agents/${AGENT}/events(\\?after=\\d+)?$`)],
  ["GET", new RegExp(`^/api/agents/${AGENT}/code/(changes|commits|tree|uncommitted)$`)],
  ["POST", new RegExp(`^/api/agents/${AGENT}/code/(revert|commit)$`)],
  ["GET", new RegExp(`^/api/agents/${AGENT}/code/(uncommitted/)?patch\\?path=[A-Za-z0-9%+._~-]+$`)],
  ["GET", new RegExp(`^/api/teams/${AGENT}/messages$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/chats(\\?(archived|snoozed)=1)?$`)],
  // The search's text as encodeURIComponent writes it.
  ["GET", new RegExp(`^/api/projects/${PROJECT}/chats/search\\?q=[A-Za-z0-9%._~!*'()-]+$`)],
  ["POST", new RegExp(`^/api/projects/${PROJECT}/chats$`)],
  ["POST", new RegExp(`^/api/projects/${PROJECT}/(provider|init-git)$`)],
  ["POST", /^\/api\/settings(\/switch)?$/],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/(run-commands|setup|env-files|branch-flow|branches)$`)],
  ["POST", new RegExp(`^/api/projects/${PROJECT}/(run-commands|setup|env-files|branch-flow|release|move|move/plan)$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/chats/${AGENT}/record(\\?before=\\d+)?$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/chats/${AGENT}/(checklists|steps|outcome|team|setup|env-files|pull-request|land|conflicts)$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/chats/${AGENT}/setup/output\\?repo=[A-Za-z0-9%._~!*'()-]*$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/applied$`)],
  ["GET", new RegExp(`^/api/projects/${PROJECT}/new-pull-request${QUERY}$`)],
  ["POST", new RegExp(`^/api/projects/${PROJECT}/new-pull-request(/draft)?$`)],
  // A workflow's name is agentd's workflows.NAME.
  ["GET", new RegExp(`^/api/projects/${PROJECT}/workflows/[a-z0-9][a-z0-9-]*/runs$`)],
  [
    "POST",
    new RegExp(
      `^/api/projects/${PROJECT}/chats/${AGENT}/(rename|done|looks-good|setup|env-files|working|snooze|archive|delete|undo|apply|pull-request|pull-request-ready|land|land-base|merge|conflicts|merge-over)$`,
    ),
  ],
];

function agentPath(agentId: string, action: string): string {
  if (!new RegExp(`^${AGENT}$`).test(agentId)) throw new Error(`not an agent id: ${agentId}`);
  return `/api/agents/${agentId}/${action}`;
}

/** Whether the renderer may make this call: only the routes of the IDE's screens. */
export function allowed(method: string, path: string): boolean {
  if (path.includes("..")) return false;
  return ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
}

/** The switches of yours that Settings shows. The others stay out of the page's reach: one of
 *  them agrees to spend usage credits. */
const SWITCHES: readonly unknown[] = ["keep_awake", "desktop_notifications", "attribution"];

/** A route whose body names what it changes: the settings and the budget only of a folder, and of
 *  yours only the switches Settings shows. */
export function allowedBody(method: string, path: string, body: unknown): boolean {
  if (method !== "POST") return true;
  if (path === "/api/settings/switch") return SWITCHES.includes((body as { key?: unknown } | null)?.key);
  if (path !== "/api/settings" && !path.startsWith("/api/budgets")) return true;
  const project = (body as { project?: unknown } | null)?.project;
  return typeof project === "string" && project !== "";
}

export interface SseFrame {
  event: string;
  data: string;
  id: string | null;
  retry: number | null;
}

/** Server-sent events from text chunks: a frame for each blank-line-ended block that holds a
 *  field. Comments (`: keepalive`) are skipped. */
export class SseParser {
  private buffer = "";

  push(chunk: string): SseFrame[] {
    this.buffer += chunk.replace(/\r\n?/g, "\n");
    const frames: SseFrame[] = [];
    let end: number;
    while ((end = this.buffer.indexOf("\n\n")) !== -1) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const frame: SseFrame = { event: "message", data: "", id: null, retry: null };
      const data: string[] = [];
      let fields = 0;
      for (const line of block.split("\n")) {
        if (line === "" || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const name = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        fields += 1;
        if (name === "event") frame.event = value;
        else if (name === "data") data.push(value);
        else if (name === "id") frame.id = value;
        else if (name === "retry" && /^\d+$/.test(value)) frame.retry = Number(value);
      }
      frame.data = data.join("\n");
      if (fields > 0) frames.push(frame);
    }
    return frames;
  }
}

/** What a failed reply without a message of agentd's own means. Every route the IDE calls is one
 *  agentd has, and agentd gives its reason in JSON, so a bare 404 is a service from before the
 *  route: one left running through an update, which the app uses as it finds it (service.ts). */
const failed = (status: number) =>
  status === 404
    ? "The service is older than this app. Restart the service, then try again."
    : "The service had an error. Try again.";

const CALL_TIMEOUT_MS = 30_000;
/** A map is drawn when its page is first asked for (agentd's diagrams.DRAW_SECONDS). */
const DRAW_TIMEOUT_MS = 70_000;
/** An answer may do what it confirms before it returns: an epic's issues are a hundred requests. A
 *  little more than the service waits for the app (issues.py, ACT_TIMEOUT). */
const ANSWER_TIMEOUT_MS = 330_000;
const ANSWER = /^\/api\/decisions\/\d+\/answer$/;
const RETRY_MS = 2000;
const MAX_RETRY_MS = 30_000;

/** The owner's secret (agentd's owner.py, #694): the app makes it at start and gives it to the
 *  service it starts only, and its calls carry it, so that the service takes an answer for a
 *  workflow's step or to a request for approval, and a project's run commands, from the app and
 *  not from a program an agent runs. The renderer never sees it. */
export const OWNER_SECRET_ENV = "OPENFLEET_OWNER_SECRET";
export const OWNER_HEADER = "X-Openfleet-Owner";

export class AgentdClient {
  /** `ownerSecret`: the one the service was given, sent on every call; none for a service the
   *  app didn't start, which can't check it. */
  constructor(
    private readonly deps: AgentdDeps,
    private readonly baseUrl: string,
    private readonly ownerSecret?: string,
  ) {}

  /** One call of an allowed route: agentd's JSON reply, or a thrown error with its message. */
  async call(method: Method, path: string, body?: unknown): Promise<unknown> {
    if (!allowed(method, path) || !allowedBody(method, path, body)) {
      throw new Error(`not allowed: ${method} ${path}`);
    }
    return this.request(method, path, body, ANSWER.test(path) ? ANSWER_TIMEOUT_MS : CALL_TIMEOUT_MS);
  }

  /** The file of a diagram's page, drawn first when it has to be. The main process only: the
   *  renderer names a diagram, never a file. */
  async diagramPage(ref: DiagramRef): Promise<string> {
    const reply = (await this.request("GET", pageRoute(ref), undefined, DRAW_TIMEOUT_MS)) as { page?: unknown } | null;
    if (typeof reply?.page !== "string") throw new Error("The service gave no page");
    return reply.page;
  }

  /** Why the owner is asked before the agent's action on an issue; null: their settings let it go
   *  without a card. Throws when it may not be at all. The main process only (issueActions.ts). */
  async issueAsks(agentId: string, action: string, source: string): Promise<string | null> {
    const query = new URLSearchParams({ action, source });
    const reply = (await this.request("GET", `${agentPath(agentId, "issue-asks")}?${query}`)) as {
      asks?: unknown;
    } | null;
    if (reply?.asks === null) return null;
    return typeof reply?.asks === "string" ? reply.asks : "The service didn't say.";
  }

  /** Pause the agent's turns for a take-over; the command to run, and where. The main process
   *  only, never a renderer's call: a take-over must end with a hand-back, which the terminal
   *  that runs it makes (terminals.ts). */
  async takeOver(agentId: string): Promise<{ argv: string[]; cwd: string }> {
    const reply = (await this.request("POST", agentPath(agentId, "takeover"))) as {
      argv?: unknown;
      cwd?: unknown;
    } | null;
    const argv = reply?.argv;
    if (!Array.isArray(argv) || !argv.every((arg) => typeof arg === "string")) {
      throw new Error("The service gave no command to run");
    }
    if (typeof reply?.cwd !== "string") throw new Error("The service gave no directory");
    return { argv, cwd: reply.cwd };
  }

  /** Register a repository as a project, under its directory's name when none is given. The
   *  main process only, never a renderer's call: the folder comes from the picker (folders.ts). */
  async addProject(path: string, name?: string): Promise<void> {
    await this.request("POST", "/api/projects", name === undefined ? { path } : { path, name });
  }

  /** The variables of the agent's chat (its ports: PORT, ORCH_PORTS, ORCH_CHAT) for a terminal
   *  of it. The main process only, as it gives the chat its ports. */
  async environment(agentId: string): Promise<Record<string, string>> {
    const reply = (await this.request("POST", agentPath(agentId, "environment"))) as {
      env?: unknown;
    } | null;
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(reply?.env ?? {})) {
      if (typeof value === "string") env[name] = value;
    }
    return env;
  }

  /** The project's confirmed run commands, or the one named, as the agent's chat runs them: where,
   *  and with which variables. The main process only: what it answers is run. */
  async runCommands(agentId: string, name?: string): Promise<RunCommand[]> {
    const body = name === undefined ? {} : { name };
    const reply = (await this.request("POST", agentPath(agentId, "run-commands"), body)) as {
      commands?: unknown;
    } | null;
    if (!Array.isArray(reply?.commands)) throw new Error("The service gave no command to run");
    return reply.commands as RunCommand[];
  }

  async handBack(agentId: string): Promise<void> {
    await this.request("POST", agentPath(agentId, "handback"));
  }

  private async request(
    method: Method,
    path: string,
    body?: unknown,
    timeout = CALL_TIMEOUT_MS,
  ): Promise<unknown> {
    // LocalOnly wants JSON and an Origin that matches the Host for anything but a GET.
    const headers: Record<string, string> = { "Content-Type": "application/json", Origin: this.baseUrl };
    if (this.ownerSecret) headers[OWNER_HEADER] = this.ownerSecret;
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(timeout),
    };
    if (method === "POST") init.body = JSON.stringify(body ?? {});
    let response: Response;
    try {
      response = await this.deps.fetch(this.baseUrl + path, init);
    } catch {
      throw new Error("The service can't be reached.");
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Not JSON: only the status says what happened (`failed`).
    }
    if (!response.ok) {
      const error = (data as { error?: unknown } | null)?.error;
      throw new Error(typeof error === "string" ? error : failed(response.status));
    }
    return data;
  }

  /** Read the live state until stopped: `onState` gets each `/api/state` body agentd pushes.
   *  A dropped stream reconnects after agentd's `retry`, doubled for each attempt in a row
   *  that brought nothing (up to 30 s), and resumes from the last state's id. */
  live(onState: (state: unknown) => void): () => void {
    let lastId: string | null = null;
    return this.stream(
      (): { path: string; headers: Record<string, string> } => ({
        path: "/api/live",
        headers: lastId ? { "Last-Event-ID": lastId } : {},
      }),
      (frame) => {
        if (frame.event !== "state") return;
        let state: unknown;
        try {
          state = JSON.parse(frame.data);
        } catch {
          return;
        }
        if (frame.id !== null) lastId = frame.id;
        onState(state);
      },
    );
  }

  /** Read one agent's new events until stopped: `onEvents` gets the rows (`/api/agents/<id>/
   *  events`' shape) agentd pushes after event `after`. A dropped stream reconnects as `live`
   *  does, after the last event it passed on. */
  agentEvents(agentId: string, after: number, onEvents: (rows: unknown[]) => void): () => void {
    if (!new RegExp(`^${AGENT}$`).test(agentId)) throw new Error(`not an agent id: ${agentId}`);
    if (!Number.isInteger(after) || after < 0) throw new Error(`not an event id: ${after}`);
    let cursor = after;
    return this.stream(
      () => ({ path: `/api/live?agent=${agentId}&after=${cursor}`, headers: {} }),
      (frame) => {
        if (frame.event !== "events") return;
        let body: { agent_id?: unknown; events?: unknown };
        try {
          body = JSON.parse(frame.data);
        } catch {
          return;
        }
        if (body?.agent_id !== agentId || !Array.isArray(body.events)) return;
        const last = body.events.at(-1) as { id?: unknown } | undefined;
        if (typeof last?.id === "number") cursor = last.id;
        onEvents(body.events);
      },
    );
  }

  /** Read one chat's record and checklists until stopped. A dropped stream reconnects as
   *  `live` does; agentd then sends the latest page of the record again, so nothing that
   *  changed meanwhile is missed. */
  chat(chatId: string, onPush: (push: ChatPush) => void): () => void {
    if (!new RegExp(`^${AGENT}$`).test(chatId)) throw new Error(`not a chat id: ${chatId}`);
    return this.stream(
      () => ({ path: `/api/live?chat=${chatId}`, headers: {} }),
      ({ event, data }) => {
        if (event !== "record" && event !== "checklists") return;
        let body: Record<string, unknown> | null;
        try {
          body = JSON.parse(data);
        } catch {
          return;
        }
        if (body?.chat_id === chatId) onPush({ event, data: body });
      },
    );
  }

  private stream(
    target: () => { path: string; headers: Record<string, string> },
    onFrame: (frame: SseFrame) => void,
  ): () => void {
    const stop = new AbortController();
    void this.readStream(target, onFrame, stop.signal);
    return () => stop.abort();
  }

  private async readStream(
    target: () => { path: string; headers: Record<string, string> },
    onFrame: (frame: SseFrame) => void,
    signal: AbortSignal,
  ): Promise<void> {
    let retry = RETRY_MS;
    let failures = 0;
    while (!signal.aborted) {
      let received = false;
      try {
        const { path, headers } = target();
        const response = await this.deps.fetch(this.baseUrl + path, { headers, signal });
        if (!response.ok || response.body === null) throw new Error("the stream did not open");
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const parser = new SseParser();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const frame of parser.push(value)) {
            received = true;
            if (frame.retry !== null) retry = frame.retry;
            onFrame(frame);
          }
        }
      } catch {
        // Not running, restarting, or stopped: try again below unless stopped.
      }
      if (signal.aborted) return;
      failures = received ? 1 : failures + 1;
      await this.deps.sleep(Math.min(retry * 2 ** (failures - 1), MAX_RETRY_MS), signal);
    }
  }
}
