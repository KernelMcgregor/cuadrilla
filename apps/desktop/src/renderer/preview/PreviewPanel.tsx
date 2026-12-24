// The Preview panel: the app an agent builds, in a browser of its worktree's own (spec item 10).
// The pages are views the main process keeps (src/main/previews.ts) and draws over this panel's
// viewport, so they outlive the panel when another tab or view is in front. A view is drawn above
// the page: while a menu, a dialog or the Inbox is open, the panel takes it off so it covers neither.
// Select points at an element of the page, which goes to the owning agent's composer (#56).
// It is the open chat's tab: its worktrees, its pages and its agents only; another chat's page is
// never drawn here.

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import type { PreviewTab } from "../../main/previews";
import { useOpenChat, type OpenChat } from "../chats/open";
import { useReveal } from "../layout/reveal";
import { IconButton } from "../design/Button";
import { Menu, type MenuItem } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { offerAttachment } from "../session/offered";
import { selectAgent } from "../session/selection";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { DEVICES } from "./devices";
import { PreviewDrawer } from "./PreviewDrawer";
import { chatTabs } from "./shown";
import { usePreviewTabs } from "./usePreviewTabs";

interface Worktree {
  path: string;
  label: string;
}

/** Each worktree of the chat once, its own first, named after the first agent in it. */
function worktreesOf(chat: OpenChat | null): Worktree[] {
  if (chat === null) return [];
  const seen = new Map<string, Worktree>();
  const host = chat.team.find((agent) => agent.id === chat.host);
  for (const agent of [...(host ? [host] : []), ...chat.team]) {
    if (!agent.cwd || seen.has(agent.cwd)) continue;
    const branch = agent.branch ? ` (${agent.branch})` : "";
    seen.set(agent.cwd, { path: agent.cwd, label: `${agent.name}${branch}` });
  }
  return [...seen.values()];
}

interface AgentName {
  id: string;
  name: string;
  /** `project / name`, for the Share menu. */
  label: string;
}

/** Every agent of the chat. */
function agentsOf(chat: OpenChat | null): AgentName[] {
  return (chat?.team ?? []).map((agent) => ({
    id: agent.id,
    name: agent.name,
    label: `${agent.project} / ${agent.name}`,
  }));
}

/** The agent an element selected in the tab goes to: the one that opened it, else the one at
 *  the top of its worktree (a lead rather than a worker in the lead's worktree). */
function owningAgent(tab: PreviewTab, state: LiveState | null): string | null {
  if (tab.owner !== null) return tab.owner;
  const archived = new Set(state?.archived ?? []);
  const inTree = (state?.projects ?? [])
    .flatMap((project) => project.agents)
    .filter((agent) => agent.cwd === tab.worktree && !archived.has(agent.id));
  const top = inTree.find((agent) => !inTree.some((other) => other.id === agent.parent_id));
  return (top ?? inTree[0])?.id ?? null;
}

function tabName(tab: PreviewTab): string {
  if (tab.title) return tab.title;
  return tab.url === "" || tab.url === "about:blank" ? "New tab" : tab.url;
}

const OVERLAY = '[role="menu"], [role="dialog"], [aria-modal="true"]';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PreviewPanel() {
  const chat = useOpenChat();
  if (chat === null) return <p className="placeholder">Open a chat to preview its app.</p>;
  // A chat's own panel: what is typed in it stays with that chat.
  return <ChatPreview key={chat.id} chat={chat} />;
}

function ChatPreview({ chat }: { chat: OpenChat }) {
  const preview = window.openfleet.preview;
  const { state } = useLiveState();
  const worktrees = useMemo(() => worktreesOf(chat), [chat]);
  const agents = useMemo(() => agentsOf(chat), [chat]);
  // An agent the live state no longer has (archived, say) is shown by its id.
  const agentName = (id: string) => agents.find((agent) => agent.id === id)?.name ?? id;
  const reveal = useReveal();
  const tabs = chatTabs(chat, usePreviewTabs());
  const [chosen, setChosen] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [deviceId, setDeviceId] = useState(DEVICES[0].id);
  const [error, setError] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);

  const active = tabs.find((tab) => tab.active) ?? null;
  const worktree = chosen ?? worktrees[0]?.path ?? null;
  const device = DEVICES.find((device) => device.id === deviceId) ?? DEVICES[0];
  // Who the active tab can be shared with: every agent but the one that opened it, and any it
  // is still shared with that the live state no longer has (archived, say), so it can stop.
  const gone = (active?.sharedWith ?? [])
    .filter((id) => !agents.some((agent) => agent.id === id))
    .map((id) => ({ id, name: id, label: id }));
  const shareable = [...agents, ...gone].filter((agent) => agent.id !== active?.owner);
  const sharedCount = active?.sharedWith.length ?? 0;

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
      attributeFilter: ["role", "aria-modal"],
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

  function run(call: Promise<unknown>) {
    call.then(
      () => setError(null),
      (failure) => setError(message(failure)),
    );
  }

  // Select an element of the active tab: it goes to the owning agent's composer, whose session
  // opens. A second click stops pointing.
  const picking = active?.picking ?? false;
  async function selectElement() {
    if (active === null) return;
    if (picking) return run(preview.cancelPick());
    const agent = owningAgent(active, state);
    if (agent === null) {
      setError(`No agent works in ${active.worktree} to send it to.`);
      return;
    }
    setError(null);
    try {
      const element = await preview.pick(active.id);
      if (element === null) return;
      offerAttachment(agent, { kind: "element", ...element });
      selectAgent(agent);
      reveal("chat");
    } catch (failure) {
      setError(message(failure));
    }
  }

  function go(event: FormEvent) {
    event.preventDefault();
    if (active !== null && active.worktree === worktree) run(preview.navigate(active.id, address));
    else if (worktree !== null) run(preview.open(worktree, address));
  }

  return (
    <div className="preview">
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
        <IconButton
          icon="add"
          label="New preview tab"
          disabled={worktree === null}
          onClick={() => worktree !== null && run(preview.open(worktree))}
        />
      </Tabs>
      <form className="preview-bar" onSubmit={go}>
        <IconButton
          icon="back"
          label="Back"
          disabled={!active?.canGoBack}
          onClick={() => active && run(preview.back(active.id))}
        />
        <IconButton
          icon="forward"
          label="Forward"
          disabled={!active?.canGoForward}
          onClick={() => active && run(preview.forward(active.id))}
        />
        <IconButton
          icon="reload"
          label="Reload"
          disabled={active === null}
          onClick={() => active && run(preview.reload(active.id))}
        />
        <input
          type="text"
          aria-label="URL"
          placeholder="localhost:3000"
          spellCheck={false}
          value={address}
          disabled={worktree === null}
          onChange={(event) => setAddress(event.target.value)}
        />
        <select
          aria-label="Worktree"
          value={worktree ?? ""}
          disabled={worktrees.length === 0}
          onChange={(event) => setChosen(event.target.value)}
        >
          {worktrees.map((tree) => (
            <option key={tree.path} value={tree.path}>
              {tree.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Device size"
          value={device.id}
          onChange={(event) => setDeviceId(event.target.value)}
        >
          {DEVICES.map((device) => (
            <option
              key={device.id}
              value={device.id}
              title={device.size ? `${device.size.width} × ${device.size.height}` : undefined}
            >
              {device.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-label="Select an element"
          aria-pressed={picking}
          title={picking ? "Stop selecting" : "Point at an element to chat about it"}
          disabled={active === null}
          onClick={() => void selectElement()}
        >
          {picking ? "Selecting…" : "Select"}
        </button>
        <Menu
          label="Share with an agent"
          text={sharedCount > 0 ? `Shared (${sharedCount})` : "Share"}
          disabled={active === null || shareable.length === 0}
          items={shareable.map(({ id, label }): MenuItem => {
            const shared = active?.sharedWith.includes(id) ?? false;
            const toggle = () => {
              if (active === null) return;
              run(shared ? preview.unshare(active.id, id) : preview.share(active.id, id));
            };
            return [label, toggle, shared];
          })}
        />
      </form>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="preview-viewport" ref={viewport} data-testid="preview-viewport">
        {tabs.length === 0 && (
          <p className="placeholder">
            Type the address of the chat's app, as{" "}
            {chat.servers[0]?.url.replace("http://", "") ?? "localhost:3000"}.
          </p>
        )}
      </div>
      {active !== null && <PreviewDrawer tab={active.id} />}
    </div>
  );
}
