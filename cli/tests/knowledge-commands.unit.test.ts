import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Command } from "commander";
import { registerKnowledgeCommand } from "../src/commands/knowledge.js";
import * as http from "../src/lib/http.js";
import { ApiError } from "../src/lib/http.js";

const DATASET = "ds-1";
const DOCUMENT = "doc-1";
const MODULE = "mod-1";
const PRODUCT = "prod-1";

async function run(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  registerKnowledgeCommand(program);
  await program.parseAsync(["node", "cawplan", "knowledge", ...args], { from: "node" });
}

describe("knowledge commands (document modules)", () => {
  let tmpDir: string;
  let request: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "knowledge-cmd-test-"));
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
    request = vi.spyOn(http, "cawplanRequest");
    vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  test("datasets list prints C1-safe JSON without changing returned data", async () => {
    const payload = {code: "SUCCESS", data: [{id: DATASET, name: "name\u009b2J", note: "\u009d52;c;canary\u009c"}]};
    request.mockResolvedValue(payload);
    await run(["datasets", "list"]);
    const output = vi.mocked(console.log).mock.calls.at(-1)![0] as string;
    expect(JSON.parse(output)).toEqual(payload);
    expect(output).not.toContain("\u009b");
    expect(output).not.toContain("\u009d");
  });

  test("datasets create --owner-product sends product_id and does not link when no --product", async () => {
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { id: DATASET } });

    await run(["datasets", "create", "--name", "Docs", "--owner-product", PRODUCT]);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/v1/public/openapi/knowledge/datasets",
      body: { name: "Docs", product_id: PRODUCT },
    });
  });

  test("datasets create --owner-product + --product owns and links, with no module call", async () => {
    request
      .mockResolvedValueOnce({ code: "SUCCESS", msg: "success", data: { id: DATASET } })
      .mockResolvedValueOnce({ code: "SUCCESS", msg: "success", data: { product_ids: [PRODUCT] } });

    await run(["datasets", "create", "--name", "Docs", "--owner-product", PRODUCT, "--product", PRODUCT]);

    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, {
      method: "POST",
      path: "/api/v1/public/openapi/knowledge/datasets",
      body: { name: "Docs", product_id: PRODUCT },
    });
    expect(request).toHaveBeenNthCalledWith(2, {
      method: "PUT",
      path: `/api/v1/public/openapi/knowledge/datasets/${DATASET}/products`,
      body: { product_ids: [PRODUCT] },
    });
  });

  test("datasets create no longer accepts --module", async () => {
    await expect(run(["datasets", "create", "--name", "Docs", "--module", MODULE])).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  test("datasets products set-module is removed", async () => {
    await expect(
      run(["datasets", "products", "set-module", "--dataset", DATASET, "--product", PRODUCT, "--module", MODULE]),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  test("documents upload --text-file --module sets module_id in the JSON body", async () => {
    const textPath = join(tmpDir, "notes.md");
    writeFileSync(textPath, "# hello", "utf8");
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { document: { id: DOCUMENT } } });

    await run(["documents", "upload", "--dataset", DATASET, "--text-file", textPath, "--module", MODULE, "--force"]);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: `/api/v1/public/openapi/knowledge/datasets/${DATASET}/documents/create-by-text`,
      body: { name: "notes.md", text: "# hello", module_id: MODULE },
    });
  });

  test("documents update --text-file sends text only, never name", async () => {
    const textPath = join(tmpDir, "new.md");
    writeFileSync(textPath, "# updated\n", "utf8");
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: {} });

    await run(["documents", "update", "--dataset", DATASET, "--document", DOCUMENT, "--text-file", textPath]);

    expect(request).toHaveBeenCalledTimes(1);
    const call = request.mock.calls[0][0] as { method: string; path: string; body: Record<string, unknown> };
    expect(call.method).toBe("POST");
    expect(call.path).toBe(`/api/v1/public/openapi/knowledge/datasets/${DATASET}/documents/${DOCUMENT}/update-by-text`);
    expect(call.body).toEqual({ text: "# updated\n" });
    expect(call.body).not.toHaveProperty("name");
  });

  test("documents upload --file --module appends a module_id form field", async () => {
    const filePath = join(tmpDir, "spec.md");
    writeFileSync(filePath, "# spec", "utf8");
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { job_id: "job-1", status: "pending" } });

    await run(["documents", "upload", "--dataset", DATASET, "--file", filePath, "--module", MODULE, "--force", "--no-wait"]);

    expect(request).toHaveBeenCalledTimes(1);
    const call = request.mock.calls[0][0] as { path: string; formData: FormData };
    expect(call.path).toBe(`/api/v1/public/openapi/knowledge/datasets/${DATASET}/documents/create-by-file`);
    expect(call.formData.get("module_id")).toBe(MODULE);
    expect(JSON.parse(call.formData.get("data") as string)).toEqual({ indexing_technique: "high_quality" });
  });

  test("documents upload without --module sends no module_id", async () => {
    const textPath = join(tmpDir, "notes.md");
    writeFileSync(textPath, "# hello", "utf8");
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: {} });

    await run(["documents", "upload", "--dataset", DATASET, "--text-file", textPath, "--force"]);

    const call = request.mock.calls[0][0] as { body: Record<string, unknown> };
    expect(call.body).not.toHaveProperty("module_id");
  });

  describe("local file policy (CWP-26673)", () => {
    let home: string;
    let key: string;
    beforeEach(() => {
      home = join(tmpDir, "home");
      key = join(home, ".ssh", "id_rsa");
      mkdirSync(join(home, ".ssh"), { recursive: true });
      // Assemble the synthetic header at runtime to keep secret scanners useful.
      writeFileSync(key, ["-----BEGIN OPENSSH ", "PRIVATE KEY-----"].join(""), "utf8");
      vi.spyOn(os, "homedir").mockReturnValue(home);
      request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { job_id: "job-1" } });
    });

    const refusedOutput = () => JSON.parse(errorSpy.mock.calls.at(-1)![0] as string) as {
      code: string;
      data: { refused: Array<{ file: string; msg: string }> };
    };

    test.each([
      ["upload --file", ["documents", "upload", "--dataset", DATASET, "--force", "--no-wait", "--file"]],
      ["upload --text-file", ["documents", "upload", "--dataset", DATASET, "--force", "--text-file"]],
      ["update --file", ["documents", "update", "--dataset", DATASET, "--document", DOCUMENT, "--no-wait", "--file"]],
      ["update --text-file", ["documents", "update", "--dataset", DATASET, "--document", DOCUMENT, "--text-file"]],
    ])("%s refuses ~/.ssh/id_rsa even with --allow-outside-cwd", async (_name, args) => {
      await run([...args, key, "--allow-outside-cwd"]);
      expect(request).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(refusedOutput()).toMatchObject({
        code: "ERROR",
        data: { refused: [{ file: key, msg: "refused: credential file (~/.ssh) is never uploaded" }] },
      });
    });

    test("refuses files outside the cwd unless --allow-outside-cwd, and uploads nothing of the batch", async () => {
      const outside = join(home, "Documents", "notes.md");
      mkdirSync(join(home, "Documents"), { recursive: true });
      writeFileSync(outside, "# private", "utf8");
      vi.spyOn(process, "cwd").mockReturnValue(join(tmpDir, "work"));
      mkdirSync(join(tmpDir, "work"));
      writeFileSync(join(tmpDir, "work", "a.md"), "# a", "utf8");

      await run(["documents", "upload", "--dataset", DATASET, "--force", "--text-file", join(tmpDir, "work", "a.md"), "--text-file", outside]);
      expect(request).not.toHaveBeenCalled();
      expect(refusedOutput().data.refused.map((r) => r.file)).toEqual([outside]);

      process.exitCode = undefined;
      await run(["documents", "upload", "--dataset", DATASET, "--force", "--text-file", outside, "--allow-outside-cwd"]);
      expect(request).toHaveBeenCalledTimes(1);
      expect((request.mock.calls[0][0] as { body: { text: string } }).body.text).toBe("# private");
      expect(process.exitCode).toBeUndefined();
    });

    test("a cwd of $HOME confines nothing", async () => {
      const doc = join(home, "Documents", "notes.md");
      mkdirSync(join(home, "Documents"), { recursive: true });
      writeFileSync(doc, "# private", "utf8");
      vi.spyOn(process, "cwd").mockReturnValue(home);

      await run(["documents", "update", "--dataset", DATASET, "--document", DOCUMENT, "--text-file", doc]);
      expect(request).not.toHaveBeenCalled();
      expect(refusedOutput().data.refused[0]!.msg).toMatch(/is your home directory or above it/);
    });
  });

  test("documents set-module --module PUTs the module id", async () => {
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: null });

    await run(["documents", "set-module", "--dataset", DATASET, "--document", DOCUMENT, "--module", MODULE]);

    expect(request).toHaveBeenCalledWith({
      method: "PUT",
      path: `/api/v1/public/openapi/knowledge/datasets/${DATASET}/documents/${DOCUMENT}/module`,
      body: { module_id: MODULE },
    });
  });

  test("documents set-module --clear PUTs an empty module id", async () => {
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: null });

    await run(["documents", "set-module", "--dataset", DATASET, "--document", DOCUMENT, "--clear"]);

    expect(request).toHaveBeenCalledWith({
      method: "PUT",
      path: `/api/v1/public/openapi/knowledge/datasets/${DATASET}/documents/${DOCUMENT}/module`,
      body: { module_id: "" },
    });
  });

  test("documents set-module rejects both --module and --clear", async () => {
    await run(["documents", "set-module", "--dataset", DATASET, "--document", DOCUMENT, "--module", MODULE, "--clear"]);

    expect(request).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(errorSpy.mock.calls[0][0] as string)).toEqual({
      code: "ERROR",
      data: null,
      msg: "Use --module or --clear, not both",
    });
  });

  test("documents set-module rejects neither --module nor --clear", async () => {
    await run(["documents", "set-module", "--dataset", DATASET, "--document", DOCUMENT]);

    expect(request).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(errorSpy.mock.calls[0][0] as string).code).toBe("ERROR");
  });

  test("modules create POSTs the module name to the product's module tree", async () => {
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { id: MODULE } });

    await run(["modules", "create", "--product", PRODUCT, "--name", "Specs"]);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: `/api/v1/public/openapi/product/${PRODUCT}/module-tree`,
      body: { name: "Specs" },
    });
  });

  test("modules create --parent sends parent_id", async () => {
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { id: "mod-2" } });

    await run(["modules", "create", "--product", PRODUCT, "--name", "API", "--parent", MODULE]);

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: `/api/v1/public/openapi/product/${PRODUCT}/module-tree`,
      body: { name: "API", parent_id: MODULE },
    });
  });

  test("modules create requires --name", async () => {
    await expect(run(["modules", "create", "--product", PRODUCT])).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  test("modules list reads the product's module tree", async () => {
    request.mockResolvedValue({ code: "SUCCESS", msg: "success", data: { nodes: [{ id: MODULE, name: "Specs" }] } });

    await run(["modules", "list", "--product", PRODUCT]);

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET", path: `/api/v1/public/openapi/product/${PRODUCT}/module-tree` }),
    );
  });

  test("documents get --id resolves a short link, then reads the document it names", async () => {
    request.mockImplementation(async (req: {path: string; query?: Record<string, string>}) => {
      if (req.path === "/api/v1/public/openapi/knowledge/documents/resolve") {
        expect(req.query).toEqual({identifier: "https://app.cawplan.com/browse/knowledge/KBD-03798"});
        return {code: "SUCCESS", data: {dataset_id: DATASET, document_id: DOCUMENT, display_id: "KBD-03798", name: "Doc"}};
      }
      expect(req.path).toBe(`/api/v1/public/openapi/knowledge/datasets/${DATASET}/documents/${DOCUMENT}/content`);
      return {code: "SUCCESS", data: {name: "Doc", content: "# Title\nbody\n", status: "completed"}};
    });
    await run(["documents", "get", "--id", "https://app.cawplan.com/browse/knowledge/KBD-03798", "--refresh", "--no-interactive"]);
    const output = vi.mocked(console.log).mock.calls.at(-1)![0] as string;
    expect(JSON.parse(output).data.content).toContain("# Title");
    expect(process.exitCode).toBeUndefined();
  });

  test("documents get --id reports a document that cannot be resolved and exits non-zero", async () => {
    request.mockResolvedValue({code: "NOT_FOUND", message: "Document not found"});
    await run(["documents", "get", "--id", "KBD-99999", "--no-interactive"]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
  });

  test("documents get needs --id or both --dataset and --document", async () => {
    await run(["documents", "get", "--dataset", DATASET, "--no-interactive"]);
    expect(request).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await run(["documents", "get", "--id", "KBD-1", "--dataset", DATASET, "--no-interactive"]);
    expect(request).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  test("documents get --id says so when the caller cannot view the document's knowledge base", async () => {
    request.mockRejectedValue(new ApiError("API error 403: forbidden", 403, {code: "FORBIDDEN"}));
    await run(["documents", "get", "--id", "KBD-03798", "--no-interactive"]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
    const printed = errorSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(printed).toContain("view access");
  });
});
