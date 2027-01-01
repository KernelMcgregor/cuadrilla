// The Preview panel: the app an agent builds, in a browser of its worktree's own (spec item 10).
// The pages are views the main process keeps (src/main/previews.ts) and draws over this panel's
// viewport, so they outlive the panel when another tab or view is in front. A view is drawn above
// the page: while a menu, a dialog or the Inbox is open, the panel takes it off so it covers neither.
// Pick an element points at one of the page; what you want changed about it is written beside it and
// sent to the agent that owns its file (./PickBox.tsx, #56).
// It is the open chat's tab: its worktrees, its pages and its agents only; another chat's page is
// never drawn here.

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import type { PreviewTab } from "../../main/previews";
import { NoChat } from "../chats/NoChat";
import { useChatRows, useOpenChat, type OpenChat } from "../chats/open";
import { serverName, serverOf } from "../chats/servers";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { ownerOf } from "../pr/review";
import { useReveal } from "../layout/reveal";
import { selectAgent, writeIn } from "../session/selection";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { shownName } from "../team/team";
import { DEVICES } from "./devices";
import { PickBox, type Pick } from "./PickBox";
import { PreviewDrawer, usePreviewLog } from "./PreviewDrawer";
import { ReadyBar, readyOf } from "./ReadyBar";
import { chatTabs } from "./shown";
import { usePreviewTabs } from "./usePreviewTabs";
import { shortBranch } from "../source/shortBranch";

interface Worktree {
  path: string;
  label: string;
  /** Its branch in full, for the hover. */
  branch?: string;
}

/** Each worktree of the chat once, its own first, named after the first agent in it. */
function worktreesOf(chat: OpenChat | null): Worktree[] {
  if (chat === null) return [];
  const seen = new Map<string, Worktree>();
  const host = chat.team.find((agent) => agent.id === chat.host);
  for (const agent of [...(host ? [host] : []), ...chat.team]) {
    if (!agent.cwd || seen.has(agent.cwd)) continue;
    const branch = agent.branch ? ` (${shortBranch(agent.branch)})` : "";
    const label = `${shownName(agent, chat.id)}${branch}`;
    seen.set(agent.cwd, { path: agent.cwd, label, branch: agent.branch ?? undefined });
  }
  return [...seen.values()];
}

interface AgentName {
  id: string;
  name: string;
}

/** Every agent of the chat. */
function agentsOf(chat: OpenChat | null): AgentName[] {
  if (chat === null) return [];
  return chat.team.map((agent) => ({ id: agent.id, name: shownName(agent, chat.id) }));
}

/** The agent an element picked in the tab goes to: the one of its worktree that owns the
 *  element's file, else the one that opened the tab, else the one at the top of the worktree (a
 *  lead rather than a worker in the lead's worktree). */
function owningAgent(tab: PreviewTab, source: string | null, state: LiveState | null): string | null {
  const archived = new Set(state?.archived ?? []);
  const inTree = (state?.projects ?? [])
    .flatMap((project) => project.agents)
    .filter((agent) => agent.cwd === tab.worktree && !archived.has(agent.id));
  const file = source?.replace(/(:\d+){1,2}$/, "");
  const owner = file === undefined ? null : ownerOf(file, inTree);
  if (owner !== null) return owner.id;
  if (tab.owner !== null) return tab.owner;
  const top = inTree.find((agent) => !inTree.some((other) => other.id === agent.parent_id));
  return (top ?? inTree[0])?.id ?? null;
}

function tabName(tab: PreviewTab): string {
  if (tab.title) return tab.title;
  return tab.url === "" || tab.url === "about:blank" ? "New tab" : tab.url;
}

const OVERLAY = '[role="menu"], [role="dialog"], [aria-modal="true"], .sidebar[data-over]';

const sizeOf = (width: number, height: number, device: string) => `${width}x${height} ${device}`;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PreviewPanel() {
  const chat = useOpenChat();
  if (chat === null) return <NoChat>The app a chat runs shows here.</NoChat>;
  // A chat's own panel: what is typed in it stays with that chat.
  return <ChatPreview key={chat.id} chat={chat} />;
}

function ChatPreview({ chat }: { chat: OpenChat }) {
  const preview = window.openfleet.preview;
  const { state } = useLiveState();
  const reveal = useReveal();
  const ready = readyOf(state, chat.id);
  const row = useChatRows().find((each) => each.id === chat.id);
  const worktrees = useMemo(() => worktreesOf(chat), [chat]);
  const agents = useMemo(() => agentsOf(chat), [chat]);
  // An agent the live state no longer has (archived, say) is shown by its id.
  const agentName = (id: string) => agents.find((agent) => agent.id === id)?.name ?? id;
  const tabs = chatTabs(chat, usePreviewTabs());
  const [chosen, setChosen] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [deviceId, setDeviceId] = useState(DEVICES[0].id);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [pick, setPick] = useState<{ tab: string; url: string; of: Pick } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  /** The size, and the device, the open box's still was taken for. */
  const drawn = useRef("");

  const active = tabs.find((tab) => tab.active) ?? null;
  const worktree = chosen ?? worktrees[0]?.path ?? null;
  const device = DEVICES.find((device) => device.id === deviceId) ?? DEVICES[0];
  // Who the active tab can be shared with: every agent but the one that opened it, and any it
  // is still shared with that the live state no longer has (archived, say), so it can stop.
  const gone = (active?.sharedWith ?? [])
    .filter((id) => !agents.some((agent) => agent.id === id))
    .map((id) => ({ id, name: id }));
  const shareable = [...agents, ...gone].filter((agent) => agent.id !== active?.owner);
  const log = usePreviewLog(active?.id ?? null);
  const server = active === null ? null : serverOf(chat, active.url);
  // A box about a page that is gone, or behind another, goes with it.
  const asking = pick !== null && pick.tab === active?.id && pick.url === active.url ? pick.of : null;

  // The URL bar and the worktree picker follow the active tab: when it changes, or navigates.
  const activeUrl = active?.url ?? null;
  const activeWorktree = active?.worktree ?? null;
  useEffect(() => {
    if (activeUrl === null || activeWorktree === null) return;
    setAddress(activeUrl === "about:blank" ? "" : activeUrl);
    setChosen(activeWorktree);
  }, [active?.id, activeUrl, activeWorktree]);

  // The tab in front is another chat's: the chat's last one comes in front instead, if it has
  // one; until then nothing is drawn.
  const front = tabs.at(-1)?.id ?? null;
  useEffect(() => {
    if (active === null && front !== null) preview.select(front).catch(() => {});
  }, [preview, active, front]);

  // Where the view is drawn: this panel's viewport, at the device's size. Placed again when it
  // resizes or the window does; taken off while an overlay is open, while the tab in front is
  // another chat's, and when the panel goes.
  const ours = active !== null;
  useEffect(() => {
    const element = viewport.current;
    if (element === null) return;
    if (!ours) {
      preview.hide().catch(() => {});
      return;
    }
    let covered: boolean | null = null;
    const place = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      preview.place({ x, y, width, height }, device.size).catch(() => {});
    };
    const update = (force: boolean) => {
      const now = document.querySelector(OVERLAY) !== null;
      if (now === covered && !force) return;
      covered = now;
      if (now) preview.hide().catch(() => {});
      else place();
    };
    update(true);
    const resized = () => {
      if (!covered) place();
    };
    const overlays = new MutationObserver(() => update(false));
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "aria-modal", "data-over"],
    });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    sizes?.observe(element);
    window.addEventListener("resize", resized);
    return () => {
      overlays.disconnect();
      sizes?.disconnect();
      window.removeEventListener("resize", resized);
      preview.hide().catch(() => {});
    };
  }, [preview, device, ours]);

  // While the box of a picked element is open, its still follows the viewport's size and the
  // device: taken again, one at a time, until it is of the size there is now.
  const askedTab = asking === null ? null : (pick?.tab ?? null);
  useEffect(() => {
    const element = viewport.current;
    if (element === null || askedTab === null) return;
    let stopped = false;
    let busy = false;
    const follow = async () => {
      if (busy) return;
      busy = true;
      for (;;) {
        const { x, y, width, height } = element.getBoundingClientRect();
        const size = sizeOf(width, height, device.id);
        if (size === drawn.current || width === 0 || height === 0) break;
        const again = await preview
          .redraw(askedTab, { x, y, width, height }, device.size)
          .catch(() => null);
        if (stopped) return;
        // Not redrawn: the still it has stays, and the next change of size tries again.
        if (again === null) break;
        drawn.current = size;
        setPick((now) => now && { ...now, of: { ...now.of, ...again, area: { width, height } } });
      }
      busy = false;
    };
    void follow();
    const resized = () => void follow();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    sizes?.observe(element);
    window.addEventListener("resize", resized);
    return () => {
      stopped = true;
      sizes?.disconnect();
      window.removeEventListener("resize", resized);
    };
  }, [preview, device, askedTab]);

  function run(call: Promise<unknown>) {
    call.then(
      () => setError(null),
      (failure) => setError(message(failure)),
    );
  }

  // Pick an element of the active tab: what to change about it is asked beside it. A second click
  // stops pointing.
  const picking = active?.picking ?? false;
  async function pickElement() {
    if (active === null) return;
    if (asking !== null) return setPick(null);
    if (picking) return run(preview.cancelPick());
    setError(null);
    try {
      const element = await preview.pick(active.id);
      if (element === null) return;
      const to = owningAgent(active, element.source, state);
      if (to === null) throw new Error("No agent works on this page, so there is nobody to send it to.");
      const { width = 0, height = 0 } = viewport.current?.getBoundingClientRect() ?? {};
      const still = await preview.still(active.id);
      drawn.current = sizeOf(width, height, device.id);
      setPick({
        tab: active.id,
        url: element.url,
        of: {
          element,
          still,
          box: element.box,
          area: { width, height },
          to: { id: to, name: agentName(to) },
        },
      });
    } catch (failure) {
      setError(message(failure));
    }
  }

  // What the design keeps out of the bar: the page's size, its history, its sharing.
  const more: MenuItem[] = [
    ...DEVICES.map(({ id, label, size }): MenuItem => [
      label,
      () => setDeviceId(id),
      id === device.id,
      size === null ? undefined : { note: `${size.width} × ${size.height}` },
    ]),
    ...(active === null
      ? []
      : ([
          ...(active.canGoBack ? [["Back", () => run(preview.back(active.id))]] : []),
          ...(active.canGoForward ? [["Forward", () => run(preview.forward(active.id))]] : []),
          ...shareable.map(({ id, name }) => {
            const shared = active.sharedWith.includes(id);
            return [
              `Share with ${name}`,
              () => run(shared ? preview.unshare(active.id, id) : preview.share(active.id, id)),
              shared,
            ];
          }),
          ["Close this page", () => run(preview.close(active.id))],
        ] as MenuItem[])),
    ["New page", () => worktree !== null && run(preview.open(worktree))],
  ];

  function go(event: FormEvent) {
    event.preventDefault();
    if (active !== null && active.worktree === worktree) run(preview.navigate(active.id, address));
    else if (worktree !== null) run(preview.open(worktree, address));
  }

  return (
    <div className="preview">
      {ready !== null && (
        <ReadyBar
          ready={ready}
          state={state}
          row={row}
          project={chat.project}
          onAsk={() => {
            selectAgent(chat.id);
            writeIn(chat.id);
            reveal("chat");
          }}
          onShow={reveal}
        />
      )}
      {tabs.length > 1 && (
        <Tabs className="preview-tabs" label="Preview tabs">
          {tabs.map((tab) => (
            <span key={tab.id} className="preview-tab" data-active={tab.active}>
              <Tab
                selected={tab.active}
                title={
                  tab.owner === null ? tab.url : `${tab.url}, opened by ${agentName(tab.owner)}`
                }
                onClick={() => run(preview.select(tab.id))}
              >
                {tabName(tab)}
                {tab.owner !== null && (
                  <span className="preview-owner">{agentName(tab.owner)}</span>
                )}
              </Tab>
              <IconButton
                icon="close"
                label={`Close ${tabName(tab)}`}
                onClick={() => run(preview.close(tab.id))}
              />
            </span>
          ))}
        </Tabs>
      )}
      <form className="preview-bar" onSubmit={go}>
        <Button
          className="preview-reload"
          aria-label="Reload"
          title="Reload"
          disabled={active === null}
          onClick={() => active && run(preview.reload(active.id))}
        >
          <Icon name="reload" size="sm" />
        </Button>
        <input
          type="text"
          aria-label="URL"
          placeholder="localhost:3000"
          spellCheck={false}
          value={address}
          disabled={worktree === null}
          onChange={(event) => setAddress(event.target.value)}
        />
        {worktrees.length > 1 && (
          <select
            aria-label="Worktree"
            value={worktree ?? ""}
            onChange={(event) => setChosen(event.target.value)}
          >
            {worktrees.map((tree) => (
              <option key={tree.path} value={tree.path} title={tree.branch}>
                {tree.label}
              </option>
            ))}
          </select>
        )}
        <Button
          className="preview-picker"
          aria-pressed={picking || asking !== null}
          disabled={active === null}
          onClick={() => void pickElement()}
        >
          <Icon name="pick" size="sm" />
          Pick an element
        </Button>
        <Menu label="Page" text={`${device.label} ▾`} items={more} />
        <Button
          aria-expanded={drawer}
          disabled={active === null}
          onClick={() => setDrawer(!drawer)}
        >
          Console {log.console.length}
        </Button>
      </form>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="preview-viewport" ref={viewport} data-testid="preview-viewport">
        {tabs.length === 0 && worktree !== null && (
          <div className="preview-none">
            {chat.servers.length === 0 ? (
              <p>No dev server runs for this chat.</p>
            ) : (
              chat.servers.map((each) => (
                <Button
                  key={each.port}
                  variant="primary"
                  onClick={() => run(preview.open(chat.worktree, each.url))}
                >
                  Open {each.url.replace("http://", "")}
                </Button>
              ))
            )}
          </div>
        )}
        {asking !== null && (
          <PickBox
            key={asking.element.screenshot ?? asking.element.selector}
            pick={asking}
            trying={ready !== null}
            onClose={() => setPick(null)}
          />
        )}
      </div>
      {active !== null && drawer && <PreviewDrawer key={active.id} tab={active.id} log={log} />}
      {/* Ready to test says what runs, over the page. */}
      {ready === null && active !== null && (server !== null || active.owner !== null) && (
        <footer className="tab-foot">
          <span>
            {[
              server && serverName(chat, server),
              active.owner && `Page opened by ${agentName(active.owner)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {server !== null && <span className="tab-foot-end">Port {server.port}</span>}
        </footer>
      )}
    </div>
  );
}
