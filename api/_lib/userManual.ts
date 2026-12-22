import { readdirSync, readFileSync } from "fs";
import { join } from "path";

// Loads docs/user-manual/ for Edie (api/focus-chat.ts), one *module* (top-level folder) at a time,
// so each turn carries only what the current page needs (Edie guardrails E1,
// docs/plans/edie-guardrails.md):
//
//   shared (identical for every page): README.md, faq.md, the always-on modules (edie/, search/),
//                                      and a one-line index of every module
//   page:                              the full module(s) for the page Edie was opened on
//
// Earlier versions joined every page alphabetically and stopped at 60,000 characters, which
// silently dropped faq, search, team, visa-advisor and work-plans once the manual grew past that.
// Now each module has its own cap, and going over it logs a warning instead of dropping pages
// without a word.

// Root of the user manual content, relative to the project root (repo root). Vercel sets
// process.cwd() to the project root for Node serverless functions; vercel.json's `includeFiles`
// bundles docs/user-manual/** with api/focus-chat.ts.
const DEFAULT_MANUAL_DIR = join(process.cwd(), "docs", "user-manual");

/** The pages the browser can say Edie is open on (`page` in the /api/focus-chat request). */
export const EDIE_PAGES = [
  "dashboard",
  "case-manager",
  "case-details",
  "clients",
  "team",
  "visa-advisor",
  "rule-updates",
  "work-plans",
  "configuration",
  "search",
  "settings",
] as const;
export type EdiePage = (typeof EDIE_PAGES)[number];

export function isEdiePage(value: unknown): value is EdiePage {
  return typeof value === "string" && (EDIE_PAGES as readonly string[]).includes(value);
}

/** Top-level files sent on every turn, in this order. */
export const BASE_FILES = ["README.md", "faq.md"] as const;

/**
 * Modules sent on every turn whatever the page. Edie explains itself from any page, and the search
 * bar is at the top of every page (there's no search page to "go and ask on").
 */
export const ALWAYS_MODULES = ["edie", "search"] as const;

/** The module(s) loaded in full for each page, beyond the always-on ones. */
export const PAGE_MODULES: Record<EdiePage, readonly string[]> = {
  dashboard: ["dashboard"],
  "case-manager": ["case-manager"],
  "case-details": ["case-manager"],
  clients: ["clients"],
  // Team Members and the Team Dashboard.
  team: ["team"],
  "visa-advisor": ["visa-advisor"],
  "rule-updates": ["rule-updates"],
  "work-plans": ["work-plans"],
  configuration: ["configuration"],
  // The search bar's module is always loaded already.
  search: [],
  // Settings has no module of its own; Settings → Firm and switching storage modes are covered in
  // team/, and account questions in faq.md (always loaded).
  settings: ["team"],
};

/**
 * One line per module for the index Edie gets on every page, so it can say "that's covered on the
 * Team page, open it and ask me there" instead of guessing. Every folder under docs/user-manual/
 * needs an entry here (a unit test checks).
 */
export const MODULE_SUMMARIES: Record<string, string> = {
  "case-manager":
    "Case Manager page and each case's own page: the case list, stages and At Risk, creating cases, generating tasks, deadlines, the document checklist, the Document Compressor, the case Overview and tabs, and reporting a bug from the chat. Ask on the Case Manager page or on a case.",
  clients: "Clients page: adding clients, passport scanning, importing clients from CSV, and a client's case history. Ask on the Clients page.",
  configuration: "Configuration page: Document Types (and auto-link), Visa Types and Stages. Ask on the Configuration page.",
  dashboard: "Dashboard: stat cards, Needs Attention, Mine vs. All, task status, recent activity, this week's task board, and creating a task. Ask on the Dashboard.",
  edie: "Edie, the AI assistant: opening and closing Edie, case chats and general chats, stopping a reply, and reporting a problem. Always loaded.",
  search: "The search bar at the top of every page: what it searches, searching by name and visa, and opening results. Always loaded.",
  team:
    "Team Members page and the Team Dashboard: firms, roles, inviting and joining, disabling and removing members, availability, \"assigned to you\" notifications, belonging to several firms, leaving a firm, Settings → Firm, and storage modes with a team. Ask on the Team Members page.",
  "rule-updates": "Rule Updates page: published immigration rule changes, which open cases each may affect, adding a task to those cases, and marking a change as not affecting the firm. Ask on the Rule Updates page.",
  "visa-advisor": "Visa Advisor page: running the eligibility wizard, reading the report, and opening a case from a pathway. Ask on the Visa Advisor page.",
  "work-plans": "Work Plans page (formerly Templates): built-in and custom plans, step timing, duplicating, editing and deleting plans, and how timing affects task generation. Ask on the Work Plans page.",
};

/** The most characters any one module (or base file) may add; over that, later pages are cut and a warning logged. */
export const MODULE_CHAR_CAP = 50_000;

export interface PageManual {
  /** README, FAQ, the always-on modules and the module index: the same for every page. */
  shared: string;
  /** The current page's full module(s); '' for a page with none (or an unknown page). */
  page: string;
  /** Modules in `page`, for logging. */
  pageModules: string[];
}

// Serverless containers stay warm between invocations: read each module once per warm instance
// instead of on every chat request.
const moduleCache = new Map<string, string>();
let sharedCache: { dir: string; text: string } | null = null;

function collectMarkdownFiles(dir: string): string[] {
  let entries: import("fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // Folder missing (e.g. not yet created, or not bundled): fail gracefully.
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectMarkdownFiles(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

/** "--- Manual page: x ---" sections for `files`, cut at `cap` characters with a warning. */
function sectionsFor(files: string[], manualDir: string, label: string, cap: number): string {
  const sections: string[] = [];
  let total = 0;
  for (const filePath of files) {
    let content: string;
    try {
      content = readFileSync(filePath, "utf-8").trim();
    } catch {
      continue;
    }
    if (!content) continue;
    const relativePath = filePath.slice(manualDir.length + 1).replace(/\\/g, "/");
    const section = `--- Manual page: ${relativePath} ---\n${content}`;
    if (total + section.length > cap) {
      console.warn(
        `[userManual] ${label} is over its ${cap} character cap: left out ${relativePath} and anything after it. Split the module.`,
      );
      break;
    }
    sections.push(section);
    total += section.length;
  }
  return sections.join("\n\n");
}

/** Every page of one module (a top-level folder of the manual), capped at MODULE_CHAR_CAP. Cached. */
export function loadManualModule(name: string, manualDir: string = DEFAULT_MANUAL_DIR): string {
  const key = `${manualDir}\0${name}`;
  const cached = moduleCache.get(key);
  if (cached !== undefined) return cached;
  const text = sectionsFor(collectMarkdownFiles(join(manualDir, name)), manualDir, `Module ${name}/`, MODULE_CHAR_CAP);
  moduleCache.set(key, text);
  return text;
}

/** The module folders that exist under the manual, sorted. */
export function listManualModules(manualDir: string = DEFAULT_MANUAL_DIR): string[] {
  try {
    return readdirSync(manualDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** The one-line-per-module index. A folder with no summary still gets a line, so it's never invisible. */
export function buildModuleIndex(modules: string[]): string {
  if (modules.length === 0) return "";
  return modules
    .map((m) => {
      const summary = MODULE_SUMMARIES[m];
      if (!summary) console.warn(`[userManual] No MODULE_SUMMARIES entry for ${m}/; add one.`);
      return `- ${m}: ${summary ?? "(no summary yet)"}`;
    })
    .join("\n");
}

function buildShared(manualDir: string): string {
  const base = sectionsFor(
    BASE_FILES.map((f) => join(manualDir, f)),
    manualDir,
    "README.md + faq.md",
    MODULE_CHAR_CAP,
  );
  const always = ALWAYS_MODULES.map((m) => loadManualModule(m, manualDir)).filter(Boolean);
  const index = buildModuleIndex(listManualModules(manualDir));
  if (!base && always.length === 0 && !index) return "";
  return [
    base,
    ...always,
    index ? `--- Module index: every module of this manual, and where to ask about it ---\n${index}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The module(s) loaded in full for `page`. Unknown or missing pages get none (shared part only). */
export function modulesForPage(page: unknown): string[] {
  return isEdiePage(page) ? [...PAGE_MODULES[page]] : [];
}

/**
 * The manual for one Edie turn on `page`. `shared` is byte-identical whatever the page; `page` is
 * the current page's module(s). Returns empty strings if the folder is missing, so callers can
 * leave the section out.
 */
export function getManualForPage(page: unknown, manualDir: string = DEFAULT_MANUAL_DIR): PageManual {
  if (!sharedCache || sharedCache.dir !== manualDir) {
    sharedCache = { dir: manualDir, text: buildShared(manualDir) };
  }
  const pageModules = modulesForPage(page);
  return {
    shared: sharedCache.text,
    page: pageModules.map((m) => loadManualModule(m, manualDir)).filter(Boolean).join("\n\n"),
    pageModules,
  };
}
