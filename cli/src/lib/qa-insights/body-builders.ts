/**
 * Write-body validation and assembly.
 *
 * Authoritative sources:
 * - Requirements: skills/cawplan-requirement-analyze/SKILL.md "Write body rules"
 *   (product_id only in URL; never send review_status / is_edited;
 *   POST = five fields + non-empty summary + module_tree_node_id).
 * - Test points: skills/cawplan-testpoint-generate/SKILL.md §9 (caller supplies title,
 *   tags, group, priority, is_edited; CLI injects is_ai_generated and
 *   category_code per item).
 *
 * Forbidden keys are HARD-REJECTED, never silently stripped (OQ#2): silently
 * dropping a caller-supplied review_status would hide a real bug in the caller.
 *
 * Read/write asymmetry: GET responses legitimately contain product_id and
 * review_status. These rules constrain WRITE BODIES only.
 */

import { normalizeField, normalizeOutOfScope } from "./normalize.js";
import { classifyTestPointCategory } from "./testpoint-category.js";
import {
  FIVE_FIELD_KEYS,
  FORBIDDEN_WRITE_BODY_KEYS,
  IS_AI_GENERATED,
  TESTPOINT_CALLER_KEYS,
  TESTPOINT_PRIORITIES,
  type ImportStepDraft,
  type ImportPreviewSource,
  type ImportSourceType,
  type InlineCaseDraft,
  type SectionStrategy,
  type TestrailPlanMilestoneStrategy,
  type TestrailPlanTicketReuseStrategy,
  type TestrailPlanPreviewInput,
  type TestrailPlanRulesBody,
  type TestrailPlanRuleKey,
  type TestrailDefectCreateTicketInput,
  type TestrailDefectDraftInput,
  type TestrailLinkCasesPreviewInput,
  type TestrailLinkPlanBindingInput,
  type TestrailLinkPlansPreviewInput,
  type TestrailUnlinkCasesPreviewInput,
  type RiskAssessmentComputeInput,
  type RiskAssessmentSaveBody,
  type RiskLevel,
  type RiskRulesBody,
  type TestPointDraft,
} from "./types.js";

/** Thrown for any body that violates the write rules; maps to FAILURE/validation. */
export class BodyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BodyValidationError";
  }
}

function assertPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new BodyValidationError(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

/**
 * Hard-reject the three keys that must never appear in a Requirement write body.
 * `product_id` belongs in the URL; `review_status` defaults server-side;
 * `is_edited` is a TestPoint-only field.
 */
export function assertNoForbiddenKeys(body: Record<string, unknown>, label: string): void {
  const present = FORBIDDEN_WRITE_BODY_KEYS.filter((key) => key in body);
  if (present.length > 0) {
    throw new BodyValidationError(
      `${label} must not contain ${present.join(", ")} — ` +
        `product_id belongs in the URL; review_status and is_edited are not accepted on requirement writes. ` +
        `Remove the key(s) and retry (values are not stripped automatically).`,
    );
  }
}

/**
 * Build the POST body for `requirements create`.
 *
 * Optional API fields the caller supplies (e.g. reviewer_user_ids,
 * reviewer_group) are passed through untouched — only the three forbidden keys
 * are rejected.
 */
export function buildRequirementCreateBody(input: unknown): Record<string, unknown> {
  const body = assertPlainObject(input, "requirement create body");
  assertNoForbiddenKeys(body, "requirement create body");

  const moduleTreeNodeId = normalizeField(body.module_tree_node_id);
  if (!moduleTreeNodeId) {
    throw new BodyValidationError("requirement create body requires a non-empty module_tree_node_id");
  }

  const missing = FIVE_FIELD_KEYS.filter(
    (key) => key !== "out_of_scope" && !normalizeField(body[key]),
  );
  if (missing.length > 0) {
    throw new BodyValidationError(
      `requirement create body requires non-empty ${missing.join(", ")}`,
    );
  }

  // cawplan-requirement-analyze always sends a non-empty summary on POST, even though the API allows null.
  const summary = normalizeField(body.summary);
  if (!summary) {
    throw new BodyValidationError("requirement create body requires a non-empty summary");
  }

  const out: Record<string, unknown> = { ...body };
  out.module_tree_node_id = moduleTreeNodeId;
  out.summary = summary;
  for (const key of FIVE_FIELD_KEYS) {
    out[key] = key === "out_of_scope" ? normalizeOutOfScope(body[key]) : normalizeField(body[key]);
  }
  out.is_ai_generated = IS_AI_GENERATED;
  return out;
}

/**
 * Every non-empty Requirement PATCH from QA Skills carries the AI provenance flag.
 * `computePatchBody` omits it — this runs after diff, before HTTP.
 */
export function applyAiGeneratedToRequirementPatch(
  patchBody: Record<string, unknown>,
): Record<string, unknown> {
  if (Object.keys(patchBody).length === 0) return patchBody;
  return { ...patchBody, is_ai_generated: IS_AI_GENERATED };
}

/**
 * Validate an already-diffed PATCH body. The changed-key computation lives in
 * snapshot-diff.ts; this only enforces the write rules and non-emptiness.
 */
export function validateRequirementPatchBody(input: unknown): Record<string, unknown> {
  const body = assertPlainObject(input, "requirement update body");
  assertNoForbiddenKeys(body, "requirement update body");
  if (Object.keys(body).length === 0) {
    throw new BodyValidationError("requirement update body is empty — caller should emit NOOP instead of PATCHing");
  }
  return body;
}

const TESTPOINT_PATCH_KEYS = ["title", "tags", "group", "priority", "category_code"] as const;

/** Validate the PATCH body for `testpoints update`: only fields the user may change, at least one. */
export function buildTestPointPatchBody(input: unknown): Record<string, unknown> {
  const body = assertPlainObject(input, "testpoint update body");
  const extra = Object.keys(body).filter((key) => !(TESTPOINT_PATCH_KEYS as readonly string[]).includes(key));
  if (extra.length > 0) {
    throw new BodyValidationError(
      `testpoint update body must contain only ${TESTPOINT_PATCH_KEYS.join(", ")} — remove ${extra.join(", ")}`,
    );
  }
  if (Object.keys(body).length === 0) {
    throw new BodyValidationError("testpoint update body is empty — nothing to change");
  }
  if ("title" in body && (typeof body.title !== "string" || !body.title.trim())) {
    throw new BodyValidationError("testpoint update title must be a non-empty string");
  }
  if ("tags" in body && (!Array.isArray(body.tags) || body.tags.some((t) => typeof t !== "string"))) {
    throw new BodyValidationError("testpoint update tags must be an array of strings");
  }
  return body;
}

/**
 * Build the batch body for `testpoints archive`.
 *
 * The CLI injects `is_ai_generated` and `category_code`. Review supplies the
 * relative integer `group_order`; legacy callers may omit it on every row.
 * In that case group order is derived from first appearance in the batch,
 * without reordering rows (the server still assigns sort_order from array order).
 * Extra keys (id, sort_order,
 * requirement_id, …) are a hard failure rather than being stripped: an `id`
 * in a create batch usually means the caller is re-posting an already-archived
 * row, which is a real bug worth surfacing (cawplan-testpoint-generate §9 / P10).
 */
export function buildTestPointBatchBody(input: unknown): { test_points: TestPointDraft[] } {
  const body = assertPlainObject(input, "testpoint batch body");
  const raw = body.test_points;
  if (!Array.isArray(raw)) {
    throw new BodyValidationError("testpoint batch body requires a test_points array");
  }
  if (raw.length === 0) {
    throw new BodyValidationError("testpoint batch body requires at least one test point");
  }

  const allowed = new Set<string>(TESTPOINT_CALLER_KEYS);
  const groupOrders = new Map<string, number>();
  const hasGroupOrder = raw.some((item) => item && typeof item === "object" && "group_order" in item);
  const testPoints = raw.map((item, index) => {
    const point = assertPlainObject(item, `test_points[${index}]`);

    const extra = Object.keys(point).filter((key) => !allowed.has(key));
    if (extra.length > 0) {
      throw new BodyValidationError(
        `test_points[${index}] must contain only ${TESTPOINT_CALLER_KEYS.join(", ")} — ` +
          `remove ${extra.join(", ")} (keys are not stripped automatically; ` +
          `an "id" here usually means an already-archived row is being re-posted)`,
      );
    }

    const title = normalizeField(point.title);
    if (!title) {
      throw new BodyValidationError(`test_points[${index}] requires a non-empty title`);
    }

    const tagsRaw = point.tags ?? [];
    if (!Array.isArray(tagsRaw)) {
      throw new BodyValidationError(`test_points[${index}].tags must be an array`);
    }
    const tags = tagsRaw.map((tag, tagIndex) => {
      if (typeof tag !== "string") {
        throw new BodyValidationError(`test_points[${index}].tags[${tagIndex}] must be a string`);
      }
      return tag.trim();
    });

    // is_edited is tracked by the skill across the session; the command never infers it.
    if (point.is_edited !== undefined && typeof point.is_edited !== "boolean") {
      throw new BodyValidationError(`test_points[${index}].is_edited must be a boolean`);
    }

    const priority = point.priority;
    if (typeof priority !== "string" || !TESTPOINT_PRIORITIES.includes(priority as never)) {
      throw new BodyValidationError(
        `test_points[${index}].priority must be one of ${TESTPOINT_PRIORITIES.join(", ")}`,
      );
    }

    const group = normalizeField(point.group);
    if (hasGroupOrder) {
      if (typeof point.group_order !== "number" || !Number.isSafeInteger(point.group_order) || point.group_order < 0) {
        throw new BodyValidationError(`test_points[${index}].group_order must be a non-negative integer on every item when supplied`);
      }
      if (groupOrders.has(group) && groupOrders.get(group) !== point.group_order) {
        throw new BodyValidationError(`test_points[${index}].group_order must be the same for all items in group ${JSON.stringify(group)}`);
      }
      groupOrders.set(group, point.group_order);
    } else if (!groupOrders.has(group)) {
      groupOrders.set(group, groupOrders.size + 1);
    }

    return {
      title,
      tags,
      group,
      group_order: groupOrders.get(group)!,
      priority: priority as TestPointDraft["priority"],
      is_edited: point.is_edited === true,
      is_ai_generated: IS_AI_GENERATED,
      category_code: classifyTestPointCategory(tags),
    } satisfies TestPointDraft;
  });

  return { test_points: testPoints };
}

export interface BuildTestrailImportPreviewBodyInput {
  sourceType: ImportSourceType;
  requirementId?: string;
  versionId?: string;
  suiteId?: number;
  versionName?: string;
  sectionStrategy?: SectionStrategy;
  fixedSectionId?: number;
  parentSectionId?: number;
  cases?: InlineCaseDraft[];
}

const TESTRAIL_PLAN_RULE_KEYS = ["R1", "R2", "R3", "R4", "R5", "R6", "R7"] as const;
const TESTRAIL_PLAN_RULE_KEY_SET = new Set<string>(TESTRAIL_PLAN_RULE_KEYS);
const TESTRAIL_PLAN_MILESTONE_STRATEGIES = ["AUTO", "CREATE", "REUSE_LATEST", "REUSE_BY_ID"] as const;
const TESTRAIL_PLAN_MILESTONE_STRATEGY_SET = new Set<string>(TESTRAIL_PLAN_MILESTONE_STRATEGIES);
const TESTRAIL_PLAN_TICKET_REUSE_STRATEGIES = ["AUTO", "CREATE_ALL"] as const;
const TESTRAIL_PLAN_TICKET_REUSE_STRATEGY_SET = new Set<string>(TESTRAIL_PLAN_TICKET_REUSE_STRATEGIES);

function valueByNames<T>(body: Record<string, unknown>, snakeKey: string, camelKey: string): T | undefined {
  return (body[snakeKey] ?? body[camelKey]) as T | undefined;
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === "number" ? String(value) : normalizeField(value);
}

function optionalInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new BodyValidationError(`${label} must be a positive integer`);
  }
  return parsed;
}

export function requiredPositiveInteger(value: unknown, label: string): number {
  const parsed = optionalInteger(value, label);
  if (parsed === undefined) {
    throw new BodyValidationError(`${label} is required and must be a positive integer`);
  }
  return parsed;
}

function optionalMilestoneStrategy(value: unknown): TestrailPlanMilestoneStrategy | undefined {
  const strategy = optionalString(value)?.toUpperCase();
  if (!strategy) return undefined;
  if (!TESTRAIL_PLAN_MILESTONE_STRATEGY_SET.has(strategy)) {
    throw new BodyValidationError(
      `milestone_strategy must be one of ${TESTRAIL_PLAN_MILESTONE_STRATEGIES.join(", ")}`,
    );
  }
  return strategy as TestrailPlanMilestoneStrategy;
}

function optionalTicketReuseStrategy(value: unknown): TestrailPlanTicketReuseStrategy | undefined {
  const strategy = optionalString(value)?.toUpperCase();
  if (!strategy) return undefined;
  if (!TESTRAIL_PLAN_TICKET_REUSE_STRATEGY_SET.has(strategy)) {
    throw new BodyValidationError(
      `ticket_reuse_strategy must be one of ${TESTRAIL_PLAN_TICKET_REUSE_STRATEGIES.join(", ")}`,
    );
  }
  return strategy as TestrailPlanTicketReuseStrategy;
}

function optionalDate(value: unknown, label: string): string | undefined {
  const date = optionalString(value);
  if (!date) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new BodyValidationError(`${label} must use YYYY-MM-DD`);
  }
  return date;
}

function optionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const rawValues = typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(rawValues)) {
    throw new BodyValidationError(`${label} must be an array or comma-separated string`);
  }
  const values = rawValues.map((item, index) => {
    const normalized = optionalString(item);
    if (!normalized) {
      throw new BodyValidationError(`${label}[${index}] must be a non-empty string`);
    }
    return normalized;
  });
  if (values.length === 0) {
    throw new BodyValidationError(`${label} must not be empty`);
  }
  return values;
}

function normalizePriority(value: unknown): string | undefined {
  const priority = optionalString(value)?.toUpperCase();
  if (!priority) return undefined;

  const t1Match = priority.match(/^P(\d+)$/);
  if (t1Match) {
    const level = Number(t1Match[1]);
    if (level === 0) return "CRITICAL";
    if (level === 1) return "HIGH";
    if (level === 2) return "MEDIUM";
    return "LOW";
  }

  if (["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(priority)) {
    return priority;
  }

  throw new BodyValidationError(
    `Unsupported priority "${String(value)}"; use LOW/MEDIUM/HIGH/CRITICAL or T1 P0/P1/P2/P3+`,
  );
}

function normalizeTags(raw: Record<string, unknown>, index: number): string[] | undefined {
  const tags = raw.tags ?? raw.tag;
  if (tags === undefined || tags === null) return undefined;

  const values = Array.isArray(tags) ? tags : [tags];
  return values.map((tag, tagIndex) => {
    const normalized = optionalString(tag);
    if (!normalized) {
      throw new BodyValidationError(`cases[${index}].tags[${tagIndex}] must be a non-empty string`);
    }
    return normalized;
  });
}

function normalizeSteps(raw: Record<string, unknown>, index: number): ImportStepDraft[] | undefined {
  const steps = raw.steps;
  if (!Array.isArray(steps)) return undefined;

  const expected = raw.expected;
  const expectedItems = Array.isArray(expected) ? expected : undefined;

  return steps.map((step, stepIndex) => {
    if (typeof step === "string") {
      return {
        content: normalizeField(step),
        expected: expectedItems ? normalizeField(expectedItems[stepIndex]) : "",
      };
    }

    if (step !== null && typeof step === "object" && !Array.isArray(step)) {
      const item = step as Record<string, unknown>;
      return {
        content: normalizeField(item.content),
        expected: normalizeField(item.expected),
      };
    }

    throw new BodyValidationError(
      `cases[${index}].steps[${stepIndex}] must be a string or { content, expected } object`,
    );
  });
}

function normalizeInlineCaseItem(item: unknown, index: number): InlineCaseDraft {
  const raw = assertPlainObject(item, `cases[${index}]`);
  const title = normalizeField(raw.title);
  if (!title) {
    throw new BodyValidationError(`cases[${index}] requires a non-empty title`);
  }
  return {
    test_point_id: valueByNames<string>(raw, "test_point_id", "testPointId"),
    requirement_id: valueByNames<string>(raw, "requirement_id", "requirementId"),
    title,
    group: normalizeField(raw.group),
    module_tree_node_id: valueByNames<string>(raw, "module_tree_node_id", "moduleTreeNodeId"),
    tags: normalizeTags(raw, index),
    priority: normalizePriority(valueByNames<unknown>(raw, "priority", "priority")),
    importance: optionalString(valueByNames<unknown>(raw, "importance", "importance")),
    version_name: valueByNames<string>(raw, "version_name", "versionName"),
    preconditions: valueByNames<string>(raw, "preconditions", "preconditions"),
    steps: normalizeSteps(raw, index),
    automation_type: valueByNames<string | null>(raw, "automation_type", "automationType"),
    automation_result: valueByNames<string | null>(raw, "automation_result", "automationResult"),
    source_case_key: valueByNames<string>(raw, "source_case_key", "sourceCaseKey"),
    content_hash: valueByNames<string>(raw, "content_hash", "contentHash"),
  };
}

export function buildTestrailImportPreviewBody(
  input: BuildTestrailImportPreviewBodyInput,
): Record<string, unknown> {
  const source: ImportPreviewSource = { type: input.sourceType };
  if (input.sourceType === "REQUIREMENT") {
    if (!input.requirementId?.trim()) {
      throw new BodyValidationError("REQUIREMENT source requires --requirement-id");
    }
    source.requirement_id = input.requirementId.trim();
  } else if (input.sourceType === "VERSION") {
    if (!input.versionId?.trim()) {
      throw new BodyValidationError("VERSION source requires --version-id (BE: not implemented yet)");
    }
    source.version_id = input.versionId.trim();
  } else if (input.sourceType === "INLINE") {
    if (!input.cases?.length) {
      throw new BodyValidationError("INLINE source requires cases in --body/--body-file");
    }
  }

  const body: Record<string, unknown> = { source };
  if (input.suiteId !== undefined) body.suite_id = input.suiteId;
  if (input.versionName) body.version_name = input.versionName;
  if (input.sectionStrategy) body.section_strategy = input.sectionStrategy;
  if (input.fixedSectionId !== undefined) body.fixed_section_id = input.fixedSectionId;
  if (input.parentSectionId !== undefined) body.parent_section_id = input.parentSectionId;
  if (input.sourceType === "INLINE" && input.cases) {
    body.cases = input.cases.map((item, index) => normalizeInlineCaseItem(item, index));
  }
  return body;
}

export function buildTestrailImportExecuteBody(
  previewId: string,
  confirm: boolean,
): Record<string, unknown> {
  const id = previewId.trim();
  if (!id) throw new BodyValidationError("--preview-id is required");
  return { preview_id: id, confirm };
}

/** Merge a parsed JSON body over CLI flags (flags win when set). */
export function mergeTestrailImportPreviewBody(
  parsed: unknown,
  flags: Partial<BuildTestrailImportPreviewBodyInput>,
): Record<string, unknown> {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BodyValidationError("testrail import preview body must be a JSON object");
  }
  const fromFile = parsed as Record<string, unknown>;
  const source = (fromFile.source as Record<string, unknown> | undefined) ?? {};
  const sourceType = (flags.sourceType ?? source.type) as ImportSourceType | undefined;
  if (!sourceType) {
    throw new BodyValidationError("source.type is required (--source-type or body.source.type)");
  }

  const casesFromBody = Array.isArray(fromFile.cases)
    ? (fromFile.cases as InlineCaseDraft[])
    : undefined;

  return buildTestrailImportPreviewBody({
    sourceType,
    requirementId:
      flags.requirementId ?? valueByNames<string>(source, "requirement_id", "requirementId"),
    versionId: flags.versionId ?? valueByNames<string>(source, "version_id", "versionId"),
    suiteId: flags.suiteId ?? valueByNames<number>(fromFile, "suite_id", "suiteId"),
    versionName: flags.versionName ?? valueByNames<string>(fromFile, "version_name", "versionName"),
    sectionStrategy:
      flags.sectionStrategy ??
      valueByNames<SectionStrategy>(fromFile, "section_strategy", "sectionStrategy"),
    fixedSectionId:
      flags.fixedSectionId ?? valueByNames<number>(fromFile, "fixed_section_id", "fixedSectionId"),
    parentSectionId:
      flags.parentSectionId ??
      valueByNames<number>(fromFile, "parent_section_id", "parentSectionId"),
    cases: flags.cases ?? casesFromBody,
  });
}

export function buildTestrailPlanPreviewBody(input: TestrailPlanPreviewInput): Record<string, unknown> {
  const versionId = optionalString(input.versionId);
  if (!versionId) {
    throw new BodyValidationError("testrail plan preview requires --version-id");
  }

  const ticketId = optionalString(input.ticketId);
  const ticketIds = optionalStringArray(input.ticketIds, "ticket_ids");
  if (ticketId && ticketIds) {
    throw new BodyValidationError("testrail plan preview accepts either --ticket-id or --ticket-ids, not both");
  }

  const body: Record<string, unknown> = { version_id: versionId };
  if (ticketId) body.ticket_id = ticketId;
  if (ticketIds) body.ticket_ids = ticketIds;

  const milestoneName = optionalString(input.milestoneName);
  if (milestoneName) body.milestone_name = milestoneName;

  const milestoneStrategy = optionalMilestoneStrategy(input.milestoneStrategy);
  const milestoneId = optionalInteger(input.milestoneId, "milestone_id");
  if (milestoneStrategy) body.milestone_strategy = milestoneStrategy;
  if (milestoneId !== undefined) body.milestone_id = milestoneId;
  if (milestoneStrategy === "REUSE_BY_ID" && milestoneId === undefined) {
    throw new BodyValidationError("REUSE_BY_ID milestone strategy requires --milestone-id");
  }
  if (milestoneStrategy && milestoneStrategy !== "REUSE_BY_ID" && milestoneId !== undefined) {
    throw new BodyValidationError("--milestone-id is only accepted with --milestone-strategy REUSE_BY_ID");
  }

  const startDate = optionalDate(input.startDate, "start_date");
  if (startDate) body.start_date = startDate;

  const endDate = optionalDate(input.endDate, "end_date");
  if (endDate) body.end_date = endDate;

  const ticketReuseStrategy = optionalTicketReuseStrategy(input.ticketReuseStrategy);
  if (ticketReuseStrategy) body.ticket_reuse_strategy = ticketReuseStrategy;

  return body;
}

export function mergeTestrailPlanPreviewBody(
  parsed: unknown,
  flags: Partial<TestrailPlanPreviewInput>,
): Record<string, unknown> {
  const body = assertPlainObject(parsed, "testrail plan preview body");
  return buildTestrailPlanPreviewBody({
    versionId: flags.versionId ?? valueByNames<string>(body, "version_id", "versionId"),
    ticketId: flags.ticketId ?? valueByNames<string | null>(body, "ticket_id", "ticketId"),
    ticketIds: flags.ticketIds ?? valueByNames<string[] | string>(body, "ticket_ids", "ticketIds"),
    milestoneName: flags.milestoneName ?? valueByNames<string>(body, "milestone_name", "milestoneName"),
    milestoneStrategy:
      flags.milestoneStrategy ??
      valueByNames<TestrailPlanMilestoneStrategy>(body, "milestone_strategy", "milestoneStrategy"),
    milestoneId: flags.milestoneId ?? valueByNames<number | string>(body, "milestone_id", "milestoneId"),
    ticketReuseStrategy:
      flags.ticketReuseStrategy ??
      valueByNames<TestrailPlanTicketReuseStrategy>(
        body,
        "ticket_reuse_strategy",
        "ticketReuseStrategy",
      ),
    startDate: flags.startDate ?? valueByNames<string>(body, "start_date", "startDate"),
    endDate: flags.endDate ?? valueByNames<string>(body, "end_date", "endDate"),
  });
}

export function buildTestrailPlanExecuteBody(
  previewId: string,
  confirm: boolean,
): Record<string, unknown> {
  const id = optionalString(previewId);
  if (!id) throw new BodyValidationError("testrail plan execute requires --preview-id");
  return { preview_id: id, confirm };
}

export function buildTestrailPlanRulesBody(input: unknown): TestrailPlanRulesBody {
  const body = assertPlainObject(input, "testrail plan-rules body");
  const rules = body.rules;
  if (rules !== undefined) {
    const ruleBody = assertPlainObject(rules, "testrail plan-rules body.rules");
    for (const [key, value] of Object.entries(ruleBody)) {
      if (!TESTRAIL_PLAN_RULE_KEY_SET.has(key)) {
        throw new BodyValidationError(
          `testrail plan-rules body.rules contains unsupported rule ${key}; use ${TESTRAIL_PLAN_RULE_KEYS.join(", ")}`,
        );
      }
      const rule = assertPlainObject(value, `testrail plan-rules body.rules.${key}`);
      if (typeof rule.enabled !== "boolean") {
        throw new BodyValidationError(`testrail plan-rules body.rules.${key}.enabled must be a boolean`);
      }
    }
  }

  const automationDetection = body.automation_detection ?? body.automationDetection;
  if (automationDetection !== undefined) {
    const detection = assertPlainObject(automationDetection, "testrail plan-rules body.automation_detection");
    if (detection.fields !== undefined) {
      const fields = optionalStringArray(detection.fields, "automation_detection.fields");
      detection.fields = fields;
    }
    if (detection.rule !== undefined && !optionalString(detection.rule)) {
      throw new BodyValidationError("automation_detection.rule must be a non-empty string");
    }
    body.automation_detection = detection;
    delete body.automationDetection;
  }

  if (body.rules === undefined && body.automation_detection === undefined) {
    throw new BodyValidationError("testrail plan-rules body requires rules or automation_detection");
  }

  return body as TestrailPlanRulesBody & {
    rules?: Partial<Record<TestrailPlanRuleKey, { enabled: boolean }>>;
  };
}

export function buildTestrailDefectDraftBody(input: TestrailDefectDraftInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const versionId = optionalString(input.versionId);
  if (versionId) body.version_id = versionId;
  const runId = optionalInteger(input.runId, "run_id");
  if (runId !== undefined) body.run_id = runId;
  const caseId = optionalInteger(input.caseId, "case_id");
  if (caseId !== undefined) body.case_id = caseId;
  const testId = optionalInteger(input.testId, "test_id");
  if (testId !== undefined) body.test_id = testId;
  return body;
}

export function mergeTestrailDefectDraftBody(
  parsed: unknown,
  flags: Partial<TestrailDefectDraftInput>,
): Record<string, unknown> {
  const body = assertPlainObject(parsed, "testrail defects draft body");
  return buildTestrailDefectDraftBody({
    versionId: flags.versionId ?? valueByNames<string>(body, "version_id", "versionId"),
    runId: flags.runId ?? valueByNames<number | string>(body, "run_id", "runId"),
    caseId: flags.caseId ?? valueByNames<number | string>(body, "case_id", "caseId"),
    testId: flags.testId ?? valueByNames<number | string>(body, "test_id", "testId"),
  });
}

export function buildTestrailDefectCreateTicketBody(input: unknown): TestrailDefectCreateTicketInput {
  const body = assertPlainObject(input, "testrail defects create-ticket body");
  const allowed = new Set(["draft", "link_existing_ticket_id", "linkExistingTicketId"]);
  const extra = Object.keys(body).filter((key) => !allowed.has(key));
  if (extra.length > 0) {
    throw new BodyValidationError(
      `testrail defects create-ticket body must contain only draft and link_existing_ticket_id — remove ${extra.join(", ")}`,
    );
  }

  const draft = assertPlainObject(body.draft, "testrail defects create-ticket body.draft");
  if (Object.keys(draft).length === 0) {
    throw new BodyValidationError("testrail defects create-ticket body.draft must not be empty");
  }

  const out: TestrailDefectCreateTicketInput = { draft };
  const linkExisting = optionalString(
    valueByNames<string | null>(body, "link_existing_ticket_id", "linkExistingTicketId"),
  );
  if (linkExisting) {
    out.link_existing_ticket_id = linkExisting;
  } else if (
    body.link_existing_ticket_id === null ||
    body.linkExistingTicketId === null
  ) {
    out.link_existing_ticket_id = null;
  }
  return out;
}

export function buildTestrailDefectLinkTicketBody(ticketId: unknown): { ticket_id: string } {
  const id = optionalString(ticketId);
  if (!id) {
    throw new BodyValidationError("testrail defects link-ticket requires --ticket-id");
  }
  return { ticket_id: id };
}

const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
const RISK_LEVEL_SET = new Set<string>(RISK_LEVELS);

function optionalNonNegativeInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new BodyValidationError(`${label} must be a non-negative integer`);
  }
  return parsed;
}

function optionalRate(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new BodyValidationError(`${label} must be a number between 0 and 1`);
  }
  return parsed;
}

function optionalRiskLevel(value: unknown, label: string): RiskLevel | undefined {
  const level = optionalString(value)?.toUpperCase();
  if (!level) return undefined;
  if (!RISK_LEVEL_SET.has(level)) {
    throw new BodyValidationError(`${label} must be one of ${RISK_LEVELS.join(", ")}`);
  }
  return level as RiskLevel;
}

function resolveRefreshExecution(input: RiskAssessmentComputeInput): boolean {
  if (input.noRefreshExecution) return false;
  if (input.refreshExecution !== undefined) return input.refreshExecution;
  return true;
}

export function buildRiskAssessmentComputeBody(
  input: RiskAssessmentComputeInput = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    refresh_execution: resolveRefreshExecution(input),
  };

  const ticketId = optionalString(input.ticketId);
  body.ticket_id = ticketId ?? null;

  const planMappingIds = optionalStringArray(input.planMappingIds, "plan_mapping_ids");
  body.plan_mapping_ids = planMappingIds ?? null;

  return body;
}

export function mergeRiskAssessmentComputeBody(
  parsed: unknown,
  flags: Partial<RiskAssessmentComputeInput>,
): Record<string, unknown> {
  const body = assertPlainObject(parsed, "risk-assessment compute body");
  const merged = buildRiskAssessmentComputeBody({
    refreshExecution:
      flags.noRefreshExecution !== undefined || flags.refreshExecution !== undefined
        ? flags.noRefreshExecution
          ? false
          : flags.refreshExecution
        : valueByNames<boolean>(body, "refresh_execution", "refreshExecution"),
    noRefreshExecution: flags.noRefreshExecution,
    ticketId:
      flags.ticketId ??
      valueByNames<string | null>(body, "ticket_id", "ticketId") ??
      null,
    planMappingIds:
      flags.planMappingIds ??
      valueByNames<string[] | string>(body, "plan_mapping_ids", "planMappingIds"),
  });

  const deprecatedPlanMappingId = optionalString(
    valueByNames<string | null>(body, "plan_mapping_id", "planMappingId"),
  );
  if (deprecatedPlanMappingId) {
    merged.plan_mapping_id = deprecatedPlanMappingId;
  }

  return merged;
}

export function buildRiskRulesBody(input: unknown): RiskRulesBody {
  const body = assertPlainObject(input, "risk-rules body");
  const out: Record<string, unknown> = {};

  const passRateMin = optionalRate(
    valueByNames<number>(body, "pass_rate_min", "passRateMin"),
    "pass_rate_min",
  );
  if (passRateMin !== undefined) out.pass_rate_min = passRateMin;

  const p1OpenFailuresMax = optionalNonNegativeInteger(
    valueByNames<number>(body, "p1_open_failures_max", "p1OpenFailuresMax"),
    "p1_open_failures_max",
  );
  if (p1OpenFailuresMax !== undefined) out.p1_open_failures_max = p1OpenFailuresMax;

  const newFeatureUnexecutedRateMax = optionalRate(
    valueByNames<number>(body, "new_feature_unexecuted_rate_max", "newFeatureUnexecutedRateMax"),
    "new_feature_unexecuted_rate_max",
  );
  if (newFeatureUnexecutedRateMax !== undefined) {
    out.new_feature_unexecuted_rate_max = newFeatureUnexecutedRateMax;
  }

  const highPlusOpenTicketsMax = optionalNonNegativeInteger(
    valueByNames<number>(body, "high_plus_open_tickets_max", "highPlusOpenTicketsMax"),
    "high_plus_open_tickets_max",
  );
  if (highPlusOpenTicketsMax !== undefined) {
    out.high_plus_open_tickets_max = highPlusOpenTicketsMax;
  }

  const criticalCase = body.critical_case ?? body.criticalCase;
  if (criticalCase !== undefined) {
    const critical = assertPlainObject(criticalCase, "risk-rules body.critical_case");
    const normalized: Record<string, unknown> = {};
    const importanceField = optionalString(
      valueByNames<string>(critical, "importance_field", "importanceField"),
    );
    if (importanceField) normalized.importance_field = importanceField;
    const importanceValues = optionalStringArray(
      valueByNames<string[] | string>(critical, "importance_values", "importanceValues"),
      "critical_case.importance_values",
    );
    if (importanceValues) normalized.importance_values = importanceValues;
    const priorityValues = optionalStringArray(
      valueByNames<string[] | string>(critical, "priority_values", "priorityValues"),
      "critical_case.priority_values",
    );
    if (priorityValues) normalized.priority_values = priorityValues;
    if (Object.keys(normalized).length > 0) out.critical_case = normalized;
  }

  const flaky = body.flaky;
  if (flaky !== undefined) {
    const flakyBody = assertPlainObject(flaky, "risk-rules body.flaky");
    const normalized: Record<string, unknown> = {};
    const consecutiveFailures = optionalNonNegativeInteger(
      valueByNames<number>(flakyBody, "consecutive_failures", "consecutiveFailures"),
      "flaky.consecutive_failures",
    );
    if (consecutiveFailures !== undefined) {
      normalized.consecutive_failures = consecutiveFailures;
    }
    const useHistoricalMark = valueByNames<boolean>(
      flakyBody,
      "use_historical_mark",
      "useHistoricalMark",
    );
    if (typeof useHistoricalMark === "boolean") {
      normalized.use_historical_mark = useHistoricalMark;
    }
    if (Object.keys(normalized).length > 0) out.flaky = normalized;
  }

  if (Object.keys(out).length === 0) {
    throw new BodyValidationError(
      "risk-rules body requires at least one of pass_rate_min, p1_open_failures_max, new_feature_unexecuted_rate_max, high_plus_open_tickets_max, critical_case, flaky",
    );
  }

  return out as RiskRulesBody;
}

export function buildRiskAssessmentSaveBody(input: unknown): RiskAssessmentSaveBody {
  const body = assertPlainObject(input, "risk-assessment save body");
  const allowed = new Set([
    "risk_level",
    "reasons",
    "note",
    "ai_summary",
    "override_rule_engine",
    "riskLevel",
    "aiSummary",
    "overrideRuleEngine",
  ]);
  const extra = Object.keys(body).filter((key) => !allowed.has(key));
  if (extra.length > 0) {
    throw new BodyValidationError(
      `risk-assessment save body must contain only risk_level, reasons, note, ai_summary, override_rule_engine — remove ${extra.join(", ")}`,
    );
  }

  const out: RiskAssessmentSaveBody = {};
  const riskLevel = optionalRiskLevel(
    valueByNames<string>(body, "risk_level", "riskLevel"),
    "risk_level",
  );
  if (riskLevel) out.risk_level = riskLevel;

  if (body.reasons !== undefined) {
    if (!Array.isArray(body.reasons)) {
      throw new BodyValidationError("risk-assessment save body.reasons must be an array");
    }
    out.reasons = body.reasons;
  }

  const note = valueByNames<string>(body, "note", "note");
  if (note !== undefined) {
    if (typeof note !== "string") {
      throw new BodyValidationError("risk-assessment save body.note must be a string");
    }
    out.note = note;
  }

  const aiSummary = valueByNames<string>(body, "ai_summary", "aiSummary");
  if (aiSummary !== undefined) {
    if (typeof aiSummary !== "string") {
      throw new BodyValidationError("risk-assessment save body.ai_summary must be a string");
    }
    out.ai_summary = aiSummary;
  }

  const overrideRuleEngine = valueByNames<boolean>(
    body,
    "override_rule_engine",
    "overrideRuleEngine",
  );
  if (overrideRuleEngine !== undefined) {
    if (typeof overrideRuleEngine !== "boolean") {
      throw new BodyValidationError("risk-assessment save body.override_rule_engine must be a boolean");
    }
    out.override_rule_engine = overrideRuleEngine;
  }

  if (Object.keys(out).length === 0) {
    throw new BodyValidationError("risk-assessment save body must not be empty");
  }

  return out;
}

function parseIntegerArray(value: unknown, label: string): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const n = optionalInteger(item, `${label}[${index}]`);
      if (n === undefined) {
        throw new BodyValidationError(`${label}[${index}] must be an integer`);
      }
      return n;
    });
  }
  if (typeof value === "string") {
    const parts = value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    return parts.map((part, index) => {
      const n = optionalInteger(part, `${label}[${index}]`);
      if (n === undefined) {
        throw new BodyValidationError(`${label} contains invalid integer at position ${index}`);
      }
      return n;
    });
  }
  throw new BodyValidationError(`${label} must be an array of integers or a comma-separated string`);
}

function normalizeLinkPlanBinding(raw: unknown, index: number): Record<string, unknown> {
  const item = assertPlainObject(raw, `bindings[${index}]`);
  const ticketId = optionalString(valueByNames(item, "ticket_id", "ticketId"));
  if (!ticketId) {
    throw new BodyValidationError(`bindings[${index}].ticket_id is required`);
  }
  const planId = optionalNonNegativeInteger(valueByNames(item, "plan_id", "planId"), "plan_id");
  if (planId === undefined) {
    throw new BodyValidationError(`bindings[${index}].plan_id is required`);
  }
  const out: Record<string, unknown> = { ticket_id: ticketId, plan_id: planId };
  const runIds = parseIntegerArray(valueByNames(item, "run_ids", "runIds"), `bindings[${index}].run_ids`);
  if (runIds !== undefined) out.run_ids = runIds;
  return out;
}

function normalizeLinkPlanBindings(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new BodyValidationError("testrail link plans preview requires at least one binding");
  }
  return value.map((item, index) => normalizeLinkPlanBinding(item, index));
}

function resolveLinkPlanBindings(
  input: TestrailLinkPlansPreviewInput,
): TestrailLinkPlanBindingInput[] {
  if (input.bindings?.length) return input.bindings;
  const ticketId = optionalString(input.ticketId);
  const planId = optionalNonNegativeInteger(input.planId, "plan_id");
  if (!ticketId || planId === undefined) {
    throw new BodyValidationError(
      "testrail link plans preview requires bindings in --body/--body-file or --ticket-id with --plan-id",
    );
  }
  const runIds = parseIntegerArray(input.runIds, "run_ids");
  return [{ ticketId, planId, runIds }];
}

export function buildTestrailLinkCasesPreviewBody(
  input: TestrailLinkCasesPreviewInput,
): Record<string, unknown> {
  const suiteId = optionalInteger(input.suiteId, "suite_id");
  if (suiteId === undefined || suiteId <= 0) {
    throw new BodyValidationError("testrail link cases preview requires --suite-id");
  }
  const requirementId = optionalString(input.requirementId);
  if (!requirementId) {
    throw new BodyValidationError("testrail link cases preview requires --requirement-id");
  }
  const body: Record<string, unknown> = {
    suite_id: suiteId,
    source: { type: "REQUIREMENT", requirement_id: requirementId },
  };
  const parentSectionId = optionalInteger(input.parentSectionId, "parent_section_id");
  if (parentSectionId !== undefined) body.parent_section_id = parentSectionId;
  return body;
}

export function mergeTestrailLinkCasesPreviewBody(
  parsed: unknown,
  flags: Partial<TestrailLinkCasesPreviewInput>,
): Record<string, unknown> {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BodyValidationError("testrail link cases preview body must be a JSON object");
  }
  const fromFile = parsed as Record<string, unknown>;
  const source = (fromFile.source as Record<string, unknown> | undefined) ?? {};
  return buildTestrailLinkCasesPreviewBody({
    suiteId: flags.suiteId ?? valueByNames<number>(fromFile, "suite_id", "suiteId"),
    requirementId:
      flags.requirementId ?? valueByNames<string>(source, "requirement_id", "requirementId"),
    parentSectionId:
      flags.parentSectionId ??
      valueByNames<number>(fromFile, "parent_section_id", "parentSectionId"),
  });
}

const UNLINK_SCOPES = ["STALE_ONLY", "SELECTED", "ALL_IN_REQUIREMENT"] as const;

function optionalSelectorStrings(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(raw)) {
    throw new BodyValidationError(`${label} must be an array or comma-separated string`);
  }
  const values = raw.map((item, index) => {
    const normalized = optionalString(item);
    if (!normalized) throw new BodyValidationError(`${label}[${index}] must be a non-empty string`);
    return normalized;
  });
  return values.length > 0 ? values : undefined;
}

function optionalSelectorIntegers(value: unknown, label: string): number[] | undefined {
  const values = parseIntegerArray(value, label);
  return values && values.length > 0 ? values : undefined;
}

export function buildTestrailUnlinkCasesPreviewBody(
  input: TestrailUnlinkCasesPreviewInput,
): Record<string, unknown> {
  const requirementId = optionalString(input.requirementId);
  if (!requirementId) {
    throw new BodyValidationError("testrail link cases unlink preview requires --requirement-id");
  }
  const scope = (optionalString(input.scope) ?? "STALE_ONLY").toUpperCase();
  if (!(UNLINK_SCOPES as readonly string[]).includes(scope)) {
    throw new BodyValidationError(`--scope must be one of ${UNLINK_SCOPES.join(", ")}`);
  }
  const testPointIds = optionalSelectorStrings(input.testPointIds, "test_point_ids");
  const caseIds = optionalSelectorIntegers(input.caseIds, "case_ids");
  const mappingIds = optionalSelectorStrings(input.mappingIds, "mapping_ids");
  const hasSelector = Boolean(testPointIds || caseIds || mappingIds);
  if (scope === "SELECTED" && !hasSelector) {
    throw new BodyValidationError(
      "SELECTION_REQUIRED: --scope SELECTED needs at least one of --test-point-id, --case-id, --mapping-id",
    );
  }
  if (scope !== "SELECTED" && hasSelector) {
    throw new BodyValidationError(
      `--test-point-id/--case-id/--mapping-id are only valid with --scope SELECTED (got ${scope})`,
    );
  }
  const body: Record<string, unknown> = {
    source: { type: "REQUIREMENT", requirement_id: requirementId },
    scope,
  };
  const suiteId = optionalInteger(input.suiteId, "suite_id");
  if (suiteId !== undefined) body.suite_id = suiteId;
  if (testPointIds) body.test_point_ids = testPointIds;
  if (caseIds) body.case_ids = caseIds;
  if (mappingIds) body.mapping_ids = mappingIds;
  return body;
}

export function mergeTestrailUnlinkCasesPreviewBody(
  parsed: unknown,
  flags: Partial<TestrailUnlinkCasesPreviewInput>,
): Record<string, unknown> {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BodyValidationError("testrail link cases unlink preview body must be a JSON object");
  }
  const fromFile = parsed as Record<string, unknown>;
  const source = (fromFile.source as Record<string, unknown> | undefined) ?? {};
  const nonEmpty = <T>(flag: T[] | string | undefined): boolean =>
    flag !== undefined && (typeof flag === "string" ? flag.length > 0 : flag.length > 0);
  return buildTestrailUnlinkCasesPreviewBody({
    requirementId:
      flags.requirementId ?? valueByNames<string>(source, "requirement_id", "requirementId"),
    suiteId: flags.suiteId ?? valueByNames<number>(fromFile, "suite_id", "suiteId"),
    scope: flags.scope ?? valueByNames<string>(fromFile, "scope", "scope"),
    testPointIds: nonEmpty(flags.testPointIds)
      ? flags.testPointIds
      : valueByNames<string[]>(fromFile, "test_point_ids", "testPointIds"),
    caseIds: nonEmpty(flags.caseIds)
      ? flags.caseIds
      : valueByNames<number[]>(fromFile, "case_ids", "caseIds"),
    mappingIds: nonEmpty(flags.mappingIds)
      ? flags.mappingIds
      : valueByNames<string[]>(fromFile, "mapping_ids", "mappingIds"),
  });
}

export function buildTestrailUnlinkExecuteBody(
  previewId: string,
  confirm: boolean,
  confirmAliveCases: boolean,
): Record<string, unknown> {
  const id = optionalString(previewId);
  if (!id) throw new BodyValidationError("--preview-id is required");
  return { preview_id: id, confirm, confirm_alive_cases: confirmAliveCases };
}

export function buildTestrailLinkExecuteBody(
  previewId: string,
  confirm: boolean,
  supersede?: boolean,
): Record<string, unknown> {
  const id = optionalString(previewId);
  if (!id) throw new BodyValidationError("--preview-id is required");
  const body: Record<string, unknown> = { preview_id: id, confirm };
  if (supersede) body.supersede = true;
  return body;
}

export function buildTestrailLinkPlansPreviewBody(
  input: TestrailLinkPlansPreviewInput,
): Record<string, unknown> {
  const versionId = optionalString(input.versionId);
  if (!versionId) {
    throw new BodyValidationError("testrail link plans preview requires --version-id");
  }
  const bindings = resolveLinkPlanBindings(input).map((binding, index) =>
    normalizeLinkPlanBinding(
      {
        ticket_id: binding.ticketId,
        plan_id: binding.planId,
        run_ids: binding.runIds,
      },
      index,
    ),
  );
  return { version_id: versionId, bindings };
}

export function mergeTestrailLinkPlansPreviewBody(
  parsed: unknown,
  flags: Partial<TestrailLinkPlansPreviewInput>,
): Record<string, unknown> {
  const body = assertPlainObject(parsed, "testrail link plans preview body");
  if (flags.bindings?.length || (flags.ticketId && flags.planId !== undefined)) {
    return buildTestrailLinkPlansPreviewBody({
      versionId: flags.versionId ?? valueByNames<string>(body, "version_id", "versionId"),
      bindings: flags.bindings,
      ticketId: flags.ticketId,
      planId: flags.planId,
      runIds: flags.runIds,
    });
  }
  const versionId = optionalString(
    flags.versionId ?? valueByNames<string>(body, "version_id", "versionId"),
  );
  if (!versionId) {
    throw new BodyValidationError("testrail link plans preview requires --version-id");
  }
  return { version_id: versionId, bindings: normalizeLinkPlanBindings(body.bindings) };
}
