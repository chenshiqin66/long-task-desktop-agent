import { describe, expect, it } from "vitest";
import { buildRgArgs, parseRgOutput } from "../src/tools/grepRg.js";

describe("grepRg", () => {
  it("构造 fixed-string 参数，include、默认排除、用户 exclude 按顺序", () => {
    expect(buildRgArgs({ pattern: "a.b", path: ".", include: ["*.ts"], exclude: ["dist/**"], ignoreCase: true, regex: false, contextLines: 2 }))
      .toEqual(expect.arrayContaining(["--fixed-strings", "--ignore-case", "-g", "*.ts", "-g", "!dist/**", "--context", "2"]));
  });
  it("同一 path:line 的重复输出去重", () => {
    const out = parseRgOutput("a.ts:1:foo\na.ts:1:foo\na.ts:2:bar\n");
    expect(out.hits).toHaveLength(2);
  });
});
