import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerTodosCommand } from "../src/commands/todos.js";
import * as http from "../src/lib/http.js";

afterEach(() => vi.restoreAllMocks());

test("todos user forwards exact status keys and status categories as separate filters", async () => {
  const request = vi.spyOn(http, "cawplanRequest").mockResolvedValue({ code: "SUCCESS" });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const program = new Command();
  registerTodosCommand(program);

  await program.parseAsync([
    "todos", "user", "user-1",
    "--ticket_status", "TODO,READY_CUSTOM",
    "--ticket_status_categories", "UNSTARTED,STARTED",
    "--issue_status", "MONITORING",
  ], { from: "user" });

  expect(request).toHaveBeenCalledExactlyOnceWith({
    method: "GET",
    path: "/api/v1/public/openapi/todos/users/user-1",
    query: {
      ticket_status: "TODO,READY_CUSTOM",
      ticket_status_categories: "UNSTARTED,STARTED",
      issue_status: "MONITORING",
    },
  });
});
