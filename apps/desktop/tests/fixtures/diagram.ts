// A stand-in for `window.openfleet.diagram`: every page is there, and nothing is saved or opened.

import { vi } from "vitest";

import type { OpenfleetApi } from "../../src/preload";

export const fakeDiagram = () =>
  ({
    prepare: vi.fn(async () => {}),
    open: vi.fn(async () => {}),
    export: vi.fn(async () => true),
  }) satisfies OpenfleetApi["diagram"];
