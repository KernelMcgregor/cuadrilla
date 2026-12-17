// The workflow JSON Schema agentd validates against, read from the service, so the form's tests
// follow the schema as it is.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Schema } from "../../src/renderer/workflows/schema";

// A path from this file: under jsdom, import.meta.url is no file URL.
const FILE = resolve(__dirname, "../../../../services/agentd/src/agentd/schemas/workflow.schema.json");

export const WORKFLOW_SCHEMA: Schema = JSON.parse(readFileSync(FILE, "utf-8"));
