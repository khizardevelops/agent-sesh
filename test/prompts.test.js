"use strict";

// The prompt library in docs/prompts/: the second half of the docs route,
// written with the same machinery as the planning backlog. agent-sesh adds
// only the workflow README and the archive shelf; the packs are the user's.
// The promises mirror planning's: docs/ is written to only in a run that
// asked for it, and only ever added to, whatever a pack folder holds.

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const h = require("./helpers");

after(h.cleanup);

const ours = Object.keys(h.cli.promptsFiles);
const prompts = (dir, ...rest) => path.join(dir, "docs", "prompts", ...rest);
const docsView = (dir) =>
  new Map([...h.snapshot(dir)].filter(([relative]) => /^docs(\/|$)/i.test(relative)));

// Every path under docs/ that existed before is still there, byte for byte.
function assertNothingOfYoursChanged(before, afterSnap, label) {
  const changed = [...before].filter(([k, v]) => afterSnap.get(k) !== v).map(([k]) => k);
  assert.deepEqual(changed, [], `${label}: changed or removed ${JSON.stringify(changed)}`);
}

function assertTemplates(dir, relativePaths) {
  for (const relative of relativePaths) {
    assert.equal(h.read(prompts(dir, ...relative.split("/"))), h.cli.promptsFiles[relative], relative);
  }
}

// A prompt library someone built by hand: a numbered pack with shared
// context, a single-prompt pack, and a README of their own.
function customSetup(dir) {
  const files = {
    "README.md": "# Our prompts\n\nPack folders below are ours. sentinel-readme\n",
    "inception/README.md": "# Inception pack\n\nsentinel-pack-readme\n",
    "inception/00-context.md": "# Shared context\n\nsentinel-context\n",
    "inception/01-mvp-prompt.md": "# Phase 1\n\nsentinel-phase\n",
    "solo/prompt.md": "A single prompt. sentinel-solo\n",
  };
  for (const [relative, content] of Object.entries(files)) {
    h.write(prompts(dir, ...relative.split("/")), content);
  }
  return files;
}

describe("--prompts, by docs/ state", () => {
  test("no docs/ folder: docs/prompts/ is created with its two files and nothing else", () => {
    const dir = h.makeProject();
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Setting up Universal \(AGENTS\.md\) and a prompt library in docs\/prompts\//);
    assert.match(r.out, /docs\/prompts\/\s+2 files created/);
    assert.deepEqual(fs.readdirSync(path.join(dir, "docs")), ["prompts"]);
    assert.deepEqual(fs.readdirSync(prompts(dir)).sort(), ["README.md", "archive"]);
    assert.deepEqual(fs.readdirSync(prompts(dir, "archive")).sort(), ["README.md"]);
    assertTemplates(dir, ours);
    // The library is the user's to edit: no protection, unlike the pointers.
    for (const relative of ours) assert.equal(h.mode(prompts(dir, ...relative.split("/"))) & 0o200, 0o200, relative);
    assert.ok(h.exists(h.handoff(dir, "README.md")), "the brain is set up in the same run");
    assert.ok(!h.exists(path.join(dir, "docs", "planning")), "--prompts alone adds no planning backlog");
  });

  test("docs/ exists: prompts/ is added inside it and nothing else in docs/ changes", () => {
    const dir = h.makeProject();
    h.write(path.join(dir, "docs", "README.md"), "# Our docs\n");
    h.write(path.join(dir, "docs", "guide", "setup.md"), "# Setup\n");
    const before = docsView(dir);

    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts\/\s+2 files created/);
    assertNothingOfYoursChanged(before, docsView(dir), "existing docs/");
    assertTemplates(dir, ours);
    const added = [...docsView(dir).keys()].filter((k) => !before.has(k));
    assert.deepEqual(added.sort(), ["docs/prompts/", "docs/prompts/README.md", "docs/prompts/archive/", "docs/prompts/archive/README.md"]);
  });

  test("docs/prompts/ exists but is empty: the two files go in it", () => {
    const dir = h.makeProject();
    fs.mkdirSync(prompts(dir), { recursive: true });
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts\/\s+2 files created/);
    assertTemplates(dir, ours);
  });

  test("agent-sesh's README filled in and the archive deleted: the gap is refilled, the rest is kept", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--prompts"]).code, 0);
    h.write(prompts(dir, "README.md"), "# Prompts\n\nour workflow sentinel\n");
    fs.rmSync(prompts(dir, "archive"), { recursive: true });
    const before = docsView(dir);

    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts\/\s+ready \(1 created, 1 existing\)/);
    assertNothingOfYoursChanged(before, docsView(dir), "filled library");
    assert.equal(h.read(prompts(dir, "README.md")), "# Prompts\n\nour workflow sentinel\n");
    assertTemplates(dir, ["archive/README.md"]);
    assert.match(r.out, /already had 1 of these files[\s\S]*\n  README\.md\n/);
  });

  test("a library built by hand: every pack stays, ours are only added beside them", () => {
    const dir = h.makeProject();
    const theirs = customSetup(dir);
    const before = docsView(dir);

    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assertNothingOfYoursChanged(before, docsView(dir), "custom library");
    for (const [relative, content] of Object.entries(theirs)) {
      assert.equal(h.read(prompts(dir, ...relative.split("/"))), content, relative);
    }
    // Nothing archived, moved or renamed out of the way.
    assert.ok(!fs.readdirSync(prompts(dir)).some((name) => /agent-sesh|\.bak|OLD_/i.test(name)));
    assertTemplates(dir, ["archive/README.md"]);
    assert.match(r.out, /docs\/prompts\/\s+ready \(1 created, 1 existing\)/);
    assert.match(r.out, /already had 1 of these files\. They were kept\nexactly as they are, and agent-sesh's versions were not written:\n  README\.md\n/);
    assert.match(r.out, /run npx agent-sesh --prompts in an empty folder/);
  });

  test("a complete library that already uses both names: nothing is written", () => {
    const dir = h.makeProject();
    for (const relative of ours) h.write(prompts(dir, ...relative.split("/")), `# mine ${relative}\n`);
    const before = docsView(dir);

    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    h.assertSameMap(assert, docsView(dir), before, "all names taken");
    assert.match(r.out, /docs\/prompts\/\s+ready \(2 existing, 0 created\)/);
    assert.doesNotMatch(r.out, /already had/);
  });

  test("running --prompts twice changes nothing the second time", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--prompts"]).code, 0);
    const before = h.snapshot(dir);
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts\/\s+ready \(2 existing, 0 created\)/);
    h.assertSameMap(assert, h.snapshot(dir), before, "second --prompts run");
  });
});

describe("--prompts, when docs/ is in the way", () => {
  test("docs is a file: the library is skipped with a warning, the rest of the run completes", () => {
    const dir = h.makeProject();
    h.write(path.join(dir, "docs"), "not a folder\n");
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts\/\s+not added \(see below\)/);
    assert.match(r.out, /docs exists but is not a folder, so the prompt library was not added\./);
    assert.equal(h.read(path.join(dir, "docs")), "not a folder\n");
    assert.ok(h.exists(path.join(dir, "AGENTS.md")));
    assert.ok(h.exists(h.handoff(dir, "README.md")));
  });

  test("docs/prompts is a file: the same", () => {
    const dir = h.makeProject();
    h.write(prompts(dir), "a file\n");
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts exists but is not a folder/);
    assert.equal(h.read(prompts(dir)), "a file\n");
  });

  test("docs/prompts/archive is a file: the README is added, the archive one is not", () => {
    const dir = h.makeProject();
    h.write(prompts(dir, "archive"), "a file\n");
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /docs\/prompts\/\s+ready \(1 created, 0 existing\) · 1 not added/);
    assert.match(r.out, /1 prompt file\(s\) were not added:\n  docs\/prompts\/archive\/README\.md — docs\/prompts\/archive is not a folder/);
    assertTemplates(dir, ["README.md"]);
    assert.equal(h.read(prompts(dir, "archive")), "a file\n");
  });

  test("a dangling symlink in place of the README is never written through", { skip: h.skipWithoutSymlinks() }, () => {
    const dir = h.makeProject();
    fs.mkdirSync(prompts(dir), { recursive: true });
    const outside = path.join(dir, "outside-target.md");
    fs.symlinkSync(outside, prompts(dir, "README.md"));
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.ok(!h.exists(outside), "wrote through the symlink");
    assert.ok(fs.lstatSync(prompts(dir, "README.md")).isSymbolicLink());
    assert.match(r.out, /docs\/prompts\/\s+ready \(1 created, 1 existing\)/);
  });

  test("an existing Docs/ folder is used rather than a second docs/ beside it", (t) => {
    const probe = h.makeProject({ git: false, name: "probe" });
    fs.writeFileSync(path.join(probe, "a"), "");
    if (h.exists(path.join(probe, "A"))) {
      t.skip("case-insensitive filesystem: docs/ and Docs/ are one folder here");
      return;
    }

    const dir = h.makeProject();
    h.write(path.join(dir, "Docs", "index.md"), "# Docs\n");
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Docs\/prompts\/\s+2 files created/);
    assert.ok(!h.exists(path.join(dir, "docs")), "created docs/ beside Docs/");
  });
});

describe("docs/prompts/ is written to only when asked", () => {
  test("a run without --prompts never creates docs/prompts/, and leaves an existing one alone", () => {
    const fresh = h.makeProject();
    for (const action of [["--uni"], ["--claude", "--gemini"], ["--planning"], []]) {
      assert.equal(h.run(fresh, action).code, 0);
      assert.ok(!h.exists(prompts(fresh)), `${action.join(" ")} created docs/prompts/`);
    }

    // A library with a gap is not topped up unasked.
    const partial = h.makeProject();
    assert.equal(h.run(partial, ["--prompts"]).code, 0);
    fs.rmSync(prompts(partial, "archive"), { recursive: true });
    const before = docsView(partial);
    const r = h.run(partial, ["--uni"]);
    assert.equal(r.code, 0, r.out);
    h.assertSameMap(assert, docsView(partial), before, "--uni on a partial library");
    assert.doesNotMatch(r.out, /docs\/prompts/);
  });

  test("--prompts on its own keeps the pointers the project already has", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--claude", "--gemini"]).code, 0);
    const r = h.run(dir, ["--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Adding a prompt library in docs\/prompts\/, keeping Claude Code \(CLAUDE\.md\) and Gemini CLI \(GEMINI\.md\)/);
    assert.deepEqual(h.pointerNames.filter((name) => h.exists(path.join(dir, name))), ["CLAUDE.md", "GEMINI.md"]);
    assert.doesNotMatch(r.out, /retired/);
    assert.match(r.out, /docs\/prompts\/\s+2 files created/);
  });

  test("--prompts combines with environment flags", () => {
    const dir = h.makeProject();
    const r = h.run(dir, ["--claude", "--prompts"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Setting up Claude Code \(CLAUDE\.md\) and a prompt library in docs\/prompts\//);
    assert.deepEqual(h.pointerNames.filter((name) => h.exists(path.join(dir, name))), ["CLAUDE.md"]);
    assertTemplates(dir, ours);
  });

  test("--docs adds both halves of the docs route in one run", () => {
    const dir = h.makeProject();
    const r = h.run(dir, ["--docs"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /and a planning backlog in docs\/planning\/ and a prompt library in docs\/prompts\//);
    assert.match(r.out, /docs\/planning\/\s+7 files created/);
    assert.match(r.out, /docs\/prompts\/\s+2 files created/);
    for (const relative of Object.keys(h.cli.planningFiles)) {
      assert.equal(
        h.read(path.join(dir, "docs", "planning", ...relative.split("/"))),
        h.cli.planningFiles[relative],
        relative,
      );
    }
    assertTemplates(dir, ours);
  });

  test("--planning on its own adds no prompt library", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--planning"]).code, 0);
    assert.ok(!h.exists(prompts(dir)), "--planning created docs/prompts/");
  });

  test("the guard refuses docs/prompts/ unless the run asked for the library", () => {
    const dir = h.makeProject();
    const cases = [
      ["docs/prompts/README.md", {}],
      ["docs/prompts/archive/README.md", {}],
      ["docs/prompts/inception/01-prompt.md", {}],
      ["docs/prompts", {}],
    ];
    const verdicts = h.inProject(
      dir,
      `console.log(JSON.stringify(${JSON.stringify(cases)}.map(([p, o]) => cli.isOwnedPath(p, o))))`,
    );
    assert.deepEqual(verdicts, cases.map(() => false));
  });

  test("a --prompts run changes nothing outside its own paths and docs/prompts/", () => {
    const dir = h.makeProject();
    h.fixtureSkill(dir, ".agents/skills", "x");
    h.write(path.join(dir, "docs", "README.md"), "# docs\n");
    h.write(path.join(dir, "README.md"), "# project\n");
    const before = h.snapshot(dir);

    const r = h.run(dir, ["--uni", "--prompts"]);
    assert.equal(r.code, 0, r.out);
    const afterSnap = h.snapshot(dir);
    const touched = [...afterSnap].filter(([k, v]) => before.get(k) !== v).map(([k]) => k);
    const outside = touched.filter(
      (k) => !k.startsWith(".agents/handoff") && !k.startsWith("docs/prompts/") && !h.pointerNames.includes(k),
    );
    assert.deepEqual(outside, [], "paths changed outside agent-sesh's own");
    assert.deepEqual([...before].filter(([k]) => !afterSnap.has(k)).map(([k]) => k), [], "nothing removed");
  });
});

describe("the templates and the brain agree", () => {
  test("the handoff README tells agents about docs/prompts/", () => {
    const body = h.cli.agentFiles["README.md"];
    assert.match(body, /## Prompt Packs\n\nIf the project has `docs\/prompts\/`/);
    assert.match(body, /only run the prompt the human actually hands you/);
  });

  test("the prompts workflow states the pack rules an agent needs", () => {
    const body = h.cli.promptsFiles["README.md"];
    assert.match(body, /## What lives here\n/);
    assert.match(body, /00-context\.md/);
    assert.match(body, /Alphabetical is execution order/);
    assert.match(body, /Shared context is authoritative/);
    assert.match(body, /context wins/);
    assert.match(body, /Run only that prompt/);
    assert.match(body, /A prompt is frozen once run/);
    assert.match(body, /kebab-case/);
    assert.match(body, /## Finishing a pack\n/);
    assert.ok(h.cli.promptsFiles["archive/README.md"], "archived packs shelf");
  });
});

// ── the prompts ───────────────────────────────────────────────────

const skip = h.skipWithoutPython();

function assertFits(out, cols = 80) {
  const printed = out
    .split("\n")
    .filter((line) => /^[│◇└┌├]/.test(line))
    .filter((line) => !/[◻◼○●◆]|↑\/↓|Space:/.test(line));
  const longest = Math.max(0, ...printed.map((line) => [...line].length));
  assert.ok(longest <= cols, `a line is ${longest} columns wide:\n${printed.find((l) => [...l].length === longest)}`);
}

// Planning is asked first on a fresh project; decline it to reach the prompts
// question with nothing written yet — each half of the docs route is its own
// answer.
const PROMPTS_QUESTION =
  "wait:Which environments do you want to set up;send:enter;wait:Add a planning backlog in docs/planning/?;send:down;send:enter;wait:Add a prompt library in docs/prompts/?";

describe("setup question on a new project", { skip }, () => {
  test("no docs/: the box says docs/ will be created, and Enter adds the library (and no planning)", () => {
    const dir = h.makeProject();
    const r = h.pty(dir, `${PROMPTS_QUESTION};wait:There is no docs/;send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    assert.match(r.out, /┌ 📋 Yes — add docs\/prompts\/\n│  │ A library of ready-to-run prompt packs\./);
    assert.match(r.out, /There is no docs\/ folder yet, so agent-sesh\s+(│  │ )?creates it/);
    assert.match(r.out, /● 📋 Yes — add docs\/prompts\/\n│  ○ ➖ No — leave docs\/ alone/);
    assertTemplates(dir, ours);
    assert.ok(!h.exists(path.join(dir, "docs", "planning")), "declining planning still added it");
    assertFits(r.out);
  });

  test("docs/ exists: the row and the box say prompts/ goes inside it", () => {
    const dir = h.makeProject();
    h.write(path.join(dir, "docs", "intro.md"), "# Intro\n");
    const before = docsView(dir);
    const r = h.pty(dir, `${PROMPTS_QUESTION};wait:already exists;send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    assert.match(r.out, /Prompts\s+not set up yet · docs\/ exists/);
    assert.match(r.out.replace(/\n│  │ /g, " "), /docs\/ already exists, so prompts\/ is added inside it/);
    assertNothingOfYoursChanged(before, docsView(dir), "interactive, docs/ exists");
    assertTemplates(dir, ours);
  });

  test("a library built by hand: the box names what is added and what is kept", () => {
    const dir = h.makeProject();
    customSetup(dir);
    const before = docsView(dir);
    const r = h.pty(dir, `${PROMPTS_QUESTION};wait:only the missing files are added;send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    assert.match(r.out, /Prompts\s+docs\/prompts\/ · 1\/2 files · \+2 of your own/);
    const box = r.out.replace(/\n│  │ /g, " ");
    assert.match(box, /only the missing files are added: archive\/README\.md\./);
    assert.match(box, /Everything already there \(README\.md\) is kept exactly as it is: never overwritten, moved or archived\./);
    assertNothingOfYoursChanged(before, docsView(dir), "interactive custom library");
    assertFits(r.out);
  });

  test("No writes nothing to docs/prompts/; a complete library is not asked about at all", () => {
    const declined = h.makeProject();
    h.write(path.join(declined, "docs", "intro.md"), "# Intro\n");
    const before = docsView(declined);
    const r = h.pty(declined, `${PROMPTS_QUESTION};send:down;wait:Nothing is written to docs/;send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    h.assertSameMap(assert, docsView(declined), before, "declined");
    assert.doesNotMatch(r.out, /Store ready-to-run prompt packs/);

    const complete = h.makeProject();
    for (const relative of ours) h.write(prompts(complete, ...relative.split("/")), `# mine ${relative}\n`);
    const r2 = h.pty(
      complete,
      "wait:Which environments do you want to set up;send:enter;wait:Add a planning backlog;send:down;send:enter;wait:Done",
    );
    assert.equal(r2.exit, 0, r2.out);
    assert.doesNotMatch(r2.out, /Add a prompt library/);
    assert.match(r2.out, /Prompts\s+docs\/prompts\/ · 2 files/);
  });

  test("cancelling at the prompts question writes nothing, not even the planning backlog already accepted", () => {
    const dir = h.makeProject();
    const r = h.pty(
      dir,
      "wait:Which environments do you want to set up;send:enter;wait:Add a planning backlog;send:enter;wait:Add a prompt library;send:ctrlc",
    );
    assert.equal(r.exit, 130, r.out);
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n !== ".git"), []);
  });
});

describe("menu entry on an existing project", { skip }, () => {
  const MENU = "wait:What do you want to do";

  test("listed after planning; choosing it adds the library, keeps the pointers and asks nothing else", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--claude"]).code, 0);
    h.write(h.handoff(dir, "memory", "state.md"), "# State\n\nmine\n");

    const r = h.pty(dir, `${MENU};send:down;send:down;send:down;send:down;wait:Add a prompt library;send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    assert.match(r.out, /● 📋 Add a prompt library/);
    assert.match(r.out, /Everything Update does happens too\./);
    assert.doesNotMatch(r.out, /Which environments/);
    assert.deepEqual(h.pointerNames.filter((name) => h.exists(path.join(dir, name))), ["CLAUDE.md"]);
    assert.equal(h.read(h.handoff(dir, "memory", "state.md")), "# State\n\nmine\n");
    assertTemplates(dir, ours);
    assert.match(r.out, /docs\/prompts\/\s+2 files created/);
    assert.ok(!h.exists(path.join(dir, "docs", "planning")), "the menu entry also added planning");
    assertFits(r.out);
  });

  test("neither docs entry is offered once nothing is missing", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--uni", "--docs"]).code, 0);
    const r = h.pty(dir, `${MENU};send:ctrlc`);
    assert.equal(r.exit, 130, r.out);
    assert.doesNotMatch(r.out, /Add a planning backlog/);
    assert.doesNotMatch(r.out, /Add a prompt library/);
    assert.match(r.out, /Planning\s+docs\/planning\/ · 7 files/);
    assert.match(r.out, /Prompts\s+docs\/prompts\/ · 2 files/);
  });

  test("Update never writes to docs/prompts/, even with a library that has gaps", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--uni", "--docs"]).code, 0);
    fs.rmSync(prompts(dir, "archive"), { recursive: true });
    const before = docsView(dir);
    const r = h.pty(dir, `${MENU};send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    assert.match(r.out, /Prompts\s+docs\/prompts\/ · 1\/2 files/);
    h.assertSameMap(assert, docsView(dir), before, "Update");
  });

  test("Start over leaves docs/prompts/ exactly as it is", () => {
    const dir = h.makeProject();
    assert.equal(h.run(dir, ["--uni", "--docs"]).code, 0);
    h.write(prompts(dir, "README.md"), "# Prompts\n\n- keep me\n");
    const before = docsView(dir);
    const r = h.pty(dir, `${MENU};send:down;send:down;send:enter;wait:Proceed;send:enter;wait:Done`);
    assert.equal(r.exit, 0, r.out);
    h.assertSameMap(assert, docsView(dir), before, "Start over");
  });
});
