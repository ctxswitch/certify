(function () {
  "use strict";

  const PROMPT_URL_WBR =
    "https://<wbr>ctxswitch.github.io/<wbr>certify/<wbr>prompts/<wbr>agent-setup.md";

  const copyTimers = new WeakMap();

  function announceStatus(message) {
    let region = document.getElementById("sr-status");
    if (!region) {
      region = document.createElement("div");
      region.id = "sr-status";
      region.className = "sr-only";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      document.body.appendChild(region);
    }
    region.textContent = "";
    window.setTimeout(() => {
      region.textContent = message;
    }, 20);
  }

  function resetCopyButton(btn) {
    const existing = copyTimers.get(btn);
    if (existing) {
      window.clearTimeout(existing);
      copyTimers.delete(btn);
    }
    btn.classList.remove("copied", "copy-error");
    if (btn.dataset.copyIcon === "true") {
      const def = btn.dataset.defaultLabel || "Copy";
      btn.setAttribute("aria-label", def);
      btn.setAttribute("title", def);
      return;
    }
    const labelEl = btn.querySelector(".copy-label") || btn;
    if (btn.dataset.defaultLabel) labelEl.textContent = btn.dataset.defaultLabel;
  }

  function initMobileNav() {
    const toggle = document.getElementById("mobile-menu-toggle");
    const nav = document.getElementById("mobile-nav");
    if (!toggle || !nav) return;

    function setOpen(open) {
      nav.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
    }

    toggle.addEventListener("click", () => setOpen(nav.hidden));
    nav.addEventListener("click", (ev) => {
      if (ev.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !nav.hidden) {
        setOpen(false);
        toggle.focus();
      }
    });
  }

  function syncTablistState(tablist, activeTab) {
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    tabs.forEach((tab) => {
      const isActive = tab === activeTab;
      tab.classList.toggle("active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
      tab.setAttribute("tabindex", isActive ? "0" : "-1");
    });

    const panelId = activeTab.getAttribute("aria-controls");
    if (panelId && activeTab.id) {
      const panel = document.getElementById(panelId);
      if (panel) panel.setAttribute("aria-labelledby", activeTab.id);
    }
  }

  function initTablists() {
    document.querySelectorAll('[role="tablist"]').forEach((tablist) => {
      const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
      if (!tabs.length) return;

      const current = tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
      syncTablistState(tablist, current);

      tablist.addEventListener("keydown", (ev) => {
        const idx = tabs.indexOf(document.activeElement);
        if (idx === -1) return;

        let nextIdx = idx;
        if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
        else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (ev.key === "Home") nextIdx = 0;
        else if (ev.key === "End") nextIdx = tabs.length - 1;
        else return;

        ev.preventDefault();
        tabs[nextIdx].focus();
        tabs[nextIdx].click();
      });
    });
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (!ok) throw new Error("Copy failed");
  }

  function initCopyButtons() {
    document.addEventListener("click", async (ev) => {
      const btn = ev.target.closest(".copy-trigger");
      if (!btn) return;
      let text = btn.dataset.copyLiteral || "";
      if (!text && btn.dataset.copyTarget) {
        const el = document.getElementById(btn.dataset.copyTarget);
        if (el) {
          text = (el.textContent || "").trim();
          if (btn.dataset.stripPrefix === "true") text = text.replace(/^\$\s*/, "");
        }
      }
      if (!text) return;

      const isIconOnly = btn.dataset.copyIcon === "true";
      const labelEl = btn.querySelector(".copy-label") || btn;
      const original = btn.dataset.defaultLabel || labelEl.textContent;
      resetCopyButton(btn);

      try {
        await copyText(text);
        btn.classList.add("copied");
        if (isIconOnly) {
          btn.setAttribute("aria-label", "Copied to clipboard");
          btn.setAttribute("title", "Copied");
        } else {
          labelEl.textContent = "Copied";
        }
        announceStatus("Copied to clipboard.");
      } catch {
        btn.classList.add("copy-error");
        if (isIconOnly) {
          btn.setAttribute("aria-label", "Copy failed");
          btn.setAttribute("title", "Copy failed");
        } else {
          labelEl.textContent = "Copy failed";
        }
        announceStatus("Could not copy automatically.");
      }

      const timer = window.setTimeout(() => {
        btn.classList.remove("copied", "copy-error");
        if (isIconOnly) {
          btn.setAttribute("aria-label", original);
          btn.setAttribute("title", original);
        } else {
          labelEl.textContent = original;
        }
        copyTimers.delete(btn);
      }, 1800);
      copyTimers.set(btn, timer);
    });
  }

  function initHeroInstallTabs() {
    const tabs = document.querySelectorAll("[data-install-tab]");
    const hint = document.getElementById("hero-install-hint");
    const cmd = document.getElementById("hero-install-cmd");
    const copyBtn = document.querySelector('[data-copy-target="hero-install-cmd"]');
    const trustNote = document.getElementById("hero-trust-note");
    const previewToggle = document.getElementById("hero-preview-toggle");
    const previewDrawer = document.getElementById("hero-preview-drawer");
    if (!tabs.length || !hint || !cmd || !copyBtn) return;

    const states = {
      prompt: {
        hint: "Paste into Claude Code, Antigravity, Codex, Cursor, Gemini CLI, Copilot, or Grok Build:",
        html: `Set up Certify for me by running this and following the steps it prints: curl -fsSL <span class="code-strip-url">${PROMPT_URL_WBR}</span>`,
        stripPrefix: "false",
        label: "Copy prompt",
        trust: "Checks Node.js 18+ · Confirms scope first · Never edits app code",
        showPreview: true,
      },
      npx: {
        hint: "Install from your terminal via the Agent Skills CLI (auto-detects agents, adds lockfile tracking):",
        html: '<span class="code-strip-prefix">$</span>npx skills add ctxswitch/certify',
        stripPrefix: "true",
        label: "Copy command",
        trust: "Node.js 18+ · Zero runtime deps · Update anytime with npx skills update",
        showPreview: false,
      },
      submodule: {
        hint: "Pin a shared commit across your whole team with a Git submodule:",
        html: '<span class="code-strip-prefix">$</span>git submodule add https://github.com/ctxswitch/certify.git .tools/certify',
        stripPrefix: "true",
        label: "Copy command",
        trust: "Pin exact SHA in git · Point your agent at .tools/certify/skills/certify",
        showPreview: false,
      },
    };

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const key = tab.dataset.installTab;
        const cfg = states[key];
        if (!cfg) return;
        const tablist = tab.closest('[role="tablist"]');
        if (tablist) syncTablistState(tablist, tab);

        hint.textContent = cfg.hint;
        cmd.innerHTML = cfg.html;
        copyBtn.dataset.stripPrefix = cfg.stripPrefix;
        copyBtn.dataset.defaultLabel = cfg.label;
        resetCopyButton(copyBtn);
        if (trustNote) trustNote.textContent = cfg.trust;
        if (previewToggle) {
          previewToggle.hidden = !cfg.showPreview;
          previewToggle.setAttribute("aria-expanded", "false");
          previewToggle.textContent = "Inspect prompt ▾";
        }
        if (previewDrawer) previewDrawer.classList.remove("open");
      });
    });

    if (previewToggle && previewDrawer) {
      previewToggle.addEventListener("click", () => {
        const open = previewDrawer.classList.toggle("open");
        previewToggle.setAttribute("aria-expanded", String(open));
        previewToggle.textContent = open ? "Hide prompt ▴" : "Inspect prompt ▾";
      });
    }
  }

  function initInstallPageControls() {
    const termTabs = document.querySelectorAll("[data-term-tab]");
    const termCmd = document.getElementById("term-install-cmd");
    const termHint = document.getElementById("term-install-hint");
    const termCopyBtn = document.querySelector('[data-copy-target="term-install-cmd"]');

    if (termTabs.length && termCmd && termHint) {
      const states = {
        npx: {
          html: '<span class="code-strip-prefix">$</span>npx skills add ctxswitch/certify',
          hint: 'Auto-detects your coding agents, installs into your project or globally with <code>-g</code>, and tracks revisions in <code>skills-lock.json</code>. Update anytime with <code>npx skills update</code>.',
        },
        submodule: {
          html: '<span class="code-strip-prefix">$</span>git submodule add https://github.com/ctxswitch/certify.git .tools/certify',
          hint: 'Pins an exact Certify revision in your repository so every contributor shares the same test-audit rules. Copy or symlink <code>.tools/certify/skills/certify</code> into your agent skills folder.',
        },
      };

      termTabs.forEach((tab) => {
        tab.addEventListener("click", () => {
          const key = tab.dataset.termTab;
          const cfg = states[key];
          if (!cfg) return;
          const tablist = tab.closest('[role="tablist"]');
          if (tablist) syncTablistState(tablist, tab);
          termCmd.innerHTML = cfg.html;
          termHint.innerHTML = cfg.hint;
          if (termCopyBtn) resetCopyButton(termCopyBtn);
        });
      });
    }

    const previewBtn = document.getElementById("toggle-prompt-preview");
    const previewBox = document.getElementById("prompt-preview-box");
    if (previewBtn && previewBox) {
      previewBtn.addEventListener("click", () => {
        const open = previewBox.classList.toggle("open");
        previewBtn.setAttribute("aria-expanded", String(open));
        previewBtn.textContent = open
          ? "Hide agent-setup.md instructions ▴"
          : "Inspect exact instructions in agent-setup.md ▾";
      });
    }
  }

  function initAccordion() {
    const items = document.querySelectorAll("[data-accordion-item]");
    if (!items.length) return;

    items.forEach((item) => {
      const trigger = item.querySelector(".accordion-trigger");
      const body = item.querySelector(".accordion-body");
      const chevron = item.querySelector(".step-chevron");
      if (!trigger || !body) return;

      trigger.addEventListener("click", () => {
        const willOpen = !item.classList.contains("open");
        items.forEach((other) => {
          const oTrig = other.querySelector(".accordion-trigger");
          const oBody = other.querySelector(".accordion-body");
          const oChev = other.querySelector(".step-chevron");
          other.classList.remove("open");
          if (oTrig) oTrig.setAttribute("aria-expanded", "false");
          if (oBody) oBody.hidden = true;
          if (oChev) oChev.textContent = "+";
        });

        if (willOpen) {
          item.classList.add("open");
          trigger.setAttribute("aria-expanded", "true");
          body.hidden = false;
          if (chevron) chevron.textContent = "−";
        }
      });
    });
  }

  const COMMANDS = [
    {
      id: "init",
      group: "Setup",
      cmd: "/certify init",
      when: "Day one on a repository—discovers test suites across 13 languages, confirms canonical test and coverage commands, and commits .certify/config.json.",
      produces: ".certify/config.json & .certify/ledger.json",
      stageLabel: "Repository discovery · 3 suites configured",
      stageBadge: "Configured",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "$ certify discover --json" },
        { cls: "t-ok", text: "Detected Rust + TypeScript suites · 42 test files · 318 cases" },
        { cls: "t-dim", text: "  test_command:      cargo test --workspace" },
        { cls: "t-dim", text: "  coverage_command:  cargo llvm-cov --workspace --lcov --output-path coverage/lcov.info" },
        { cls: "t-dim", text: "  coverage_format:   lcov" },
        { cls: "t-ok", text: "Wrote .certify/config.json and .certify/ledger.json. Doctor: healthy." },
      ],
    },
    {
      id: "sync",
      group: "Setup",
      cmd: "/certify sync",
      when: "When new test suites, moved directories, or updated coverage commands appear—aligns .certify/config.json while preserving waivers.",
      produces: "Updated .certify/config.json",
      stageLabel: "Config sync · 1 suite added",
      stageBadge: "In sync",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "$ certify discover --json && certify doctor --json" },
        { cls: "t-warn", text: "New test suite detected: services/billing/tests/** (go)" },
        { cls: "t-ok", text: "Added suite 'billing' · preserved 2 existing waivers · 0 dead globs." },
      ],
    },
    {
      id: "doctor",
      group: "Setup",
      cmd: "/certify doctor",
      when: "Quick hygiene check for dead globs, missing test/coverage commands, unused waivers, orphaned ledger entries, and leftover run caches.",
      produces: "Deterministic health report",
      stageLabel: "Config & ledger hygiene",
      stageBadge: "Healthy",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "$ certify doctor" },
        { cls: "t-ok", text: "Healthy: 3 suites · 1 waiver · 2 open findings · 184 files scanned." },
        { cls: "t-dim", text: "Note: T4 is stale (tests/auth.test.ts changed since last audit)." },
      ],
    },
    {
      id: "review",
      group: "Evaluate",
      cmd: "/certify review",
      when: "After finishing a feature branch—reviews changed tests and new critical code paths in a fresh read-only context before opening a PR.",
      produces: "1–4 rating + diff findings in ledger",
      stageLabel: "Isolated diff review · branch feat/webhooks",
      stageBadge: "Rating 2/4",
      badgeKind: "warn",
      output: [
        { cls: "t-dim", text: "Rating: 2/4 | 0 P0, 2 P1, 1 P2, 0 P3 | fresh-subagent" },
        { cls: "t-dim", text: "  coverage 2/4 · assertions 2/4 · redundancy 4/4 · signal 3/4 · reliability 4/4" },
        { cls: "t-warn", text: "  T11 [P1] coverage    Missing test for invalid HMAC signature rejection (webhooks.rs:84-102)" },
        { cls: "t-warn", text: "  T12 [P1] assertions  test_dispatch only checks is_ok(), never verifies delivery record" },
        { cls: "t-dim", text: "  T13 [P2] signal      3 literal permutations hitting the same header parser branch" },
        { cls: "t-ok", text: "Next: /certify prune T13 -> /certify tighten T12 -> /certify cover T11" },
      ],
    },
    {
      id: "audit",
      group: "Evaluate",
      cmd: "/certify audit",
      when: "On an existing codebase or subsystem—runs the canonical coverage baseline, maps every test to its owned claim, and ranks gaps and bloat.",
      produces: "Claim inventory + 1–4 rating + phased plan",
      stageLabel: "Full suite audit · 42 test files · LCOV baseline",
      stageBadge: "Rating 2/4",
      badgeKind: "warn",
      output: [
        { cls: "t-dim", text: "Rating: 2/4 | 1 P0, 3 P1, 4 P2 | fresh-subagent | Lines 78.4% · Branches 64.1%" },
        { cls: "t-err", text: "  T1 [P0] coverage     Tenant isolation check untested on batch delete (api/runs.rs:142-168)" },
        { cls: "t-warn", text: "  T2 [P1] redundancy   9 tests spin up separate Postgres DBs for 1-line validation checks" },
        { cls: "t-warn", text: "  T3 [P1] reliability  billing_test.go leaks env vars & fails under go test -shuffle=on" },
        { cls: "t-warn", text: "  T4 [P1] assertions   auth_spec.ts mocks verifyToken() and asserts the mock return value" },
        { cls: "t-ok", text: "Phase 1: isolate T3 -> consolidate T2 -> prune (4 P2) -> tighten T4 | Phase 2: cover T1" },
      ],
    },
    {
      id: "prune",
      group: "Act",
      cmd: "/certify prune",
      when: "When audit flags exact duplicates, pedantic literal permutations, dependency-only checks, or zero-assertion smoke tests.",
      produces: "Smaller suite + mechanical zero-drop proof",
      stageLabel: "Coverage-gated prune · 2 batches",
      stageBadge: "0% regression",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "Removed 11 tests (6 pedantic, 3 exact duplicates, 2 dependency-only)" },
        { cls: "t-dim", text: "$ certify coverage compare .cache/certify/s1/baseline.lcov coverage/lcov.info" },
        { cls: "t-ok", text: "OK: 0 regressions across 68 files (lines 78.4% -> 78.4%, branches 64.1% -> 64.1%)" },
        { cls: "t-ok", text: "Survivor audit complete · Footprint: 318 -> 307 cases (-412 test LOC)" },
      ],
    },
    {
      id: "consolidate",
      group: "Act",
      cmd: "/certify consolidate",
      when: "When valid overlapping cases are fragmented across copy-pasted boilerplate or separate heavy fixtures like per-test databases.",
      produces: "Parameterized / shared-fixture tests + zero-drop proof",
      stageLabel: "Fixture consolidation · T2",
      stageBadge: "-72% runtime",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "Merged 9 single-assertion DB tests into 1 shared-DB contract table with named cases" },
        { cls: "t-dim", text: "$ certify coverage compare .cache/certify/s1/baseline.lcov coverage/lcov.info" },
        { cls: "t-ok", text: "OK: 0 regressions · Suite runtime 18.4s -> 5.1s · All 9 cases fail independently" },
      ],
    },
    {
      id: "tighten",
      group: "Act",
      cmd: "/certify tighten",
      when: "When existing tests pass vacuously (is_ok() / 200), test mocked outputs, or assert private helpers and internal call counts.",
      produces: "Observable contract assertions on flagged tests",
      stageLabel: "Assertion upgrade · T4, T12",
      stageBadge: "Verified",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "auth_spec.ts: removed verifyToken() mock; asserts real JWT expiry + 401 body" },
        { cls: "t-dim", text: "webhooks_test.rs: asserts persisted delivery row + retry_count == 1 (not just is_ok())" },
        { cls: "t-ok", text: "Coverage compare: OK (0 regressions, +14 newly executed lines in auth/jwt.ts)" },
      ],
    },
    {
      id: "isolate",
      group: "Act",
      cmd: "/certify isolate",
      when: "When tests leak shared mutable state, env vars, temp files, or hardcoded ports—or only pass in a specific execution order.",
      produces: "Self-contained tests verified solo, shuffled & in parallel",
      stageLabel: "Isolation fix · T3",
      stageBadge: "Shuffle + parallel OK",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "billing_test.go: replaced shared global cache + fixed :8080 port with per-test state & :0" },
        { cls: "t-dim", text: "$ go test -shuffle=on -parallel=8 ./billing/..." },
        { cls: "t-ok", text: "Solo, shuffled & parallel runs passed · Coverage compare: OK (0 regressions)" },
      ],
    },
    {
      id: "harden",
      group: "Act",
      cmd: "/certify harden",
      when: "When tests fail intermittently under load due to async races, unordered map/SQL assertions, unseeded randomness, or timing assumptions.",
      produces: "Deterministic tests verified across repeated stress runs",
      stageLabel: "Determinism fix · T7",
      stageBadge: "10/10 passes",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "worker_test.rs: replaced blind polling race with completion channel + sorted output check" },
        { cls: "t-dim", text: "$ cargo test worker_test -- --test-threads=8 (x10 runs)" },
        { cls: "t-ok", text: "10/10 stress runs passed · Coverage compare: OK (0 regressions)" },
      ],
    },
    {
      id: "cover",
      group: "Act",
      cmd: "/certify cover",
      when: "On a clean baseline after pruning—adds focused contract tests for critical uncovered functionality and proves the coverage gain.",
      produces: "Focused contract tests + verified coverage delta",
      stageLabel: "Critical gap closure · T1, T11",
      stageBadge: "+4.2% branches",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "Added cross-workspace batch delete denial test + invalid HMAC signature rejection test" },
        { cls: "t-dim", text: "$ certify coverage compare .cache/certify/s2/baseline.lcov coverage/lcov.info" },
        { cls: "t-ok", text: "OK: 0 regressions · Gains verified on api/runs.rs:142-168 and webhooks.rs:84-102" },
        { cls: "t-ok", text: "Closed T1, T11 in .certify/ledger.json." },
      ],
    },
    {
      id: "waive",
      group: "Act",
      cmd: "/certify waive",
      when: "When leaving a defensive path uncovered or keeping an intentional compatibility matrix is a deliberate team decision.",
      produces: "Scoped waiver in .certify/config.json",
      stageLabel: "Tracked exception · W2",
      stageBadge: "Recorded",
      badgeKind: "ok",
      output: [
        { cls: "t-dim", text: "Added waiver W2 to .certify/config.json (target: src/os/fallback.rs)" },
        { cls: "t-dim", text: '  reason: "Unreachable OS fault branch kept for defensive safety"' },
        { cls: "t-ok", text: "Marked T14 waived in .certify/ledger.json · Doctor: healthy." },
      ],
    },
  ];

  function initWorkbench() {
    const dock = document.getElementById("wb-dock");
    const inspector = document.getElementById("wb-inspector");
    const stage = document.getElementById("wb-stage");
    if (!dock || !inspector || !stage) return;

    const groups = ["Setup", "Evaluate", "Act"];
    let html = "";
    groups.forEach((g) => {
      const items = COMMANDS.filter((c) => c.group === g);
      html += `<div class="dock-group"><div class="dock-label">${g}</div><div class="dock-pills">`;
      items.forEach((c) => {
        html += `<button class="dock-btn" type="button" data-cmd-id="${c.id}">${c.id}</button>`;
      });
      html += `</div></div>`;
    });
    dock.innerHTML = html;

    function selectCommand(id) {
      const idx = Math.max(0, COMMANDS.findIndex((c) => c.id === id));
      const item = COMMANDS[idx];
      const prev = COMMANDS[(idx - 1 + COMMANDS.length) % COMMANDS.length];
      const next = COMMANDS[(idx + 1) % COMMANDS.length];

      dock.querySelectorAll(".dock-btn").forEach((b) => {
        const active = b.dataset.cmdId === item.id;
        b.classList.toggle("active", active);
        b.setAttribute("aria-current", active ? "true" : "false");
      });

      inspector.innerHTML = `
        <div class="wb-head">
          <h3 class="wb-name">${item.id}</h3>
          <span class="wb-phase">${item.group}</span>
        </div>
        <div class="wb-syntax-row">
          <code>${item.cmd}</code>
          <button class="quiet-copy copy-trigger" type="button" data-copy-literal="${item.cmd}" data-default-label="Copy">
            <span class="copy-label">Copy</span>
          </button>
        </div>
        <p class="wb-desc">${item.when}</p>
        <p class="wb-when"><strong>Produces:</strong> ${item.produces}</p>
        <div class="wb-nav">
          <button class="wb-nav-btn" type="button" data-cmd-id="${prev.id}">← ${prev.id}</button>
          <button class="wb-nav-btn" type="button" data-cmd-id="${next.id}">${next.id} →</button>
        </div>
      `;

      const badgeClass =
        item.badgeKind === "warn" ? "stage-badge-warn" : item.badgeKind === "err" ? "stage-badge-err" : "stage-badge-ok";
      const linesHtml = item.output
        .map((l) => `<span class="${l.cls}">${l.text.replace(/</g, "&lt;")}</span>`)
        .join("\n");

      stage.innerHTML = `
        <div class="stage-bar">
          <span>${item.stageLabel}</span>
          <span class="stage-badge ${badgeClass}">${item.stageBadge}</span>
        </div>
        <pre class="stage-output">${linesHtml}</pre>
      `;

      inspector.querySelectorAll("[data-cmd-id]").forEach((btn) => {
        btn.addEventListener("click", () => selectCommand(btn.dataset.cmdId));
      });
    }

    dock.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-cmd-id]");
      if (btn) selectCommand(btn.dataset.cmdId);
    });

    document.querySelectorAll("[data-jump-cmd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.jumpCmd;
        selectCommand(id);
        const section = document.getElementById("commands");
        if (section) section.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    selectCommand("audit");
  }

  document.addEventListener("DOMContentLoaded", () => {
    initMobileNav();
    initTablists();
    initCopyButtons();
    initHeroInstallTabs();
    initInstallPageControls();
    initAccordion();
    initWorkbench();
  });
})();
