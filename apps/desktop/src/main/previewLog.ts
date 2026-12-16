// What a preview tab's page has logged and fetched, for the drawer under the preview: its console
// messages, from the page's `console-message`, and its requests, from its session's `webRequest`
// (previewViews.ts). Kept per tab, the newest up to a limit. The text is the page's, so data:
// the drawer shows it as text, never as markup (spec principle 11).

export interface ConsoleMessage {
  /** `debug`, `info`, `warning` or `error`. */
  level: string;
  message: string;
  /** The URL of the script that logged it, or "". */
  source: string;
  line: number;
}

export interface NetworkRequest {
  id: number;
  method: string;
  url: string;
  /** What was asked for: `mainFrame`, `script`, `xhr` and the like. */
  type: string;
  /** The HTTP status, or null until it is answered (and for a failed request). */
  status: number | null;
  /** Milliseconds from start to end, or null until it ends or when its start wasn't seen. */
  time: number | null;
  /** Why it failed (`net::ERR_…`), or null. */
  error: string | null;
}

export interface PreviewLog {
  console: ConsoleMessage[];
  network: NetworkRequest[];
}

/** A request as `webRequest` reports it; `timestamp` in milliseconds. */
export interface RequestDetails {
  id: number;
  method: string;
  url: string;
  type: string;
  timestamp: number;
}

/** A request's end: its status, or the error it failed with. */
export interface RequestEnd extends RequestDetails {
  status?: number;
  error?: string;
}

/** How many console messages and requests a tab keeps, the newest. */
export const CONSOLE_LIMIT = 500;
export const NETWORK_LIMIT = 500;
/** How long a message or URL may be; a longer one is cut and ends with "…". */
export const TEXT_LIMIT = 4_000;

const clip = (text: string) => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text);

interface Pending {
  entry: NetworkRequest;
  started: number;
}

export class TabLog {
  private messages: ConsoleMessage[] = [];
  private requests: NetworkRequest[] = [];
  /** The requests still kept, by id, with when they started. */
  private byId = new Map<number, Pending>();

  console(message: ConsoleMessage): void {
    this.messages.push({ ...message, message: clip(message.message), source: clip(message.source) });
    if (this.messages.length > CONSOLE_LIMIT) this.messages.splice(0, 1);
  }

  requestStarted(details: RequestDetails): void {
    this.add(details);
  }

  requestEnded(end: RequestEnd): void {
    const pending = this.byId.get(end.id);
    const entry = pending?.entry ?? this.add(end);
    entry.status = end.status ?? null;
    entry.error = end.error ?? null;
    entry.time = pending ? Math.round(end.timestamp - pending.started) : null;
    // Ended: a later request reusing the id is a new one.
    this.byId.delete(end.id);
  }

  snapshot(): PreviewLog {
    return {
      console: this.messages.map((message) => ({ ...message })),
      network: this.requests.map((request) => ({ ...request })),
    };
  }

  clear(): void {
    this.messages = [];
    this.requests = [];
    this.byId.clear();
  }

  private add(details: RequestDetails): NetworkRequest {
    const entry: NetworkRequest = {
      id: details.id,
      method: details.method,
      url: clip(details.url),
      type: details.type,
      status: null,
      time: null,
      error: null,
    };
    this.requests.push(entry);
    this.byId.set(details.id, { entry, started: details.timestamp });
    if (this.requests.length > NETWORK_LIMIT) {
      const [dropped] = this.requests.splice(0, 1);
      if (this.byId.get(dropped.id)?.entry === dropped) this.byId.delete(dropped.id);
    }
    return entry;
  }
}
