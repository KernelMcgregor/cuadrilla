// The design's own drawings, for what lucide draws otherwise: on lucide's 24 grid, so that they
// take its sizes and strokes.

import { createLucideIcon } from "lucide-react";

export const Branches = createLucideIcon("branches", [
  ["circle", { cx: "6", cy: "5", r: "3", key: "top" }],
  ["circle", { cx: "6", cy: "19", r: "3", key: "bottom" }],
  ["circle", { cx: "18", cy: "7", r: "3", key: "side" }],
  ["path", { d: "M6 8v8", key: "trunk" }],
  ["path", { d: "M18 10c0 4-4.5 5-12 6", key: "branch" }],
]);

export const Merge = createLucideIcon("merge", [
  ["circle", { cx: "6", cy: "5", r: "2.5", key: "top" }],
  ["circle", { cx: "6", cy: "19", r: "2.5", key: "bottom" }],
  ["circle", { cx: "18", cy: "12", r: "2.5", key: "side" }],
  ["path", { d: "M6 7.5v9", key: "trunk" }],
  ["path", { d: "M6 7.5c0 3 3 4.5 9.5 4.5", key: "in" }],
]);

export const Target = createLucideIcon("target", [
  ["circle", { cx: "12", cy: "12", r: "10", key: "ring" }],
  ["circle", { cx: "12", cy: "12", r: "2", key: "middle" }],
]);

export const Note = createLucideIcon("note", [
  ["path", { d: "M3 22V2.5h18V20H5z", key: "page" }],
  ["path", { d: "M8 8h8", key: "first" }],
  ["path", { d: "M8 12.5h6", key: "second" }],
]);

export const Steps = createLucideIcon("steps", [
  ["rect", { x: "2", y: "3", width: "6.5", height: "5", rx: "1", key: "first" }],
  ["rect", { x: "15.5", y: "3", width: "6.5", height: "5", rx: "1", key: "second" }],
  ["rect", { x: "8.75", y: "16", width: "6.5", height: "5", rx: "1", key: "third" }],
  ["path", { d: "M8.5 5.5h7", key: "across" }],
  ["path", { d: "M18.75 8v1.5c0 3-6.5 2-6.5 5V16", key: "down" }],
]);

export const Bars = createLucideIcon("bars", [
  ["path", { d: "M1.5 21h21", key: "base" }],
  ["path", { d: "M4 21V10", key: "first" }],
  ["path", { d: "M10.5 21V3", key: "second" }],
  ["path", { d: "M17 21v-8", key: "third" }],
]);
