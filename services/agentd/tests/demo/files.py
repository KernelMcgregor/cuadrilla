"""What the demo's files hold: OpenTicker's code at each commit of its history, and the
sales-forecast folder. The lines the design's images show are here as they show them; the
rest is plain code around them, sized so each diff has the image's counts (+22 -3 and so on,
tests/test_demo.py).
"""

from __future__ import annotations


def lines(*rows: str) -> str:
    return "\n".join(rows) + "\n"


# Its first change is at line 14, as screen 1 shows it.
EVENTS_RS = lines(
    "use serde::Serialize;",
    "",
    "#[derive(Clone, Debug, Serialize)]",
    '#[serde(tag = "type")]',
    "pub enum Event {",
    "    Connected,",
    "    Disconnected { reason: String },",
    "    Snapshot { rows: Vec<Row> },",
    "    Heartbeat,",
    "    Error { message: String },",
    "    Paused,",
    "    Resumed,",
    "    Quote(Quote),",
    "    Closed,",
    "    Tick { id: String, value: String },",
    "    Stale,",
    "}",
    "",
    "#[derive(Clone, Debug, Serialize)]",
    "pub struct Row {",
    "    pub id: String,",
    "    pub label: String,",
    "    pub value: String,",
    "}",
)

EVENTS_RS_AFTER = lines(
    "use serde::Serialize;",
    "",
    "#[derive(Clone, Debug, Serialize)]",
    '#[serde(tag = "type")]',
    "pub enum Event {",
    "    Connected,",
    "    Disconnected { reason: String },",
    "    Snapshot { rows: Vec<Row> },",
    "    Heartbeat,",
    "    Error { message: String },",
    "    Paused,",
    "    Resumed,",
    "    Quote(Quote),",
    "    ScoreChanged {",
    "        id: String,",
    "        kind: ValueKind,",
    "        old: String,",
    "        new: String,",
    "        at: u64,",
    "    },",
    "    Closed,",
    "}",
    "",
    "/// What a changed value is: the roll picks its width from it.",
    "#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]",
    '#[serde(rename_all = "lowercase")]',
    "pub enum ValueKind {",
    "    Score,",
    "    Price,",
    "}",
    "",
    "impl ValueKind {",
    "    /// A price's id names its market: `nasdaq:AAPL`.",
    "    pub fn of(id: &str) -> Self {",
    "        if id.contains(':') { ValueKind::Price } else { ValueKind::Score }",
    "    }",
    "}",
    "",
    "#[derive(Clone, Debug, Serialize)]",
    "pub struct Row {",
    "    pub id: String,",
    "    pub value: String,",
    "}",
)

TICKER_RS = lines(
    "use crate::events::{Event, Row};",
    "use crate::feed::Feed;",
    "",
    "pub struct Ticker {",
    "    feed: Feed,",
    "    rows: Vec<Row>,",
    "}",
    "",
    "impl Ticker {",
    "    pub fn new(feed: Feed) -> Self {",
    "        Self { feed, rows: Vec::new() }",
    "    }",
    "",
    "    pub fn apply(&mut self, id: &str, value: &str) -> Option<Event> {",
    "        let row = self.rows.iter_mut().find(|row| row.id == id)?;",
    "        row.value = value.to_string();",
    "        Some(Event::Tick { id: id.into(), value: value.into() })",
    "    }",
    "",
    "    pub fn snapshot(&self) -> Event {",
    "        Event::Snapshot { rows: self.rows.clone() }",
    "    }",
    "",
    "    pub fn poll(&mut self) -> Vec<Event> {",
    "        let mut out = Vec::new();",
    "        // Ticks only: the renderer never sees the value before.",
    "        for (id, value) in self.feed.drain() { out.extend(self.apply(&id, &value)); }",
    "        out",
    "    }",
    "}",
)

TICKER_RS_AFTER = lines(
    "use std::time::{SystemTime, UNIX_EPOCH};",
    "",
    "use crate::events::{Event, Row, ValueKind};",
    "use crate::feed::Feed;",
    "",
    "pub struct Ticker {",
    "    feed: Feed,",
    "    rows: Vec<Row>,",
    "}",
    "",
    "fn millis() -> u64 {",
    "    SystemTime::now()",
    "        .duration_since(UNIX_EPOCH)",
    "        .map(|d| d.as_millis() as u64)",
    "        .unwrap_or(0)",
    "}",
    "",
    "impl Ticker {",
    "    pub fn new(feed: Feed) -> Self {",
    "        Self { feed, rows: Vec::new() }",
    "    }",
    "",
    "    /// The row's new value, and the event that tells the renderer what it was before.",
    "    pub fn apply(&mut self, id: &str, value: &str) -> Option<Event> {",
    "        let row = self.rows.iter_mut().find(|row| row.id == id)?;",
    "        if row.value == value {",
    "            return None;",
    "        }",
    "        let old = std::mem::replace(&mut row.value, value.to_string());",
    "        Some(Event::ScoreChanged {",
    "            id: id.into(),",
    "            kind: ValueKind::of(id),",
    "            old,",
    "            new: value.into(),",
    "            at: millis(),",
    "        })",
    "    }",
    "",
    "    pub fn snapshot(&self) -> Event {",
    "        Event::Snapshot { rows: self.rows.clone() }",
    "    }",
    "",
    "    /// Every change since the last poll, in the order the feed sent them.",
    "    pub fn poll(&mut self) -> Vec<Event> {",
    "        self.feed",
    "            .drain()",
    "            .filter_map(|(id, value)| self.apply(&id, &value))",
    "            .collect()",
    "    }",
    "",
    "    pub fn rows(&self) -> &[Row] {",
    "        &self.rows",
    "    }",
    "}",
)

NUMBER_ROLL_TS = lines(
    "import { Roll } from './Roll';",
    "",
    "type Props = { from: string; to: string; kind: ValueKind };",
    "",
    "export function NumberRoll({ from, to, kind }: Props) {",
    "  return {to};",
    "}",
    "",
    "// Until the roll animates, the width is fixed.",
    "export function legacyWidth() {",
    "  return 3;",
    "}",
    "export const LEGACY = true;",
    "export const LEGACY_WIDTH = 3;",
    "export default NumberRoll;",
)

NUMBER_ROLL_TS_AFTER = lines(
    "import { Roll } from './Roll';",
    "import { usePrefersReducedMotion } from './motion';",
    "",
    "type Props = { from: string; to: string; kind: ValueKind };",
    "",
    "export function NumberRoll({ from, to, kind }: Props) {",
    "  const reduce = usePrefersReducedMotion();",
    "  const ms = reduce ? 120 : 280;",
    "  return (",
    "    <Roll from={from} to={to} width={widthFor(kind)}",
    "          duration={ms} fade={reduce} />",
    "  );",
    "}",
    "",
    "function widthFor(kind: ValueKind) {",
    "  return kind === 'price' ? 7 : 3;",
    "}",
    "",
    "export function digits(value: string, width: number): string[] {",
    "  const padded = value.padStart(width, ' ');",
    "  return padded.split('');",
    "}",
    "",
    "export function changed(from: string, to: string): boolean[] {",
    "  const width = Math.max(from.length, to.length);",
    "  const a = digits(from, width);",
    "  const b = digits(to, width);",
    "  return a.map((digit, i) => digit !== b[i]);",
    "}",
    "",
    "export function direction(from: string, to: string): 'up' | 'down' | 'same' {",
    "  const a = Number(from.replace(/[^0-9.-]/g, ''));",
    "  const b = Number(to.replace(/[^0-9.-]/g, ''));",
    "  if (Number.isNaN(a) || Number.isNaN(b) || a === b) return 'same';",
    "  return b > a ? 'up' : 'down';",
    "}",
    "",
    "export const ROLL_EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)';",
    "",
    "export function rollStyle(ms: number, fade: boolean) {",
    "  return fade",
    "    ? { transition: `opacity ${ms}ms linear` }",
    "    : { transition: `transform ${ms}ms ${ROLL_EASING}` };",
    "}",
    "",
    "export function label(kind: ValueKind, to: string): string {",
    "  return kind === 'price' ? `Price ${to}` : `Score ${to}`;",
    "}",
    "",
    "export type { Props as NumberRollProps };",
    "",
    "export const ROLL_MIN_MS = 120;",
    "export const ROLL_MAX_MS = 280;",
    "export const ROLL_STEP_MS = 40;",
    "export const PRICE_WIDTH = 7;",
    "export const SCORE_WIDTH = 3;",
    "export default NumberRoll;",
)

TICKER_TS = "".join(f"// {n}\n" for n in range(1, 88)) + lines(
    'bus.on("ScoreChanged", (e) => {',
    "  row(e.id).setText(e.new);",
    "});",
    "",
    "export function rows() {",
    "  return document.querySelectorAll('[data-row]');",
    "}",
    "export const PLAIN_TEXT = true;",
)

TICKER_TS_AFTER = "".join(f"// {n}\n" for n in range(1, 88)) + lines(
    'bus.on("ScoreChanged", (e) => {',
    "  row(e.id).mount(NumberRoll, {",
    "    from: e.old, to: e.new, kind: e.kind,",
    "  });",
    "});",
    "",
    "export function rows() {",
    "  return document.querySelectorAll('[data-row]');",
    "}",
    "",
    "export function rowIds(): string[] {",
    "  return [...rows()].map((row) => (row as HTMLElement).dataset.row ?? '');",
    "}",
    "",
    "export const NumberRollFor = NumberRoll;",
)

NUMBER_ROLL_TEST_TS = lines(
    "import { describe, expect, it } from 'vitest';",
    "",
    "import { changed, digits, direction, label, rollStyle } from './NumberRoll';",
    "",
    "describe('digits', () => {",
    "  it('pads to the width', () => {",
    "    expect(digits('7', 3)).toEqual([' ', ' ', '7']);",
    "  });",
    "});",
    "",
    "describe('changed', () => {",
    "  it('marks the digits that differ', () => {",
    "    expect(changed('104', '105')).toEqual([false, false, true]);",
    "  });",
    "});",
    "",
    "describe('direction', () => {",
    "  it('reads prices with separators', () => {",
    "    expect(direction('98,412.50', '98,400.00')).toBe('down');",
    "  });",
    "});",
    "",
    "describe('rollStyle', () => {",
    "  it('fades under Reduce Motion', () => {",
    "    expect(rollStyle(120, true).transition).toContain('opacity');",
    "  });",
    "});",
    "it('labels prices and scores', () => {",
    "  expect(label('price', '231.08')).toBe('Price 231.08');",
    "  expect(label('score', '104')).toBe('Score 104');",
    "});",
)

README = lines(
    "# OpenTicker",
    "",
    "A live ticker of scores and prices, for the menu bar.",
    "",
    "## Develop",
    "",
    "    pnpm install",
    "    pnpm dev",
    "",
    "The markets it follows are in `market.config.ts`.",
)

BASE: dict[str, str] = {
    "README.md": README.replace("follows", "folows"),
    "package.json": lines(
        "{",
        '  "name": "openticker",',
        '  "version": "0.3.0",',
        '  "private": true,',
        '  "scripts": { "dev": "vite", "test": "vitest run" }',
        "}",
    ),
    "pnpm-workspace.yaml": lines("packages:", "  - packages/*"),
    "src-tauri/Cargo.toml": lines(
        "[package]",
        'name = "openticker"',
        'version = "0.3.0"',
        "",
        "[dependencies]",
        'tauri = "2.3"',
        'serde = { version = "1", features = ["derive"] }',
    ),
    "src-tauri/src/events.rs": EVENTS_RS,
    "src-tauri/src/ticker.rs": TICKER_RS,
    "src-tauri/src/adapters/espn.rs": lines("// The ESPN scoreboard adapter.", "pub fn parse() {}"),
    "packages/core/src/NumberRoll.ts": NUMBER_ROLL_TS,
    "packages/core/src/Ticker.ts": TICKER_TS,
    "packages/core/src/Roll.ts": lines("export function Roll() {}"),
    "packages/core/src/motion.ts": lines("export function usePrefersReducedMotion() {}"),
    "src/adapters/espn.ts": lines("export function parse(body: unknown) {", "  return body;", "}"),
    "market.config.ts": lines("export default { markets: ['NBA', 'NASDAQ', 'BTC'] };"),
}

TAURI_BUMP = {"src-tauri/Cargo.toml": BASE["src-tauri/Cargo.toml"].replace('"2.3"', '"2.4"')}
README_FIX = {"README.md": README}

NUMBER_ROLL_CORE = {
    "src-tauri/src/events.rs": EVENTS_RS_AFTER,
    "src-tauri/src/ticker.rs": TICKER_RS_AFTER,
}
NUMBER_ROLL_UI = {"packages/core/src/NumberRoll.ts": NUMBER_ROLL_TS_AFTER}
NUMBER_ROLL_WORKING = {
    "packages/core/src/Ticker.ts": TICKER_TS_AFTER,
    "packages/core/src/NumberRoll.test.ts": NUMBER_ROLL_TEST_TS,
}

ESPN_PARSE = {
    "src/adapters/espn.ts": lines(
        "type Competition = { id: string; competitors: { score: string }[] };",
        "",
        "export function parse(body: { events?: { competitions: Competition[] }[] }) {",
        "  const events = body.events ?? [];",
        "  return events.flatMap((event) => event.competitions);",
        "}",
    )
}
ESPN_RETRY = {
    "src/net/retry.ts": lines(
        "export async function withRetry<T>(call: () => Promise<Response>, tries = 3) {",
        "  for (let attempt = 0; ; attempt++) {",
        "    const response = await call();",
        "    if (response.status !== 429 || attempt >= tries) return response;",
        "    await new Promise((done) => setTimeout(done, 2 ** attempt * 500));",
        "  }",
        "}",
    )
}
INTERRUPT_PLAN = {
    ".agents/plans/interruption-queue.md": lines(
        "# Plan: interruption queue for big moves", "", "See the chat's Plan tab."
    )
}
TEAM_LOGOS = {
    "packages/core/src/TeamLogo.ts": lines(
        "export function TeamLogo({ team }: { team: { logo?: string; name: string } }) {",
        "  return team.logo ?? team.name.slice(0, 2).toUpperCase();",
        "}",
    )
}

SALES_FORECAST = {
    "notebooks/forecast.ipynb": lines(
        '{"cells": [], "metadata": {}, "nbformat": 4, "nbformat_minor": 5}'
    ),
    "src/features.py": lines(
        "def features(frame):",
        "    return frame.assign(dow=frame.date.dt.dayofweek)",
    ),
    "data/november.csv": lines("date,store,sales", "2026-11-01,1,1204"),
    "data/december.csv": lines("date,store,sales", "2026-12-01,1,1311"),
}

# AlphaLox, a folder of two repos (screens 29 and 30).
CLIENT_TS = lines(
    *(f"// {n}" for n in range(1, 14)),
    "export async function request(path: string, init?: RequestInit) {",
    "  const res = await fetch(BASE + path, init);",
    "  if (!res.ok) throw new ApiError(res.status);",
    "  return res.json();",
    "}",
)
CLIENT_TS_STAGED = CLIENT_TS.replace(
    "  const res = await fetch(BASE + path, init);\n",
    '  const res = await fetch(BASE + path, {\n    ...init, credentials: "include",\n  });\n',
)
FRONTEND = {
    "package.json": lines("{", '  "name": "frontend",', '  "private": true', "}"),
    "src/api/client.ts": CLIENT_TS,
    "src/pages/Login.tsx": lines(
        'import { useState } from "react";',
        "",
        'import { signIn } from "../api/client";',
        "",
        "export function Login() {",
        '  const [email, setEmail] = useState("");',
        '  const [password, setPassword] = useState("");',
        "  return (",
        "    <form onSubmit={() => signIn(email, password)}>",
        "      <input value={email} onChange={(e) => setEmail(e.target.value)} />",
        "      <input value={password} onChange={(e) => setPassword(e.target.value)} />",
        "      <button>Sign in</button>",
        "    </form>",
        "  );",
        "}",
    ),
}
LOGIN_TSX_CHANGED = FRONTEND["src/pages/Login.tsx"].replace(
    "<button>Sign in</button>", "<button>Sign in</button> <PasskeyButton />"
)
# What the chat Sign in with passkeys writes in each repo (screen 30): +2 and +118, +41 -6.
LOGIN_PASSKEY = {
    "src/pages/Login.tsx": lines(
        'import { useState } from "react";',
        "",
        'import { signIn } from "../api/session";',
        'import { usePasskey } from "../hooks/usePasskey";',
        "",
        "export function Login({ next }: { next: string }) {",
        '  const [email, setEmail] = useState("");',
        '  const [password, setPassword] = useState("");',
        "  const passkey = usePasskey();",
        "  const [failed, setFailed] = useState<string | null>(null);",
        "",
        "  async function withPassword() {",
        "    setFailed(null);",
        "    try {",
        "      await signIn(email, password);",
        "    } catch {",
        '      setFailed("That email and password do not match.");',
        "    }",
        "  }",
        "",
        "  async function withPasskey() {",
        "    setFailed(null);",
        "    try {",
        "      await passkey.signIn();",
        "    } catch {",
        '      setFailed("The passkey was not accepted.");',
        "    }",
        "  }",
        "",
        "  return (",
        '    <form className="login" onSubmit={withPassword}>',
        "      <label>",
        "        Email",
        "        <Field value={email} onChange={setEmail} />",
        "      </label>",
        "      <label>",
        "        Password",
        "        <Field value={password} onChange={setPassword} secret />",
        "      </label>",
        '      <button type="submit">Sign in with a password</button>',
        "      {passkey.available && (",
        '        <button type="button" onClick={withPasskey}>',
        "          Use a passkey",
        "        </button>",
        "      )}",
        '      {failed && <p role="alert">{failed}</p>}',
        "    </form>",
        "  );",
        "}",
        "",
    ),
}
USE_PASSKEY_TS = lines("export function usePasskey() {", "  return null;", "}")
BACKEND = {
    "Cargo.toml": lines("[package]", 'name = "backend"', 'version = "0.1.0"'),
    "src/routes.rs": lines(
        "//! The API's routes.",
        "",
        "use axum::routing::{get, post};",
        "use axum::Router;",
        "",
        "use crate::auth::{login, passkey};",
        "",
        *(f"// {n}" for n in range(8, 30)),
        "",
        "pub fn routes() -> Router {",
        "    Router::new()",
        '        .route("/auth/login", post(login))',
        "}",
    ),
}
BACKEND_AUTH = {"src/auth/mod.rs": lines("pub mod login;")}
ROUTES_PASSKEY = {
    "src/routes.rs": BACKEND["src/routes.rs"].replace(
        "    Router::new()\n",
        "    Router::new()\n"
        '        .route("/auth/passkey/start", post(passkey::start))\n'
        '        .route("/auth/passkey/finish", post(passkey::finish))\n',
    )
}


def _handler(name: str, what: str) -> list[str]:
    return [
        f"/// {what}",
        f"pub async fn {name}(State(app): State<App>, body: Json<{name.title()}>) -> Result<Reply> {{",
        "    let user = app.users.by_email(&body.email).await?;",
        f"    let challenge = app.passkeys.{name}(&user, &body)?;",
        "    app.sessions.save(&user, &challenge).await?;",
        "    Ok(Reply::from(challenge))",
        "}",
        "",
    ]


PASSKEY = {
    "src/auth/passkey.rs": lines(
        *_handler("start", "Begins a sign-in: a challenge for the browser."),
        *_handler("finish", "Ends it: the browser's answer, checked."),
        *(f"// The credential's field {n}." for n in range(1, 103)),
    )
}


# Ethera, a folder of two repos worked hands-on (screen 34). What Invoice export to CSV leaves to
# commit: +34 -2, +41 and +28 in backend; +22 -5 and +60 in frontend.
def _list(changed: bool) -> str:
    def either(before: list[str], after: list[str]) -> list[str]:
        return after if changed else before

    return lines(
        'import { Table } from "./Table";',
        'import { Toolbar } from "./Toolbar";',
        "",
        *(f"// {n}" for n in range(4, 52)),
        "export function InvoiceList({ filters }: Props) {",
        "  const invoices = useInvoices(filters);",
        *either([], ["  const exportUrl = `/invoices/export.csv?${toQuery(filters)}`;"]),
        "  return (",
        "    <main>",
        "      <h1>Invoices</h1>",
        *(f"      {{/* {n} */}}" for n in range(1, 6)),
        *either(
            ['      <Toolbar title="Invoices" />'],
            [
                '      <Toolbar title="Invoices">',
                '        <a className="btn" href={exportUrl}>Export CSV</a>',
                "      </Toolbar>",
            ],
        ),
        *(f"      {{/* {n} */}}" for n in range(6, 14)),
        *either([], ['      {console.log("filters", filters)}']),
        *(f"      {{/* {n} */}}" for n in range(14, 24)),
        *either(
            [f"      <Column name={{{n}}} />" for n in range(1, 5)],
            [f'      <Column key="{n}" name={{columns[{n}]}} />' for n in range(1, 18)],
        ),
        "    </main>",
        "  );",
        "}",
    )


INVOICES_TS = lines(
    'import { Router } from "express";',
    "",
    "export const invoices = Router();",
    'invoices.get("/", (_, res) => res.json([]));',
    'invoices.get("/:id", (_, res) => res.json({}));',
)
ETHERA_BACKEND = {"src/routes/invoices.ts": INVOICES_TS}
ETHERA_FRONTEND = {"src/InvoiceList.tsx": _list(False)}
ETHERA_BACKEND_CHANGED = {
    "src/routes/invoices.ts": lines(
        *INVOICES_TS.splitlines()[:3],
        *(f"invoices.use(step{n});" for n in range(1, 35)),
    ),
    "src/csv.ts": lines(*(f"export const column{n} = {n};" for n in range(1, 42))),
    "src/routes/invoices.test.ts": lines(*(f'test("row {n}", row({n}));' for n in range(1, 29))),
}
ETHERA_FRONTEND_CHANGED = {
    "src/InvoiceList.tsx": _list(True),
    "src/debug/mockInvoices.ts": lines(*(f"export const mock{n} = {n};" for n in range(1, 61))),
}


# Ethera as the screens that are easy to follow show it (41 to 47), with Python in backend. What
# Invoice export to CSV commits: +34 -2 and +41, then +28, in backend; +13 -1, then +9 -4, in
# frontend. The new route is at line 44 of its file, as on screen 44.
_LIST_ROUTE = [
    *(f"# {n}" for n in range(3, 40)),
    '@router.get("/invoices")',
    "def list_invoices(q: InvoiceQuery = Depends()):",
    "    return invoices.search(q)",
    "",
]
_EXPORT_ROUTE = [
    '@router.get("/invoices/export.csv")',
    "def export_invoices(q: InvoiceQuery = Depends()):",
    "    rows = invoices.search(q, limit=None)",
    "    return StreamingResponse(csv.rows(rows),",
    '        media_type="text/csv",',
    '        headers={"Content-Disposition": "attachment; filename=invoices.csv"})',
]
_SHOWN = [f"      <Column name={{{n}}} />" for n in range(1, 5)]
_TOOLBAR = '      <Toolbar title="Invoices" />'


def _invoice_list(toolbar: list[str], columns: list[str]) -> str:
    return lines(
        'import { Table } from "./Table";',
        *(f"// {n}" for n in range(2, 20)),
        "export function InvoiceList({ filters }: Props) {",
        "  return (",
        "    <main>",
        *toolbar,
        *(f"      {{/* {n} */}}" for n in range(1, 10)),
        *columns,
        "    </main>",
        "  );",
        "}",
    )


EASY_BACKEND = {
    "app/routers/invoices.py": lines(
        "from fastapi import APIRouter, Depends",
        "from app.models import InvoiceQuery",
        *_LIST_ROUTE,
    ),
    "app/settings.py": lines('EXPORT_LIMIT = "10_000"'),
}
EASY_FRONTEND = {"src/InvoiceList.tsx": _invoice_list([_TOOLBAR], _SHOWN)}
EASY_ROUTE = {
    "app/routers/invoices.py": lines(
        "from fastapi import APIRouter, Depends, StreamingResponse",
        "from app import csv, InvoiceQuery",
        *_LIST_ROUTE,
        *_EXPORT_ROUTE,
        *(f"# Streams part {n}." for n in range(1, 27)),
    ),
    "app/csv.py": lines(*(f"COLUMN_{n} = {n}" for n in range(1, 42))),
}
EASY_ROUTE_WHY = (
    "The list's filters already live in `InvoiceQuery`, so the export reuses them: it exports "
    "exactly what the list shows. Rows stream, so a large export doesn't load into memory."
)
# What Team seats on the billing page commits.
EASY_SEATS = {"app/seats.py": lines(*(f"SEAT_{n} = {n}" for n in range(1, 13)))}
EASY_ROUTE_TEST = {
    "tests/test_export.py": lines(*(f"# Row {n} has its amount." for n in range(1, 29)))
}
_BUTTON = [
    '      <Toolbar title="Invoices">',
    *(f"        {{/* Export CSV, part {n} */}}" for n in range(1, 12)),
    "      </Toolbar>",
]
EASY_BUTTON = {"src/InvoiceList.tsx": _invoice_list(_BUTTON, _SHOWN)}
# As it is while the button is being made (screen 42).
EASY_BUTTON_FIRST = {
    "src/InvoiceList.tsx": _invoice_list(
        [
            '      <Toolbar title="Invoices">',
            '        <a className="btn" href={exportUrl}>',
            "          Export CSV",
            "        </a>",
            "      </Toolbar>",
        ],
        _SHOWN,
    )
}
EASY_FILTERS = {
    "src/InvoiceList.tsx": _invoice_list(
        _BUTTON, [f'      <Column key="{n}" filters={{filters}} />' for n in range(1, 10)]
    )
}

# What main has once the chat is done, on the same lines (screen 47).
CONFLICTS_BACKEND = {
    "app/routers/invoices.py": lines(
        "from fastapi import APIRouter, Depends, Request",
        "from app.models import InvoiceQuery, Team, current_team",
        *_LIST_ROUTE,
        _EXPORT_ROUTE[0],
        "def export_invoices(q: InvoiceQuery = Depends(),",
        "                    team: Team = Depends(current_team)):",
        "    rows = invoices.search(q, team=team)",
        *_EXPORT_ROUTE[3:],
        *(f"# Streams part {n}." for n in range(1, 27)),
    ),
    "app/csv.py": lines(*(f"COLUMN_{n} = {n * 2}" for n in range(1, 42))),
}
CONFLICTS_FRONTEND = {
    "src/InvoiceList.tsx": _invoice_list(['      <Toolbar title="Team invoices" />'], _SHOWN)
}

# What screen 52 has besides: staged in frontend, on release/2.5; not staged in backend, whose
# develop has two commits to push.
_BANNER_TOP = [
    *(f"// {n}" for n in range(1, 12)),
    "export function TrialBanner({ daysLeft }: Props) {",
]
COMMIT_TO_FRONTEND = {
    "src/TrialBanner.tsx": lines(
        *_BANNER_TOP, '  return <div className="banner">', "    {daysLeft} days left in your trial"
    )
}
COMMIT_TO_BANNER = {
    "src/TrialBanner.tsx": lines(
        *_BANNER_TOP,
        '  return <div className="banner banner--wrap">',
        "    {daysLeft} days left in your trial",
        '    <a href="/billing">Choose a plan</a>',
    ),
    "src/TrialBanner.test.tsx": lines('test("wraps on a small screen", () => {});'),
}
COMMIT_TO_BACKEND = ("Log slow queries", "Name the slow query's route")

# What screen 44 has besides: not committed in your checkout, and in the chats' worktrees.
BY_TASK_YOURS = {
    "app/settings.py": lines('EXPORT_LIMIT = "50_000"'),
    ".knowledge/invoices.md": lines("# Invoices", "", "- An export has what the list shows."),
}
BY_TASK_EXPORT = {
    "app/routers/invoices.py": EASY_ROUTE["app/routers/invoices.py"].replace(
        "    rows = invoices.search(q, limit=None)",
        "    rows = invoices.search(q, limit=settings.EXPORT_LIMIT)",
    ),
    "app/paging.py": lines("PAGE = 1_000"),
}
BY_TASK_SEATS_MORE = {
    "app/seats.py": lines(*(f"SEAT_{n} = {n * 2}" for n in range(1, 13))),
    "app/billing/prices.py": lines("SEAT = 12"),
    "tests/test_seats.py": lines("# A team of none has no seats."),
}
BY_TASK_AUDIT = (
    "Add the audit table",
    "Record who changed a role",
    "Record sign-ins",
    "List the log for admins",
    "Test the audit log",
)

# What the last commit of develop writes in each repo before a release, and what is changed since and
# not committed (screen 53).
RELEASE_LAST = {
    "backend": {"app/settings.py": lines('EXPORT_LIMIT = "10_000"')},
    "frontend": COMMIT_TO_FRONTEND,
}
RELEASE_CHANGED = {
    "backend": {"app/settings.py": lines('EXPORT_LIMIT = "50_000"')},
    "frontend": COMMIT_TO_BANNER,
}
