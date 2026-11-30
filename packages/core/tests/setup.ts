import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Calibration and config writes must never touch the developer's real agent home.
// Each test file gets its own home, so usage from one file cannot inflate another's estimates.
process.env.LONG_TASK_AGENT_HOME = mkdtempSync(join(tmpdir(), "agent-test-home-"));
