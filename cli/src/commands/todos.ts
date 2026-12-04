import { Command } from "commander";
import { cawplanRequest } from "../lib/http.js";
import { buildQueryFromFlags } from "../lib/cache.js";

export function registerTodosCommand(program: Command): void {
  const todos = program.command("todos").description("Manage todos");

  todos
    .command("user <user_id>")
    .description("Get todos for a user")
    .option("--ticket_status <csv>", "Exact ticket status keys (CSV)")
    .option("--ticket_status_categories <csv>", "Ticket status categories, including custom statuses (CSV, e.g. UNSTARTED)")
    .option("--issue_status <csv>", "Issue status filter (CSV)")
    .action(async (userId: string, opts) => {
      const query = buildQueryFromFlags(opts, [
        "ticket_status",
        "ticket_status_categories",
        "issue_status",
      ]);
      const result = await cawplanRequest({
        method: "GET",
        path: `/api/v1/public/openapi/todos/users/${userId}`,
        query,
      });
      console.log(JSON.stringify(result, null, 2));
    });
}
