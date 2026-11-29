import assert from "node:assert/strict";
import { permissionCardCopy } from "../dist/src/renderer/permissionCard.js";

const turn = permissionCardCopy("turn");
assert.equal(turn.title, "需要确认才能执行");
assert.equal(turn.allowOnceLabel, "只允许一次");
assert.equal(turn.allowLabel, "允许这一轮");
assert.equal(turn.denyLabel, "拒绝");
assert.equal(turn.stopLabel, "停止");
assert.match(turn.hint, /「只允许一次」只放行当前这一条/);
assert.match(turn.hint, /「允许这一轮」之后，这一轮剩下的写操作和命令不再逐条询问/);
assert.doesNotMatch(turn.hint, /^允许后，这一轮剩下的写操作/);
assert.match(turn.hint, /认得出的删盘根、格式化磁盘命令始终不执行/);
assert.match(turn.hint, /停止会打断这一轮，但不会中止已经在后台运行的子代理/);

const mcp = permissionCardCopy("mcp");
assert.equal(mcp.title, "需要确认这次 MCP 调用");
assert.equal(mcp.allowOnceLabel, null);
assert.equal(mcp.allowLabel, "允许这一次");
assert.equal(mcp.denyLabel, "拒绝");
assert.equal(mcp.stopLabel, "停止");
assert.match(mcp.hint, /只允许这一次调用/);
assert.doesNotMatch(mcp.hint, /允许这一轮/);

console.log("permission card tests ok");
