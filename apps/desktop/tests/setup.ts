// Runs before each test file (vitest.config.mts).

import { configure } from "@testing-library/dom";

// How long `waitFor` and `findBy…` wait. The default second is too short for a file's first render
// on a loaded machine. A wait ends as soon as it holds, so only a failing test takes longer.
configure({ asyncUtilTimeout: 5000 });
