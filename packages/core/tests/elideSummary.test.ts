import { describe, it, expect } from "vitest";
import { buildOmittedResult, OMITTED_RESULT_MAX, summarizeToolBody } from "../src/context/elideSummary.js";

describe("elideSummary", () => {
  it("extracts headings and function signatures from a read_file body", () => {
    const content = [
      "# Deploy script",
      "",
      "export function prepare() {",
      "  return 1;",
      "}",
      "function pull() {}",
      "const ignoredNoise = 1;",
      "// Credential layout details here",
    ].join("\n");
    const stub = buildOmittedResult({
      name: "read_file",
      detail: "docker/install.sh",
      chars: content.length,
      content,
      note: "下面是从原文抽出的要点，不是全文。若还需要更多细节，派 explore 去读，不要自己分段重读。",
    });
    expect(stub.startsWith(`此前 read_file 的结果已省略（docker/install.sh，${content.length} 字）。`)).toBe(true);
    expect(stub).toContain("# Deploy script");
    expect(stub).toContain("export function prepare()");
    expect(stub).toContain("function pull()");
    expect(stub).toContain("派 explore 去读，不要自己分段重读");
    expect(stub).not.toContain("需要时再读");
    expect(stub.length).toBeLessThanOrEqual(OMITTED_RESULT_MAX);
  });

  it("keeps the keyword_search query and hit paths", () => {
    const content = [
      "docker/install.sh:12:prepare",
      "docker/install.sh:40:prepare",
      "docker/lib/credential-install.sh:8:seal",
    ].join("\n");
    const extract = summarizeToolBody("keyword_search", content, { path: "docker", queries: ["prepare", "seal"] });
    expect(extract).toContain("查询：prepare、seal");
    expect(extract).toContain("docker/install.sh");
    expect(extract).toContain("docker/lib/credential-install.sh");
  });

  it("keeps the powershell command and the last lines of output", () => {
    const content = ["skip me", "file.txt", "done 0"].join("\n");
    const extract = summarizeToolBody("powershell", content, { command: "Get-ChildItem docker" });
    expect(extract).toContain("命令：Get-ChildItem docker");
    expect(extract).toContain("done 0");
    expect(extract).toContain("file.txt");
  });

  it("clamps a stub that would otherwise exceed the cap", () => {
    const content = Array.from({ length: 8 }, (_, i) => `export function name${i}VeryLongHelperSignatureWithExtraWords() { return ${i}; }`).join("\n");
    const stub = buildOmittedResult({
      name: "read_file",
      detail: "huge.ts",
      chars: 20_000,
      content,
      note: "下面是从原文抽出的要点，不是全文。若还需要更多细节，派 explore 去读，不要自己分段重读。",
    });
    expect(stub.length).toBe(OMITTED_RESULT_MAX);
    expect(stub.endsWith("…")).toBe(true);
    expect(stub).toContain("此前 read_file 的结果已省略（huge.ts，20000 字）");
  });
});
