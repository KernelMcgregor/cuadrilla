// One terminal on the page, drawn by xterm.js.

import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";

import { DEFAULT_APPEARANCE, tokenColour, useAppearance, useDark } from "../design/appearance";
import { noteSelection } from "./selection";

/** The terminal's text beside the window's, as designed: 12.5 px at 13, and 12 for one of several
 *  side by side. */
const TEXT = { alone: 12.5 / 13, beside: 12 / 13 };

/** xterm.js draws outside CSS: it is given the tokens' values. */
function look(beside: boolean) {
  const root = getComputedStyle(document.documentElement);
  const size = parseFloat(root.fontSize) || DEFAULT_APPEARANCE.textSize;
  const text = tokenColour("--text");
  const surface = tokenColour("--surface-side");
  const red = tokenColour("--failed");
  const green = tokenColour("--passed");
  const yellow = tokenColour("--waiting");
  const blue = tokenColour("--review");
  const magenta = tokenColour("--merged");
  return {
    fontFamily: root.getPropertyValue("--font-code").trim() || "monospace",
    fontSize: Math.round(size * TEXT[beside ? "beside" : "alone"] * 10) / 10,
    lineHeight: beside ? 1.29 : 1.25,
    theme: {
      background: surface,
      foreground: text,
      cursor: text,
      cursorAccent: surface,
      selectionBackground: tokenColour("--surface-selected"),
      red,
      green,
      yellow,
      blue,
      magenta,
      brightBlack: tokenColour("--text-muted"),
      brightRed: red,
      brightGreen: green,
      brightYellow: yellow,
      brightBlue: blue,
      brightMagenta: magenta,
    },
  };
}

/** One terminal in xterm.js: what it showed so far, then what comes; keys go to its shell. One of
 *  several side by side (`beside`) leaves the focus where it is, and shows its cursor only when
 *  it has it. */
export function TerminalView({ id, beside = false }: { id: string; beside?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const appearance = useAppearance();
  const dark = useDark();

  useEffect(() => {
    const api = window.openfleet.terminal;
    const term = new Terminal({
      cursorBlink: true,
      cursorInactiveStyle: beside ? "none" : "outline",
      scrollback: 5000,
      // The 16 ANSI colours are made for a dark background: on a light one they get darker.
      minimumContrastRatio: 4.5,
      ...look(beside),
    });
    const fit = new FitAddon();
    view.current = { term, fit };
    term.loadAddon(fit);
    term.open(host.current!);
    // Output pushed before the scrollback arrives is part of it: main appends each chunk to the
    // scrollback and pushes it in one synchronous step, and its messages to this window keep
    // their order, the reply to `attach` included.
    let ready = false;
    const stopData = api.onData((from, chunk) => {
      if (from === id && ready) term.write(chunk);
    });
    let gone = false;
    api.attach(id).then((scrollback) => {
      if (gone) return;
      term.write(scrollback);
      ready = true;
    });
    const input = term.onData((data) => api.write(id, data));
    const sized = term.onResize(({ cols, rows }) => api.resize(id, cols, rows));
    // The selection stays noted when the view closes, for the Session composer to attach.
    const selecting = term.onSelectionChange(() => noteSelection(id, term.getSelection()));
    const refit = () => {
      try {
        fit.fit();
      } catch {
        // Not laid out yet.
      }
    };
    refit();
    api.resize(id, term.cols, term.rows);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refit);
    observer?.observe(host.current!);
    if (!beside) term.focus();
    return () => {
      gone = true;
      observer?.disconnect();
      stopData();
      input.dispose();
      sized.dispose();
      selecting.dispose();
      term.dispose();
      view.current = null;
    };
  }, [id, beside]);

  useEffect(() => {
    if (view.current === null) return;
    Object.assign(view.current.term.options, look(beside));
    try {
      view.current.fit.fit(); // another text size fits other columns
    } catch {
      // Not laid out yet.
    }
  }, [appearance, dark, beside]);

  return <div className="terminal-view" data-testid="terminal-view" ref={host} />;
}
