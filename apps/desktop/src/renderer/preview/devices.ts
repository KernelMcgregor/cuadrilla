// The sizes a preview can take. Responsive fills the panel; the others are a viewport of that
// size, never larger than the panel (src/main/previews.ts fits it).

import type { Size } from "../../main/previews";

export interface Device {
  id: string;
  label: string;
  size: Size | null;
}

export const DEVICES: Device[] = [
  { id: "responsive", label: "Responsive", size: null },
  { id: "phone", label: "Phone", size: { width: 390, height: 844 } },
  { id: "tablet", label: "Tablet", size: { width: 820, height: 1180 } },
  { id: "laptop", label: "Laptop", size: { width: 1280, height: 800 } },
];
