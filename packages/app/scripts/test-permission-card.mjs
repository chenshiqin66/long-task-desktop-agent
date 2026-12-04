import assert from "node:assert/strict";
import { permissionCardCopy } from "../dist/src/renderer/permissionCard.js";

const turn = permissionCardCopy("turn");
assert.equal(turn.title, "需要确认才能执行");
assert.equal(turn.allowOnceLabel, "只允许一次");
assert.equal(turn.allowLabel, "允许这一轮");
assert.equal(turn.denyLabel, "拒绝");
assert.equal(turn.stopLabel, "停止");
assert.equal(turn.hint, "停止会打断这一轮，但不会中止已经在后台运行的子代理。");

const mcp = permissionCardCopy("mcp");
assert.equal(mcp.title, "需要确认这次 MCP 调用");
assert.equal(mcp.allowOnceLabel, null);
assert.equal(mcp.allowLabel, "允许这一次");
assert.equal(mcp.denyLabel, "拒绝");
assert.equal(mcp.stopLabel, "停止");
assert.match(mcp.hint, /只允许这一次调用/);
assert.doesNotMatch(mcp.hint, /允许这一轮/);

console.log("permission card tests ok");
