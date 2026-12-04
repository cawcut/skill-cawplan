import { isAbsolute, relative, resolve, sep } from "node:path";

export interface FileDelta {
    path: string;
    added: number;
    deleted: number;
}

function normalizeRepoPath(path: string): string {
    return path.split(sep).join("/");
}

function isPathUnderRoot(absPath: string, root: string): boolean {
    const normalizedRoot = resolve(root);
    const normalizedPath = resolve(absPath);
    if (normalizedPath === normalizedRoot) return true;
    return normalizedPath.startsWith(normalizedRoot + sep);
}

/** When filePath is inside repoRoot, return a repo-relative path with forward slashes. */
export function relativizePathToRepo(filePath: string, repoRoot?: string): string {
    const trimmed = filePath.trim();
    if (!trimmed) return trimmed;
    const root = (repoRoot ?? "").trim();
    if (!root) return normalizeRepoPath(trimmed);

    const resolvedRoot = resolve(root);
    const resolvedPath = isAbsolute(trimmed) ? resolve(trimmed) : resolve(resolvedRoot, trimmed);
    if (!isPathUnderRoot(resolvedPath, resolvedRoot)) {
        return normalizeRepoPath(trimmed);
    }
    return normalizeRepoPath(relative(resolvedRoot, resolvedPath));
}

export function relativizeFileChanges(
    changes: FileDelta[] | undefined,
    repoRoot?: string
): FileDelta[] | undefined {
    if (!changes?.length) return undefined;
    const merged = mergeFileDeltas(
        changes.map((change) => ({
            ...change,
            path: relativizePathToRepo(change.path, repoRoot),
        }))
    );
    return merged.length > 0 ? merged : undefined;
}

export function aggregateFileChanges(changes: Array<FileDelta | undefined>): FileDelta[] | undefined {
    const merged = mergeFileDeltas(changes.flatMap((change) => change ?? []));
    return merged.length > 0 ? merged : undefined;
}

function hasFileDelta(delta: FileDelta): boolean {
    return delta.added > 0 || delta.deleted > 0;
}

export function mergeFileDeltas(deltas: FileDelta[]): FileDelta[] {
    const byPath = new Map<string, FileDelta>();
    for (const delta of deltas) {
        if (!delta.path) continue;
        appendFileDelta(byPath, delta);
    }
    return [...byPath.values()].filter(hasFileDelta);
}

export function appendFileDelta(byPath: Map<string, FileDelta>, delta: FileDelta): void {
    const path = delta.path.trim();
    if (!path) return;
    const added = Math.max(0, delta.added);
    const deleted = Math.max(0, delta.deleted);
    const existing = byPath.get(path);
    if (!existing) {
        if (!hasFileDelta({ path, added, deleted })) return;
        byPath.set(path, { path, added, deleted });
        return;
    }
    existing.added += added;
    existing.deleted += deleted;
}

export function summarizeFileDeltas(deltas: FileDelta[]): {
    files: number;
    added: number;
    deleted: number;
    file_changes: FileDelta[];
} {
    const merged = mergeFileDeltas(deltas);
    return {
        files: merged.length,
        added: merged.reduce((sum, delta) => sum + delta.added, 0),
        deleted: merged.reduce((sum, delta) => sum + delta.deleted, 0),
        file_changes: merged,
    };
}

export function countLines(value: unknown): number {
    if (typeof value !== "string" || value.length === 0) return 0;
    return value.split("\n").length;
}

export function countDiffLines(diff: string): { added: number; deleted: number } {
    let added = 0;
    let deleted = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+++") || line.startsWith("---")) continue;
        if (line.startsWith("+")) added++;
        else if (line.startsWith("-")) deleted++;
    }
    return { added, deleted };
}

const PATCH_FILE_RE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/;

export function parsePatchDeltas(patch: string): FileDelta[] {
    const byPath = new Map<string, FileDelta>();
    let current = "";

    for (const line of patch.split("\n")) {
        const m = line.match(PATCH_FILE_RE);
        if (m) {
            current = m[1]?.trim() ?? "";
            if (current && !byPath.has(current)) {
                byPath.set(current, { path: current, added: 0, deleted: 0 });
            }
            continue;
        }
        if (!current) continue;
        const delta = byPath.get(current);
        if (!delta) continue;
        if (line.startsWith("+") && !line.startsWith("+++")) delta.added++;
        if (line.startsWith("-") && !line.startsWith("---")) delta.deleted++;
    }

    return [...byPath.values()].filter((d) => d.added > 0 || d.deleted > 0);
}

/**
 * Extract a patch embedded in Codex Desktop's custom exec tool input.
 *
 * Codex Desktop serializes apply_patch as JavaScript such as:
 * `const patch = "*** Begin Patch\\n..."; await tools.apply_patch(patch);`
 * rather than emitting the CLI's patch_apply_end event.
 */
export function parseCodexCustomToolPatch(input: unknown): FileDelta[] {
    if (typeof input !== "string") return [];

    const match = input.match(/(?:\bpatch\s*=\s*|\bapply_patch\(\s*)("(?:\\.|[^"\\])*")/s);
    if (!match?.[1]) return [];

    try {
        const patch = JSON.parse(match[1]) as unknown;
        return typeof patch === "string" ? parsePatchDeltas(patch) : [];
    } catch {
        return [];
    }
}

/**
 * Files written by a shell command through a heredoc: `cat > path <<'EOF'`, `cat >> path <<EOF`,
 * `cat <<EOF > path` and `tee [-a] path <<EOF`. Codex Desktop creates files this way through
 * `exec_command`, which emits neither apply_patch nor patch_apply_end. Only literal paths count: a
 * target with a variable, command substitution or glob is skipped rather than guessed. A relative
 * path is resolved against workdir when given. Lines added are the heredoc body lines; the lines a
 * rewrite replaced are unknown, so deleted stays 0.
 */
export function parseShellHeredocWrites(command: unknown, workdir?: string): FileDelta[] {
    if (typeof command !== "string" || !command.includes("<<")) return [];
    const byPath = new Map<string, FileDelta>();
    const lines = command.split("\n");
    const heredoc = /<<(-?)\s*(?:'([A-Za-z_][\w-]*)'|"([A-Za-z_][\w-]*)"|([A-Za-z_][\w-]*))/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const m = line.match(heredoc);
        if (!m || m.index == null) continue;
        const delimiter = m[2] ?? m[3] ?? m[4] ?? "";
        const stripTabs = m[1] === "-";
        let end = i + 1;
        while (end < lines.length) {
            const candidate = stripTabs ? lines[end]!.replace(/^\t+/, "") : lines[end]!;
            if (candidate === delimiter) break;
            end++;
        }
        if (end >= lines.length) continue; // unterminated heredoc: the command did not parse
        const target = shellWriteTarget(line, m.index);
        if (target) {
            const path = workdir && !isAbsolute(target) ? resolve(workdir, target) : target;
            const body = end - (i + 1);
            const existing = byPath.get(path);
            if (existing) existing.added += body;
            else byPath.set(path, { path, added: body, deleted: 0 });
        }
        i = end;
    }
    return [...byPath.values()];
}

const SHELL_PATH = `"([^"$\`\\\\]+)"|'([^']+)'|([^\\s"'$\`*?()<>|;&\\\\]+)(?=\\s|$|[;&|])`;

function shellWriteTarget(line: string, heredocAt: number): string | null {
    const unquote = (m: RegExpMatchArray | null): string | null => {
        if (!m) return null;
        const path = (m[1] ?? m[2] ?? m[3] ?? "").trim();
        if (!path || path.startsWith("/dev/") || path === "-") return null;
        return path;
    };
    const tee = line.match(new RegExp(`\\btee\\s+(?:-a\\s+)?(?:${SHELL_PATH})`));
    if (tee) return unquote(tee);
    if (!/\bcat\b/.test(line)) return null;
    // `> path` or `>> path`, but not `2> path`, `>&2` or the heredoc itself
    const redirect = new RegExp(`(?<![\\d&<])>>?(?!&)\\s*(?:${SHELL_PATH})`, "g");
    let found: string | null = null;
    for (const r of line.matchAll(redirect)) {
        if (r.index != null && r.index >= heredocAt && line.slice(heredocAt, r.index).trim() === "") continue;
        found = unquote(r);
        break;
    }
    return found;
}

const PATH_KEYS = ["path", "file_path", "target_file", "target_notebook"] as const;

export function extractPathFromInput(input: Record<string, unknown>): string | null {
    for (const key of PATH_KEYS) {
        const val = input[key];
        if (typeof val === "string" && val.trim()) return val.trim();
    }
    return null;
}

export function estimateToolDeltas(
    toolName: string,
    input: Record<string, unknown>,
): FileDelta[] {
    const name = toolName.toLowerCase();

    if (name === "applypatch") {
        const patch = input["patch"] ?? input["input"];
        return typeof patch === "string" ? parsePatchDeltas(patch) : [];
    }

    const path = extractPathFromInput(input);

    if (name === "edit" || name === "strreplace" || name === "editnotebook") {
        if (!path) return [];
        return [{ path, added: countLines(input["new_string"]), deleted: countLines(input["old_string"]) }];
    }

    if (name === "multiedit") {
        const edits = input["edits"] as Array<Record<string, unknown>> | undefined;
        if (!Array.isArray(edits) || edits.length === 0) return [];
        const firstPath = extractPathFromInput(edits[0]) ?? path;
        if (!firstPath) return [];
        let added = 0;
        let deleted = 0;
        for (const e of edits) {
            added += countLines(e["new_string"]);
            deleted += countLines(e["old_string"]);
        }
        return [{ path: firstPath, added, deleted }];
    }

    if (name === "write") {
        if (!path) return [];
        const content = input["contents"] ?? input["content"] ?? input["new_string"];
        return [{ path, added: countLines(content), deleted: 0 }];
    }

    if (name === "delete") {
        if (!path) return [];
        return [{ path, added: 0, deleted: 1 }];
    }

    return [];
}
