import { printWriteResult } from "../lib/write-result.js";
import { readJsonBody } from "../lib/json-body.js";
import { Command } from "commander";
import { cawplanRequest, apiErrorDetails } from "../lib/http.js";
import { buildQueryFromFlags } from "../lib/cache.js";
import { addTicketAttachments } from "../lib/ticket-attachment-add.js";
import type { ContentSource } from "../lib/ticket-attachment-source.js";
import { REPORT_MODES, type ReportMode } from "../lib/ticket-html-report.js";

function printCliError(err: unknown): void {
  console.error(`Error: ${(err as Error).message}`);
  const details = apiErrorDetails(err);
  if (details) console.error(`Details: ${details}`);
}

type RequestFn = typeof cawplanRequest;

export interface QAReportsCommandDeps {
  request?: RequestFn;
}

const API_BASE = "/api/v1/public/openapi/product";

function versionQaReportPath(
  productId: string,
  versionId: string,
  qaReportId?: string,
): string {
  const base = `${API_BASE}/${productId}/versions/${versionId}/qa_report`;
  return qaReportId ? `${base}/${qaReportId}` : base;
}

export { readJsonBody as readQAReportBody } from "../lib/json-body.js";

export async function runQAReportsCreate(
  productId: string,
  versionId: string,
  body: unknown,
  deps?: QAReportsCommandDeps,
): Promise<unknown> {
  const request = deps?.request ?? cawplanRequest;
  return request({
    method: "POST",
    path: versionQaReportPath(productId, versionId),
    body,
  });
}

export async function runQAReportsUpdate(
  productId: string,
  versionId: string,
  qaReportId: string,
  body: unknown,
  deps?: QAReportsCommandDeps,
): Promise<unknown> {
  const request = deps?.request ?? cawplanRequest;
  return request({
    method: "PUT",
    path: versionQaReportPath(productId, versionId, qaReportId),
    body,
  });
}

export function registerQAReportsCommand(program: Command): void {
  const qa = program.command("qa-reports").description("QA reports");

  qa
    .command("list <product_id>")
    .description("List QA reports for a product, grouped by version")
    .option("--type <type>", "Report type: sqa|aqa|stress|performance|smoke")
    .option("--result <r>", "Result: pass|pass_with_issues|failed")
    .option("--status <s>", "Status filter")
    .option("--page_size <n>", "Page size (max 100)")
    .option("--page_num <n>", "Page number")
    .action(async (productId: string, opts) => {
      const flags: Record<string, string> = {};
      if (opts.type) flags.type = opts.type;
      if (opts.result) flags.result = opts.result;
      if (opts.status) flags.status = opts.status;
      if (opts.page_size) flags.page_size = opts.page_size;
      if (opts.page_num) flags.page_num = opts.page_num;

      const query = buildQueryFromFlags(flags, ["type", "result", "status", "page_size", "page_num"]);
      const result = await cawplanRequest({
        method: "GET",
        path: `/api/v1/public/openapi/product/${productId}/qa_report`,
        query,
      });
      console.log(JSON.stringify(result, null, 2));
    });

  qa
    .command("list-version <product_id> <version_id>")
    .description("List QA reports for a specific version")
    .option("--type <type>", "Report type: sqa|aqa|stress|performance|smoke")
    .option("--result <r>", "Result: pass|pass_with_issues|failed")
    .option("--status <s>", "Status filter")
    .option("--page_size <n>", "Page size (max 100)")
    .option("--page_num <n>", "Page number")
    .action(async (productId: string, versionId: string, opts) => {
      const flags: Record<string, string> = {};
      if (opts.type) flags.type = opts.type;
      if (opts.result) flags.result = opts.result;
      if (opts.status) flags.status = opts.status;
      if (opts.page_size) flags.page_size = opts.page_size;
      if (opts.page_num) flags.page_num = opts.page_num;

      const query = buildQueryFromFlags(flags, ["type", "result", "status", "page_size", "page_num"]);
      const result = await cawplanRequest({
        method: "GET",
        path: `/api/v1/public/openapi/product/${productId}/versions/${versionId}/qa_report`,
        query,
      });
      console.log(JSON.stringify(result, null, 2));
    });

  qa
    .command("get <product_id> <version_id> <qa_report_id>")
    .description("Get a specific QA report by ID")
    .action(async (productId: string, versionId: string, qaReportId: string) => {
      const result = await cawplanRequest({
        method: "GET",
        path: `/api/v1/public/openapi/product/${productId}/versions/${versionId}/qa_report/${qaReportId}`,
      });
      console.log(JSON.stringify(result, null, 2));
    });

  qa
    .command("delete <product_id> <version_id> <qa_report_id>")
    .description("Delete a QA report from the specified version")
    .action(async (productId: string, versionId: string, reportId: string) => {
      const result = await cawplanRequest({
        method: "DELETE",
        path: versionQaReportPath(encodeURIComponent(productId), encodeURIComponent(versionId), encodeURIComponent(reportId)),
      });
      printWriteResult(result);
    });

  qa
    .command("create <product_id> <version_id>")
    .description("Create a QA report for a version")
    .option("--body-file <path>", "JSON request body file")
    .option("--body <json>", "JSON request body string")
    .action(async (productId: string, versionId: string, opts) => {
      try {
        const body = await readJsonBody(opts.bodyFile, opts.body);
        const result = await runQAReportsCreate(productId, versionId, body);
        console.log(JSON.stringify(result, null, 2));
      } catch (err) {
        printCliError(err);
        process.exit(1);
      }
    });

  qa
    .command("update <product_id> <version_id> <qa_report_id>")
    .description("Update a QA report")
    .option("--body-file <path>", "JSON request body file")
    .option("--body <json>", "JSON request body string")
    .action(async (productId: string, versionId: string, qaReportId: string, opts) => {
      try {
        const body = await readJsonBody(opts.bodyFile, opts.body);
        const result = await runQAReportsUpdate(productId, versionId, qaReportId, body);
        console.log(JSON.stringify(result, null, 2));
      } catch (err) {
        printCliError(err);
        process.exit(1);
      }
    });

  qa
    .command("attachments")
    .description("QA report attachments")
    .command("add <product_id> <version_id> <qa_report_id>")
    .description(
      "Add local files to a QA report's comment in one update: upload them, embed them as editor attachments " +
        "(image / video / PDF / file) and save the result into the comment. Give exactly one content source: " +
        "--file (repeatable), --dir, --md-file or --html-file; --note adds Markdown text before it. " +
        "Nothing is written to the report if a file is missing or an upload fails.",
    )
    .option("--file <path>", "Local file to add (repeatable; embedded in the given order)", (v: string, prev: string[]) => [...prev, v], [] as string[])
    .option("--dir <path>", "Directory: optional README.md/index.md/summary.md intro, one section per subdirectory")
    .option("--md-file <path>", "Markdown document; references resolve relative to its directory")
    .option("--html-file <path>", "HTML document; local references resolve relative to its directory")
    .option("--note <markdown>", "Markdown text shown before the files")
    .option("--mode <mode>", "append: add a block (replacing an earlier block with the same --block-id); replace: overwrite the whole comment", "append")
    .option("--block-id <id>", "Block id; re-adding with the same id replaces that block")
    .option("--base-dir <dir>", "Directory to resolve references against for --md-file/--html-file")
    .option("--allow-outside-base", "Allow references outside their base directory; credential files are always refused")
    .option("--allow-outside-cwd", "Allow files from outside the current directory / git repository; credential files are always refused")
    .option("--concurrency <n>", "Parallel uploads", "4")
    .option("--html-out <path>", "Also write the final HTML to this local file")
    .option("--dry-run", "Only list the files and missing references; upload nothing and do not update the report")
    .action(async (productId: string, versionId: string, qaReportId: string, o) => {
      if (!(REPORT_MODES as readonly string[]).includes(o.mode)) {
        console.error(`Error: --mode must be one of ${REPORT_MODES.join(", ")}`);
        process.exit(1);
      }
      const sources: ContentSource[] = [
        ...(o.file.length > 0 ? [{ kind: "files" as const, paths: o.file as string[] }] : []),
        ...(o.dir ? [{ kind: "dir" as const, path: o.dir as string }] : []),
        ...(o.mdFile ? [{ kind: "md" as const, path: o.mdFile as string }] : []),
        ...(o.htmlFile ? [{ kind: "html" as const, path: o.htmlFile as string }] : []),
      ];
      if (sources.length !== 1) {
        console.error("Error: give exactly one of --file, --dir, --md-file or --html-file");
        process.exit(1);
      }
      if (o.baseDir && !o.mdFile && !o.htmlFile) {
        console.error("Error: --base-dir only applies to --md-file/--html-file");
        process.exit(1);
      }
      const concurrency = Number(o.concurrency);
      if (!Number.isInteger(concurrency) || concurrency < 1) {
        console.error("Error: --concurrency must be a positive integer");
        process.exit(1);
      }
      try {
        const summary = await addTicketAttachments(
          { productId, versionId, ticketId: qaReportId, qaReport: true },
          {
            source: sources[0]!,
            note: o.note,
            field: "comment",
            mode: o.mode as ReportMode,
            blockId: o.blockId,
            baseDir: o.baseDir,
            allowOutsideBase: Boolean(o.allowOutsideBase),
            allowOutsideCwd: Boolean(o.allowOutsideCwd),
            htmlOut: o.htmlOut,
            dryRun: Boolean(o.dryRun),
            concurrency,
            onProgress: (msg) => console.error(msg),
          },
        );
        console.log(JSON.stringify(summary, null, 2));
        for (const m of summary.missing) console.error(`Error: local file not found: ${m.ref}`);
        for (const b of summary.blocked) {
          console.error(`Error: refused ${b.path} (${b.reason}${b.detail ? `: ${b.detail}` : ""}); see --allow-outside-base / --allow-outside-cwd`);
        }
        if (summary.missing.length > 0 || summary.blocked.length > 0) process.exit(1);
        if (summary.failed.length > 0) {
          console.error(`Error: ${summary.failed.length} upload(s) failed; the report was not updated`);
          process.exit(1);
        }
      } catch (err) {
        printCliError(err);
        process.exit(1);
      }
    });
}
