import { describe, expect, test } from "vitest";
import { buildDailyApiJson } from "../src/lib/collect/aggregators/daily.js";
import {
  aggregateFileChanges,
  parseCodexCustomToolPatch,
  parseShellHeredocWrites,
  relativizePathToRepo,
  relativizeFileChanges,
} from "../src/lib/collect/aggregators/tool-utils.js";
import type { SessionData } from "../src/lib/collect/types.js";

describe("tool-utils file path helpers", () => {
  test("relativizePathToRepo keeps in-repo absolute paths relative to cwd", () => {
    const repo = "/home/dev/github/example-backend";
    expect(
      relativizePathToRepo(
        "/home/dev/github/example-backend/internal/service/ai_session_entry_tickets_test.go",
        repo
      )
    ).toBe("internal/service/ai_session_entry_tickets_test.go");
  });

  test("relativizePathToRepo leaves out-of-repo paths unchanged", () => {
    const repo = "/home/dev/github/example-backend";
    expect(relativizePathToRepo("/tmp/other/file.go", repo)).toBe("/tmp/other/file.go");
  });

  test("aggregateFileChanges merges duplicate paths", () => {
    expect(
      aggregateFileChanges([
        { path: "src/a.ts", added: 2, deleted: 1 },
        { path: "src/a.ts", added: 3, deleted: 0 },
        { path: "src/b.ts", added: 1, deleted: 0 },
      ])
    ).toEqual([
      { path: "src/a.ts", added: 5, deleted: 1 },
      { path: "src/b.ts", added: 1, deleted: 0 },
    ]);
  });

  test("mergeFileDeltas drops read-only entries with zero added and deleted", () => {
    expect(
      aggregateFileChanges([
        { path: "internal/service/slack.go", added: 0, deleted: 0 },
        { path: "internal/service/slack_thread_sync.go", added: 23, deleted: 15 },
      ])
    ).toEqual([{ path: "internal/service/slack_thread_sync.go", added: 23, deleted: 15 }]);
  });

  test("relativizeFileChanges normalizes paths before merge", () => {
    const repo = "/repo/flow-cawplan-skill";
    expect(
      relativizeFileChanges(
        [
          { path: "/repo/flow-cawplan-skill/cli/src/a.ts", added: 1, deleted: 0 },
          { path: "cli/src/a.ts", added: 2, deleted: 1 },
        ],
        repo
      )
    ).toEqual([{ path: "cli/src/a.ts", added: 3, deleted: 1 }]);
  });

  test("parses Codex Desktop custom exec input containing an apply_patch string", () => {
    const input = `const patch = ${JSON.stringify(
      "*** Begin Patch\n*** Update File: /repo/service.go\n@@\n-old\n+new\n"
    )};\ntext(await tools.apply_patch(patch));`;

    expect(parseCodexCustomToolPatch(input)).toEqual([
      { path: "/repo/service.go", added: 1, deleted: 1 },
    ]);
  });

  test("ignores custom exec input without an embedded patch", () => {
    expect(parseCodexCustomToolPatch('const r = await tools.exec_command({cmd: "git diff"});')).toEqual([]);
  });
});

describe("buildDailyApiJson session file_changes", () => {
  test("aggregates relativized human input file_changes onto sessions", () => {
    const session: SessionData = {
      schema: "2.0",
      date: "2026-06-17",
      agent: "claude-code",
      session_id: "session-1",
      session_name: "Work",
      project: "example-backend",
      cwd: "/home/dev/github/example-backend",
      time_range: { display: "10:00 - 10:05", timezone: "Asia/Shanghai" },
      total_tokens: 1,
      model_usage: {},
      usage_breakdown: [],
      files_changed: 2,
      repos_touched: [],
      message_stats: { user: 2, assistant: 2, tool_calls: 2 },
      human_inputs: [
        {
          category: "direction",
          content: "first change",
          start_time: "2026-06-17T10:00:00+08:00",
          file_changes: [
            {
              path: "/home/dev/github/example-backend/internal/service/a.go",
              added: 2,
              deleted: 1,
            },
          ],
        },
        {
          category: "correction",
          content: "second change",
          start_time: "2026-06-17T10:03:00+08:00",
          file_changes: [
            {
              path: "internal/service/a.go",
              added: 3,
              deleted: 0,
            },
            {
              path: "/home/dev/github/example-backend/pkg/b.go",
              added: 1,
              deleted: 0,
            },
          ],
        },
      ],
    };

    const daily = buildDailyApiJson([session], "2026-06-17", "jane.doe");

    expect(daily.sessions[0]?.file_changes).toEqual([
      { path: "internal/service/a.go", added: 5, deleted: 1 },
      { path: "pkg/b.go", added: 1, deleted: 0 },
    ]);
    expect(daily.human_inputs[0]?.file_changes).toEqual([
      { path: "internal/service/a.go", added: 2, deleted: 1 },
    ]);
  });
});

describe("parseShellHeredocWrites", () => {
  test("cat heredoc creates a file and counts its body lines", () => {
    const cmd = "cat > /tmp/doc/design.md <<'EOF'\n# Title\n\nbody\nEOF";
    expect(parseShellHeredocWrites(cmd)).toEqual([{ path: "/tmp/doc/design.md", added: 3, deleted: 0 }]);
  });

  test("append, quoted path, tee and redirect after the heredoc", () => {
    expect(parseShellHeredocWrites("cat >> notes.md <<EOF\na\nb\nEOF", "/w")).toEqual([
      { path: "/w/notes.md", added: 2, deleted: 0 },
    ]);
    expect(parseShellHeredocWrites('cat > "/a b/x.md" <<EOF\nx\nEOF')).toEqual([{ path: "/a b/x.md", added: 1, deleted: 0 }]);
    expect(parseShellHeredocWrites("tee -a /t/log.md <<'EOF'\nx\nEOF")).toEqual([{ path: "/t/log.md", added: 1, deleted: 0 }]);
    expect(parseShellHeredocWrites("cat <<'EOF' > /t/y.md\nx\ny\nEOF")).toEqual([{ path: "/t/y.md", added: 2, deleted: 0 }]);
  });

  test("works behind cd and with several heredocs", () => {
    const cmd = "cd /repo && cat > a.md <<'EOF'\n1\nEOF\ncat > b.md <<'EOF'\n1\n2\nEOF";
    expect(parseShellHeredocWrites(cmd, "/repo")).toEqual([
      { path: "/repo/a.md", added: 1, deleted: 0 },
      { path: "/repo/b.md", added: 2, deleted: 0 },
    ]);
  });

  test("dynamic paths, device files, reads and unterminated heredocs are skipped", () => {
    expect(parseShellHeredocWrites('cat > "$OUT" <<EOF\nx\nEOF')).toEqual([]);
    expect(parseShellHeredocWrites("cat > $HOME/x.md <<EOF\nx\nEOF")).toEqual([]);
    expect(parseShellHeredocWrites("cat > out/*.md <<EOF\nx\nEOF")).toEqual([]);
    expect(parseShellHeredocWrites("cat > /dev/null <<EOF\nx\nEOF")).toEqual([]);
    expect(parseShellHeredocWrites("cat <<EOF\nx\nEOF")).toEqual([]);
    expect(parseShellHeredocWrites("cat > a.md <<EOF\nx")).toEqual([]);
    expect(parseShellHeredocWrites("echo hi > a.md")).toEqual([]);
    expect(parseShellHeredocWrites(undefined)).toEqual([]);
  });
});
