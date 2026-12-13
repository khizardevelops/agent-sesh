#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");
const {
  intro,
  select,
  multiselect,
  confirm,
  spinner,
  cancel,
  isCancel,
  isTTY,
  symbol,
  symbolBar,
  formatInstructionFooter,
  SELECT_INSTRUCTIONS,
  S_BAR,
  S_BAR_START,
  S_BAR_END,
  S_RADIO_ACTIVE,
  S_RADIO_INACTIVE,
  S_STEP_SUBMIT,
  S_INFO,
  S_WARN,
} = require("@clack/prompts");
// The engine @clack/prompts is built on. Only for the one prompt its ready-made
// select cannot draw: a detail box that follows the cursor.
const { SelectPrompt, getColumns, wrapTextWithPrefix } = require("@clack/core");
const { styleText, stripVTControlCharacters } = require("node:util");

// Canonical, so paths agree with what git reports: macOS resolves /var to
// /private/var, and Windows can hand out 8.3 short names or a lowercase
// drive letter for the same folder.
function canonicalPath(candidate) {
  try {
    return fs.realpathSync.native(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

const projectRoot = canonicalPath(process.cwd());

// `.agents/` is a shared namespace: skills/ and other tools' folders live
// beside us. Everything agent-sesh owns is confined to `.agents/handoff/`, and
// every path it creates, reads, moves or archives is built from handoffPath()
// or handoffTarget — so nothing outside that subtree is ever in reach.
const agentsDirName = ".agents";
const handoffDirName = "handoff";
const memoryDirName = "memory";
const rulesDirName = "rules";
const referencesDirName = "references";
const archiveDirName = "archive";
const backupDirName = "old_agent_files";
const skillsDirName = "skills";

const target = path.join(projectRoot, agentsDirName);
const handoffTarget = path.join(target, handoffDirName);

// ".agents/handoff" — the single label every user-facing string derives from,
// so renaming the subtree never leaves a stale literal behind in the UI.
const handoffLabel = `${agentsDirName}/${handoffDirName}`;

const handoffPath = (relativePath) =>
  path.join(handoffTarget, ...relativePath.split("/"));

// Names the folder a handoff-relative file sits in, the way a person would.
// `path.dirname("README.md")` is ".", which would surface in an error message
// as ".agents/handoff/./".
const handoffFolderLabel = (relativePath) => {
  const parent = relativePath.split("/").slice(0, -1).join("/");
  return parent ? `${handoffLabel}/${parent}/` : `${handoffLabel}/`;
};

// `docs/planning/` and `docs/prompts/` — the optional docs route: a planning
// backlog and a prompt library. They are the places outside `.agents/handoff/`
// and the pointer files that agent-sesh writes to, and only in a run that asked
// for them. See "planning backlog" below, which serves both.
const docsDirName = "docs";
const planningDirName = "planning";
const promptsDirName = "prompts";

// An existing Docs/ (any case) is used rather than a new docs/ beside it. A
// case-sensitive disk would hold both, and git cannot check that tree out on
// macOS or Windows.
function resolveDocsDirName() {
  let entries;
  try {
    entries = fs.readdirSync(projectRoot);
  } catch {
    return docsDirName;
  }
  if (entries.includes(docsDirName)) return docsDirName;
  return (
    entries.find(
      (entry) => entry.toLowerCase() === docsDirName && isDirectory(path.join(projectRoot, entry)),
    ) || docsDirName
  );
}

const docsName = resolveDocsDirName();
const docsTarget = path.join(projectRoot, docsName);
const planningTarget = path.join(docsTarget, planningDirName);
const planningLabel = `${docsName}/${planningDirName}`;

const planningPath = (relativePath) => path.join(planningTarget, ...relativePath.split("/"));
const promptsTarget = path.join(docsTarget, promptsDirName);
const promptsLabel = `${docsName}/${promptsDirName}`;

const promptsPath = (relativePath) => path.join(promptsTarget, ...relativePath.split("/"));

// ── agent ecosystem registry ──────────────────────────────────────
//
// Mirrors the agent table in vercel-labs/skills (src/agents/definitions.ts): the
// same 79 entries, the same project skills folders, the same install markers.
// `npm run check:registry` diffs this list against upstream main.
//
//   skillsDir  the folder `npx skills` installs into for that agent. agent-sesh
//              never writes there; it only looks there to report what is installed.
//   detect     what skills checks to decide the agent is present on this machine.
//              "~/x" is under the home directory, "./x" under the project,
//              "config/x" under $XDG_CONFIG_HOME (default ~/.config), "$VAR|~/x"
//              honours an override variable first, "pkg:x" is a package.json
//              dependency. Any one match counts.
//   pointer    which root instruction file the agent reads. Absent means
//              AGENTS.md, the open standard — see pointerEnvironments below.
const agentRegistry = [
  { id: "aider-desk", name: "AiderDesk", skillsDir: ".aider-desk/skills", detect: ["~/.aider-desk"] },
  { id: "amp", name: "Amp", skillsDir: ".agents/skills", detect: ["config/amp"] },
  { id: "antigravity", name: "Antigravity", skillsDir: ".agents/skills", detect: ["~/.gemini/antigravity"] },
  { id: "antigravity-cli", name: "Antigravity CLI", skillsDir: ".agents/skills", detect: ["~/.gemini/antigravity-cli"] },
  { id: "astrbot", name: "AstrBot", skillsDir: "data/skills", detect: ["./data/skills", "~/.astrbot"] },
  { id: "autohand-code", name: "Autohand Code CLI", skillsDir: ".autohand/skills", detect: ["$AUTOHAND_HOME|~/.autohand"] },
  { id: "augment", name: "Augment", skillsDir: ".augment/skills", detect: ["~/.augment"] },
  { id: "bob", name: "IBM Bob", skillsDir: ".bob/skills", detect: ["~/.bob"] },
  { id: "claude-code", name: "Claude Code", skillsDir: ".claude/skills", detect: ["$CLAUDE_CONFIG_DIR|~/.claude"], pointer: "claude" },
  { id: "openclaw", name: "OpenClaw", skillsDir: "skills", detect: ["~/.openclaw", "~/.clawdbot", "~/.moltbot"] },
  { id: "cline", name: "Cline", skillsDir: ".agents/skills", detect: ["~/.cline"] },
  { id: "codearts-agent", name: "CodeArts Agent", skillsDir: ".codeartsdoer/skills", detect: ["~/.codeartsdoer"] },
  { id: "codebuddy", name: "CodeBuddy", skillsDir: ".codebuddy/skills", detect: ["./.codebuddy", "~/.codebuddy"] },
  { id: "codemaker", name: "Codemaker", skillsDir: ".codemaker/skills", detect: ["~/.codemaker"] },
  { id: "codestudio", name: "Code Studio", skillsDir: ".codestudio/skills", detect: ["~/.codestudio"] },
  { id: "codex", name: "Codex", skillsDir: ".agents/skills", detect: ["$CODEX_HOME|~/.codex", "/etc/codex"] },
  { id: "command-code", name: "Command Code", skillsDir: ".commandcode/skills", detect: ["~/.commandcode"] },
  { id: "continue", name: "Continue", skillsDir: ".continue/skills", detect: ["./.continue", "~/.continue"] },
  { id: "cortex", name: "Cortex Code", skillsDir: ".cortex/skills", detect: ["~/.snowflake/cortex"] },
  { id: "crush", name: "Crush", skillsDir: ".crush/skills", detect: ["~/.config/crush"] },
  { id: "cursor", name: "Cursor", skillsDir: ".agents/skills", detect: ["~/.cursor"] },
  { id: "deepagents", name: "Deep Agents", skillsDir: ".agents/skills", detect: ["~/.deepagents"] },
  { id: "devin", name: "Devin for Terminal", skillsDir: ".devin/skills", detect: ["config/devin"] },
  { id: "dexto", name: "Dexto", skillsDir: ".agents/skills", detect: ["~/.dexto"] },
  { id: "droid", name: "Droid", skillsDir: ".agents/skills", detect: ["~/.factory"] },
  { id: "eve", name: "Eve", skillsDir: "agent/skills", detect: ["pkg:eve"] },
  { id: "firebender", name: "Firebender", skillsDir: ".agents/skills", detect: ["~/.firebender"] },
  { id: "forgecode", name: "ForgeCode", skillsDir: ".forge/skills", detect: ["~/.forge"] },
  { id: "fx", name: "fx", skillsDir: ".agents/skills", detect: ["~/.fx"] },
  { id: "gemini-cli", name: "Gemini CLI", skillsDir: ".agents/skills", detect: ["~/.gemini"], pointer: "gemini" },
  { id: "github-copilot", name: "GitHub Copilot", skillsDir: ".agents/skills", detect: ["~/.copilot"] },
  { id: "goose", name: "Goose", skillsDir: ".agents/skills", detect: ["config/goose"] },
  { id: "grok", name: "Grok Build", skillsDir: ".grok/skills", detect: ["$GROK_HOME|~/.grok"] },
  { id: "hermes-agent", name: "Hermes Agent", skillsDir: ".hermes/skills", detect: ["$HERMES_HOME|~/.hermes"] },
  { id: "inference-sh", name: "inference.sh", skillsDir: ".inferencesh/skills", detect: ["~/.inferencesh"] },
  { id: "jazz", name: "Jazz", skillsDir: ".jazz/skills", detect: ["~/.jazz", "./.jazz"] },
  { id: "junie", name: "Junie", skillsDir: ".junie/skills", detect: ["~/.junie"] },
  { id: "iflow-cli", name: "iFlow CLI", skillsDir: ".iflow/skills", detect: ["~/.iflow"], pointer: "iflow" },
  { id: "kilo", name: "Kilo Code", skillsDir: ".agents/skills", detect: ["~/.kilo", "~/.kilocode"] },
  { id: "kimchi", name: "Kimchi", skillsDir: ".kimchi/skills", detect: ["~/.config/kimchi"] },
  { id: "kimi-code-cli", name: "Kimi Code CLI", skillsDir: ".agents/skills", detect: ["~/.kimi-code", "~/.kimi"] },
  { id: "kiro-cli", name: "Kiro CLI", skillsDir: ".kiro/skills", detect: ["~/.kiro"] },
  { id: "kode", name: "Kode", skillsDir: ".kode/skills", detect: ["~/.kode"] },
  { id: "lingma", name: "Lingma", skillsDir: ".lingma/skills", detect: ["~/.lingma"] },
  { id: "loaf", name: "Loaf", skillsDir: ".agents/skills", detect: ["~/.loaf"] },
  { id: "mcpjam", name: "MCPJam", skillsDir: ".mcpjam/skills", detect: ["~/.mcpjam"] },
  { id: "minimax-code", name: "MiniMax Code", skillsDir: ".minimax/skills", detect: ["~/.minimax", "/Applications/MiniMax Code.app"] },
  { id: "mistral-vibe", name: "Mistral Vibe", skillsDir: ".vibe/skills", detect: ["$VIBE_HOME|~/.vibe"] },
  { id: "moxby", name: "Moxby", skillsDir: ".moxby/skills", detect: ["~/.moxby"] },
  { id: "mux", name: "Mux", skillsDir: ".mux/skills", detect: ["~/.mux"] },
  { id: "opencode", name: "OpenCode", skillsDir: ".agents/skills", detect: ["config/opencode"] },
  { id: "openhands", name: "OpenHands", skillsDir: ".openhands/skills", detect: ["~/.openhands"] },
  { id: "ona", name: "Ona", skillsDir: ".ona/skills", detect: ["~/.ona"] },
  { id: "pi", name: "Pi", skillsDir: ".agents/skills", detect: ["~/.pi/agent"] },
  { id: "posit-assistant", name: "Posit Assistant", skillsDir: ".posit/assistant/skills", detect: ["~/.posit/assistant", "~/.positai"] },
  { id: "qoder", name: "Qoder", skillsDir: ".qoder/skills", detect: ["~/.qoder"] },
  { id: "qoder-cn", name: "Qoder CN", skillsDir: ".qoder/skills", detect: ["~/.qoder-cn"] },
  { id: "qwen-code", name: "Qwen Code", skillsDir: ".qwen/skills", detect: ["~/.qwen"], pointer: "qwen" },
  { id: "replit", name: "Replit", skillsDir: ".agents/skills", detect: ["./.replit"] },
  { id: "reasonix", name: "Reasonix", skillsDir: ".reasonix/skills", detect: ["~/.reasonix"] },
  { id: "rovodev", name: "Rovo Dev", skillsDir: ".rovodev/skills", detect: ["~/.rovodev"] },
  { id: "roo", name: "Roo Code", skillsDir: ".roo/skills", detect: ["~/.roo"] },
  { id: "sarvam-code", name: "Sarvam Code", skillsDir: ".agents/skills", detect: ["$SARVAM_HOME|~/.sarvam"] },
  { id: "tabnine-cli", name: "Tabnine CLI", skillsDir: ".tabnine/agent/skills", detect: ["~/.tabnine"] },
  { id: "terramind", name: "Terramind", skillsDir: ".terramind/skills", detect: ["~/.terramind"] },
  { id: "tinycloud", name: "Tinycloud", skillsDir: ".tinycloud/skills", detect: ["~/.tinycloud"] },
  { id: "trae", name: "Trae", skillsDir: ".trae/skills", detect: ["~/.trae"] },
  { id: "trae-cn", name: "Trae CN", skillsDir: ".trae/skills", detect: ["~/.trae-cn"] },
  { id: "warp", name: "Warp", skillsDir: ".agents/skills", detect: ["~/.warp"] },
  { id: "windsurf", name: "Windsurf", skillsDir: ".windsurf/skills", detect: ["~/.codeium/windsurf"] },
  { id: "zed", name: "Zed", skillsDir: ".agents/skills", detect: ["config/zed", "$APPDATA/Zed", "$FLATPAK_XDG_CONFIG_HOME/zed"] },
  { id: "zcode", name: "ZCode", skillsDir: ".zcode/skills", detect: ["~/.zcode", "/Applications/ZCode.app"] },
  { id: "zencoder", name: "Zencoder", skillsDir: ".agents/skills", detect: ["~/.zencoder"] },
  { id: "zenflow", name: "Zenflow", skillsDir: ".zencoder/skills", detect: ["~/.zencoder"] },
  { id: "neovate", name: "Neovate", skillsDir: ".neovate/skills", detect: ["~/.neovate"] },
  { id: "pochi", name: "Pochi", skillsDir: ".pochi/skills", detect: ["~/.pochi"] },
  { id: "promptscript", name: "PromptScript", skillsDir: ".agents/skills", detect: ["./.promptscript", "./promptscript.yaml"] },
  { id: "adal", name: "AdaL", skillsDir: ".adal/skills", detect: ["~/.adal"] },
  // skills' own placeholder for "every agent that reads .agents/skills/". Kept
  // so the registry diff is exact; never shown as an agent.
  { id: "universal", name: "Universal", skillsDir: ".agents/skills", detect: [], hidden: true },
];

// The canonical location `npx skills` installs into. Every agent whose
// skillsDir is this folder reads it directly; the rest get a symlink into
// their own folder that points back here.
const canonicalSkillsDir = `${agentsDirName}/${skillsDirName}`;
const skillsLockFileName = "skills-lock.json";

// ── pointer environments ──────────────────────────────────────────
//
// One entry per *root instruction file* an agent reads by default. Only agents
// whose default file is not AGENTS.md get their own entry; AGENTS.md is the
// open standard (https://agents.md) and the right pointer for everything else.
// A project may carry several of these at once — one per agent in use.
//
// Everything that names a pointer file — flags, prompts, backups, hooks, the
// template check — derives from this table, so adding an environment is one
// line here.
const pointerEnvironments = [
  {
    id: "universal",
    flag: "--uni",
    fileName: "AGENTS.md",
    label: "Universal",
    icon: "\u{1F7E2}",
    summary: "the open standard — Codex, Cursor, Copilot…",
  },
  {
    id: "claude",
    flag: "--claude",
    fileName: "CLAUDE.md",
    label: "Claude Code",
    icon: "\u{1F7E0}",
    summary: "Anthropic Claude Code",
  },
  {
    id: "gemini",
    flag: "--gemini",
    fileName: "GEMINI.md",
    label: "Gemini CLI",
    icon: "\u{1F535}",
    summary: "Google Gemini CLI (its default context file)",
  },
  {
    id: "qwen",
    flag: "--qwen",
    fileName: "QWEN.md",
    label: "Qwen Code",
    icon: "\u{1F7E3}",
    summary: "Qwen Code (its default context file)",
  },
  {
    id: "iflow",
    flag: "--iflow",
    fileName: "IFLOW.md",
    label: "iFlow CLI",
    icon: "⚪",
    summary: "iFlow CLI (its default context file)",
  },
];

const defaultEnvironment = pointerEnvironments[0];
const pointerFileNames = pointerEnvironments.map((env) => env.fileName);

const pointerPath = (env) => path.join(projectRoot, env.fileName);
const environmentById = (id) => pointerEnvironments.find((env) => env.id === id) || null;
const environmentByFlag = (flag) => pointerEnvironments.find((env) => env.flag === flag) || null;
const agentPointerId = (agent) => agent.pointer || defaultEnvironment.id;

// Registry agents that read a given environment's pointer file.
function agentsForEnvironment(env) {
  return agentRegistry.filter((agent) => !agent.hidden && agentPointerId(agent) === env.id);
}

// Environments whose pointer file exists here right now, in table order.
function presentEnvironments() {
  return pointerEnvironments.filter((env) => isRegularFile(pointerPath(env)));
}

// "A, B, C +2 more" — the same shape skills uses, so the two tools read alike.
function describeList(items, maxShown = 4) {
  if (items.length <= maxShown) return items.join(", ");
  return `${items.slice(0, maxShown).join(", ")} +${items.length - maxShown} more`;
}

function joinNames(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// Agents — Gemini above all — like to "tidy up" a folder they did not create:
// renaming files, merging them, deleting the ones that look empty. Every path
// in handoff/ is fixed, because agent-sesh, the pointer files and every later
// session find the brain by exactly these names. So the rule is stated in the
// pointer, in the README, and at the top of every template file.
const handoffFileNotice = `<!-- agent-sesh: never rename, move or delete this file or its folder. Edit the content only. See ${handoffLabel}/README.md. -->`;

const agentFileBodies = {
  "README.md": `# ${handoffLabel}

This folder is the project brain for AI agents working in this repository.

## Fixed Layout — Do Not Rename, Move Or Delete

Every folder and file name in here is fixed. agent-sesh, the root pointer
files and every later session find the brain by these exact paths.

- Never rename, move or delete ${memoryDirName}/, ${rulesDirName}/, ${referencesDirName}/, ${archiveDirName}/
  or ${backupDirName}/, or any file inside them.
- Never delete a file to clean up or start fresh, and never replace one with a
  differently named copy. Edit the content instead; empty sections are fine.
- If a file looks obsolete, rewrite its content and note why in
  ${memoryDirName}/last-session.md.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update ${memoryDirName}/state.md, ${memoryDirName}/tasks.md,
   and ${memoryDirName}/last-session.md.
5. Do not read ${archiveDirName}/ by default. Open a specific snapshot only when
   the task needs historical context.

## Layout

- ${memoryDirName}/: mutable session state. Expect to rewrite these as work moves.
- ${rulesDirName}/: standing guardrails. Obey these; change them rarely and deliberately.
- ${referencesDirName}/: project background and tracked problems. Consult as needed.

## Files

### ${memoryDirName}/ — session state

- ${memoryDirName}/state.md: current implementation status and system shape.
- ${memoryDirName}/pipeline.md: how work and data flow through the system end to end.
- ${memoryDirName}/tasks.md: next actionable tasks.
- ${memoryDirName}/last-session.md: handoff notes from the most recent session.
- ${memoryDirName}/decisions.md: settled technical decisions and tradeoffs.

### ${rulesDirName}/ — standing guardrails

- ${rulesDirName}/style.md: coding and writing style preferences.
- ${rulesDirName}/constraints.md: hard rules and limits.

### ${referencesDirName}/ — background and tracked problems

- ${referencesDirName}/overview.md: project intent, goals, and non-goals.
- ${referencesDirName}/glossary.md: project-specific terms.
- ${referencesDirName}/roadmap.md: near-future direction.
- ${referencesDirName}/assumptions.md: what is being taken as true, and what still needs verification.
- ${referencesDirName}/bugs.md: active defects that can be fixed within the current foundational technology.
- ${referencesDirName}/known-issues.md: foundational technology limits that require replacement or architectural change to resolve.
- ${referencesDirName}/commands.md: project-specific command reference.

### Not part of default context

- ${archiveDirName}/: historical project-brain snapshots.
- ${backupDirName}/: backups of previous root pointer files.

## Planning Backlog

If the project has \`${docsDirName}/${planningDirName}/\`, that folder is its durable backlog: open
ideas in ideas.md, unpatched bugs in bugs.md, actions only a human can do — or is
recommended to do — in human-todo.md, and finished items in its archive/. Read
${docsDirName}/${planningDirName}/README.md, ideas.md, bugs.md and human-todo.md before
proposing or starting work, and add to human-todo.md anything you find along the way
that only the human can do, or that they should do instead of you. Session state stays
in this folder; the backlog stays there.

## Prompt Packs

If the project has \`${docsDirName}/${promptsDirName}/\`, that folder holds ready-to-run prompt
packs for agents: one folder per feature or initiative, numbered prompts in the order to
run them, and finished packs in its archive/. Read ${docsDirName}/${promptsDirName}/README.md before
creating a prompt pack, and a pack's README and shared context before running one of its
prompts \u2014 but only run the prompt the human actually hands you. Prompt packs stay there;
session state stays in this folder.

## Outside This Folder

\`${agentsDirName}/\` is a shared folder. \`${canonicalSkillsDir}/\` holds skills installed
with \`npx skills\` (skills.sh): on-demand instructions you load yourself when a task
matches one. They are not session state. Anything else sitting beside
\`${handoffDirName}/\` belongs to you or to other tools. agent-sesh never creates,
moves, or archives any of it.
`,

  // ── memory/ — mutable session state ─────────────────────────

  "memory/state.md": `# State

Describe how the project works right now. Keep this present-tense and accurate. Include runtime behavior, important components, and data flow here.

## Current State

## Implemented

## Missing Or Partial

## Invariants

<!-- End-to-end flow belongs in pipeline.md, not here. -->
`,
  "memory/pipeline.md": `# Pipeline

Describe how work and data actually move through the system, end to end. Follow one real path rather than listing components.

## Entry Points

## Stages

## Data Flow

## Side Effects

## Failure Modes And Recovery
`,
  "memory/tasks.md": `# Tasks

Track current actionable work. Keep this scoped and ordered.

## Now

## Next

## Done
`,
  "memory/last-session.md": `# Last Session

Write a clear handoff for the next agent.

## Summary

## Changed

## Tried But Did Not Finish

## Next Steps
`,
  "memory/decisions.md": `# Decisions

Record settled decisions and the reasoning behind them.

## Active Decisions

## Rejected Options

## Revisit Later
`,

  // ── rules/ — standing guardrails ────────────────────────────

  "rules/style.md": `# Style

Document coding, naming, file organization, tooling, and communication preferences.

## Code Style

## File Organization

## Naming

## Preferred Tools

## Preferred Patterns

## Communication
`,
  "rules/constraints.md": `# Constraints

Document hard rules, platform limits, security requirements, and other boundaries.

## Hard Rules

## Technical Limits

## Security And Privacy

## Dependencies
`,

  // ── references/ — background and tracked problems ───────────

  "references/overview.md": `# Overview

Explain why this project exists and what it is trying to achieve.

## Goal

## Non-Goals

## Users

## Background

<!-- What you are taking as true belongs in assumptions.md, not here. -->
`,
  "references/glossary.md": `# Glossary

Define project-specific terms and domain language.

## Terms

## Acronyms

## Ambiguous Words
`,
  "references/roadmap.md": `# Roadmap

Describe the near-future direction without turning this into a backlog dump.

## Planned

## Later

## Explicitly Postponed
`,

  "references/assumptions.md": `# Assumptions

Record what this project takes as true but has not proven. An assumption written down can be challenged; an unwritten one silently breaks things.

## Active Assumptions

## Needs Verification

## Invalidated
`,
  "references/bugs.md": `# Bugs

This is the active queue for observed or suspected defects that can be fixed within the project's current foundational technology. These problems require investigation, repair, and verification.

> **Agent rule:** Every current bug is unresolved work. Keep it visible and give it a concrete Next action until a fix is verified. Never close or reclassify a bug merely because it is difficult, low priority, or has a workaround.

## File Boundary

- Foundational technology means the core database, auth provider, framework or runtime, infrastructure platform, protocol, or fundamental algorithmic approach on which the project is built.
- Keep a problem here when it can be fixed through code, configuration, schemas, integrations, or supported upgrades without replacing that foundation.
- Difficulty does not determine the file. An extra-hard defect remains a bug if the current foundation can support a correct implementation.
- Move a problem to known-issues.md only when evidence shows that a correct fix requires replacing or re-architecting foundational technology. Carry over the evidence and identify the required foundational change.
- A workaround reduces impact but does not resolve or close a bug.
- After a fix is verified, move the entry to Fixed Bugs. Do not mark a bug fixed based only on a code change.
- When a bug is part of the current work plan, ${memoryDirName}/tasks.md may reference its bug ID instead of duplicating its details.

## Current Bugs

Difficulty describes the likely scope and uncertainty of the fix, not its severity or priority. Reclassify a bug when new evidence changes the estimate. Within each section, order bugs by severity and then age.

### Needs Triage

Use this section when a report is not yet reproducible or there is not enough evidence to estimate the fix. Record the smallest next investigation step, then move the bug to a difficulty section once its scope is understood.

### Easy Fix

The cause is understood and localized. The fix should be a small change with focused verification.

### Hard Fix

The bug needs substantial investigation or coordinated changes across multiple parts of the system.

### Extra Hard Fix

The root cause is unclear or the repair needs broad, coordinated work, but a correct fix is still possible within the current foundational technology. Record the smallest useful experiment instead of guessing at a solution.

<!--
Current bug entry:

#### BUG-001 — Short title
- Severity: low | medium | high | critical
- Status: reported | reproduced | investigating | fixing | blocked
- Area:
- Reported: YYYY-MM-DD
- Reproduction:
- Expected:
- Actual:
- Evidence:
- Workaround: none
- Next action:
-->

## Fixed Bugs

Keep a concise, verifiable history here. Add newly fixed bugs first.

<!--
Fixed bug entry:

### BUG-001 — Short title
- Fixed: YYYY-MM-DD
- Cause:
- Resolution:
- Verification:
- Reference: commit, PR, or issue
-->
`,
  "references/known-issues.md": `# Known Issues

This is the project's architectural reality check. It documents problems caused by hard capability limits in the current foundational technology when a real fix requires replacing or re-architecting that foundation.

> **Agent rule:** Nothing in this file is accepted as a permanent flaw or excused as "won't fix." Treat every current item as unresolved. Do not disguise the problem with a local patch that cannot satisfy the requirement; state the technological limit honestly and outline the foundational change that can resolve it.

## File Boundary

- Foundational technology means the core database, auth provider, framework or runtime, infrastructure platform, protocol, or fundamental algorithmic approach on which the project is built.
- Add a problem here only when evidence shows the current foundation cannot support a correct solution.
- Cost, difficulty, priority, or lack of developer time are not foundational limitations. If the current stack can solve the problem, it belongs in bugs.md.
- Every entry must explain the blocked requirement, why the current foundation cannot meet it, and what replacement or architectural change would make a real fix possible.
- An interim mitigation may reduce harm, but it is not a fix and must not hide the unresolved limitation.
- When a migration becomes active, link its decision, roadmap, and tasks here. Keep the issue until the foundational change is complete and the original requirement is verified.

## Current Foundational Issues

These are unresolved problems that require a change to the project's foundation.

<!--
Current foundational issue entry:

### FOUNDATION-001 — Short title
- Status: demonstrated | evaluating alternatives | migration planned | migration in progress
- Current foundation:
- Blocked requirement:
- Observed limitation:
- Why the current foundation cannot solve it:
- Evidence:
- Required foundational change:
- Candidate replacement or approach:
- Migration impact:
- Interim mitigation: none
- Next strategic action:
- References: decision, roadmap item, task, research, or upstream documentation
-->

## Resolved Foundational Issues

Move an issue here only after the foundational change is complete and the previously blocked requirement has been verified.

<!--
Resolved foundational issue entry:

### FOUNDATION-001 — Short title
- Resolved: YYYY-MM-DD
- Previous foundation:
- Replacement or architectural change:
- Resolution:
- Verification:
- Reference: commit, PR, decision, or migration record
-->
`,
  "references/commands.md": `# Project Commands

Document the all essential and relevant commands for working on this project. Keep this file updated as the project evolves.

## Frontend

## Backend

<!--
Feel free to add more and custom headings like:
    ## Database
    ## Testing
    ## Build / Deploy
    ## Linting / Formatting
    ## Utility Scripts
    ## Custom Workflows

etc...
-->
`,
};

// What agent-sesh writes: every body behind the notice, except the README,
// which carries the rule as a section of its own.
const agentFiles = Object.fromEntries(
  Object.entries(agentFileBodies).map(([relativePath, body]) => [
    relativePath,
    relativePath === "README.md" ? body : `${handoffFileNotice}\n\n${body}`,
  ]),
);

// 1.1.x wrote the template bodies without the notice. A file still holding
// exactly that body was never touched, so it is upgraded in place, and it is
// not worth keeping when a migrated file needs its name. A file with anything
// else in it is the user's and is never rewritten.
function isUntouchedTemplate(relativePath, content) {
  if (!Object.prototype.hasOwnProperty.call(agentFiles, relativePath)) return false;
  if (sameText(content, agentFiles[relativePath])) return true;
  if (relativePath === "README.md") return isLegacyHandoffReadme(content);
  return sameText(content, agentFileBodies[relativePath]);
}

// Frozen copies of every handoff README agent-sesh has shipped. The README is
// agent-sesh's index of the layout, so one that still matches an old body
// describes folders that no longer exist and is replaced with the current one.
//
// NEVER edit an entry here — append the outgoing README when it changes.
const legacyHandoffReadmes = [
  // Before docs/prompts: the handoff README pointed agents at the planning backlog only.
  `# .agents/handoff

This folder is the project brain for AI agents working in this repository.

## Fixed Layout — Do Not Rename, Move Or Delete

Every folder and file name in here is fixed. agent-sesh, the root pointer
files and every later session find the brain by these exact paths.

- Never rename, move or delete memory/, rules/, references/, archive/
  or old_agent_files/, or any file inside them.
- Never delete a file to clean up or start fresh, and never replace one with a
  differently named copy. Edit the content instead; empty sections are fine.
- If a file looks obsolete, rewrite its content and note why in
  memory/last-session.md.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update memory/state.md, memory/tasks.md,
   and memory/last-session.md.
5. Do not read archive/ by default. Open a specific snapshot only when
   the task needs historical context.

## Layout

- memory/: mutable session state. Expect to rewrite these as work moves.
- rules/: standing guardrails. Obey these; change them rarely and deliberately.
- references/: project background and tracked problems. Consult as needed.

## Files

### memory/ — session state

- memory/state.md: current implementation status and system shape.
- memory/pipeline.md: how work and data flow through the system end to end.
- memory/tasks.md: next actionable tasks.
- memory/last-session.md: handoff notes from the most recent session.
- memory/decisions.md: settled technical decisions and tradeoffs.

### rules/ — standing guardrails

- rules/style.md: coding and writing style preferences.
- rules/constraints.md: hard rules and limits.

### references/ — background and tracked problems

- references/overview.md: project intent, goals, and non-goals.
- references/glossary.md: project-specific terms.
- references/roadmap.md: near-future direction.
- references/assumptions.md: what is being taken as true, and what still needs verification.
- references/bugs.md: active defects that can be fixed within the current foundational technology.
- references/known-issues.md: foundational technology limits that require replacement or architectural change to resolve.
- references/commands.md: project-specific command reference.

### Not part of default context

- archive/: historical project-brain snapshots.
- old_agent_files/: backups of previous root pointer files.

## Planning Backlog

If the project has \`docs/planning/\`, that folder is its durable backlog: open
ideas in ideas.md, unpatched bugs in bugs.md, actions only a human can do — or is
recommended to do — in human-todo.md, and finished items in its archive/. Read
docs/planning/README.md, ideas.md, bugs.md and human-todo.md before
proposing or starting work, and add to human-todo.md anything you find along the way
that only the human can do, or that they should do instead of you. Session state stays
in this folder; the backlog stays there.

## Outside This Folder

\`.agents/\` is a shared folder. \`.agents/skills/\` holds skills installed
with \`npx skills\` (skills.sh): on-demand instructions you load yourself when a task
matches one. They are not session state. Anything else sitting beside
\`handoff/\` belongs to you or to other tools. agent-sesh never creates,
moves, or archives any of it.
`,

  // Before human-todo.md: the planning backlog held only ideas and bugs.
  `# ${handoffLabel}

This folder is the project brain for AI agents working in this repository.

## Fixed Layout — Do Not Rename, Move Or Delete

Every folder and file name in here is fixed. agent-sesh, the root pointer
files and every later session find the brain by these exact paths.

- Never rename, move or delete ${memoryDirName}/, ${rulesDirName}/, ${referencesDirName}/, ${archiveDirName}/
  or ${backupDirName}/, or any file inside them.
- Never delete a file to clean up or start fresh, and never replace one with a
  differently named copy. Edit the content instead; empty sections are fine.
- If a file looks obsolete, rewrite its content and note why in
  ${memoryDirName}/last-session.md.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update ${memoryDirName}/state.md, ${memoryDirName}/tasks.md,
   and ${memoryDirName}/last-session.md.
5. Do not read ${archiveDirName}/ by default. Open a specific snapshot only when
   the task needs historical context.

## Layout

- ${memoryDirName}/: mutable session state. Expect to rewrite these as work moves.
- ${rulesDirName}/: standing guardrails. Obey these; change them rarely and deliberately.
- ${referencesDirName}/: project background and tracked problems. Consult as needed.

## Files

### ${memoryDirName}/ — session state

- ${memoryDirName}/state.md: current implementation status and system shape.
- ${memoryDirName}/pipeline.md: how work and data flow through the system end to end.
- ${memoryDirName}/tasks.md: next actionable tasks.
- ${memoryDirName}/last-session.md: handoff notes from the most recent session.
- ${memoryDirName}/decisions.md: settled technical decisions and tradeoffs.

### ${rulesDirName}/ — standing guardrails

- ${rulesDirName}/style.md: coding and writing style preferences.
- ${rulesDirName}/constraints.md: hard rules and limits.

### ${referencesDirName}/ — background and tracked problems

- ${referencesDirName}/overview.md: project intent, goals, and non-goals.
- ${referencesDirName}/glossary.md: project-specific terms.
- ${referencesDirName}/roadmap.md: near-future direction.
- ${referencesDirName}/assumptions.md: what is being taken as true, and what still needs verification.
- ${referencesDirName}/bugs.md: active defects that can be fixed within the current foundational technology.
- ${referencesDirName}/known-issues.md: foundational technology limits that require replacement or architectural change to resolve.
- ${referencesDirName}/commands.md: project-specific command reference.

### Not part of default context

- ${archiveDirName}/: historical project-brain snapshots.
- ${backupDirName}/: backups of previous root pointer files.

## Planning Backlog

If the project has \`${docsDirName}/${planningDirName}/\`, that folder is its durable backlog: open
ideas in ideas.md, unpatched bugs in bugs.md, and finished items in its
archive/. Read ${docsDirName}/${planningDirName}/README.md, ideas.md and bugs.md before
proposing or starting work. Session state stays in this folder; the backlog
stays there.

## Outside This Folder

\`${agentsDirName}/\` is a shared folder. \`${canonicalSkillsDir}/\` holds skills installed
with \`npx skills\` (skills.sh): on-demand instructions you load yourself when a task
matches one. They are not session state. Anything else sitting beside
\`${handoffDirName}/\` belongs to you or to other tools. agent-sesh never creates,
moves, or archives any of it.
`,

  // 1.2.0: before the planning backlog section. Literal folder names, for the
  // same reason as the pointer entries below.
  `# .agents/handoff

This folder is the project brain for AI agents working in this repository.

## Fixed Layout — Do Not Rename, Move Or Delete

Every folder and file name in here is fixed. agent-sesh, the root pointer
files and every later session find the brain by these exact paths.

- Never rename, move or delete memory/, rules/, references/, archive/
  or old_agent_files/, or any file inside them.
- Never delete a file to clean up or start fresh, and never replace one with a
  differently named copy. Edit the content instead; empty sections are fine.
- If a file looks obsolete, rewrite its content and note why in
  memory/last-session.md.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update memory/state.md, memory/tasks.md,
   and memory/last-session.md.
5. Do not read archive/ by default. Open a specific snapshot only when
   the task needs historical context.

## Layout

- memory/: mutable session state. Expect to rewrite these as work moves.
- rules/: standing guardrails. Obey these; change them rarely and deliberately.
- references/: project background and tracked problems. Consult as needed.

## Files

### memory/ — session state

- memory/state.md: current implementation status and system shape.
- memory/pipeline.md: how work and data flow through the system end to end.
- memory/tasks.md: next actionable tasks.
- memory/last-session.md: handoff notes from the most recent session.
- memory/decisions.md: settled technical decisions and tradeoffs.

### rules/ — standing guardrails

- rules/style.md: coding and writing style preferences.
- rules/constraints.md: hard rules and limits.

### references/ — background and tracked problems

- references/overview.md: project intent, goals, and non-goals.
- references/glossary.md: project-specific terms.
- references/roadmap.md: near-future direction.
- references/assumptions.md: what is being taken as true, and what still needs verification.
- references/bugs.md: active defects that can be fixed within the current foundational technology.
- references/known-issues.md: foundational technology limits that require replacement or architectural change to resolve.
- references/commands.md: project-specific command reference.

### Not part of default context

- archive/: historical project-brain snapshots.
- old_agent_files/: backups of previous root pointer files.

## Outside This Folder

\`.agents/\` is a shared folder. \`.agents/skills/\` holds skills installed
with \`npx skills\` (skills.sh): on-demand instructions you load yourself when a task
matches one. They are not session state. Anything else sitting beside
\`handoff/\` belongs to you or to other tools. agent-sesh never creates,
moves, or archives any of it.
`,

  // 1.1.0 – 1.1.1: `.agents/handoff/` before the fixed-layout section.
  `# ${handoffLabel}

This folder is the project brain for AI agents working in this repository.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update memory/state.md, memory/tasks.md,
   and memory/last-session.md.
5. Do not read archive/ by default. Open a specific snapshot only when
   the task needs historical context.

## Layout

- memory/: mutable session state. Expect to rewrite these as work moves.
- rules/: standing guardrails. Obey these; change them rarely and deliberately.
- references/: project background and tracked problems. Consult as needed.

## Files

### memory/ — session state

- memory/state.md: current implementation status and system shape.
- memory/pipeline.md: how work and data flow through the system end to end.
- memory/tasks.md: next actionable tasks.
- memory/last-session.md: handoff notes from the most recent session.
- memory/decisions.md: settled technical decisions and tradeoffs.

### rules/ — standing guardrails

- rules/style.md: coding and writing style preferences.
- rules/constraints.md: hard rules and limits.

### references/ — background and tracked problems

- references/overview.md: project intent, goals, and non-goals.
- references/glossary.md: project-specific terms.
- references/roadmap.md: near-future direction.
- references/assumptions.md: what is being taken as true, and what still needs verification.
- references/bugs.md: active defects that can be fixed within the current foundational technology.
- references/known-issues.md: foundational technology limits that require replacement or architectural change to resolve.
- references/commands.md: project-specific command reference.

### Not part of default context

- archive/: historical project-brain snapshots.
- old_agent_files/: backups of previous root pointer files.

## Outside This Folder

\`.agents/\` is a shared folder. \`.agents/skills/\` holds skills installed
with \`npx skills\` (skills.sh): on-demand instructions you load yourself when a task
matches one. They are not session state. Anything else sitting beside
\`handoff/\` belongs to you or to other tools. agent-sesh never creates,
moves, or archives any of it.
`,

  // Flat `.agents/README.md`, 1.0.10 (bugs.md introduced).
  `# .agents

This folder is the project brain for AI agents working in this repository.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update state.md, tasks.md, and last-session.md.

## Files

- state.md: current implementation status and system shape.
- pipeline.md: how work and data flow through the system end to end.
- tasks.md: next actionable tasks.
- last-session.md: handoff notes from the most recent session.
- decisions.md: settled technical decisions and tradeoffs.
- context.md: project intent, goals, and non-goals.
- assumptions.md: what is being taken as true, and what still needs verification.
- style.md: coding and writing style preferences.
- roadmap.md: near-future direction.
- constraints.md: hard rules and limits.
- bugs.md: active defects that can be fixed within the current foundational technology.
- known-issues.md: foundational technology limits that require replacement or architectural change to resolve.
- glossary.md: project-specific terms.
- commands.md: project-specific command reference.
`,

  // Flat, 1.0.9 (pipeline.md and assumptions.md, before bugs.md).
  `# .agents

This folder is the project brain for AI agents working in this repository.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update state.md, tasks.md, and last-session.md.

## Files

- state.md: current implementation status and system shape.
- pipeline.md: how work and data flow through the system end to end.
- tasks.md: next actionable tasks.
- last-session.md: handoff notes from the most recent session.
- decisions.md: settled technical decisions and tradeoffs.
- context.md: project intent, goals, and non-goals.
- assumptions.md: what is being taken as true, and what still needs verification.
- style.md: coding and writing style preferences.
- roadmap.md: near-future direction.
- constraints.md: hard rules and limits.
- known-issues.md: known bugs, fragile areas, and technical debt.
- glossary.md: project-specific terms.
- commands.md: project-specific command reference.
`,

  // Flat, from the commands.md release to 1.0.8. The file list named project_commands.md, but the
  // file itself was always written as commands.md.
  `# .agents

This folder is the project brain for AI agents working in this repository.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update state.md, tasks.md, and last-session.md.

## Files

- state.md: current implementation status and system shape.
- tasks.md: next actionable tasks.
- last-session.md: handoff notes from the most recent session.
- decisions.md: settled technical decisions and tradeoffs.
- context.md: project intent, goals, and non-goals.
- style.md: coding and writing style preferences.
- roadmap.md: near-future direction.
- constraints.md: hard rules and limits.
- known-issues.md: known bugs, fragile areas, and technical debt.
- glossary.md: project-specific terms.
- project_commands.md: project-specific command reference.
`,

  // Flat, the first release, before commands.md.
  `# .agents

This folder is the project brain for AI agents working in this repository.

## Required Agent Workflow

1. Read this file first.
2. Read every other file in this folder before changing code.
3. Keep the relevant files updated as work progresses.
4. Before ending a session, update state.md, tasks.md, and last-session.md.

## Files

- state.md: current implementation status and system shape.
- tasks.md: next actionable tasks.
- last-session.md: handoff notes from the most recent session.
- decisions.md: settled technical decisions and tradeoffs.
- context.md: project intent, goals, and non-goals.
- style.md: coding and writing style preferences.
- roadmap.md: near-future direction.
- constraints.md: hard rules and limits.
- known-issues.md: known bugs, fragile areas, and technical debt.
- glossary.md: project-specific terms.
`,
];

function isLegacyHandoffReadme(content) {
  return legacyHandoffReadmes.some((readme) => sameText(content, readme));
}

const agentsFileContent = `# Agent Instructions

This project uses \`${handoffLabel}/\` as its agent memory and handoff folder.

IMPORTANT: Do not edit this AGENTS.md file for project memory, state, tasks, decisions, or handoff notes. This file is only a pointer. Put all project memory updates in \`${handoffLabel}/\`.

IMPORTANT: Never rename, move, or delete any folder or file inside \`${handoffLabel}/\`, and never delete files there to clean up or start fresh. The layout is fixed; edit file contents only.

Before making changes:
1. Read \`${handoffLabel}/README.md\`.
2. Read every active standard file in \`${handoffLabel}/${memoryDirName}/\`,
   \`${handoffLabel}/${rulesDirName}/\`, and \`${handoffLabel}/${referencesDirName}/\`.
   Do not recursively read \`${handoffLabel}/${archiveDirName}/\`; open a specific
   snapshot only when the task needs historical context.
3. Treat \`${handoffLabel}/${memoryDirName}/state.md\`, \`${handoffLabel}/${memoryDirName}/tasks.md\`, and \`${handoffLabel}/${memoryDirName}/last-session.md\` as the primary session state.
4. Keep the relevant files in \`${handoffLabel}/\` updated before ending the session.

\`${agentsDirName}/\` is a shared folder. \`${canonicalSkillsDir}/\` holds skills installed with \`npx skills\`: on-demand instructions, not session state. Anything else beside \`${handoffDirName}/\` belongs to the user or to other tools. Read it when a task calls for it, but never treat it as session state and never write session state into it.

Do not skip the \`${handoffLabel}/\` files. Do not write session state into AGENTS.md. The \`${handoffLabel}/\` folder is the source of truth for agent context in this project.
`;

// Frozen copies of every pointer body agent-sesh has ever shipped.
//
// isDefaultTemplate() compares byte-for-byte, and that verdict decides whether
// a pointer file is discarded as boilerplate or preserved as the user's own
// writing. Without this list, changing the template above would make every
// previously generated AGENTS.md look hand-written and pile up pointless
// backups in ${backupDirName}/.
//
// NEVER edit an entry here — these are a wire format, not live copy. When the
// template above changes, append its outgoing body as a new entry.
//
// Every entry is compared against every pointer file name, so a body that
// shipped as CLAUDE.md is recognised just as well as one that shipped as
// AGENTS.md.
const legacyPointerTemplates = [
  // 1.1.0 – 1.1.1, before the fixed-layout rule. Literal folder names, so the
  // entry keeps reproducing the shipped bytes whatever the constants become.
  `# Agent Instructions

This project uses \`.agents/handoff/\` as its agent memory and handoff folder.

IMPORTANT: Do not edit this AGENTS.md file for project memory, state, tasks, decisions, or handoff notes. This file is only a pointer. Put all project memory updates in \`.agents/handoff/\`.

Before making changes:
1. Read \`.agents/handoff/README.md\`.
2. Read every active standard file in \`.agents/handoff/memory/\`,
   \`.agents/handoff/rules/\`, and \`.agents/handoff/references/\`.
   Do not recursively read \`.agents/handoff/archive/\`; open a specific
   snapshot only when the task needs historical context.
3. Treat \`.agents/handoff/memory/state.md\`, \`.agents/handoff/memory/tasks.md\`, and \`.agents/handoff/memory/last-session.md\` as the primary session state.
4. Keep the relevant files in \`.agents/handoff/\` updated before ending the session.

\`.agents/\` is a shared folder. \`.agents/skills/\` holds skills installed with \`npx skills\`: on-demand instructions, not session state. Anything else beside \`handoff/\` belongs to the user or to other tools. Read it when a task calls for it, but never treat it as session state and never write session state into it.

Do not skip the \`.agents/handoff/\` files. Do not write session state into AGENTS.md. The \`.agents/handoff/\` folder is the source of truth for agent context in this project.
`,

  // The 1.1.0 development builds after the rules/ + references/ rename, before
  // the pointer started naming `npx skills`. Never published; generated locally.
  // Folder names are literals for the same reason as the entry below.
  `# Agent Instructions

This project uses \`${handoffLabel}/\` as its agent memory and handoff folder.

IMPORTANT: Do not edit this AGENTS.md file for project memory, state, tasks, decisions, or handoff notes. This file is only a pointer. Put all project memory updates in \`${handoffLabel}/\`.

Before making changes:
1. Read \`${handoffLabel}/README.md\`.
2. Read every active standard file in \`${handoffLabel}/${memoryDirName}/\`,
   \`${handoffLabel}/rules/\`, and \`${handoffLabel}/references/\`.
   Do not recursively read \`${handoffLabel}/${archiveDirName}/\`; open a specific
   snapshot only when the task needs historical context.
3. Treat \`${handoffLabel}/${memoryDirName}/state.md\`, \`${handoffLabel}/${memoryDirName}/tasks.md\`, and \`${handoffLabel}/${memoryDirName}/last-session.md\` as the primary session state.
4. Keep the relevant files in \`${handoffLabel}/\` updated before ending the session.

\`${agentsDirName}/\` is a shared folder. Anything beside \`${handoffDirName}/\` — including \`${agentsDirName}/skills/\` — belongs to the user or to other tools. Read it when a task calls for it, but never treat it as session state and never write session state into it.

Do not skip the \`${handoffLabel}/\` files. Do not write session state into AGENTS.md. The \`${handoffLabel}/\` folder is the source of truth for agent context in this project.
`,

  // The first 1.1.0 development builds, which used context/ and reference/.
  // Never published, but the linked binary generated these locally.
  // The two renamed folders are literals here on purpose: a frozen entry has to
  // reproduce the bytes that shipped, and those constants no longer exist.
  `# Agent Instructions

This project uses \`${handoffLabel}/\` as its agent memory and handoff folder.

IMPORTANT: Do not edit this AGENTS.md file for project memory, state, tasks, decisions, or handoff notes. This file is only a pointer. Put all project memory updates in \`${handoffLabel}/\`.

Before making changes:
1. Read \`${handoffLabel}/README.md\`.
2. Read every active standard file in \`${handoffLabel}/${memoryDirName}/\`,
   \`${handoffLabel}/context/\`, and \`${handoffLabel}/reference/\`.
   Do not recursively read \`${handoffLabel}/${archiveDirName}/\`; open a specific
   snapshot only when the task needs historical context.
3. Treat \`${handoffLabel}/${memoryDirName}/state.md\`, \`${handoffLabel}/${memoryDirName}/tasks.md\`, and \`${handoffLabel}/${memoryDirName}/last-session.md\` as the primary session state.
4. Keep the relevant files in \`${handoffLabel}/\` updated before ending the session.

\`${agentsDirName}/\` is a shared folder. Anything beside \`${handoffDirName}/\` — including \`${agentsDirName}/${skillsDirName}/\` — belongs to the user or to other tools. Read it when a task calls for it, but never treat it as session state and never write session state into it.

Do not skip the \`${handoffLabel}/\` files. Do not write session state into AGENTS.md. The \`${handoffLabel}/\` folder is the source of truth for agent context in this project.
`,

  // Shipped unchanged in every release up to and including 1.0.10.
  `# Agent Instructions

This project uses \`${agentsDirName}/\` as its agent memory and handoff folder.

IMPORTANT: Do not edit this AGENTS.md file for project memory, state, tasks, decisions, or handoff notes. This file is only a pointer. Put all project memory updates in \`${agentsDirName}/\`.

Before making changes:
1. Read \`${agentsDirName}/README.md\`.
2. Read every file in \`${agentsDirName}/\`.
3. Treat \`${agentsDirName}/state.md\`, \`${agentsDirName}/tasks.md\`, and \`${agentsDirName}/last-session.md\` as the primary session state.
4. Keep the relevant files in \`${agentsDirName}/\` updated before ending the session.

Do not skip the \`${agentsDirName}/\` files. Do not write session state into AGENTS.md. The \`${agentsDirName}/\` folder is the source of truth for agent context in this project.
`,
];

const oldAgentFilesReadme = `# Old Agent Files

This folder contains backups of previous pointer files
(${pointerFileNames.join(", ")}).

Do not rename, move or delete this folder or anything in it. agent-sesh
numbers new backups from the files it finds here.

Backups are only created when the pointer file contained **custom user content**
(i.e., content that differs from the default agent-sesh template). Default
template content is never backed up.

## Structure

One folder per pointer file, created the first time that file is backed up:

\`\`\`
old_agent_files/
├── README.md          ← this file
├── agents/
│   ├── README.md      ← symlink to ../README.md
│   ├── OLD_AGENTS_1.md
│   └── OLD_AGENTS_2.md
├── claude/
│   ├── README.md      ← symlink to ../README.md
│   └── OLD_CLAUDE_1.md
└── …                  ← ${pointerEnvironments
    .slice(2)
    .map((env) => `${env.fileName.replace(/\.md$/, "").toLowerCase()}/`)
    .join(", ")}
\`\`\`

## Naming Scheme

- Files are named \`OLD_{${pointerFileNames.map((name) => name.replace(/\.md$/, "")).join("|")}}_N.md\`
  where N is a sequential number.
- **Numbering is the order the backups were taken**: \`_1\` is the oldest, and
  the highest number is the most recent. Existing backups are never renumbered.
- Files are **deduplicated by content**: a pointer file whose content already
  matches a stored backup is discarded instead of backed up again.

## When Backups Are Created

- Running \`agent-sesh\` on a project whose only pointer file is hand-written:
  it is backed up here and replaced with the template.
- Choosing a set of environments that retires a pointer file (e.g. dropping
  CLAUDE.md when switching to AGENTS.md) when that file has been customised.
- When a pointer you keep and one being retired both have different custom
  content: the kept file stays as-is, and the retired one is backed up.

Backups are **not** created when:
- The pointer file matches a default agent-sesh template (any version, any name).
- An identical backup already exists.

Nothing here is ever deleted to make room for a new backup, and a file that
cannot be read is left where it is rather than being discarded.
`;

const archiveReadme = `# Project Brain Archive

This folder contains dated snapshots made when the active project brain was
reinitialised. Each snapshot preserves the previous active \`${handoffLabel}/\`
contents and includes a \`manifest.json\` with its creation details.

Archived material is historical reference, not active agent context. Agents
should read the active files in the parent \`${handoffLabel}/\` directory by
default and open a specific snapshot only when a task needs historical context.

Snapshots are never automatically deleted or merged back into the active
project brain. Do not rename, move or delete this folder or any snapshot in it.
`;

// The archive README before the fixed-layout sentence. Frozen: a README still
// matching it is upgraded, anything else is left alone.
const legacyArchiveReadme = `# Project Brain Archive

This folder contains dated snapshots made when the active project brain was
reinitialised. Each snapshot preserves the previous active \`${handoffLabel}/\`
contents and includes a \`manifest.json\` with its creation details.

Archived material is historical reference, not active agent context. Agents
should read the active files in the parent \`${handoffLabel}/\` directory by
default and open a specific snapshot only when a task needs historical context.

Snapshots are never automatically deleted or merged back into the active
project brain.
`;

// ── planning backlog templates ────────────────────────────────────
//
// docs/planning/ is the project's durable backlog: open ideas, unpatched
// bugs and actions waiting on a human, all of which outlive any one session,
// with finished items moved into its own archive/. .agents/handoff/ stays the
// session ledger. The README is the workflow agents follow; the other six
// are skeletons for people to fill.
//
// Unlike the brain, these are the user's documents from the moment they are
// written: no layout notice, no protection, and never rewritten. When a body
// here changes, nothing on disk follows unless the user asks for the backlog
// again and the file still holds the old body byte for byte — keep the
// outgoing body in a frozen list then, as legacyHandoffReadmes does.
const planningFiles = {
  "README.md": `# Planning

How the project's active ideas, bugs and human actions are tracked, and how agents should use this folder.

## What lives here

| Path | Holds | Edited? |
|---|---|---|
| [\`ideas.md\`](./ideas.md) | Current, unimplemented ideas and planned work. | Yes |
| [\`bugs.md\`](./bugs.md) | Current, unpatched bugs. | Yes |
| [\`human-todo.md\`](./human-todo.md) | Open actions for a human: what only they can do, and what they are recommended to do instead of an agent. | Yes |
| [\`${archiveDirName}/\`](./${archiveDirName}/) | Frozen history of finished ideas, fixed bugs and completed human actions. | No |
| \`README.md\` | This workflow. | Rarely |

Finished work does not stay here. It moves to [\`${archiveDirName}/\`](./${archiveDirName}/):

\`\`\`text
${planningLabel}/ideas.md       ->   ${planningLabel}/${archiveDirName}/ideas.md
${planningLabel}/bugs.md        ->   ${planningLabel}/${archiveDirName}/bugs.md
${planningLabel}/human-todo.md  ->   ${planningLabel}/${archiveDirName}/human-todo.md
\`\`\`

Planning keeps its history inside this folder, so all planning data stays together. If the project
archives other documents somewhere else, such as \`${docsName}/${archiveDirName}/\`, planning is the exception: its
history stays in \`${planningLabel}/${archiveDirName}/\`.

## The rule

**The active files contain only what is still open.** If an idea ships or is rejected, a bug is
fixed, or a human action is done, move it to the archive under a dated heading and delete it
from the active file. Do not keep a done item "for history" in the active file.

History is frozen. If an archived entry disagrees with an active one, the active one wins.

## Before you start

1. Read [\`ideas.md\`](./ideas.md), [\`bugs.md\`](./bugs.md) and [\`human-todo.md\`](./human-todo.md)
   before proposing or starting work. If a human action blocks the work, surface it
   instead of working around it in silence.
2. Check \`${handoffLabel}/${memoryDirName}/state.md\`, \`tasks.md\` and \`last-session.md\` for current session
   state. Those files are the session ledger; this folder is the durable backlog.
3. Check \`${handoffLabel}/${referencesDirName}/bugs.md\` for agent-tracked defects with root causes.
4. Do not read \`${planningLabel}/${archiveDirName}/\` by default. Open a specific archived file only when the
   task needs historical context.

## Adding an idea

- Put it in the closest section of \`ideas.md\`: **Product**, **Technical** or **UI**.
- Use \`- [ ] **Short title.**\` followed by one or two sentences saying what to do and why.
- Include evidence or a link when the idea depends on a measurement, a dependency or an external
  service.
- If the idea is really a bug, put it in \`bugs.md\` instead.
- If it is a design decision already made, record it in \`${handoffLabel}/${memoryDirName}/decisions.md\`,
  not here.

## Adding a bug

- Put it under \`## General\` in \`bugs.md\`. Add another section only when the list grows enough to
  need one.
- Say what happens, what should happen, and how to reproduce it.
- Include the platform and version when they matter.
- Do not paste API keys, tokens or personal data.
- If the bug has a known root cause, put the root cause in
  \`${handoffLabel}/${referencesDirName}/bugs.md\` and keep the active entry user-facing.
- If fixing it needs a human action (a device, an account, a credential), also add that
  action to \`human-todo.md\` and link the two entries.

## Adding a human action

Put it in \`human-todo.md\`, in the section that matches why it is the human's:

- **Only you can do this** — an agent cannot do it at all. It needs the human's account,
  credentials, payment, device, presence or legal authority: creating or verifying an
  account, entering a secret where it belongs, approving a payment or a release,
  testing on a physical device, signing something.
- **Recommended you do this** — an agent could do it, but the human should: it needs
  their judgment, taste or risk call, or verification only they can judge: choosing
  between options, reviewing a UI or design, testing on their own machine, approving
  a risky change.

- Use \`- [ ] **Short title.**\` with the action itself in the title line (and the steps
  or a link there, when it needs them), followed by **Why you:** and **Done when:**
  lines. Add a **Context:** line when it unblocks an idea, a bug or a decision.
- Always say why it is the human's and not the agent's. If an agent can simply do it,
  do not put it here — agent work belongs in \`${handoffLabel}/${memoryDirName}/tasks.md\`,
  ideas in \`ideas.md\` and bugs in \`bugs.md\`. Never hand a task to the human to avoid
  doing it yourself.
- One checkbox per concrete action. Split a bundled errand into separate items.
- Never paste the secret itself (a token, password or key): name it and say where it
  belongs, not what it is.
- Do not tick a human action off, or archive it, until the human confirms it is done.

## Finishing an item

1. Cut the entry from the active file.
2. Paste it into the matching archive file under today's dated heading, \`## Archived YYYY-MM-DD\`.
   The newest batch goes first: if today's heading does not exist yet, add it above the older ones.
3. Keep enough context to understand it later: what was done, the date, and the evidence.
4. For a rejected idea, say why it was rejected and link the evidence. For a completed
   human action, say who confirmed it and link the evidence — never a secret it involved.
5. Fix any links that pointed at the old location.
6. Update the \`> Last reviewed: YYYY-MM-DD\` line at the top of the active file.

Use the \`${archiveDirName}/\` folder under this directory. Do not create \`history.md\`, \`done.md\` or a second
backlog.

If something archived becomes relevant again, move it back to the active file and continue there.

## Formatting

- Follow the writing style in \`${handoffLabel}/${rulesDirName}/style.md\`.
- Use one \`- [ ]\` checkbox per open item.
- Lead with a bold title, then a short paragraph. Keep the active files scannable; they are not
  logs.
- Keep the idea sections in this order: **Product**, **Technical**, **UI**.
- Dates are \`YYYY-MM-DD\`.

## What not to put here

- Session state, handoff notes or "what I did today": those belong in \`${handoffLabel}/\`.
- Fixed bugs, shipped ideas or completed human actions: those belong in \`${planningLabel}/${archiveDirName}/\`.
- Work an agent can do itself: \`${handoffLabel}/${memoryDirName}/tasks.md\`, not \`human-todo.md\`.
- Prompt packs ready to hand an agent: \`${promptsLabel}/\` (link them from an idea or bug here).
- Secrets: never in any planning file. Name where a secret belongs, not its value.
- Architecture decisions: \`${handoffLabel}/${memoryDirName}/decisions.md\`.
- Near-future direction and priorities: \`${handoffLabel}/${referencesDirName}/roadmap.md\`.
`,

  "ideas.md": `# Ideas & Todo

Current, unimplemented ideas only. Completed and rejected ideas are in
[\`${archiveDirName}/ideas.md\`](./${archiveDirName}/ideas.md). Bugs live in [\`bugs.md\`](./bugs.md), and actions for a human in
[\`human-todo.md\`](./human-todo.md). The workflow is in
[\`README.md\`](./README.md).

When an idea ships or is rejected, move it to the archive under a dated heading and remove it
from this file.

> Last reviewed: YYYY-MM-DD.

## Product

## Technical

## UI

<!--
- [ ] **Short title.** One or two sentences: what to do and why. Link the evidence it depends on.
-->
`,

  "bugs.md": `# Bugs

Current, unpatched bugs only. Fixed bugs are in [\`${archiveDirName}/bugs.md\`](./${archiveDirName}/bugs.md).
Agent-tracked defects with root causes live in \`${handoffLabel}/${referencesDirName}/bugs.md\`. Actions for a human live in
[\`human-todo.md\`](./human-todo.md). The workflow is in [\`README.md\`](./README.md).

When a bug is fixed, move it to the archive under a dated heading and remove it from this file.

> Last reviewed: YYYY-MM-DD.

## General

<!--
- [ ] **Short title.** What happens, what should happen, and how to reproduce it. Include the
  platform and version when they matter.
-->
`,

  "human-todo.md": `# Human Todo

Open actions for a human only. Completed actions are in
[\`${archiveDirName}/human-todo.md\`](./${archiveDirName}/human-todo.md). Ideas live in
[\`ideas.md\`](./ideas.md), bugs in [\`bugs.md\`](./bugs.md), and work an agent can do
belongs in \`${handoffLabel}/${memoryDirName}/tasks.md\` — never here. The workflow is in
[\`README.md\`](./README.md).

When an action is done and the human confirms it, move it to the archive under a dated
heading and remove it from this file.

> Last reviewed: YYYY-MM-DD.

## Only you can do this

<!--
An agent cannot do this at all: it needs the human's account, credentials, payment,
device, presence or legal authority. For example: create or verify an account, enter a
secret where it belongs, approve a payment or a release, test on a physical device.

- [ ] **Short title.** The action, with the steps or a link when it needs them.
  - **Why you:** Why an agent cannot do this.
  - **Done when:** The observable outcome that means it is finished.
  - **Context:** The idea, bug or decision this unblocks, if any. Never paste the secret
    itself — name it and say where it belongs.
-->

## Recommended you do this

<!--
An agent could do this, but the human should: it needs their judgment, taste or risk
call, or verification only they can judge. For example: choose between options, review
a UI or design, test on their own machine, approve a risky change.

- [ ] **Short title.** The action, with the steps or a link when it needs them.
  - **Why you:** Why this is recommended for the human, rather than just handed over.
  - **Done when:** The observable outcome that means it is finished.
  - **Context:** The idea, bug or decision this unblocks, if any.
-->
`,

  [`${archiveDirName}/ideas.md`]: `# Archived ideas

> Frozen history of finished and rejected ideas from \`${planningLabel}/ideas.md\`. Current work is in
> [\`${planningLabel}/ideas.md\`](../ideas.md).

<!--
Newest batch first, each under a dated heading:

## Archived YYYY-MM-DD

### Short title (implemented YYYY-MM-DD)

What was done, and the evidence. A rejected idea reads "(rejected YYYY-MM-DD)" and says why,
with a link to the evidence.
-->
`,

  [`${archiveDirName}/bugs.md`]: `# Archived bugs

> Frozen history of fixed bugs from \`${planningLabel}/bugs.md\`. Current bugs are in
> [\`${planningLabel}/bugs.md\`](../bugs.md).

<!--
Newest batch first, each under a dated heading:

## Archived YYYY-MM-DD

### Short title (fixed YYYY-MM-DD)

What was wrong, what changed, and how the fix was verified.
-->
`,

  [`${archiveDirName}/human-todo.md`]: `# Archived human actions

> Frozen history of completed human actions from \`${planningLabel}/human-todo.md\`. Current
> actions are in [\`${planningLabel}/human-todo.md\`](../human-todo.md).

<!--
Newest batch first, each under a dated heading:

## Archived YYYY-MM-DD

### Short title (done YYYY-MM-DD)

What was done, who confirmed it, and the evidence. Never paste a secret that the action
involved.
-->
`,
};
// ── prompt library templates ──────────────────────────────────────
//
// docs/prompts/ is the second half of the docs route: ready-to-run prompt
// packs an agent can be handed one phase at a time. agent-sesh scaffolds only
// the workflow and the archive shelf — the packs themselves are the user's,
// created when a first prompt is written, in folders named for the feature.
// Like the planning backlog, these files are only ever added, never rewritten.

const promptsFiles = {
  "README.md": `# Prompts

How ready-to-run prompt packs for AI coding agents are stored, ordered and handed over,
and how agents should use this folder.

This folder is created with this \`README.md\` and \`archive/README.md\`. Pack folders are
yours to add: one folder per feature, initiative or phase of work, created when its first
prompt is written. A prompt here is an instruction written down to hand to an agent later —
not session state, and not a log of prompts already run.

## What lives here

| Path | Holds | Edited? |
|---|---|---|
| \`<pack>/\` | One prompt pack, in a folder named for its feature or initiative. | Yes |
| \`<pack>/README.md\` | The pack's index: its files in order, how to drive an agent through them, and why it is shaped the way it is. | Yes |
| \`<pack>/00-context.md\` | Optional shared context every prompt in the pack assumes: the spec, rules and definition of done that do not change between phases. | Yes |
| \`<pack>/NN-<slug>-prompt.md\` | One numbered prompt — a phase or step, in the order it should be run. | Yes, until run |
| \`<pack>/prompt.md\` | The only prompt of a single-prompt pack. | Yes, until run |
| \`archive/\` | Frozen prompt packs that are finished, whole folder and all. | No |

## Rules that keep a pack usable

- **One pack per feature or initiative.** The folder name is a kebab-case slug of its title:
  lowercase letters, digits and hyphens only (\`"inception"\`, \`"multiword-tokenisation-modifier-key"\`).
  No spaces, capitals, versions or symbols to slugify away later.
- **Alphabetical is execution order.** Inside a pack, \`00-context.md\` comes first (when the
  pack has shared context), then \`01-…\`, \`02-…\` and so on. Numbers are two digits, zero-padded,
  so the order survives sorting everywhere, including Windows Explorer.
- **Numbers belong to order, and are never reused.** Append the next number for a new prompt.
  If a step must be inserted earlier, renumber the whole pack and update its README's links
  in the same change.
- **The pack \`README.md\` is the index and the record.** It lists every file in order and what
  each produces, says how to drive an agent through the pack, names any gates where a human
  must approve before work continues, and records the decisions that shaped the pack. Update
  it whenever a prompt is added, renumbered or finished. A pack with exactly one prompt may
  skip it — a lone \`prompt.md\` needs no index — until it grows context or decisions worth recording.
- **Shared context is authoritative.** Where \`00-context.md\` and a phase prompt conflict, the
  context wins, and the agent reports the conflict to the human instead of silently picking one.
- **A prompt is frozen once run.** Do not rewrite a prompt that has been executed to match what
  actually happened; record the outcome in the pack \`README.md\` instead, with a link to the
  commit or PR. A prompt that has not run yet is yours to revise freely — update the pack
  \`README.md\` in the same change.
- **No secret values, ever.** Prompts may name the settings, environment variables or vault
  entries they need; the values themselves never go in a prompt or a context file.

## Before you run a prompt

1. Read this \`README.md\` before creating or reorganising a pack.
2. Read the pack's \`README.md\`, its \`00-context.md\` when it has one, and the exact prompt
   the human handed you, in full. Run only that prompt: being able to read this folder never
   authorises running every prompt in a pack, or skipping ahead to a later phase.
3. Follow the prompt's own stop gates. Where a prompt says to stop after a milestone, a
   decision or an acceptance check and wait for the human, stop there and report.
4. If the prompt links an idea, bug or task it came from, check that file too — but the prompt
   you were handed is the instruction to follow.

## Adding a prompt

When asked to write a prompt down (or to record one the human dictated):

- Reuse the pack for the same initiative when there is one; otherwise create a new folder
  named with a kebab-case slug.
- Choose the shape: a single \`prompt.md\` for a one-off instruction, or numbered prompts
  (\`01-…\`, \`02-…\`) when the work has phases that must run in order — with a shared
  \`00-context.md\` when facts would otherwise be repeated in every phase.
- Give the prompt its sections (template below), create or update the pack \`README.md\`
  in the same change, and link any idea or bug it implements instead of repeating it.

Phase prompt template:

\`\`\`markdown
# Phase N — <title>

> Agent instructions: read \`00-context.md\` first; it wins on conflict, and you
> report conflicts instead of silently resolving them. (Omit without a context file.)

## Objective

What this phase produces, in one paragraph.

## Non-goals (do NOT build)

## Work, in order

Milestones or steps, each small enough to verify — with the files it touches.

## Acceptance

The tests, commands or evidence that mean this phase is done.

## Stop and ask

Decisions, approvals or checks where the agent must wait for the human.
\`\`\`

Pack \`README.md\` template:

\`\`\`markdown
# <Pack title>

One paragraph: what this pack builds, and the decisions already settled.

## The files, in order

| File | What it produces |
|---|---|

## How to drive the agent

One prompt at a time, always with \`00-context.md\` when there is one; the gates
where the agent must stop and wait for the human.

## Decision record

Why the pack is shaped this way, and what was ruled out.

## Outcome

Filled in when the pack finishes: shipped, abandoned or superseded, with a date
and a link to the evidence.
\`\`\`

## Finishing a pack

1. Record the outcome in the pack \`README.md\` \`Outcome\` section: shipped (with the
   commit or PR), abandoned (why), or superseded (by which pack).
2. Move the whole pack folder into \`archive/\`, preserving its slug, and add a line
   for it to \`archive/README.md\`.
3. Leave the archived prompt files exactly as they were run. A correction is a new
   or follow-up pack, never a rewrite of archived history.

## What not to put here

- Session state, handoff notes or \`what I did today\`: those belong in \`${handoffLabel}/\`.
- Open ideas, unpatched bugs or human actions: those belong in \`${planningLabel}/\`. Link
  them to the pack that implements them instead of copying prompt text into them.
- Secret values: never in a prompt, a context file or a pack \`README.md\`.
- The code or documents a prompt produces: those belong in the repo proper. A prompt
  here is the instruction, not the deliverable.

## Formatting

- Pack folders and file slugs are kebab-case: lowercase \`a-z\`, digits and hyphens.
- Prompt numbers are two digits, zero-padded (\`01\`, \`02\`, … \`10\`), so alphabetical
  order is run order.
- Links inside a pack are relative: \`[00-context.md](00-context.md)\`.
- Dates are \`YYYY-MM-DD\`.
`,

  [`${archiveDirName}/README.md`]: `# Archived prompt packs

> Frozen history of finished prompt packs from \`${promptsLabel}/\`. Current packs are in
> [\`${promptsLabel}/\`](../README.md).

A pack is moved here whole — folder, prompts and all — when it finishes, and is not edited
afterwards. Add one line for it below when it is archived, newest first. Do not read this
folder by default; open a specific pack only when the task needs its history.

<!--
## <slug> — finished YYYY-MM-DD

Shipped, abandoned or superseded, in one line, with a link to the evidence.
-->
`,
};

// ── small fs helpers ──────────────────────────────────────────────

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

// archive/ and old_agent_files/ are agent-sesh's own bookkeeping, not project
// brain content. One definition, used by both the "already has a brain" check
// and the reinit archive, so the two can never disagree about what is active.
function isReservedHandoffEntry(entry) {
  return entry === archiveDirName || entry === backupDirName;
}

function isHandoffPopulated() {
  if (hasLegacyLayout()) return true;
  if (!isDirectory(handoffTarget)) return false;

  try {
    return fs.readdirSync(handoffTarget).some((e) => !isReservedHandoffEntry(e));
  } catch {
    return false;
  }
}

// ── legacy flat layout ────────────────────────────────────────────
//
// Releases through 1.0.10 wrote the template files, archive/ and
// old_agent_files/ straight into `.agents/`. That squatted a namespace the
// ecosystem shares — skills/ above all — and it made the reinit archive
// unsafe, because that routine swept every entry it did not recognise.
//
// These flat names are a frozen historical fact, so they are listed rather
// than derived from agentFiles: renaming a template later must not silently
// change how an existing project migrates.
//
// The freeze applies to the *keys* always, and to the destinations from the
// first published release onward. 1.1.0 has not shipped, so its destinations
// were still editable in place; once it ships, changing one means adding a
// forward migration instead — see interimLayoutMap below for what that costs.
const legacyLayoutMap = {
  "README.md": "README.md",
  "state.md": `${memoryDirName}/state.md`,
  "pipeline.md": `${memoryDirName}/pipeline.md`,
  "tasks.md": `${memoryDirName}/tasks.md`,
  "last-session.md": `${memoryDirName}/last-session.md`,
  "decisions.md": `${memoryDirName}/decisions.md`,
  "style.md": `${rulesDirName}/style.md`,
  "constraints.md": `${rulesDirName}/constraints.md`,
  "glossary.md": `${referencesDirName}/glossary.md`,
  "roadmap.md": `${referencesDirName}/roadmap.md`,
  "context.md": `${referencesDirName}/overview.md`,
  "assumptions.md": `${referencesDirName}/assumptions.md`,
  "bugs.md": `${referencesDirName}/bugs.md`,
  "known-issues.md": `${referencesDirName}/known-issues.md`,
  "commands.md": `${referencesDirName}/commands.md`,
};

// ── interim 1.1.0 layout ──────────────────────────────────────────
//
// The first 1.1.0 development builds sorted the templates into context/ and
// reference/. Those names were replaced by rules/ and references/, which say
// what an agent should *do* with each folder rather than restating that it is
// all context.
//
// Never published — but `agent-sesh` on PATH is symlinked straight at this
// file, so locally generated projects do have the old folders. Without this
// map their content is orphaned: the flat-layout scan sees a migrated
// `.agents/`, ensureAgentsDirectory() writes fresh empty templates into the new
// folders, and describeWorkspace() then reports a healthy 15/15 over the top of
// it. Frozen for the same reason legacyLayoutMap is.
const interimLayoutMap = {
  "context/style.md": `${rulesDirName}/style.md`,
  "context/constraints.md": `${rulesDirName}/constraints.md`,
  "context/glossary.md": `${referencesDirName}/glossary.md`,
  "context/roadmap.md": `${referencesDirName}/roadmap.md`,
  "reference/overview.md": `${referencesDirName}/overview.md`,
  "reference/assumptions.md": `${referencesDirName}/assumptions.md`,
  "reference/bugs.md": `${referencesDirName}/bugs.md`,
  "reference/known-issues.md": `${referencesDirName}/known-issues.md`,
  "reference/commands.md": `${referencesDirName}/commands.md`,
};

// Emptied by the migration, then removed.
const interimDirNames = ["context", "reference"];

// Directories earlier releases created directly in `.agents/`. custom/ is
// where the pre-1.1.0 reinit parked non-standard entries; archive/ replaced it.
// All three are agent-sesh's own, so all three belong under handoff/.
const legacyDirNames = [archiveDirName, backupDirName, "custom"];

const legacyFlatNames = Object.fromEntries(
  Object.entries(legacyLayoutMap).map(([flat, destination]) => [destination, flat]),
);

// Purely read-only, so it can run before any prompt. That is what keeps the
// migration itself behind the "ask every question, then write" line that the
// rest of main() holds to.
function findLegacyLayoutEntries() {
  if (!isDirectory(target)) return [];

  let entries;
  try {
    entries = fs.readdirSync(target).sort();
  } catch {
    return [];
  }

  const found = [];

  for (const entry of entries) {
    if (entry === handoffDirName) continue;

    const entryPath = path.join(target, entry);
    const destination = legacyLayoutMap[entry];

    if (destination) {
      // A directory sharing a template's name is not ours to move.
      if (isRegularFile(entryPath)) {
        found.push({ name: entry, destination, isDirectory: false });
      }
      continue;
    }

    if (legacyDirNames.includes(entry) && isDirectory(entryPath)) {
      found.push({ name: entry, destination: entry, isDirectory: true });
    }
  }

  // `.agents/` is shared, so a README.md there on its own proves nothing: it is
  // ours only if it is one agent-sesh wrote, or it sits beside the rest of a
  // flat brain. Someone else's README is never swept into the archive.
  const readme = found.find((entry) => entry.name === "README.md");
  if (readme && !found.some((entry) => entry !== readme && !entry.isDirectory)) {
    const content = readTextOrNull(path.join(target, readme.name));
    if (content === null || !isLegacyHandoffReadme(content)) {
      found.splice(found.indexOf(readme), 1);
    }
  }

  // Anything absent from that list — skills/, another tool's folder, a file
  // the user dropped in — is never a candidate and is never touched.
  return found;
}

// Same contract as findLegacyLayoutEntries(): read-only, so it can run before
// any prompt, and it only ever nominates paths named in the map.
function findInterimLayoutEntries() {
  if (!isDirectory(handoffTarget)) return [];

  const found = [];

  for (const [source, destination] of Object.entries(interimLayoutMap)) {
    const sourcePath = handoffPath(source);
    if (!isRegularFile(sourcePath)) continue;
    found.push({ source, sourcePath, destination });
  }

  return found;
}

function hasLegacyLayout() {
  return findLegacyLayoutEntries().length > 0 || findInterimLayoutEntries().length > 0;
}

// ── git discovery ─────────────────────────────────────────────────
//
// Everything git-related is discovered by asking git, never by guessing at
// `<cwd>/.git`. That guess broke three separate cases: worktrees and
// submodules (where `.git` is a *file*), running from a subdirectory (where
// there is no `.git` at all, and we used to offer to create a nested repo),
// and repos using core.hooksPath (where `.git/hooks` is dead weight).

function gitQuery(args) {
  try {
    return childProcess
      .execFileSync("git", args, {
        cwd: projectRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
      .trim();
  } catch {
    return null;
  }
}

let gitInfoCache;

function getGitInfo() {
  if (gitInfoCache !== undefined) return gitInfoCache;

  const top = gitQuery(["rev-parse", "--show-toplevel"]);
  if (!top) {
    gitInfoCache = null;
    return gitInfoCache;
  }

  const topDir = canonicalPath(top);

  // Hooks live in the *common* git dir so that linked worktrees share them.
  const commonDir = gitQuery(["rev-parse", "--git-common-dir"]);
  const gitDir = commonDir ? path.resolve(projectRoot, commonDir) : null;

  // core.hooksPath overrides .git/hooks entirely (husky v5+, lefthook, …).
  const configuredHooks = gitQuery(["config", "--get", "core.hooksPath"]);
  const hooksDir = configuredHooks
    ? path.resolve(topDir, configuredHooks)
    : gitDir
      ? path.join(gitDir, "hooks")
      : null;

  gitInfoCache = {
    topDir,
    gitDir,
    hooksDir,
    usesCustomHooksPath: Boolean(configuredHooks),
    // path.relative, not ===: it ignores drive-letter case on Windows.
    inSubdirectory: path.relative(topDir, projectRoot) !== "",
  };
  return gitInfoCache;
}

// ── process helpers ───────────────────────────────────────────────

// Only an interactive run may ask for a password: a flag-driven or piped run
// must never block on a sudo prompt inside the spinner.
function canPromptForElevation() {
  return interactive && Boolean(process.stdin.isTTY && process.stderr.isTTY);
}

function runQuiet(command, args) {
  try {
    childProcess.execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function runWithElevation(command, args) {
  if (runQuiet(command, args)) {
    return true;
  }

  if (!canPromptForElevation()) {
    return false;
  }

  try {
    childProcess.execFileSync("sudo", [command, ...args], { stdio: "inherit" });
    return true;
  } catch {
    return false;
  }
}

// ── protection ────────────────────────────────────────────────────
//
// Protection is read-only permissions and nothing more. OS-level
// immutability (chattr +i, chflags schg/uchg) is never applied — it made the
// pointer file undeletable by git itself, which broke pull/merge/checkout.
// The `unlock*` helpers below exist purely to strip those flags off files
// created by versions <= 1.0.6 on Linux and macOS.
//
// Windows never needs an unlock step. Versions <= 1.0.6 tried to add a
// deny-write ACL through PowerShell, but that call never bound its path
// argument, so no Windows file ever received one; chmod (plus a best-effort
// `attrib -R`) is all that makes a file writable again there.

function makeReadOnly(filePath) {
  assertOwnedPath(filePath, "protect");
  let ok = true;

  try {
    fs.chmodSync(filePath, 0o444);
  } catch {
    ok = false;
  }

  // chmod already set FILE_ATTRIBUTE_READONLY on Windows; attrib is belt and
  // braces, and its absence must not report a protected file as unprotected.
  if (process.platform === "win32") {
    runQuiet("attrib", ["+R", filePath]);
  }

  return ok;
}

function makeWritable(filePath) {
  assertOwnedPath(filePath, "unprotect", { asSource: true });
  try {
    fs.chmodSync(filePath, 0o644);
  } catch {}

  if (process.platform === "win32") {
    runQuiet("attrib", ["-R", filePath]);
  }
}

function isLinuxImmutable(filePath) {
  if (process.platform !== "linux") {
    return false;
  }

  try {
    const output = childProcess.execFileSync("lsattr", ["-d", filePath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const attrs = output.trim().split(/\s+/)[0] || "";
    return attrs.includes("i");
  } catch {
    return false;
  }
}

function unlockLinuxImmutable(filePath) {
  if (process.platform === "linux" && isLinuxImmutable(filePath)) {
    runWithElevation("chattr", ["-i", filePath]);
  }
}

function getMacFlags(filePath) {
  if (process.platform !== "darwin") {
    return "";
  }

  try {
    return childProcess
      .execFileSync("stat", ["-f", "%Sf", filePath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
      .trim();
  } catch {
    return "";
  }
}

function unlockMacImmutable(filePath) {
  if (process.platform !== "darwin") {
    return;
  }

  const flags = getMacFlags(filePath);

  if (flags.includes("schg") || flags.includes("uchg")) {
    runWithElevation("chflags", ["nouchg,noschg", filePath]);
  }
}

// Legacy-only, and deliberately lazy: this spawns lsattr / stat, and runs only
// after a normal filesystem operation has already failed, so a run that has
// no legacy flags to strip never pays for it.
function unlockFileDeep(filePath) {
  unlockLinuxImmutable(filePath);
  unlockMacImmutable(filePath);
  makeWritable(filePath);
}

function withUnlockRetry(filePath, action) {
  try {
    return action();
  } catch (err) {
    if (!fs.existsSync(filePath)) throw err;
    unlockFileDeep(filePath);
    try {
      return action();
    } catch (retryErr) {
      throw new Error(`${retryErr.message}${describeRemainingLock(filePath)}`);
    }
  }
}

// The unlock retry failed too. If an immutability flag from an old release is
// still on the file, say exactly what clears it instead of leaving a bare
// EPERM.
function describeRemainingLock(filePath) {
  const shown = path.relative(projectRoot, filePath) || filePath;
  if (process.platform === "linux" && isLinuxImmutable(filePath)) {
    return `\n  The file is marked immutable. Run: sudo chattr -i ${shellQuote(shown)}`;
  }
  if (process.platform === "darwin" && /schg|uchg/.test(getMacFlags(filePath))) {
    return `\n  The file is marked immutable. Run: sudo chflags nouchg,noschg ${shellQuote(shown)}`;
  }
  return "";
}

// Every directory agent-sesh creates sits somewhere the user controls, so a
// bare "EACCES: permission denied, mkdir …" is a real possibility. Wrap it,
// the way every other failure in this file is wrapped, so the message says
// what to do instead of just what broke.
// ── ownership guard ───────────────────────────────────────────────
//
// The first invariant, as code: agent-sesh writes inside .agents/handoff/, to
// its own pointer files at the project root, and to the git hooks directory —
// nowhere else, apart from docs/planning/ and docs/prompts/ in a run that
// asked for them. Every mutation helper below calls this first, so a refactor
// that reaches for .agents/skills/ (or any of the other skills folders in the
// registry) fails loudly instead of quietly moving someone's skills.
//
// Moves and removals may additionally *originate* from the legacy locations
// the frozen migration maps name — the flat `.agents/*.md` files, the old
// `.agents/archive/`, `old_agent_files/` and `custom/` folders, and root
// `OLD_*.md` backups — because folding those in is the one time agent-sesh
// touches something outside handoff/. Those names are frozen, so the set of
// reachable paths is closed.
function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

// Set by main() once a run has asked for a docs backlog, and not before: the
// folder it asked for is reachable, the other stays out of reach.
let planningInScope = false;
let promptsInScope = false;

function isOwnedPath(candidate, { asSource = false } = {}) {
  const resolved = path.resolve(candidate);

  if (isInside(handoffTarget, resolved)) return true;
  // Never as a source: agent-sesh adds files there, and never moves or
  // removes one.
  if (planningInScope && !asSource && isInside(planningTarget, resolved)) return true;
  if (promptsInScope && !asSource && isInside(promptsTarget, resolved)) return true;
  // path.relative rather than ===: case-insensitive where the filesystem is.
  if (pointerEnvironments.some((env) => path.relative(resolved, pointerPath(env)) === "")) {
    return true;
  }

  const git = getGitInfo();
  if (git && git.hooksDir && isInside(git.hooksDir, resolved)) return true;

  if (!asSource) return false;

  if (isInside(target, resolved) && resolved !== path.resolve(target)) {
    const head = path.relative(target, resolved).split(path.sep)[0];
    if (legacyLayoutMap[head] || legacyDirNames.includes(head)) return true;
  }

  const bases = pointerEnvironments.map((env) => backupBaseName(env.fileName)).join("|");
  const rootBackup = new RegExp(`^OLD_(${bases})_\\d+\\.md$`);
  return (
    path.dirname(resolved) === path.resolve(projectRoot) &&
    rootBackup.test(path.basename(resolved))
  );
}

function assertOwnedPath(candidate, verb, options) {
  if (isOwnedPath(candidate, options)) return;
  const shown = path.relative(projectRoot, path.resolve(candidate)) || ".";
  throw new Error(
    `Refusing to ${verb} ${shown}: it is outside ${handoffLabel}/ and is not an agent-sesh file. ` +
      "Nothing was changed. This is a bug in agent-sesh — please report it.",
  );
}

function makeDirectory(dirPath, label) {
  assertOwnedPath(dirPath, "create");
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch (err) {
    throw new Error(
      `Cannot create ${label} (${err.message}). Fix the folder permissions and re-run agent-sesh.`,
    );
  }
}

function writeFileSafe(filePath, content) {
  assertOwnedPath(filePath, "write");
  withUnlockRetry(filePath, () => {
    if (fs.existsSync(filePath)) makeWritable(filePath);
    fs.writeFileSync(filePath, content);
  });
}

function removeFileSafe(filePath) {
  assertOwnedPath(filePath, "remove", { asSource: true });
  withUnlockRetry(filePath, () => {
    fs.unlinkSync(filePath);
  });
}

// Windows refuses to rename a folder while an indexer or scanner holds a
// handle inside it (EPERM/EBUSY) and lets go a moment later. Same idea as
// fs.rmSync's maxRetries; elsewhere a rename either works or it does not.
function renameWithRetry(srcPath, dstPath) {
  const attempts = process.platform === "win32" ? 5 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(srcPath, dstPath);
      return;
    } catch (err) {
      const transient = ["EPERM", "EBUSY", "EACCES"].includes(err.code);
      if (!transient || attempt >= attempts) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * 2 ** (attempt - 1));
    }
  }
}

function moveFileSafe(srcPath, dstPath) {
  assertOwnedPath(srcPath, "move", { asSource: true });
  assertOwnedPath(dstPath, "move into");
  withUnlockRetry(srcPath, () => {
    renameWithRetry(srcPath, dstPath);
  });
}

// Reads from anywhere; the destination is what has to be ours.
function copyFileSafe(srcPath, dstPath) {
  assertOwnedPath(dstPath, "copy into");
  fs.copyFileSync(srcPath, dstPath);
}

function removeDirectoryIfEmpty(dirPath) {
  assertOwnedPath(dirPath, "remove", { asSource: true });
  try {
    fs.rmdirSync(dirPath);
  } catch {}
}

function protectFile(filePath) {
  return makeReadOnly(filePath) ? "read-only" : "NOT APPLIED (permission denied)";
}

function getTemplateContent(fileName) {
  return agentsFileContent.replace(/AGENTS\.md/g, fileName);
}

// Recognition has to span every template agent-sesh has ever written, not
// just the current one. This verdict decides whether a pointer file is
// discarded as boilerplate or preserved as the user's own writing, so a
// narrow match would bury people in backups of files they never touched.
// Line endings are not content. A pointer committed from Windows with
// core.autocrlf comes back CRLF; treating that as hand-written would back it
// up and rewrite it on every run. A byte-order mark is dropped for the same
// reason.
function normalizeText(text) {
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

// An absent file (undefined) never equals content; only two strings are
// compared after normalising.
function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return a === b;
  return normalizeText(a) === normalizeText(b);
}

function isDefaultTemplate(content) {
  const normalized = normalizeText(content);
  return [agentsFileContent, ...legacyPointerTemplates].some((template) =>
    pointerFileNames.some((name) => normalized === template.replace(/AGENTS\.md/g, name)),
  );
}

// ── backups ───────────────────────────────────────────────────────

let backupWasWritten = false;

// Backups are filed per pointer file, so the folder is half of the path.
// Anything reporting a backup location has to include it. AGENTS.md → agents/,
// CLAUDE.md → claude/, and so on for every environment.
function backupSubdirName(fileName) {
  return fileName.replace(/\.md$/i, "").toLowerCase();
}

function getBackupDir(fileName, { create = false } = {}) {
  const dir = path.join(handoffTarget, backupDirName, backupSubdirName(fileName));
  if (create) {
    makeDirectory(dir, `${handoffLabel}/${backupDirName}/${backupSubdirName(fileName)}/`);
  }
  return dir;
}

// OLD_AGENTS_1.md, OLD_CLAUDE_1.md, OLD_GEMINI_1.md …
function backupBaseName(fileName) {
  return fileName.replace(/\.md$/i, "").toUpperCase();
}

// Reads the directory rather than probing OLD_X_1, OLD_X_2, … in sequence.
// The sequential probe stopped at the first gap, so deleting OLD_AGENTS_1
// hid every later backup from the duplicate check and made the next backup
// reuse a number that was already taken.
function listBackups(fileName) {
  const dir = getBackupDir(fileName);
  if (!isDirectory(dir)) return [];

  const base = backupBaseName(fileName);
  const pattern = new RegExp(`^OLD_${base}_(\\d+)\\.md$`);
  const found = [];

  for (const entry of fs.readdirSync(dir)) {
    const match = entry.match(pattern);
    if (match) {
      found.push({ path: path.join(dir, entry), index: Number(match[1]) });
    }
  }

  return found.sort((a, b) => a.index - b.index);
}

function findDuplicateBackup(fileName, content) {
  for (const backup of listBackups(fileName)) {
    try {
      if (sameText(fs.readFileSync(backup.path, "utf8"), content)) return backup.path;
    } catch {
      // Unreadable backup: cannot compare, so assume it is not a match.
    }
  }
  return null;
}

// Always one past the highest existing number, never a gap: the README
// promises that the highest number is the most recent backup, and filling a
// gap left by a deleted file would break that ordering.
function getAvailableBackupPath(fileName) {
  const dir = getBackupDir(fileName, { create: true });
  const base = backupBaseName(fileName);

  let index = Math.max(0, ...listBackups(fileName).map((b) => b.index)) + 1;
  while (fs.existsSync(path.join(dir, `OLD_${base}_${index}.md`))) {
    index += 1;
  }

  return path.join(dir, `OLD_${base}_${index}.md`);
}

function ensureBackupReadme() {
  const oldAgentFilesDir = path.join(handoffTarget, backupDirName);
  makeDirectory(oldAgentFilesDir, `${handoffLabel}/${backupDirName}/`);

  const readmePath = path.join(oldAgentFilesDir, "README.md");

  if (!fs.existsSync(readmePath)) {
    writeFileSafe(readmePath, oldAgentFilesReadme);
  } else if (!sameText(fs.readFileSync(readmePath, "utf8"), oldAgentFilesReadme)) {
    writeFileSafe(readmePath, oldAgentFilesReadme);
  }

  makeReadOnly(readmePath);

  // Only folders that hold a backup get the README link; creating one folder
  // per environment up front would leave a row of empty directories behind.
  for (const env of pointerEnvironments) {
    const subdirPath = getBackupDir(env.fileName);
    if (!isDirectory(subdirPath)) continue;
    const linkPath = path.join(subdirPath, "README.md");

    try {
      // lstat rather than existsSync: a broken symlink still occupies the
      // name, and existsSync follows the link and reports false.
      let stat = null;
      try {
        stat = fs.lstatSync(linkPath);
      } catch {}

      if (stat) {
        if (stat.isSymbolicLink()) {
          const linkTarget = fs.readlinkSync(linkPath);
          if (linkTarget === path.join("..", "README.md")) continue;
        }
        removeFileSafe(linkPath);
      }
      assertOwnedPath(linkPath, "link");
      fs.symlinkSync(path.join("..", "README.md"), linkPath);
    } catch {
      // Best-effort; some filesystems and Windows configs disallow symlinks.
    }
  }
}

// The single funnel for destroying a pointer file. Nothing else in this
// file is allowed to unlink or overwrite AGENTS.md / CLAUDE.md. Previously
// the environment-switch path wrote straight over the target and deleted the
// source, so a user with two hand-written pointer files lost one of them
// outright, with no backup and no warning.
function retirePointerFile(filePath, fileName) {
  if (!isRegularFile(filePath)) {
    return { action: "absent" };
  }

  let content;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    // If it cannot be read it cannot be preserved, so it does not get destroyed.
    return { action: "kept", reason: err.message };
  }

  if (isDefaultTemplate(content)) {
    removeFileSafe(filePath);
    return { action: "discarded" };
  }

  if (findDuplicateBackup(fileName, content)) {
    removeFileSafe(filePath);
    return { action: "already-backed-up" };
  }

  const backupPath = getAvailableBackupPath(fileName);
  moveFileSafe(filePath, backupPath);
  backupWasWritten = true;
  return { action: "backed-up", backupName: path.basename(backupPath) };
}

// Older versions dropped OLD_AGENTS_*.md / OLD_CLAUDE_*.md into the project
// root. Fold any stragglers into .agents/handoff/old_agent_files/.
//
// The previous implementation deleted every backup it could see and then
// rewrote the survivors from memory, which permanently destroyed any backup
// that happened to be unreadable, and lost the lot if a write failed midway.
// This version writes the destination first and only then removes the
// source, and never touches a file it could not read.
function migrateRootBackups() {
  const types = pointerEnvironments.map((env) => ({
    pattern: new RegExp(`^OLD_${backupBaseName(env.fileName)}_\\d+\\.md$`),
    name: env.fileName,
  }));

  const warnings = [];

  for (const type of types) {
    let rootFiles;
    try {
      rootFiles = fs
        .readdirSync(projectRoot)
        .filter((entry) => type.pattern.test(entry))
        .sort();
    } catch {
      continue;
    }

    // Nothing stranded in the root: leave the existing backups untouched
    // rather than renumbering them on every run.
    if (rootFiles.length === 0) continue;

    for (const entry of rootFiles) {
      const srcPath = path.join(projectRoot, entry);
      if (!isRegularFile(srcPath)) continue;

      let content;
      try {
        content = fs.readFileSync(srcPath, "utf8");
      } catch {
        warnings.push(`Left ${entry} in place — it could not be read.`);
        continue;
      }

      try {
        if (findDuplicateBackup(type.name, content)) {
          removeFileSafe(srcPath);
          continue;
        }

        const destPath = getAvailableBackupPath(type.name);
        writeFileSafe(destPath, content);
        backupWasWritten = true;
        removeFileSafe(srcPath);
      } catch (err) {
        warnings.push(`Could not migrate ${entry}: ${err.message}`);
      }
    }
  }

  return warnings;
}

// ── .agents directory ─────────────────────────────────────────────

function ensureAgentsDirectory() {
  if (fs.existsSync(target) && !isDirectory(target)) {
    throw new Error(
      `A ${agentsDirName} path already exists here, but it is not a folder. Move it aside and re-run agent-sesh.`,
    );
  }

  if (fs.existsSync(handoffTarget) && !isDirectory(handoffTarget)) {
    throw new Error(
      `${handoffLabel} exists but is not a folder. Move it aside and re-run agent-sesh.`,
    );
  }

  makeDirectory(handoffTarget, `${handoffLabel}/`);

  let created = 0;
  let existing = 0;
  let updated = 0;

  // Per-file existence check, so a re-run tops up templates added by a newer
  // version without touching anything the user has already written.
  for (const [relativePath, content] of Object.entries(agentFiles)) {
    const filePath = handoffPath(relativePath);

    if (fs.existsSync(filePath)) {
      existing += 1;
      if (upgradeUntouchedTemplate(relativePath, filePath, content)) updated += 1;
      continue;
    }

    makeDirectory(path.dirname(filePath), handoffFolderLabel(relativePath));

    try {
      writeFileSafe(filePath, content);
    } catch (err) {
      throw new Error(
        `Cannot write ${handoffLabel}/${relativePath} (${err.message}). Fix the folder permissions and re-run agent-sesh.`,
      );
    }

    created += 1;
  }

  // An older archive README gains the fixed-layout sentence too.
  const archiveDir = path.join(handoffTarget, archiveDirName);
  if (isRegularFile(path.join(archiveDir, "README.md"))) ensureArchiveReadme(archiveDir);

  return { created, existing, updated, total: Object.keys(agentFiles).length };
}

// Rewrites a file that still holds an older agent-sesh body for its path —
// nobody has written into it, so nothing is lost. Returns true if it did.
function upgradeUntouchedTemplate(relativePath, filePath, content) {
  if (!isRegularFile(filePath)) return false;

  let current;
  try {
    current = fs.readFileSync(filePath, "utf8");
  } catch {
    return false;
  }

  if (sameText(current, content) || !isUntouchedTemplate(relativePath, current)) return false;

  try {
    writeFileSafe(filePath, content);
  } catch (err) {
    throw new Error(
      `Cannot update ${handoffLabel}/${relativePath} (${err.message}). Fix the folder permissions and re-run agent-sesh.`,
    );
  }
  return true;
}

function formatArchiveTimestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteOffset = Math.abs(offsetMinutes);
  const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const timePart = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  const offsetPart = `${sign}${pad(Math.floor(absoluteOffset / 60))}-${pad(absoluteOffset % 60)}`;

  return `${datePart}T${timePart}${offsetPart}`;
}

function getAvailableArchivePath(archiveDir, timestamp) {
  let suffix = 0;

  while (true) {
    const name = suffix === 0 ? timestamp : `${timestamp}-${suffix}`;
    const candidate = path.join(archiveDir, name);
    if (!fs.existsSync(candidate)) return { name, path: candidate };
    suffix += 1;
  }
}

function getTemporaryArchivePath(archiveDir, timestamp) {
  let suffix = 0;

  while (true) {
    const name = `.tmp-${timestamp}-${process.pid}${suffix ? `-${suffix}` : ""}`;
    const candidate = path.join(archiveDir, name);
    if (!fs.existsSync(candidate)) return candidate;
    suffix += 1;
  }
}

function validateArchiveEntry(entryPath, relativePath, includedPaths) {
  let stat;
  try {
    stat = fs.lstatSync(entryPath);
  } catch (err) {
    throw new Error(`Cannot inspect ${relativePath}: ${err.message}`);
  }

  if (stat.isSymbolicLink()) {
    try {
      fs.readlinkSync(entryPath);
    } catch (err) {
      throw new Error(`Cannot read symbolic link ${relativePath}: ${err.message}`);
    }
    includedPaths.push(relativePath);
    return;
  }

  if (stat.isDirectory()) {
    let entries;
    try {
      entries = fs.readdirSync(entryPath).sort();
    } catch (err) {
      throw new Error(`Cannot read directory ${relativePath}: ${err.message}`);
    }

    includedPaths.push(`${relativePath}/`);
    for (const entry of entries) {
      validateArchiveEntry(
        path.join(entryPath, entry),
        `${relativePath}/${entry}`,
        includedPaths,
      );
    }
    return;
  }

  if (stat.isFile()) {
    let descriptor;
    try {
      descriptor = fs.openSync(entryPath, "r");
    } catch (err) {
      throw new Error(`Cannot read ${relativePath}: ${err.message}`);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
    includedPaths.push(relativePath);
    return;
  }

  throw new Error(`Cannot archive ${relativePath}: unsupported filesystem entry.`);
}

function getArchiveDirectory() {
  const archiveDir = path.join(handoffTarget, archiveDirName);

  if (fs.existsSync(archiveDir) && !isDirectory(archiveDir)) {
    throw new Error(
      `${handoffLabel}/${archiveDirName} exists but is not a folder. Move it aside and re-run agent-sesh.`,
    );
  }

  try {
    makeDirectory(archiveDir, `${handoffLabel}/${archiveDirName}/`);
    ensureArchiveReadme(archiveDir);
  } catch (err) {
    throw new Error(
      `Cannot prepare ${handoffLabel}/${archiveDirName}: ${err.message}`,
    );
  }

  return archiveDir;
}

function ensureArchiveReadme(archiveDir) {
  const readmePath = path.join(archiveDir, "README.md");

  if (!fs.existsSync(readmePath)) {
    writeFileSafe(readmePath, archiveReadme);
    return;
  }

  if (!isRegularFile(readmePath)) {
    throw new Error(
      `${handoffLabel}/${archiveDirName}/README.md exists but is not a regular file. Move it aside and re-run agent-sesh.`,
    );
  }

  try {
    if (sameText(fs.readFileSync(readmePath, "utf8"), legacyArchiveReadme)) {
      writeFileSafe(readmePath, archiveReadme);
    }
  } catch {
    // Unreadable: leave it; it is documentation, not state.
  }
}

// formatVersion 2: includedPaths are relative to `.agents/handoff/`, not
// `.agents/`. A version 1 manifest describes the old flat layout.
function buildArchiveManifest(createdAt, includedPaths, excludedPaths) {
  const git = getGitInfo();
  const manifest = {
    formatVersion: 2,
    createdAt: formatArchiveTimestamp(createdAt),
    agentSeshVersion: VERSION,
    includedPaths,
    excludedPaths,
  };

  if (git) {
    manifest.sourceProjectRootRelativeToWorktree =
      path.relative(git.topDir, projectRoot).split(path.sep).join("/") || ".";
    manifest.git = {
      commit: gitQuery(["rev-parse", "HEAD"]) || null,
      branch: gitQuery(["branch", "--show-current"]) || null,
    };
  }

  return manifest;
}

// Pointer backups are numbered, not named, so a collision on OLD_AGENTS_1.md
// is a collision on the number rather than on the content. Renumbering into
// the next free slot is the right answer: a plain merge would strand the file
// in `.agents/`, which is the exact thing this migration exists to clean up.
//
// Everything else in the folder — the README, the symlinks — merges normally.
function migrateLegacyBackups(sourceDir, warnings) {
  for (const type of pointerFileNames) {
    const subdir = path.join(sourceDir, backupSubdirName(type));
    if (!isDirectory(subdir)) continue;

    const pattern = new RegExp(`^OLD_${backupBaseName(type)}_(\\d+)\\.md$`);
    const entries = fs
      .readdirSync(subdir)
      .filter((entry) => pattern.test(entry))
      .sort((a, b) => Number(a.match(pattern)[1]) - Number(b.match(pattern)[1]));

    for (const entry of entries) {
      const sourcePath = path.join(subdir, entry);
      if (!isRegularFile(sourcePath)) continue;

      let content;
      try {
        content = fs.readFileSync(sourcePath, "utf8");
      } catch {
        warnings.push(`Left ${agentsDirName}/${backupDirName}/${backupSubdirName(type)}/${entry} in place — it could not be read.`);
        continue;
      }

      try {
        // Content already preserved under some other number: drop the copy.
        if (findDuplicateBackup(type, content)) {
          removeFileSafe(sourcePath);
          continue;
        }

        // Write before removing, so a failure never loses the only copy.
        const destinationPath = getAvailableBackupPath(type);
        writeFileSafe(destinationPath, content);
        backupWasWritten = true;
        removeFileSafe(sourcePath);
      } catch (err) {
        warnings.push(`Could not migrate ${entry}: ${err.message}`);
      }
    }
  }
}

// Folds one directory into another, entry by entry.
//
// A plain rename is not enough: taking the pre-migration snapshot creates
// handoff/archive/, so by the time the legacy archive/ is moved its
// destination already exists and renaming onto it fails with ENOTEMPTY.
// Merging is also simply the right answer when a project somehow has both.
function mergeDirectoryInto(sourceDir, destinationDir, sourceLabel, destinationLabel, warnings) {
  makeDirectory(destinationDir, `${destinationLabel}/`);

  for (const entry of fs.readdirSync(sourceDir).sort()) {
    const sourcePath = path.join(sourceDir, entry);
    const destinationPath = path.join(destinationDir, entry);

    if (!fs.existsSync(destinationPath)) {
      moveFileSafe(sourcePath, destinationPath);
      continue;
    }

    if (isDirectory(sourcePath) && isDirectory(destinationPath)) {
      mergeDirectoryInto(
        sourcePath,
        destinationPath,
        `${sourceLabel}/${entry}`,
        `${destinationLabel}/${entry}`,
        warnings,
      );
      continue;
    }

    // Identical boilerplate on both sides is not worth bothering anyone about.
    if (isRegularFile(sourcePath) && isRegularFile(destinationPath)) {
      try {
        if (sameText(fs.readFileSync(sourcePath, "utf8"), fs.readFileSync(destinationPath, "utf8"))) {
          removeFileSafe(sourcePath);
          continue;
        }
      } catch {
        // Unreadable: fall through and leave it alone rather than guess.
      }
    }

    warnings.push(
      `Left ${sourceLabel}/${entry} where it is — ${destinationLabel}/${entry} already exists and differs.`,
    );
  }

  // Succeeds only once everything has moved out; anything left behind was
  // reported above.
  removeDirectoryIfEmpty(sourceDir);
}

// Copies the flat layout aside before it is moved. The reinit archive moves
// its material, but here the originals go on to become the live files, so
// this has to be a copy.
//
// archive/ and old_agent_files/ are deliberately not copied: both are already
// historical, both relocate with a single atomic directory rename that has no
// partial state to recover from, and copying archive/ into its own new home
// would recurse.
function backupLegacyLayout(entries) {
  const archiveDir = getArchiveDirectory();

  const createdAt = new Date();
  const timestamp = `${formatArchiveTimestamp(createdAt)}-pre-handoff-migration`;
  const destination = getAvailableArchivePath(archiveDir, timestamp);
  const temporaryPath = getTemporaryArchivePath(archiveDir, timestamp);

  const copied = entries.filter((entry) => !entry.isDirectory);
  const notCopied = entries.filter((entry) => entry.isDirectory).map((e) => e.name);

  try {
    makeDirectory(temporaryPath, `${handoffLabel}/${archiveDirName}/${destination.name}/`);

    const includedPaths = [];
    for (const entry of copied) {
      const sourcePath = path.join(target, entry.name);
      validateArchiveEntry(sourcePath, entry.name, includedPaths);
      copyFileSafe(sourcePath, path.join(temporaryPath, entry.name));
    }

    const manifest = buildArchiveManifest(createdAt, includedPaths, notCopied);
    manifest.migration = {
      from: "flat",
      to: handoffDirName,
      movedWithoutCopy: notCopied,
      renames: Object.fromEntries(
        entries
          .filter((entry) => !entry.isDirectory && entry.name !== entry.destination)
          .map((entry) => [entry.name, entry.destination]),
      ),
    };

    const manifestPath = path.join(temporaryPath, "manifest.json");
    writeFileSafe(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    moveFileSafe(temporaryPath, destination.path);
  } catch (err) {
    throw new Error(
      `Could not back up the existing project brain before migrating: ${err.message}`,
    );
  }

  return {
    name: destination.name,
    relativePath: `${handoffLabel}/${archiveDirName}/${destination.name}/`,
    itemCount: copied.length,
  };
}

// One warning, never one per file: a project caught mid-migration can hit this
// on every template at once, and a wall of near-identical paragraphs buries the
// rest of the run.
function describeMigrationConflicts(pairs) {
  const shown = pairs.slice(0, 5);
  // Two lines per pair: the two paths together do not fit an 80-column note.
  const lines = shown.map((pair) => `  ${pair.from}\n    → ${pair.to}`);

  if (pairs.length > shown.length) {
    lines.push(`  …and ${pairs.length - shown.length} more`);
  }

  return [
    `${pairs.length} file(s) were left in place because their new location already exists:`,
    ...lines,
    "Merge each pair by hand, then delete the original.",
  ].join("\n");
}

function readTextOrNull(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

// What to do when a file being migrated finds its new name already taken.
// A destination still holding an untouched template is only boilerplate that a
// newer run filled the gap with — the migrated file, with the user's content,
// replaces it. An identical file needs no move at all. Anything else is a real
// conflict (null): both files are kept and the user is told.
function occupiedDestinationDisposal(sourcePath, destination, destinationPath) {
  if (!isRegularFile(sourcePath) || !isRegularFile(destinationPath)) return null;

  const source = readTextOrNull(sourcePath);
  const existing = readTextOrNull(destinationPath);
  if (source === null || existing === null) return null;

  if (sameText(source, existing)) return "duplicate";
  if (isUntouchedTemplate(destination, existing)) return "replace-template";
  return null;
}

// Folds the interim 1.1.0 folders into the current ones.
//
// No snapshot here, unlike the flat migration. That one lifts an entire project
// brain out of a namespace it shared with other tools; this is a rename inside a
// folder agent-sesh already owns, so nothing leaves handoff/ and nothing is
// deleted. The asymmetry is deliberate.
function migrateInterimLayout(entries, warnings) {
  if (entries.length === 0) return 0;

  const conflicts = [];
  let moved = 0;

  for (const entry of entries) {
    const destinationPath = handoffPath(entry.destination);

    let disposal = null;
    if (fs.existsSync(destinationPath)) {
      disposal = occupiedDestinationDisposal(entry.sourcePath, entry.destination, destinationPath);
      if (!disposal) {
        conflicts.push(entry);
        continue;
      }
    }

    try {
      if (disposal === "duplicate") {
        removeFileSafe(entry.sourcePath);
        moved += 1;
        continue;
      }
      if (disposal === "replace-template") removeFileSafe(destinationPath);
      makeDirectory(
        path.dirname(destinationPath),
        handoffFolderLabel(entry.destination),
      );
      moveFileSafe(entry.sourcePath, destinationPath);
    } catch (err) {
      throw new Error(
        `Could not move ${handoffLabel}/${entry.source} to ${handoffLabel}/${entry.destination}. ` +
          `Nothing was deleted; ${moved} file(s) had already moved. ${err.message}`,
      );
    }

    moved += 1;
  }

  if (conflicts.length > 0) {
    warnings.push(
      describeMigrationConflicts(
        conflicts.map((entry) => ({
          from: `${handoffLabel}/${entry.source}`,
          to: `${handoffLabel}/${entry.destination}`,
        })),
      ),
    );
  }

  // Succeeds only once everything has moved out; anything the user left behind
  // keeps its folder, and the warning above already named it.
  for (const dirName of interimDirNames) {
    removeDirectoryIfEmpty(handoffPath(dirName));
  }

  return moved;
}

// Folds a flat `.agents/` layout, and any interim 1.1.0 layout, into the
// current one. Idempotent: a second run finds nothing to move. Detection is
// per-entry, so an interrupted or half-merged tree is finished rather than
// refused.
function migrateToHandoffLayout() {
  const entries = findLegacyLayoutEntries();
  const interimEntries = findInterimLayoutEntries();
  if (entries.length === 0 && interimEntries.length === 0) return null;

  if (fs.existsSync(handoffTarget) && !isDirectory(handoffTarget)) {
    throw new Error(
      `${handoffLabel} exists but is not a folder. Move it aside and re-run agent-sesh.`,
    );
  }

  const warnings = [];
  const movable = [];
  const conflicts = [];

  let customReadme = false;

  // An occupied destination means a half-migrated tree. For files that is a
  // conflict: never overwrite, leave that one alone, say so, migrate the rest.
  // Directories merge instead, so for them it is not a conflict at all.
  for (const entry of entries) {
    const destinationPath = handoffPath(entry.destination);

    // The flat README is agent-sesh's index of files that no longer sit where
    // it says. It goes into the snapshot like the rest, but it does not become
    // the live README: ensureAgentsDirectory() writes the current one.
    if (!entry.isDirectory && entry.name === "README.md") {
      customReadme = !isLegacyHandoffReadme(readTextOrNull(path.join(target, entry.name)) ?? "");
      movable.push({ ...entry, destinationPath, disposal: "superseded" });
      continue;
    }

    if (!entry.isDirectory && fs.existsSync(destinationPath)) {
      const disposal = occupiedDestinationDisposal(
        path.join(target, entry.name),
        entry.destination,
        destinationPath,
      );
      if (disposal) {
        movable.push({ ...entry, destinationPath, disposal });
      } else {
        conflicts.push(entry);
      }
      continue;
    }

    movable.push({ ...entry, destinationPath });
  }

  if (conflicts.length > 0) {
    warnings.push(
      describeMigrationConflicts(
        conflicts.map((entry) => ({
          from: `${agentsDirName}/${entry.name}`,
          to: `${handoffLabel}/${entry.destination}`,
        })),
      ),
    );
  }

  if (movable.length === 0) {
    return {
      moved: migrateInterimLayout(interimEntries, warnings),
      warnings,
      snapshot: null,
    };
  }

  makeDirectory(handoffTarget, `${handoffLabel}/`);

  const snapshot = backupLegacyLayout(movable);

  let moved = 0;
  try {
    for (const entry of movable) {
      const sourcePath = path.join(target, entry.name);

      if (entry.isDirectory) {
        if (entry.name === backupDirName) {
          // Renumber the pointer backups first; the README and its symlinks
          // are left for the merge below.
          migrateLegacyBackups(sourcePath, warnings);
        }

        mergeDirectoryInto(
          sourcePath,
          entry.destinationPath,
          `${agentsDirName}/${entry.name}`,
          `${handoffLabel}/${entry.destination}`,
          warnings,
        );
      } else if (entry.disposal === "superseded" || entry.disposal === "duplicate") {
        // The snapshot above already holds the copy.
        removeFileSafe(sourcePath);
      } else {
        if (entry.disposal === "replace-template") removeFileSafe(entry.destinationPath);
        makeDirectory(
          path.dirname(entry.destinationPath),
          handoffFolderLabel(entry.destination),
        );
        // moveFileSafe retries through unlockFileDeep, which strips the
        // chattr +i / chflags immutability left by versions <= 1.0.6.
        moveFileSafe(sourcePath, entry.destinationPath);
      }

      moved += 1;
    }
  } catch (err) {
    throw new Error(
      `Could not finish moving the project brain into ${handoffLabel}/. Nothing was deleted: ` +
        `${moved} of ${movable.length} item(s) had already moved, and a copy of the original ` +
        `files is in ${snapshot.relativePath}. ${err.message}`,
    );
  }

  // After the flat phase, so a project carrying both layouts resolves the
  // shared destinations in a defined order rather than racing for them.
  moved += migrateInterimLayout(interimEntries, warnings);

  return { moved, warnings, snapshot, customReadme };
}

function archiveAndReinitializeAgentsDirectory() {
  // Migrate first, so the snapshot below sees a categorised tree rather than
  // the mix of layouts it would otherwise have to reason about.
  const migration = migrateToHandoffLayout();

  if (!isDirectory(handoffTarget)) {
    throw new Error(`Cannot reinitialise ${handoffLabel}/: it is not a directory.`);
  }

  const archiveDir = getArchiveDirectory();

  // Scoped to handoffTarget, never to target. `.agents/skills/` and every
  // other third-party entry sits outside this subtree, so the archive cannot
  // reach them however the directory is arranged.
  let activeEntries;
  try {
    activeEntries = fs
      .readdirSync(handoffTarget)
      .filter((entry) => !isReservedHandoffEntry(entry))
      .sort();
  } catch (err) {
    throw new Error(`Cannot read ${handoffLabel}/: ${err.message}`);
  }

  const includedPaths = [];
  for (const entry of activeEntries) {
    validateArchiveEntry(path.join(handoffTarget, entry), entry, includedPaths);
  }

  const createdAt = new Date();
  const timestamp = formatArchiveTimestamp(createdAt);
  const destination = getAvailableArchivePath(archiveDir, timestamp);
  const temporaryPath = getTemporaryArchivePath(archiveDir, timestamp);

  assertOwnedPath(temporaryPath, "create");
  try {
    fs.mkdirSync(temporaryPath);
  } catch (err) {
    throw new Error(`Could not create a temporary archive: ${err.message}`);
  }

  const movedEntries = [];
  try {
    for (const entry of activeEntries) {
      moveFileSafe(path.join(handoffTarget, entry), path.join(temporaryPath, entry));
      movedEntries.push(entry);
    }

    const manifestPath = path.join(temporaryPath, "manifest.json");
    const manifest = buildArchiveManifest(createdAt, includedPaths, [
      archiveDirName,
      backupDirName,
    ]);
    writeFileSafe(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    // Both directories live under the same archive folder, so this final rename is
    // atomic on normal local filesystems and never overwrites another snapshot.
    moveFileSafe(temporaryPath, destination.path);
  } catch (err) {
    const recoveryPath = path
      .relative(projectRoot, temporaryPath)
      .split(path.sep)
      .join("/");
    const movedSummary = movedEntries.length
      ? `${movedEntries.length} active item(s) were moved to ${recoveryPath}.`
      : "No active files were moved.";
    throw new Error(
      `Could not finish the archive; the original content is recoverable. ${movedSummary} ${err.message}`,
    );
  }

  return {
    name: destination.name,
    itemCount: activeEntries.length,
    pathCount: includedPaths.length,
    migration,
  };
}

// ── pointer file ──────────────────────────────────────────────────

function ensureAgentsFile(filePath, fileName) {
  const content = getTemplateContent(fileName);

  if (fs.existsSync(filePath) && !isRegularFile(filePath)) {
    throw new Error(
      `${fileName} exists but is not a regular file. Move it aside and re-run agent-sesh.`,
    );
  }

  if (!fs.existsSync(filePath)) {
    writeFileSafe(filePath, content);
    return "created";
  }

  let existing;
  try {
    existing = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new Error(
      `Cannot read ${fileName} (${err.message}). Fix its permissions and re-run agent-sesh.`,
    );
  }

  if (sameText(existing, content)) return "unchanged";

  const retired = retirePointerFile(filePath, fileName);

  if (retired.action === "kept") {
    throw new Error(
      `Refusing to replace ${fileName}: it could not be read (${retired.reason}), so its contents cannot be preserved.`,
    );
  }

  writeFileSafe(filePath, content);

  if (retired.action === "backed-up") return retired.backupName;
  return retired.action === "already-backed-up"
    ? "recreated-duplicate"
    : "recreated-template";
}

// Reads every pointer file up front, so the decisions below are made against
// one consistent snapshot and an unreadable file stops the run before anything
// is written. Read-only, so it doubles as the pre-prompt validation.
function readPointerFiles() {
  const contents = new Map();

  for (const env of pointerEnvironments) {
    const filePath = pointerPath(env);
    if (!fs.existsSync(filePath)) continue;

    if (!isRegularFile(filePath)) {
      throw new Error(
        `${env.fileName} exists but is not a regular file. Move it aside and re-run agent-sesh.`,
      );
    }

    try {
      contents.set(env.id, fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      throw new Error(
        `Cannot read ${env.fileName} (${err.message}). Fix its permissions and re-run agent-sesh.`,
      );
    }
  }

  return contents;
}

// Rewrites references so a mirrored file talks about itself. Copying the bytes
// verbatim left CLAUDE.md saying "Do not edit this AGENTS.md file", which is
// exactly the instruction that stops an agent overwriting it.
function mirrorPointer(content, fromName, toName) {
  return content.split(fromName).join(toName);
}

// What a pointer file on disk is, from agent-sesh's point of view:
//
//   template  byte-for-byte one of the bodies agent-sesh has ever written
//   adopted   hand-edited, but it still points at .agents/handoff/ — the
//             user's customised pointer, theirs to keep
//   foreign   hand-written and does not mention the brain at all — a file
//             from before agent-sesh, or one an agent turned into notes
//
// The distinction is what makes a run idempotent: an adopted pointer stays
// adopted, so running the same command twice changes nothing.
function classifyPointer(content) {
  if (isDefaultTemplate(content)) return "template";
  return content.includes(`${handoffLabel}/`) ? "adopted" : "foreign";
}

// Brings the root pointer files in line with the chosen environments, without
// ever discarding hand-written content. The rules, in order:
//
//   • A pointer that was not chosen is retired: a template is discarded,
//     anything else is backed up under old_agent_files/.
//   • One adopted pointer is the source, preferring one that is being kept.
//     Chosen pointers that are absent, templates or foreign become its mirror
//     (a foreign one is backed up first); other adopted ones are kept as they
//     are. Retiring a source whose content differs from what stays is
//     reported, so nothing disappears silently.
//   • With no adopted pointer anywhere, every chosen pointer gets the current
//     template: created, left alone, refreshed from an older template, or —
//     for a foreign file — backed up and replaced. That last case is
//     onboarding a project that already had an AGENTS.md, and the summary
//     says where the original went.
//
// keepExisting is the reinit path: a brain reset changes .agents/handoff/, not
// the root instructions, so nothing is retired and a customised pointer stays
// exactly as it is. A pointer that does not lead to the brain is still fixed:
// an older template is refreshed and a foreign file is backed up and replaced.
// Reinit also migrates, and leaving a 1.0.x pointer alone there would send
// agents to `.agents/state.md` after it had just been moved.
function reconcilePointers(selected, { keepExisting = false } = {}) {
  const contents = readPointerFiles();
  const selectedIds = new Set(selected.map((env) => env.id));
  const present = pointerEnvironments.filter((env) => contents.has(env.id));
  const kinds = new Map(present.map((env) => [env.id, classifyPointer(contents.get(env.id))]));
  const adopted = present.filter((env) => kinds.get(env.id) === "adopted");

  const results = [];
  const retired = [];
  const backups = [];
  const divergent = [];
  const conflicts = [];

  const record = (env, status) => results.push({ env, status });
  const noteBackup = (env, outcome) => {
    if (outcome.action === "backed-up") backups.push({ env, backupName: outcome.backupName });
  };

  if (keepExisting) {
    for (const env of selected) {
      if (kinds.get(env.id) === "adopted") {
        record(env, "unchanged");
        continue;
      }
      const status = ensureAgentsFile(pointerPath(env), env.fileName);
      if (isBackupStatus(status)) backups.push({ env, backupName: status });
      record(env, status);
    }
    return { results, retired, backups, divergent, conflicts, source: null };
  }

  const toRetire = present.filter((env) => !selectedIds.has(env.id));
  const source =
    adopted.find((env) => selectedIds.has(env.id)) ||
    adopted.find((env) => !selectedIds.has(env.id)) ||
    null;

  for (const env of selected) {
    const filePath = pointerPath(env);
    const kind = kinds.get(env.id) || "absent";

    if (source && source.id === env.id) {
      record(env, "kept existing");
      continue;
    }

    if (source) {
      const existing = contents.get(env.id);
      const mirrored = mirrorPointer(contents.get(source.id), source.fileName, env.fileName);

      if (kind === "adopted") {
        // Its own customisations win over a mirror. Two kept pointers that
        // disagree are worth a note, not an intervention.
        if (!sameText(existing, mirrored)) divergent.push(env);
        record(env, "kept existing");
        continue;
      }

      if (sameText(existing, mirrored)) {
        record(env, "unchanged");
        continue;
      }

      // A foreign file is kept recoverable before the mirror lands on it.
      if (kind === "foreign") noteBackup(env, retirePointerFile(filePath, env.fileName));

      writeFileSafe(filePath, mirrored);
      record(env, `migrated from ${source.fileName}`);
      continue;
    }

    // No source, so the template. ensureAgentsFile backs a foreign file up
    // first and refreshes an older template in place.
    const status = ensureAgentsFile(filePath, env.fileName);
    if (isBackupStatus(status)) backups.push({ env, backupName: status });
    record(env, status);
  }

  for (const env of toRetire) {
    const outcome = retirePointerFile(pointerPath(env), env.fileName);
    retired.push({ env, outcome });
    noteBackup(env, outcome);

    // A retired pointer whose customisations differ from what stays is the
    // one case where content the user wrote is no longer live anywhere.
    if (
      source &&
      outcome.action === "backed-up" &&
      !sameText(
        contents.get(env.id),
        mirrorPointer(contents.get(source.id), source.fileName, env.fileName),
      )
    ) {
      conflicts.push({ kept: source, retired: env, backupName: outcome.backupName });
    }
  }

  return { results, retired, backups, divergent, conflicts, source };
}

function getAgentsDirectoryStatus(created, existing, total, updated = 0) {
  if (created === total) {
    return `${total} files created`;
  }

  // Only named when it happened: most runs update nothing.
  const refreshed = updated > 0 ? `, ${updated} template(s) updated` : "";

  if (created === 0) {
    return `ready (${existing} existing, 0 created${refreshed})`;
  }

  return `ready (${created} created, ${existing} existing${refreshed})`;
}

// A status that is not one of the known keywords is the filename of the
// backup that was just written.
function isBackupStatus(status) {
  return status.startsWith("OLD_");
}

function getAgentsFileStatus(status) {
  if (status === "created") return "created";
  if (status === "unchanged") return "already configured";
  if (status === "recreated-template")
    return "recreated (previous file was an unmodified template)";
  if (status === "recreated-duplicate")
    return "recreated (an identical backup already exists)";
  if (status === "kept existing") return "kept your existing file";
  if (status.startsWith("migrated from")) return status;
  return `created; previous file saved as ${status}`;
}

// ── docs backlogs: planning backlog and prompt library ────────────
//
// docs/planning/ and docs/prompts/ are the two halves of the docs route. Both
// are written only in a run that asked for them, and only ever added to. Every
// file is created with O_EXCL, so a name that is already taken — the user's own
// README, a file they have filled in, a folder, even a dangling symlink — is
// never written through, whatever changed between looking and writing.
// Nothing under docs/ is moved, archived, protected or deleted, and Start over
// never reaches either folder: they are the user's, not part of the brain.
//
// The two backlogs differ only in their files and their wording, so one
// implementation serves both, parameterised by a spec.

const PLANNING_FLAG = "--planning";
const PROMPTS_FLAG = "--prompts";
// The whole docs route in one flag: both halves, in one run.
const DOCS_FLAG = "--docs";

const planningSpec = {
  dirName: planningDirName,
  label: planningLabel,
  target: planningTarget,
  pathFor: planningPath,
  files: planningFiles,
  flag: PLANNING_FLAG,
  kind: "planning backlog",
  fileKind: "planning file",
  laterNoun: "backlog",
  what:
    "A backlog that outlives sessions. README.md is the workflow agents follow, ideas.md " +
    "holds open ideas and planned work, bugs.md holds unpatched bugs, human-todo.md holds actions " +
    "only a human can do or is recommended to do, and archive/ keeps " +
    `finished items under a dated heading. ${handoffLabel}/ stays the session state.`,
};

const promptsSpec = {
  dirName: promptsDirName,
  label: promptsLabel,
  target: promptsTarget,
  pathFor: promptsPath,
  files: promptsFiles,
  flag: PROMPTS_FLAG,
  kind: "prompt library",
  fileKind: "prompt file",
  laterNoun: "prompt library",
  what:
    "A library of ready-to-run prompt packs. README.md is the workflow agents follow, one folder " +
    "per feature holds its prompts in run order (a shared 00-context.md, then 01-…, 02-…), and " +
    `archive/ keeps finished packs frozen. ${handoffLabel}/ stays the session state.`,
};

// lstat rather than existsSync: a dangling symlink occupies its name too.
function pathTaken(candidate) {
  try {
    fs.lstatSync(candidate);
    return true;
  } catch {
    return false;
  }
}

// Entries in a docs backlog folder that are not agent-sesh's own files (for a
// prompt library, that is every pack folder and prompt the user added). Only
// shown in the Workspace row, so the user sees their own setup counted.
function countOwnDocsEntries(spec) {
  const ours = new Set(Object.keys(spec.files));
  const ourFolders = new Set(
    Object.keys(spec.files)
      .map((relativePath) => relativePath.split("/").slice(0, -1).join("/"))
      .filter(Boolean),
  );

  let count = 0;
  const walk = (relativeDir) => {
    let entries;
    try {
      entries = fs.readdirSync(relativeDir ? spec.pathFor(relativeDir) : spec.target);
    } catch {
      return;
    }
    for (const entry of entries) {
      const relativePath = relativeDir ? `${relativeDir}/${entry}` : entry;
      if (ours.has(relativePath)) continue;
      if (ourFolders.has(relativePath) && isDirectory(spec.pathFor(relativePath))) {
        walk(relativePath);
        continue;
      }
      count += 1;
    }
  };

  walk("");
  return count;
}

// Read-only, so it runs before any prompt: the Workspace row, the setup
// question and the menu entry all describe exactly what a run would do.
//
// Each of agent-sesh's files is one of:
//   missing  not there; it would be created
//   current  there, and byte for byte agent-sesh's version
//   kept     there with anything else in it, or not a regular file — the
//            user's, and never touched
//   blocked  not there, but its folder is taken by something that is not one
function inspectDocsBacklog(spec) {
  const total = Object.keys(spec.files).length;
  const inspection = {
    docsExists: pathTaken(docsTarget),
    folderExists: false,
    blocked: null,
    files: [],
    ownEntries: 0,
    total,
  };

  if (inspection.docsExists && !isDirectory(docsTarget)) {
    return { ...inspection, blocked: `${docsName} exists but is not a folder` };
  }
  if (pathTaken(spec.target) && !isDirectory(spec.target)) {
    return { ...inspection, blocked: `${spec.label} exists but is not a folder` };
  }

  inspection.folderExists = isDirectory(spec.target);
  inspection.files = Object.keys(spec.files).map((relativePath) => {
    const filePath = spec.pathFor(relativePath);

    if (!pathTaken(filePath)) {
      const parent = path.dirname(filePath);
      if (pathTaken(parent) && !isDirectory(parent)) {
        const folder = path.relative(projectRoot, parent).split(path.sep).join("/");
        return { relativePath, status: "blocked", reason: `${folder} is not a folder` };
      }
      return { relativePath, status: "missing" };
    }

    const content = isRegularFile(filePath) ? readTextOrNull(filePath) : null;
    return {
      relativePath,
      status: sameText(content, spec.files[relativePath]) ? "current" : "kept",
    };
  });

  if (inspection.folderExists) inspection.ownEntries = countOwnDocsEntries(spec);
  return inspection;
}

const docsFilesWith = (inspection, ...statuses) =>
  inspection.files.filter((file) => statuses.includes(file.status)).map((file) => file.relativePath);

// Something to add, and room to add it. A complete backlog is not offered.
function canOfferDocsBacklog(spec, inspection) {
  return !inspection.blocked && docsFilesWith(inspection, "missing").length > 0;
}

// What the backlog is and exactly where it goes, for the detail box. Plain
// ASCII prose: the box wraps it by length.
function describeDocsChoice(spec, inspection) {
  const what = spec.what;

  if (!inspection.docsExists) {
    return `${what} There is no ${docsName}/ folder yet, so agent-sesh creates it: everything goes in ${spec.label}/.`;
  }

  if (!inspection.folderExists) {
    return (
      `${what} ${docsName}/ already exists, so ${spec.dirName}/ is added inside it: everything goes in ` +
      `${spec.label}/. Nothing else in ${docsName}/ is touched.`
    );
  }

  const taken = docsFilesWith(inspection, "current", "kept");
  const yours =
    taken.length > 0 || inspection.ownEntries > 0
      ? ` Everything already there${taken.length ? ` (${taken.join(", ")})` : ""} is kept exactly ` +
        "as it is: never overwritten, moved or archived."
      : "";
  return (
    `${what} ${spec.label}/ already exists, so only the missing files are added: ` +
    `${docsFilesWith(inspection, "missing").join(", ")}.${yours}`
  );
}

function createFileExclusive(filePath, content) {
  assertOwnedPath(filePath, "create");
  // "wx" fails with EEXIST rather than replace anything, a symlink included.
  fs.writeFileSync(filePath, content, { flag: "wx" });
}

// Never throws for a docs problem: the brain and the pointers are done by the
// time this runs, and a backlog that could not be added is a warning, not a
// failed setup.
function addDocsBacklog(spec) {
  const inspection = inspectDocsBacklog(spec);
  const result = {
    inspection,
    created: [],
    existing: docsFilesWith(inspection, "current", "kept"),
    kept: docsFilesWith(inspection, "kept"),
    skipped: inspection.files
      .filter((file) => file.status === "blocked")
      .map((file) => ({ relativePath: file.relativePath, reason: file.reason })),
    warnings: [],
    notes: [],
  };

  if (inspection.blocked) {
    result.warnings.push(
      [
        `${inspection.blocked}, so the ${spec.kind} was not added.`,
        `It was left exactly as it is. Move it aside and re-run with ${spec.flag}.`,
      ].join("\n"),
    );
    return result;
  }

  for (const relativePath of docsFilesWith(inspection, "missing")) {
    const filePath = spec.pathFor(relativePath);
    const parent = relativePath.split("/").slice(0, -1).join("/");

    try {
      makeDirectory(path.dirname(filePath), `${spec.label}/${parent ? `${parent}/` : ""}`);
      createFileExclusive(filePath, spec.files[relativePath]);
      result.created.push(relativePath);
    } catch (err) {
      if (err.code === "EEXIST") {
        // Appeared between looking and writing: it is the user's now.
        result.existing.push(relativePath);
        result.kept.push(relativePath);
      } else {
        result.skipped.push({ relativePath, reason: err.message });
      }
    }
  }

  if (result.skipped.length > 0) {
    result.warnings.push(
      [
        `${result.skipped.length} ${spec.fileKind}(s) were not added:`,
        ...result.skipped.map((file) => `  ${spec.label}/${file.relativePath} — ${file.reason}`),
      ].join("\n"),
    );
  }

  // Only when files were added beside the user's: that is when "what did it
  // not write?" is the question. A complete backlog on a re-run says nothing.
  if (result.created.length > 0 && result.kept.length > 0) {
    result.notes.push(
      [
        `${spec.label}/ already had ${result.kept.length} of these files. They were kept`,
        "exactly as they are, and agent-sesh's versions were not written:",
        ...result.kept.map((relativePath) => `  ${relativePath}`),
        "The missing files were added beside them. To see agent-sesh's",
        `versions, run npx agent-sesh ${spec.flag} in an empty folder.`,
      ].join("\n"),
    );
  }

  return result;
}

function getDocsStatus(spec, result) {
  if (result.inspection.blocked) return yellow("not added (see below)");
  const status = getAgentsDirectoryStatus(
    result.created.length,
    result.existing.length,
    result.inspection.total,
  );
  return result.skipped.length > 0
    ? `${status}${yellow(` · ${result.skipped.length} not added`)}`
    : status;
}

// Where a docs backlog stands, and so where it would go — one Workspace row.
function describeDocsRow(spec, inspection) {
  if (inspection.blocked) return yellow(inspection.blocked);

  if (!inspection.folderExists) {
    return dim(
      inspection.docsExists
        ? `not set up yet · ${docsName}/ exists`
        : `not set up yet · no ${docsName}/ folder`,
    );
  }

  const present = docsFilesWith(inspection, "current", "kept").length;
  const own = inspection.ownEntries > 0 ? dim(` · +${inspection.ownEntries} of your own`) : "";

  if (present === 0) {
    return dim(
      inspection.ownEntries > 0
        ? `${spec.label}/ · ${inspection.ownEntries} file(s) of your own`
        : `${spec.label}/ · empty`,
    );
  }

  const text = `${spec.label}/ · ${present === inspection.total ? present : `${present}/${inspection.total}`} files`;
  return `${present === inspection.total ? green(text) : yellow(text)}${own}`;
}

// ── git hooks ─────────────────────────────────────────────────────

const HOOK_MARKER_START = "# >>> agent-sesh >>>";
const HOOK_MARKER_END = "# <<< agent-sesh <<<";
const HOOK_NAMES = ["post-merge", "post-checkout"];

function shellQuote(value) {
  return `'${String(value).split("'").join("'\\''")}'`;
}

function buildHookBlock(relDir) {
  const quoted = pointerFileNames
    .map((name) => shellQuote(relDir ? `${relDir}/${name}` : name))
    .join(" ");

  return [
    HOOK_MARKER_START,
    "# Re-applies read-only protection to agent-sesh pointer files.",
    "# Managed by agent-sesh; edits inside this block will be overwritten.",
    `for agent_sesh_file in ${quoted}; do`,
    '    if [ -f "$agent_sesh_file" ]; then',
    '        chmod 444 "$agent_sesh_file" 2>/dev/null || true',
    "    fi",
    "done",
    "unset agent_sesh_file",
    HOOK_MARKER_END,
  ].join("\n");
}

function stripHookBlock(source) {
  const start = source.indexOf(HOOK_MARKER_START);
  if (start === -1) return null;

  const end = source.indexOf(HOOK_MARKER_END, start);
  if (end === -1) return null;

  return source.slice(0, start) + source.slice(end + HOOK_MARKER_END.length);
}

function isShellScript(source) {
  const firstLine = source.split("\n", 1)[0] || "";
  if (!firstLine.startsWith("#!")) return false;
  return /\b(sh|bash|dash|zsh|ksh)\b/.test(firstLine);
}

// Never clobbers a hook it does not own. git-lfs installs post-merge and
// post-checkout — exactly the two hooks here — and overwriting them silently
// stops LFS files being materialised on pull and checkout.
function installHook(hooksDir, name, block) {
  const hookPath = path.join(hooksDir, name);

  const finish = () => {
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(hookPath, 0o755);
      } catch {}
    }
  };

  if (!fs.existsSync(hookPath)) {
    writeFileSafe(hookPath, `#!/bin/sh\n${block}\n`);
    finish();
    return "installed";
  }

  const source = fs.readFileSync(hookPath, "utf8");
  const withoutOurs = stripHookBlock(source);

  // Keep whatever line endings the existing hook uses rather than mixing them.
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const ownBlock = block.split("\n").join(eol);

  if (withoutOurs !== null) {
    const rebuilt = `${withoutOurs.replace(/\s*$/, "")}${eol}${ownBlock}${eol}`;
    if (rebuilt !== source) writeFileSafe(hookPath, rebuilt);
    finish();
    return "updated";
  }

  if (!isShellScript(source)) {
    return "foreign";
  }

  writeFileSafe(hookPath, `${source.replace(/\s*$/, "")}${eol}${eol}${ownBlock}${eol}`);
  finish();
  return "appended";
}

const NO_REPOSITORY_WARNING = [
  "No git repository here, so the protection hooks were not installed.",
  "",
  "Without them, the pointer files lose their read-only flag whenever git",
  "replaces them (pull, merge, checkout). Nothing else breaks — run",
  "`git init` and then agent-sesh again to install them.",
].join("\n");

// Asked up front, alongside the other questions, because it decides whether
// hooks can be installed at all. Asking it after the files were already
// written made it read as an afterthought.
async function ensureGitRepository() {
  if (getGitInfo()) return null;

  if (!interactive) return NO_REPOSITORY_WARNING;

  const choice = await select({
    message: "No git repository here. Create one so the hooks can be installed?",
    options: [
      {
        value: "yes",
        label: "Yes — run git init",
        hint: "recommended",
      },
      { value: "no", label: "No — I'll do it later" },
    ],
  });

  if (isCancel(choice) || choice !== "yes") {
    return NO_REPOSITORY_WARNING;
  }

  try {
    childProcess.execFileSync("git", ["init", "--initial-branch=main"], {
      cwd: projectRoot,
      stdio: "ignore",
    });
  } catch {
    // --initial-branch needs git >= 2.28; fall back for older installs.
    try {
      childProcess.execFileSync("git", ["init"], {
        cwd: projectRoot,
        stdio: "ignore",
      });
    } catch (err) {
      return `git init failed (${err.message}). Run it manually, then re-run agent-sesh.`;
    }
  }

  gitInfoCache = undefined;

  return getGitInfo()
    ? null
    : "git init ran but the repository could not be read.";
}

// Always runs when a repository exists: hooks are reinstalled or refreshed on
// every run, so a repo whose agent-sesh hooks were deleted heals by itself
// without needing to ask.
function installGitHooks() {
  const warnings = [];
  const notes = [];
  const installed = [];
  const giveUp = (warning) => ({ warnings: [warning], notes, installed });
  const git = getGitInfo();

  if (!git) {
    return { warnings, notes, installed };
  }

  if (!git.hooksDir) {
    return giveUp("Could not locate the git hooks directory; hooks were not installed.");
  }

  if (git.inSubdirectory) {
    notes.push(
      [
        "Files were created in this folder, but the git repository root is",
        `  ${shortenPath(git.topDir)}`,
        "Hooks were installed on that repository.",
      ].join("\n"),
    );
  }

  if (git.usesCustomHooksPath) {
    notes.push(
      [
        "This repository sets core.hooksPath, so hooks were installed in",
        `  ${shortenPath(git.hooksDir)}`,
      ].join("\n"),
    );
  }

  try {
    assertOwnedPath(git.hooksDir, "create");
    fs.mkdirSync(git.hooksDir, { recursive: true });
  } catch (err) {
    return giveUp(`Could not create ${git.hooksDir}: ${err.message}`);
  }

  const relDir = path
    .relative(git.topDir, path.resolve(projectRoot))
    .split(path.sep)
    .join("/");
  const block = buildHookBlock(relDir);

  const foreign = [];
  const appended = [];
  const failed = [];

  for (const name of HOOK_NAMES) {
    try {
      const result = installHook(git.hooksDir, name, block);
      if (result === "foreign") foreign.push(name);
      else installed.push(name);
      if (result === "appended") appended.push(name);
    } catch (err) {
      failed.push(`${name} (${err.message})`);
    }
  }

  if (appended.length) {
    notes.push(
      [
        `Existing ${appended.join(" and ")} hook${appended.length > 1 ? "s were" : " was"} kept;`,
        "the agent-sesh block was appended.",
      ].join("\n"),
    );
  }

  if (foreign.length) {
    warnings.push(
      [
        `Left the existing ${foreign.join(" and ")} hook${foreign.length > 1 ? "s" : ""} untouched.`,
        "",
        "The file is not a shell script, so the protection block was not added.",
        "Add it by hand to re-apply protection after git operations:",
        "",
        block,
      ].join("\n"),
    );
  }

  if (failed.length) {
    warnings.push(`Could not install hook(s): ${failed.join(", ")}`);
  }

  return { warnings, notes, installed };
}
// ── agent detection ───────────────────────────────────────────────
//
// The same markers skills checks, so the two tools agree about which agents
// are on this machine. Detection only ever reads.

const homeDir = require("os").homedir();
const configHome =
  (process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.trim()) ||
  path.join(homeDir, ".config");

// Turns one registry marker into something checkable. The first alternative
// that resolves wins; an unset override variable falls through to the next.
function resolveDetectMarker(marker) {
  if (marker.startsWith("pkg:")) return { dependency: marker.slice(4) };

  for (const alternative of marker.split("|")) {
    if (alternative.startsWith("$")) {
      const [variable, ...rest] = alternative.slice(1).split("/");
      const value = process.env[variable] && process.env[variable].trim();
      if (!value) continue;
      return { path: rest.length ? path.join(value, ...rest) : value };
    }
    if (alternative.startsWith("~/")) return { path: path.join(homeDir, alternative.slice(2)) };
    if (alternative.startsWith("./")) return { path: path.join(projectRoot, alternative.slice(2)) };
    if (alternative.startsWith("config/")) {
      return { path: path.join(configHome, alternative.slice("config/".length)) };
    }
    return { path: alternative };
  }

  return null;
}

let projectDependenciesCache;

function projectDependencies() {
  if (projectDependenciesCache) return projectDependenciesCache;

  projectDependenciesCache = new Set();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
    for (const field of ["dependencies", "devDependencies"]) {
      for (const name of Object.keys(pkg[field] || {})) projectDependenciesCache.add(name);
    }
  } catch {}

  return projectDependenciesCache;
}

function isAgentDetected(agent) {
  return agent.detect.some((marker) => {
    const resolved = resolveDetectMarker(marker);
    if (!resolved) return false;
    if (resolved.dependency) return projectDependencies().has(resolved.dependency);
    return fs.existsSync(resolved.path);
  });
}

let detectedAgentsCache;

function detectedAgents() {
  if (!detectedAgentsCache) {
    detectedAgentsCache = agentRegistry.filter((agent) => !agent.hidden && isAgentDetected(agent));
  }
  return detectedAgentsCache;
}

// ── skills discovery ──────────────────────────────────────────────
//
// Read-only and never fatal. This exists to *report* what `npx skills` has
// installed, so a dangling symlink or an unreadable SKILL.md is a finding to
// show, not a reason to stop the run.
//
// Only the required `name` scalar is read from the frontmatter — skills' own
// parser needs no more to accept a skill — so a YAML dependency is not
// warranted for it.
function parseSkillFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};

  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!pair) continue;
    let value = pair[2].trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    fields[pair[1]] = value;
  }
  return fields;
}

// Every folder skills might have installed into here, deduplicated — most
// registry agents share `.agents/skills/`.
function skillsFolders() {
  const seen = new Set();
  const folders = [];
  for (const dir of [canonicalSkillsDir, ...agentRegistry.map((agent) => agent.skillsDir)]) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    folders.push(dir);
  }
  return folders;
}

function agentsUsingFolder(dir) {
  return agentRegistry
    .filter((agent) => !agent.hidden && agent.skillsDir === dir)
    .map((agent) => agent.name);
}

function discoverSkills() {
  const byName = new Map();
  const broken = [];
  const folders = [];

  for (const dir of skillsFolders()) {
    const dirPath = path.join(projectRoot, ...dir.split("/"));
    if (!isDirectory(dirPath)) continue;

    let entries;
    try {
      entries = fs.readdirSync(dirPath).sort();
    } catch {
      continue;
    }

    let found = 0;
    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry);

      let stat;
      try {
        stat = fs.lstatSync(entryPath);
      } catch {
        continue;
      }

      // skills links each agent folder back to the canonical copy. A link
      // whose target has gone is exactly the kind of thing worth surfacing.
      if (stat.isSymbolicLink() && !fs.existsSync(entryPath)) {
        broken.push({ name: entry, folder: dir });
        continue;
      }
      if (!isDirectory(entryPath)) continue;

      const skillFile = path.join(entryPath, "SKILL.md");
      if (!isRegularFile(skillFile)) continue;

      let fields = {};
      try {
        fields = parseSkillFrontmatter(fs.readFileSync(skillFile, "utf8"));
      } catch {}

      const name = typeof fields.name === "string" && fields.name ? fields.name : entry;
      found += 1;

      const known = byName.get(name);
      if (known) known.folders.push(dir);
      else byName.set(name, { name, folders: [dir] });
    }

    if (found > 0) folders.push(dir);
  }

  // skills' project lock, when present, says where each skill came from.
  let lock = null;
  const lockPath = path.join(projectRoot, skillsLockFileName);
  if (isRegularFile(lockPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.skills) lock = parsed;
    } catch {}
  }

  const skills = [...byName.values()].map((skill) => ({
    ...skill,
    agents: [...new Set(skill.folders.flatMap(agentsUsingFolder))],
    source:
      lock && lock.skills[skill.name] && typeof lock.skills[skill.name].source === "string"
        ? lock.skills[skill.name].source
        : null,
  }));

  return { skills, broken, folders, lockPath: lock ? lockPath : null };
}

// ── presentation ──────────────────────────────────────────────────

const VERSION = (() => {
  try {
    return require("./package.json").version;
  } catch {
    return "unknown";
  }
})();

// Tiny inline colour helper so the tool stays on a single dependency.
// Honours NO_COLOR (https://no-color.org) and never colours a redirected
// stream, so piped output stays clean.
const useColour =
  !process.env.NO_COLOR &&
  process.env.TERM !== "dumb" &&
  Boolean(process.stdout.isTTY);

const paint = (code) => (text) =>
  useColour ? `\u001B[${code}m${text}\u001B[0m` : String(text);

const bold = paint("1");
const dim = paint("2");
const green = paint("32");
const yellow = paint("33");
const cyan = paint("36");
const grey = paint("90");

// A pty that was never given a window size reports 0 columns, and the
// prompt library's box drawing collapses to one character per line when it
// believes the terminal has no width. Give it something sane to work with.
if (process.stdout.isTTY && !process.stdout.columns) {
  process.stdout.columns = 80;
}

// The prompt library hides the cursor while it draws. If the process dies
// between hide and restore, the user is left with an invisible cursor in
// their shell, so restore it unconditionally on the way out.
function restoreCursor() {
  if (process.stdout.isTTY) process.stdout.write("\u001B[?25h");
}

process.on("exit", restoreCursor);
process.on("SIGINT", () => {
  restoreCursor();
  process.exit(130);
});

function alignRows(rows) {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows
    .map(([label, value]) => `${grey(label.padEnd(width))}   ${value}`)
    .join("\n");
}

function tildePath(absolute) {
  const home = require("os").homedir();
  if (!home || !isInside(home, absolute)) return absolute;
  const rest = path.relative(home, absolute);
  return rest ? `~${path.sep}${rest}` : "~";
}

// Keeps the tail, which is the part that identifies the folder. A wrapped
// path turns the summary box into three ragged lines.
function shortenPath(absolute) {
  const text = tildePath(absolute);
  const max = Math.max(28, Math.min(60, (process.stdout.columns || 80) - 26));
  return text.length <= max ? text : `…${text.slice(text.length - (max - 1))}`;
}

// A short read of what already exists here, shown before the first question
// so the choice is made with the current state visible.
function describeWorkspace() {
  const rows = [];

  rows.push(["Project", bold(path.basename(projectRoot) || projectRoot)]);
  rows.push(["Location", dim(shortenPath(projectRoot))]);

  const templates = Object.keys(agentFiles);
  // `.agents/` alone proves nothing — `npx skills` creates it too. Only a
  // handoff folder, or a flat layout waiting to migrate, is a brain.
  if (isDirectory(handoffTarget) || hasLegacyLayout()) {
    // This renders before the prompt, so it has to count the flat layout too.
    // Reporting 0/15 for a brain that is complete but not yet migrated would
    // be actively misleading.
    const pending = hasLegacyLayout();
    const present = templates.filter(
      (relativePath) =>
        isRegularFile(handoffPath(relativePath)) ||
        isRegularFile(path.join(target, legacyFlatNames[relativePath])),
    ).length;

    const location = pending ? `${agentsDirName}/` : `${handoffLabel}/`;
    const suffix = pending ? dim(" · will migrate") : "";

    rows.push([
      "Brain",
      present === templates.length
        ? green(`${location} · ${present} files`) + suffix
        : yellow(`${location} · ${present}/${templates.length} files`) + suffix,
    ]);
  } else {
    rows.push(["Brain", dim("not set up yet")]);
  }

  const pointers = presentEnvironments().map((env) => env.fileName);
  rows.push(["Pointer", pointers.length ? green(pointers.join(" + ")) : dim("none")]);

  rows.push(["Planning", describeDocsRow(planningSpec, inspectDocsBacklog(planningSpec))]);
  rows.push(["Prompts", describeDocsRow(promptsSpec, inspectDocsBacklog(promptsSpec))]);

  rows.push(["Skills", describeSkillsRow(discoverSkills())]);

  const agents = detectedAgents().map((agent) => agent.name);
  rows.push([
    "Agents",
    agents.length ? `${describeList(agents, 4)} ${dim("detected")}` : dim("none detected"),
  ]);

  const git = getGitInfo();
  rows.push([
    "Git",
    git
      ? git.inSubdirectory
        ? yellow(`subfolder of ${shortenPath(git.topDir)}`)
        : green("repository detected")
      : dim("no repository"),
  ]);

  return alignRows(rows);
}

function describeSkillsRow({ skills, broken }) {
  const parts = [];

  if (skills.length) {
    const names = describeList(
      skills.map((skill) => skill.name),
      3,
    );
    parts.push(`${green(`${skills.length} installed`)}${dim(` · ${names}`)}`);
  }

  if (broken.length) {
    parts.push(yellow(`${broken.length} broken link${broken.length === 1 ? "" : "s"}`));
  }

  return parts.length ? parts.join(dim(" · ")) : dim("none installed");
}

// ── UI ────────────────────────────────────────────────────────────

let interactive = true;

function environmentOptions() {
  const present = new Set(presentEnvironments().map((env) => env.id));
  const detected = detectedAgents();

  return pointerEnvironments.map((env) => {
    const detectedHere = agentsForEnvironment(env).filter((agent) => detected.includes(agent));

    // Keep the hint short: the option line is label + hint, and a line that
    // wraps stops reading as one option.
    const hints = [];
    if (present.has(env.id)) hints.push("current");
    if (detectedHere.length) {
      hints.push(
        `detected: ${describeList(
          detectedHere.map((agent) => agent.name),
          2,
        )}`,
      );
    }
    if (hints.length === 0) hints.push(env.summary);

    return {
      value: env.id,
      label: `${env.icon} ${env.label} — ${env.fileName}`,
      hint: hints.join(" · "),
    };
  });
}

// What the prompt opens with. An existing project shows what it has; a fresh
// one opens with Universal alone. AGENTS.md is read by nearly every agent, so
// one pointer is the right default — pre-ticking every detected agent's file
// set up three or four pointers nobody asked for. Detected agents are still
// named in the option hints, one keypress away.
function initialEnvironmentIds() {
  const present = presentEnvironments().map((env) => env.id);
  return present.length ? present : [defaultEnvironment.id];
}

async function chooseEnvironments(message) {
  const ids = await multiselect({
    message: `${message} ${dim("(space toggles · enter confirms)")}`,
    options: environmentOptions(),
    initialValues: initialEnvironmentIds(),
    required: true,
  });

  if (isCancel(ids)) return null;
  return pointerEnvironments.filter((env) => ids.includes(env.id));
}

// ── left-guided output ────────────────────────────────────────────
//
// Everything printed during an interactive run hangs off one left guide line.
// clack's note() also draws a top rule, a right edge and a bottom rule, each
// sized to the terminal at the moment it printed: resize the window and they
// break apart. A left edge alone survives any width — as long as a line too
// long for the window wraps *with* its guide instead of back to the margin,
// which is what wrapGuided() is for. clack's log.info/log.warn do not wrap.

const visibleLength = (text) => [...stripVTControlCharacters(text)].length;

// Word wrap to `width` visible columns. A continuation keeps its line's own
// indent, no line ends in a space, and only a single word wider than the
// window (a long path) is broken mid-word.
function wrapLine(raw, width) {
  const indent = stripVTControlCharacters(raw).match(/^ */)[0];
  const room = Math.max(10, width - indent.length);
  const words = raw.slice(raw.indexOf(raw.trimStart())).split(" ");
  const lines = [];
  let line = "";

  for (let word of words) {
    while (!word.includes("\x1b") && visibleLength(word) > room) {
      if (line.trim()) lines.push(line);
      lines.push(word.slice(0, room));
      word = word.slice(room);
      line = "";
    }
    const candidate = line === "" ? word : `${line} ${word}`;
    if (line.trim() && visibleLength(candidate) > room) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  lines.push(line);
  return lines.map((text) => `${indent}${text}`.trimEnd());
}

function wrapGuided(message, firstPrefix, prefix) {
  const width = getColumns(process.stdout) - visibleLength(prefix);
  return message
    .split("\n")
    .flatMap((raw) => wrapLine(raw, width))
    .map((line, index) => `${index === 0 ? firstPrefix : prefix}${line}`.trimEnd())
    .join("\n");
}

const guidePrefix = () => `${styleText("gray", S_BAR)}  `;

// The rule that closes a section: heavy, then thin, then fading out. It is a
// fixed length rather than the width of the window, so unlike a full-width
// bottom rule it cannot break when the window is resized. Only a window
// narrower than the rule itself trims it.
const DIVIDER_PARTS = [
  ["cyan", "┣" + "━".repeat(14)],
  ["gray", "─".repeat(10)],
  ["dim", "╌".repeat(4) + "┄".repeat(2)],
];

function sectionDivider() {
  let room = Math.max(1, getColumns(process.stdout) - 1);
  return DIVIDER_PARTS.map(([style, text]) => {
    const shown = [...text].slice(0, room).join("");
    room -= [...shown].length;
    return shown ? styleText(style, shown) : "";
  }).join("");
}

// A titled section: what note() shows, without the frame, closed by the
// divider above.
function section(message, title) {
  const bar = styleText("gray", S_BAR);
  const divider = sectionDivider();
  process.stdout.write(
    `${bar}\n${styleText("green", S_STEP_SUBMIT)}  ${title}\n${bar}\n` +
      `${wrapGuided(message, guidePrefix(), guidePrefix())}\n${bar}\n${divider}\n`,
  );
}

// outro(), wrapped: the guide ends here, so continuation lines have none.
function guidedOutro(message) {
  process.stdout.write(
    `${styleText("gray", S_BAR)}\n${wrapGuided(message, `${styleText("gray", S_BAR_END)}  `, "   ")}\n\n`,
  );
}

// log.info / log.warn / log.step, wrapped the same way.
function guidedLog(message, kind) {
  const glyph = {
    info: styleText("blue", S_INFO),
    warn: styleText("yellow", S_WARN),
    step: styleText("green", S_STEP_SUBMIT),
  }[kind];
  process.stdout.write(`${styleText("gray", S_BAR)}\n${wrapGuided(message, `${glyph}  `, guidePrefix())}\n`);
}

// Greedy word wrap for the detail box. The text is plain ASCII prose, so
// length is width.
function wrapWords(text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// clack's select, plus a box above the options that explains the one under
// the cursor. A hint in parentheses has room for a few words; what each
// choice actually does to a project takes a paragraph. The box is as tall as
// the longest explanation, so moving the cursor never makes the prompt jump.
function selectWithDetails({ message, options, initialValue }) {
  const output = process.stdout;

  return new SelectPrompt({
    options,
    initialValue,
    output,
    render() {
      const head = `${styleText("gray", S_BAR)}\n${wrapTextWithPrefix(
        output,
        message,
        `${symbolBar(this.state)}  `,
        `${symbol(this.state)}  `,
      )}\n`;
      const current = this.options[this.cursor];

      if (this.state === "submit") {
        return `${head}${styleText("gray", S_BAR)}  ${styleText("dim", current.label)}`;
      }
      if (this.state === "cancel") {
        return `${head}${styleText("gray", S_BAR)}  ${styleText(["strikethrough", "dim"], current.label)}\n${styleText("gray", S_BAR)}`;
      }

      const guide = `${styleText("cyan", S_BAR)}  `;
      // "│  │ " in front of every line, and never past 80 columns.
      const width = Math.max(20, Math.min(getColumns(output), 80) - 6);
      const blocks = this.options.map((option) => wrapWords(option.details, width));
      const height = Math.max(...blocks.map((block) => block.length));
      const edge = (glyph) => styleText("gray", glyph);

      const box = [
        `${guide}${edge(S_BAR_START)} ${styleText("bold", current.label)}`,
        ...Array.from({ length: height }, (_, row) =>
          `${guide}${edge(S_BAR)} ${blocks[this.cursor][row] ?? ""}`.trimEnd(),
        ),
        `${guide}${edge(S_BAR_END)}`,
        guide.trimEnd(),
      ];

      const choices = this.options.map((option, index) =>
        index === this.cursor
          ? `${guide}${styleText("green", S_RADIO_ACTIVE)} ${option.label}`
          : `${guide}${styleText("dim", S_RADIO_INACTIVE)} ${styleText("dim", option.label)}`,
      );

      return `${head}${box.join("\n")}\n${choices.join("\n")}\n${formatInstructionFooter(
        SELECT_INSTRUCTIONS,
        true,
      ).join("\n")}\n`;
    },
  }).prompt();
}

// Asked once each, on a project being set up for the first time, after the
// environments. Says what the backlog is and exactly where it lands, because
// these are the things agent-sesh writes outside .agents/ and the pointers.
async function askDocsBacklog(spec, inspection) {
  const choice = await selectWithDetails({
    message: `Add a ${spec.kind} in ${spec.label}/?`,
    options: [
      {
        value: "yes",
        label: `\u{1F4CB} Yes — add ${spec.label}/`,
        details: describeDocsChoice(spec, inspection),
      },
      {
        value: "no",
        label: `➖ No — leave ${docsName}/ alone`,
        details:
          `Nothing is written to ${docsName}/. Add the ${spec.laterNoun} later with npx agent-sesh ` +
          `${spec.flag}, or choose it from the menu the next time you run agent-sesh.`,
      },
    ],
    initialValue: "yes",
  });

  return isCancel(choice) ? null : choice === "yes";
}

// Labels say what the user wants, not how it works. The common case — a new
// agent-sesh version, or an old layout to bring forward — is "update", and it
// asks nothing more: the same pointers, brought up to date, content kept.
// Update never writes to docs/; each docs backlog is its own menu entry, last
// so they never move the others, and only while there is something to add.
async function selectAction() {
  const planning = inspectDocsBacklog(planningSpec);
  const prompts = inspectDocsBacklog(promptsSpec);

  if (isHandoffPopulated()) {
    const upgrading = hasLegacyLayout();
    const updateLabel = upgrading ? "Upgrade" : "Update";
    const options = [
      {
        value: "update",
        label: upgrading ? "⏫ Upgrade to the new layout" : "⏫ Update",
        details: upgrading
          ? `Moves your old ${agentsDirName}/*.md files into ${handoffLabel}/ (${memoryDirName}/, ` +
            `${rulesDirName}/ and ${referencesDirName}/) and keeps everything you wrote: context.md ` +
            `becomes ${referencesDirName}/overview.md, and a copy of the old layout is saved in ` +
            `${archiveDirName}/. Your pointer files stay. Asks nothing else.`
          : `Brings this project up to date with agent-sesh v${VERSION}: missing files are ` +
            "recreated, templates you never edited and stock pointer files get the current " +
            "wording, and protection is re-applied. Anything you wrote is kept exactly as it " +
            "is. Asks nothing else.",
      },
      {
        value: "switch",
        label: "\u{1F504} Change pointer files",
        details:
          `Choose which root files point agents at the brain: ${pointerFileNames[0]} (read by ` +
          `most agents), ${pointerFileNames.slice(1).join(", ")}. Tick one to add it, untick ` +
          `one to retire it; a file you customised is backed up first. Everything ` +
          `${updateLabel} does happens too.`,
      },
      {
        value: "reinit",
        label: "\u{1F535} Start over",
        details:
          `Moves the whole current brain into a dated folder in ${handoffLabel}/${archiveDirName}/ ` +
          "and starts again from blank templates. Nothing is deleted, but agents stop " +
          "reading the old content. Your pointer files stay. You are asked to confirm.",
      },
    ];

    for (const [value, spec, inspection] of [
      ["planning", planningSpec, planning],
      ["prompts", promptsSpec, prompts],
    ]) {
      if (canOfferDocsBacklog(spec, inspection)) {
        options.push({
          value,
          label: `\u{1F4CB} Add a ${spec.kind}`,
          details: `${describeDocsChoice(spec, inspection)} Everything ${updateLabel} does happens too.`,
        });
      }
    }

    const choice = await selectWithDetails({
      message: upgrading
        ? "This project's brain uses an older agent-sesh layout. What do you want to do?"
        : "This project already has a brain. What do you want to do?",
      options,
      initialValue: "update",
    });

    if (isCancel(choice)) return null;
    if (choice === "reinit") return { action: "reinit" };

    const docs = { planning: choice === "planning", prompts: choice === "prompts" };

    // A brain with no pointer at all has nothing to keep, so it is asked.
    const present = presentEnvironments();
    if (choice !== "switch" && present.length > 0) {
      return { action: "setup", environments: present, ...docs };
    }

    const environments = await chooseEnvironments(
      present.length
        ? "Which environments should have a pointer file?"
        : "Which environments do you want to set up?",
    );
    if (environments === null) return null;
    return { action: "setup", environments, ...docs };
  }

  // A project being set up for the first time.
  const environments = await chooseEnvironments(
    presentEnvironments().length
      ? "Which environments should have a pointer file?"
      : "Which environments do you want to set up?",
  );
  if (environments === null) return null;

  const docs = { planning: false, prompts: false };
  for (const [key, spec, inspection] of [
    ["planning", planningSpec, planning],
    ["prompts", promptsSpec, prompts],
  ]) {
    if (canOfferDocsBacklog(spec, inspection)) {
      docs[key] = await askDocsBacklog(spec, inspection);
      if (docs[key] === null) return null;
    }
  }

  return { action: "setup", environments, ...docs };
}

async function confirmReinit() {
  const proceed = await confirm({
    message: `Proceed? The active brain moves into ${handoffLabel}/${archiveDirName}/ and is replaced with fresh templates. Nothing outside ${handoffLabel}/ is touched, including ${skillsDirName}/.`,
    initialValue: true,
  });
  return isCancel(proceed) ? null : proceed;
}

function bail(message) {
  if (interactive) {
    cancel(message);
  } else {
    console.log(`${grey(`[agent-sesh v${VERSION}]`)} ${message}`);
  }
  process.exit(130);
}

// Each line has to fit the note box on its own. clack wraps on width but does
// not indent the continuation, so an overlong step folds back to the left
// margin and stops reading as a numbered list. Keep every line short.
function nextSteps(fileNames, { planning = false, prompts = false } = {}) {
  const tags = fileNames.map((name) => `@${name}`);
  const others = tags.slice(1);
  const alternatives =
    others.length === 0
      ? ""
      : others.length === 1
        ? ` ${dim(`(or ${others[0]})`)}`
        : ` ${dim(`(or ${others[0]} +${others.length - 1} more)`)}`;

  const steps = [
    `${cyan("1")}  Start your AI session with ${bold(tags[0])}${alternatives}`,
    `${cyan("2")}  Fill in ${bold(`${handoffLabel}/${referencesDirName}/overview.md`)}`,
    `${cyan("3")}  Keep ${bold(`${handoffLabel}/${memoryDirName}/`)} current as you work`,
    `${cyan("4")}  Ask the AI to update ${bold(`${handoffLabel}/`)} before you finish`,
  ];
  if (planning) {
    steps.push(`${cyan(String(steps.length + 1))}  Track ideas, bugs and human actions in ${bold(`${planningLabel}/`)}`);
  }
  if (prompts) {
    steps.push(`${cyan(String(steps.length + 1))}  Store ready-to-run prompt packs in ${bold(`${promptsLabel}/`)}`);
  }
  return steps.join("\n");
}

// The full registry, grouped by the pointer file each agent reads. This is
// the answer to "does agent-sesh support my agent?" — and the same list
// `npx skills` installs to, so the two tools can be checked against each other.
function describeAgents() {
  const detected = detectedAgents();
  const visible = agentRegistry.filter((agent) => !agent.hidden);
  const lines = [
    `${bold("agent-sesh")} ${grey(`v${VERSION}`)} — ${visible.length} supported agents, mirrored from vercel-labs/skills`,
    "",
  ];

  for (const env of pointerEnvironments) {
    const agents = agentsForEnvironment(env).sort((a, b) => a.name.localeCompare(b.name));
    const blurb =
      env.id === defaultEnvironment.id
        ? "the open standard — the pointer for every agent without a file of its own"
        : env.summary;
    lines.push(`${bold(env.fileName)}  ${grey(env.flag)}  ${dim(blurb)}`);

    const width = Math.max(...agents.map((agent) => agent.name.length));
    for (const agent of agents) {
      const mark = detected.includes(agent) ? green("  detected") : "";
      lines.push(`  ${agent.name.padEnd(width)}   ${dim(`${agent.skillsDir}/`)}${mark}`);
    }
    lines.push("");
  }

  lines.push(
    `The right-hand column is where ${bold("npx skills add")} installs for that agent.`,
    `agent-sesh never writes there; it only reports what is installed.`,
  );

  return lines.join("\n");
}

// ── main ──────────────────────────────────────────────────────────

const HELP_TEXT = [
  `${bold("agent-sesh")} ${grey(`v${VERSION}`)} — stateful AI coding sessions`,
  "",
  bold("Usage"),
  "  npx agent-sesh [options]",
  "",
  `${bold("Environments")}  ${grey("flags combine: --uni --claude writes both pointer files")}`,
  ...pointerEnvironments.map((env) => {
    const detail =
      env.id === defaultEnvironment.id
        ? `${env.label} — ${env.fileName} (Codex, Cursor, Copilot, OpenCode…)`
        : `${env.label} — ${env.fileName}`;
    return `  ${env.flag.padEnd(15)} ${detail}`;
  }),
  "",
  `${bold("Docs")}  ${grey("the docs route \u2014 planning + prompts; flags combine")}`,
  `  ${PLANNING_FLAG.padEnd(15)} Also add a planning backlog in ${planningLabel}/: README.md (the`,
  "                  workflow agents follow), ideas.md, bugs.md, human-todo.md and",
  `                  archive/. Creates ${docsName}/ if it is missing. Only adds files:`,
  "                  anything already there is kept as it is.",
  `  ${PROMPTS_FLAG.padEnd(15)} Also add a prompt library in ${promptsLabel}/: README.md (the`,
  "                  workflow agents follow) and archive/. Pack folders are yours to add.",
  `  ${DOCS_FLAG.padEnd(15)} Also add both: ${planningLabel}/ and ${promptsLabel}/.`,
  "                  On its own, a docs flag keeps the pointer files you have.",
  "",
  bold("Other"),
  "  --agents        List every supported agent and the pointer file it reads",
  "  -v, --version   Print the version and exit",
  "  -h, --help      Show this help",
  "",
  `${bold("Run with no options")} for the interactive setup.`,
  "",
].join("\n");

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP_TEXT);
    return;
  }

  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }

  if (args.includes("--agents")) {
    console.log(describeAgents());
    return;
  }

  const knownFlags = [
    ...pointerEnvironments.map((env) => env.flag),
    PLANNING_FLAG,
    PROMPTS_FLAG,
    DOCS_FLAG,
  ];
  const unknown = args.filter((arg) => !knownFlags.includes(arg));

  if (unknown.length > 0) {
    console.error(`\n  ✖  Unrecognised argument: ${unknown.join(" ")}\n`);
    console.error(
      `  ℹ  Usage: npx agent-sesh [${knownFlags.join(" | ")} | --agents | --version | --help]\n`,
    );
    process.exit(1);
  }

  const flagged = pointerEnvironments.filter((env) => args.includes(env.flag));
  const docsFlagged = args.includes(DOCS_FLAG);
  const planningFlagged = docsFlagged || args.includes(PLANNING_FLAG);
  const promptsFlagged = docsFlagged || args.includes(PROMPTS_FLAG);

  // isTTY is a predicate taking a stream, not a boolean. Treating it as a
  // boolean made this check dead code, so a non-interactive run rendered a
  // prompt into a stream nobody was reading, created nothing, and exited 0.
  // Any flag, a docs flag included, means no questions.
  const hasTTY = isTTY(process.stdin) && isTTY(process.stdout);
  interactive = args.length === 0 && hasTTY;

  const tag = grey(`[agent-sesh v${VERSION}]`);
  const describeEnvironments = (envs) =>
    joinNames(envs.map((env) => `${env.label} (${env.fileName})`));

  let selected = null;
  let reinit = false;
  // Decided here, and nowhere else: a run writes to docs/ only when it was
  // asked to, by the flag or by an answer.
  let wantPlanning = planningFlagged;
  let wantPrompts = promptsFlagged;
  const andDocs =
    `${planningFlagged ? ` and a planning backlog in ${planningLabel}/` : ""}` +
    `${promptsFlagged ? ` and a prompt library in ${promptsLabel}/` : ""}`;

  if (flagged.length > 0) {
    selected = flagged;
    console.log(`${tag} Setting up ${describeEnvironments(selected)}${andDocs}…`);
  } else if (planningFlagged || promptsFlagged) {
    // A docs flag on its own says nothing about pointers, so the ones already
    // here stay as they are. The no-flag default would retire every pointer
    // but AGENTS.md, which is no part of adding a docs backlog.
    const present = presentEnvironments();
    selected = present.length ? present : [defaultEnvironment];
    const requested = [
      ...(planningFlagged ? [`a planning backlog in ${planningLabel}/`] : []),
      ...(promptsFlagged ? [`a prompt library in ${promptsLabel}/`] : []),
    ];
    console.log(
      present.length
        ? `${tag} Adding ${joinNames(requested)}, keeping ${describeEnvironments(selected)}…`
        : `${tag} Setting up ${describeEnvironments(selected)}${andDocs}…`,
    );
  } else if (!hasTTY) {
    selected = [defaultEnvironment];
    const otherFlags = pointerEnvironments.slice(1).map((env) => env.flag);
    console.log(
      `${tag} No interactive terminal detected — defaulting to ${describeEnvironments(selected)}. ` +
        `Pass ${joinNames(otherFlags)} for other agents; flags combine.`,
    );
  } else {
    intro(`${bold("\u{1F9E0} agent-sesh")}  ${grey(`v${VERSION}`)}`);
    section(describeWorkspace(), "Workspace");
    const choice = await selectAction();
    if (choice === null) bail("Cancelled.");
    if (choice.action === "reinit") reinit = true;
    else {
      selected = choice.environments;
      wantPlanning = choice.planning;
      wantPrompts = choice.prompts;
    }
  }

  const warnings = [];
  const infoNotes = [];
  let archivedBrain = null;

  if (reinit) {
    // A brain reset changes .agents/handoff/, not the root instructions: every
    // pointer already here stays. Only a project with none at all is asked.
    selected = presentEnvironments();
    if (selected.length === 0) {
      selected = await chooseEnvironments("Which environments do you want to set up?");
      if (selected === null) bail("Cancelled.");
    }

    // Read-only, and it throws for a pointer that is not a regular file or
    // cannot be read — better before the confirmation than after the archive.
    readPointerFiles();

    const proceed = await confirmReinit();
    if (proceed === null) bail("Cancelled.");

    if (!proceed) {
      guidedOutro(`${yellow("Reinit cancelled.")} Nothing was changed.`);
      return;
    }

    archivedBrain = archiveAndReinitializeAgentsDirectory();
    guidedLog(
      `Archived ${bold(String(archivedBrain.itemCount))} active item(s) as ${bold(`${archiveDirName}/${archivedBrain.name}/`)}`,
      "step",
    );
  }

  // Counted before and after, so the summary's "preserved" is a measurement
  // rather than a promise.
  const skillsBefore = discoverSkills();

  // Every question is asked before anything is written, so the run is
  // "answer, then watch it work" rather than being interrupted afterwards.
  const repositoryWarning = await ensureGitRepository();

  const progress = interactive ? spinner() : null;
  if (progress) progress.start("Building the project brain");

  let created;
  let existing;
  let updated;
  let total;
  let pointers;
  let protection;
  let hooks;
  let migration = archivedBrain ? archivedBrain.migration : null;
  let planning = null;
  let prompts = null;

  try {
    // Both writes happen here, after every question has been asked. The reinit
    // path above already migrated, so this call is a no-op in that case.
    if (!migration) migration = migrateToHandoffLayout();
    if (migration) warnings.push(...migration.warnings);

    ({ created, existing, updated, total } = ensureAgentsDirectory());
    warnings.push(...migrateRootBackups());

    pointers = reconcilePointers(selected, { keepExisting: Boolean(archivedBrain) });
    protection = selected.map((env) => ({ env, status: protectFile(pointerPath(env)) }));

    // Also when nothing was backed up this run: an older README in an
    // existing folder gains the fixed-layout sentence.
    if (backupWasWritten || isDirectory(path.join(handoffTarget, backupDirName))) {
      ensureBackupReadme();
    }

    // After the brain and the pointers, so a backlog that cannot be added
    // never stands in the way of the rest. The guard opens each docs folder
    // this run asked for, and no other.
    if (wantPlanning) {
      planningInScope = true;
      planning = addDocsBacklog(planningSpec);
    }
    if (wantPrompts) {
      promptsInScope = true;
      prompts = addDocsBacklog(promptsSpec);
    }

    hooks = installGitHooks();
  } catch (err) {
    if (progress) progress.stop("Setup failed", 1);
    throw err;
  }

  if (progress) progress.stop(`Project brain ready in ${bold(`${handoffLabel}/`)}`);

  if (repositoryWarning) warnings.push(repositoryWarning);
  warnings.push(...hooks.warnings);
  infoNotes.push(...hooks.notes);

  if (planning) {
    infoNotes.push(...planning.notes);
    warnings.push(...planning.warnings);
  }
  if (prompts) {
    infoNotes.push(...prompts.notes);
    warnings.push(...prompts.warnings);
  }

  const fileNames = selected.map((env) => env.fileName);

  for (const { kept, retired, backupName } of pointers.conflicts) {
    infoNotes.push(
      [
        `Both ${kept.fileName} and ${retired.fileName} had custom content.`,
        `Kept ${bold(kept.fileName)} unchanged; ${retired.fileName} was saved as ${bold(backupName)}.`,
      ].join("\n"),
    );
  }

  if (pointers.divergent.length > 0) {
    const names = joinNames([
      pointers.source.fileName,
      ...pointers.divergent.map((env) => env.fileName),
    ]);
    infoNotes.push(
      [
        `${names} are all customised, and they differ.`,
        "All were kept as they are — check that they agree.",
      ].join("\n"),
    );
  }

  const unprotected = protection.filter((entry) => entry.status !== "read-only");

  const summaryRows = [
    [`${handoffLabel}/`, getAgentsDirectoryStatus(created, existing, total, updated)],
    ...(planning ? [[`${planningLabel}/`, getDocsStatus(planningSpec, planning)]] : []),
    ...(prompts ? [[`${promptsLabel}/`, getDocsStatus(promptsSpec, prompts)]] : []),
    ...pointers.results.map(({ env, status }) => [env.fileName, getAgentsFileStatus(status)]),
    [
      "protection",
      unprotected.length === 0
        ? green("read-only")
        : yellow(unprotected.map((entry) => `${entry.env.fileName}: ${entry.status}`).join(", ")),
    ],
    [
      "git hooks",
      hooks.installed.length
        ? green(hooks.installed.join(", "))
        : dim("not installed"),
    ],
  ];

  if (skillsBefore.skills.length > 0 || skillsBefore.broken.length > 0) {
    const skillsAfter = discoverSkills();
    const before = skillsBefore.skills.length;
    const after = skillsAfter.skills.length;
    summaryRows.push([
      "skills",
      before === after
        ? green(`${after} preserved`)
        : yellow(`${before} before, ${after} after — please report this`),
    ]);
  }

  if (migration && migration.moved > 0) {
    summaryRows.push([
      "migrated",
      `${migration.moved} item(s) moved in`,
    ]);
    // Short lines: clack prints a note as-is, so anything past the terminal
    // width soft-wraps mid-path.
    const migrationNote = [
      `Moved the existing project brain into ${bold(`${handoffLabel}/`)},`,
      `sorted into ${memoryDirName}/, ${rulesDirName}/ and ${referencesDirName}/.`,
    ];

    // Only the flat migration takes a snapshot. Folding an interim layout
    // forward never leaves handoff/, so there is nothing to point at.
    if (migration.snapshot) {
      migrationNote.push(
        "A copy of the previous layout is in",
        `  ${bold(migration.snapshot.relativePath)}`,
        `Everything else in ${agentsDirName}/ was left alone.`,
      );

      if (migration.customReadme) {
        migrationNote.push(
          `Your customised ${agentsDirName}/README.md is in that copy; the live`,
          "README now describes the new layout. Re-apply what you still want.",
        );
      }
    }

    infoNotes.push(migrationNote.join("\n"));
  }

  if (archivedBrain) {
    summaryRows.push([
      "archive",
      `${archiveDirName}/${archivedBrain.name}/ (${archivedBrain.pathCount} paths)`,
    ]);
  }

  // Migrating rewrites the pointer because every path inside it moved. A user
  // who had customised theirs would otherwise just see it replaced, with the
  // reason left implicit and their own wording only in a backup file.
  const rewritten = pointers.results.filter(({ status }) => isBackupStatus(status));
  if (migration && migration.moved > 0 && rewritten.length > 0) {
    for (const { env, status } of rewritten) {
      infoNotes.push(
        [
          `${env.fileName} had custom content and was rewritten:`,
          `the paths inside it moved into ${handoffLabel}/.`,
          `Your version is kept as ${bold(status)} — re-apply what you still want.`,
        ].join("\n"),
      );
    }
  }

  for (const { env, backupName } of pointers.backups) {
    summaryRows.push([
      "backup",
      `${backupDirName}/${backupSubdirName(env.fileName)}/${backupName}`,
    ]);
  }

  // A pointer that left without a backup row still left; say so.
  for (const { env, outcome } of pointers.retired) {
    if (outcome.action === "discarded") {
      summaryRows.push(["retired", `${env.fileName} ${dim("(unmodified template, removed)")}`]);
    } else if (outcome.action === "already-backed-up") {
      summaryRows.push(["retired", `${env.fileName} ${dim("(identical backup exists, removed)")}`]);
    } else if (outcome.action === "kept") {
      summaryRows.push(["retired", `${env.fileName} ${yellow("left in place (could not be read)")}`]);
    }
  }

  // One line, and it has to fit: three or more names are counted instead of
  // listed — the summary rows above already name each one.
  const pointerSummary =
    fileNames.length === 1
      ? `${bold(fileNames[0])} now points agents at ${handoffLabel}/`
      : fileNames.length === 2
        ? `${bold(joinNames(fileNames))} now point agents at ${handoffLabel}/`
        : `${bold(`${fileNames.length} pointer files`)} now point agents at ${handoffLabel}/`;

  if (interactive) {
    section(alignRows(summaryRows), "Summary");

    for (const message of infoNotes) {
      guidedLog(message, "info");
    }

    for (const message of warnings) {
      guidedLog(message, "warn");
    }

    section(
      nextSteps(fileNames, {
        planning: Boolean(planning && !planning.inspection.blocked),
        prompts: Boolean(prompts && !prompts.inspection.blocked),
      }),
      "Next steps",
    );
    guidedOutro(`${green("Done")} — ${pointerSummary}`);
  } else {
    console.log(`${tag} Project brain ready ✅`);
    console.log("");
    console.log(alignRows(summaryRows.map(([k, v]) => [`  ${k}`, v])));

    for (const message of [...infoNotes, ...warnings]) {
      console.log("");
      console.log(message);
    }

    console.log("");
    console.log(`  ${pointerSummary}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    restoreCursor();
    console.error(`\n  ✖  ${err.message}\n`);
    process.exit(1);
  });
} else {
  // For the test suite. The CLI is the product; these are the seams it checks.
  module.exports = {
    agentRegistry,
    pointerEnvironments,
    canonicalSkillsDir,
    skillsLockFileName,
    isOwnedPath,
    parseSkillFrontmatter,
    discoverSkills,
    detectedAgents,
    isDefaultTemplate,
    getTemplateContent,
    legacyPointerTemplates,
    legacyLayoutMap,
    interimLayoutMap,
    agentFiles,
    agentFileBodies,
    handoffFileNotice,
    legacyHandoffReadmes,
    legacyArchiveReadme,
    planningFiles,
    planningLabel,
    promptsFiles,
    promptsLabel,
  };
}
