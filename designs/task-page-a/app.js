// SPDX-License-Identifier: AGPL-3.0-only
/* Ops Astro task page, concept A: conversation first.
   A local demonstration: every change lives in this page's memory only. Nothing is saved, sent or published. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };
  var ic = function (name, cls) { return '<svg' + (cls ? ' class="' + cls + '"' : "") + ' aria-hidden="true"><use href="#i-' + name + '"/></svg>'; };
  var coarse = window.matchMedia && matchMedia("(pointer: coarse)").matches;

  /* ── Dates and durations. The demo's "today" is fixed so the story reads the same every day. ── */
  var TODAY = new Date(2026, 11, 10);
  var DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function fromIso(s) { var p = s.split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function fmtDate(s) {
    var d = fromIso(s);
    return DOW[d.getDay()] + " " + d.getDate() + " " + MON[d.getMonth()] + (d.getFullYear() !== TODAY.getFullYear() ? " " + d.getFullYear() : "");
  }
  function dayDiff(s) { return Math.round((fromIso(s) - TODAY) / 864e5); }
  function dueHint(s) {
    var n = dayDiff(s);
    if (n === 0) return "today";
    if (n === 1) return "tomorrow";
    if (n > 1) return "in " + n + " days";
    return n === -1 ? "1 day overdue" : -n + " days overdue";
  }
  /* An estimate in words, as Ops Astro says it: a day is eight hours. */
  function words(mins) {
    if (!mins) return "0m";
    if (mins % 480 === 0) return mins / 480 + "d";
    var h = Math.floor(mins / 60), m = mins % 60;
    return h === 0 ? m + "m" : m === 0 ? h + "h" : h + "h " + m + "m";
  }
  function parseDuration(text) {
    var t = String(text).trim().toLowerCase();
    if (!t) return null;
    if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t));
    var total = 0, found = false;
    t.replace(/(\d+(?:\.\d+)?)\s*(d|h|m)/g, function (_, n, unit) {
      found = true;
      total += parseFloat(n) * (unit === "d" ? 480 : unit === "h" ? 60 : 1);
    });
    total = Math.round(total);
    return found && total > 0 ? total : null;
  }

  /* ── The sample task ─────────────────────────────────────────────────── */
  var PEOPLE = {
    nm: { name: "Nathan Mulligan", short: "Nathan", initials: "NM" },
    ps: { name: "Priya Shah", short: "Priya", initials: "PS" },
    jo: { name: "Jess Okafor", short: "Jess", initials: "JO" },
    tr: { name: "Tom Reyes", short: "Tom", initials: "TR" },
    ai: { name: "AI agent", short: "Agent", agent: true },
    kl: { name: "Dr Kate Lim", short: "Dr Kate Lim", initials: "KL", client: true, org: "Meridian Dental" }
  };
  var TEAM = ["nm", "ps", "jo", "tr", "ai"];
  var STATUS = {
    needs_review: { label: "Needs review", tone: "warning" },
    active: { label: "Active", tone: "info" },
    waiting_on_client: { label: "Waiting on client", tone: "plain" },
    on_hold: { label: "On hold", tone: "hold" },
    complete: { label: "Complete", tone: "success" }
  };
  var OPTIONS = {
    client: ["Meridian Dental", "Apex Fitness Studio", "Harbour Physio", "Northside Legal", "Coastline Builders", "Saltbush Cafe"],
    project: ["Website Projects", "SEO Retainer", "Paid Ads", "Monthly Reporting", "Brand Refresh"],
    category: ["Admin", "Branding", "Content", "Dev & Integrations", "Paid Ads", "Reporting", "SEO", "Videography", "Website Edits"],
    stage: ["Awareness", "Trust", "Enquiries", "Sales", "Retention", "Advocacy", "Ops"],
    estimate: [15, 30, 60, 120, 240, 480, 960],
    tags: ["Urgent", "Landing page", "Compliance", "Copy", "Quick win"]
  };
  var LABEL = { status: "Status", assignee: "Assignee", client: "Client", due: "Due date", estimate: "Estimate", project: "Project", category: "Category", stage: "Stage", tags: "Tags", pageLink: "Page link", clientAccess: "Client access", adHoc: "Ad hoc" };

  var task = {
    title: "Rewrite the emergency page hero — the first line does no work",
    description: "The best-converting page opens on a sentence about the practice. Rewrite the first paragraph so it opens on the thing the reader came for — a broken tooth, a lost filling, pain that will not wait — and says when we can see them. Keep the same-day wording inside what Compliance & claims allows.",
    status: "needs_review", assignee: "nm", client: "Meridian Dental", due: "2026-12-12", estimate: 90,
    project: "Website Projects", category: "Content", stage: "Enquiries",
    tags: ["Emergency page", "Hero copy", "Q4 enquiries"], pageLink: "meridiandental.com.au/emergency",
    clientAccess: true, adHoc: false, tracked: 65
  };
  var subtasks = [
    { id: "s1", title: "Pull 14 days of emergency-page enquiries", done: true, who: "ai" },
    { id: "s2", title: "Draft the replacement opening", done: true, who: "ai" },
    { id: "s3", title: "Check the same-day claim with Compliance & claims", done: true, who: "ps" },
    { id: "s4", title: "Approve the rewritten hero (v2)", done: false, who: "nm", gate: true },
    { id: "s5", title: "Publish the line to the emergency page", done: false, who: "ai", publish: true },
    { id: "s6", title: "Check enquiries a fortnight after it goes live", done: false, who: "nm" }
  ];
  var gate = { state: "pending" };        /* pending · approved · changes */
  var agent = { phase: "gate" };          /* gate · publishing · published · revising */
  var ui = { filter: "all", showEarly: false, runOpen: false, evidenceOpen: false, changesOpen: false, changesDraft: "", audience: "internal", descEditing: false, propsOpen: false };
  var seq = 100;

  var NOW_TEXT = "Meridian Dental has been serving the Townsville community since 2009 with a full range of general and cosmetic dentistry.";
  var NEXT_TEXT = "Broken tooth, lost filling or pain that will not wait? We keep same-day emergency slots every weekday and we answer the phone until 7pm.";

  /* One timeline: people, the client and the agent, oldest first. */
  var feed = [
    { id: 1, day: "2026-12-07", time: "9:12 am", kind: "event", who: "nm", html: "created the task", early: true },
    { id: 2, day: "2026-12-07", time: "9:14 am", kind: "event", who: "nm", html: "set the due date to <b>Sat 12 Dec</b> and turned <b>client access</b> on", early: true },
    { id: 3, day: "2026-12-07", time: "9:24 am", kind: "time", who: "nm", mins: 10, note: "Set up the task and wrote the brief", early: true },
    { id: 4, day: "2026-12-08", time: "3:05 pm", kind: "time", who: "ps", mins: 15, note: "Pulled the enquiry numbers for the brief", early: true },
    { id: 5, day: "2026-12-09", time: "11:20 am", kind: "time", who: "nm", mins: 15, note: "Read the current hero with Priya" },
    { id: 6, day: "2026-12-09", time: "1:30 pm", kind: "event", icon: "check", who: "ps", html: "completed the subtask <b>Check the same-day claim with Compliance &amp; claims</b>" },
    { id: 7, day: "2026-12-09", time: "1:32 pm", kind: "time", who: "ps", mins: 25, note: "Compliance check on the same-day wording" },
    { id: 8, day: "2026-12-09", time: "2:14 pm", kind: "comment", audience: "internal", who: "ps", text: "Compliance is fine with “same-day emergency slots every weekday” as long as we don’t promise treatment on the day. Use that wording." },
    { id: 9, day: "2026-12-09", time: "4:40 pm", kind: "comment", audience: "client", who: "kl", owed: true, text: "Could the first line say we answer the phone until 7pm? Most of our emergency calls come in after work." },
    { id: 10, day: "2026-12-10", time: "8:05 am", kind: "run", who: "ai" },
    { id: 11, day: "2026-12-10", time: "8:11 am", kind: "event", who: "ai", html: "moved the task from <b>Active</b> to <b>Needs review</b>" },
    { id: 12, day: "2026-12-10", time: "8:11 am", kind: "approval", who: "ai" }
  ];

  function log(entry) {
    entry.id = ++seq; entry.day = iso(TODAY); entry.time = "Just now"; entry.fresh = true;
    feed.push(entry);
    return entry;
  }

  /* ── Small pieces ────────────────────────────────────────────────────── */
  function av(id, cls) {
    var p = PEOPLE[id], extra = cls ? " " + cls : "";
    if (!p) return '<span class="av av--none' + extra + '" title="Unassigned"></span>';
    if (p.agent) return '<span class="av av--agent' + extra + '" title="AI agent">' + ic("sparkles") + "</span>";
    return '<span class="av' + (p.client ? " av--client" : "") + extra + '" title="' + esc(p.name) + '">' + p.initials + "</span>";
  }
  var toastTimer;
  function toast(message) {
    var t = $("toast");
    t.textContent = message;
    t.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("is-visible"); }, 2800);
  }
  function show(key) {
    var v = task[key];
    if (key === "status") return STATUS[v].label;
    if (key === "assignee") return v ? PEOPLE[v].name : "Unassigned";
    if (key === "due") return v ? fmtDate(v) : "No date";
    if (key === "estimate") return v ? words(v) : "No estimate";
    if (key === "pageLink") return v || "nothing";
    return String(v);
  }
  function setField(key, value) {
    if (task[key] === value) return;
    var before = show(key);
    task[key] = value;
    var after = show(key);
    log({ kind: "event", who: "nm", html: "changed " + LABEL[key].toLowerCase() + " from <b>" + esc(before) + "</b> to <b>" + esc(after) + "</b>" });
    renderAll();
    toast(LABEL[key] + " set to " + after);
  }

  /* ── The "now" strip: status, whose move, the next action ────────────── */
  function ownerOf(id) { return id === "nm" ? "you" : id === "ai" ? "agent" : id ? "other" : "none"; }
  function computeNext() {
    if (task.status === "complete") return { owner: "none", who: "Nothing waiting", title: "This task is complete", sub: "Change the status to reopen it." };
    if (gate.state === "pending") return { owner: "you", whoId: "nm", title: "Approve the rewritten hero (version 2)", sub: "The AI agent staged it today at 8:11 am. Nothing is published until you decide.", action: "goto-gate", button: "Review and decide", icon: "arrow-down" };
    if (agent.phase === "revising") return { owner: "agent", working: true, title: "The agent is revising the hero to version 3", sub: "You asked for changes. A new approval request will appear in the activity when it is ready." };
    if (agent.phase === "publishing") return { owner: "agent", working: true, title: "The agent is publishing the line to the emergency page", sub: "You approved version 2. This takes a few seconds." };
    if (task.status === "on_hold") return { owner: "none", who: "On hold", title: "Nothing moves while this is on hold", sub: "Change the status when work should pick up again." };
    var owed = feed.find(function (e) { return e.kind === "comment" && e.owed; });
    if (owed && task.clientAccess) {
      return {
        owner: ownerOf(task.assignee || "nm"), whoId: task.assignee || "nm", title: "Reply to " + PEOPLE[owed.who].name,
        sub: agent.phase === "published" ? "She asked yesterday about the 7pm phone hours. Version 2 says it, and it is now live." : "She asked yesterday whether the first line can say we answer the phone until 7pm.",
        action: "reply-client", button: "Write reply", icon: "arrow-down"
      };
    }
    if (task.status === "waiting_on_client") return { owner: "none", who: task.client + "’s move", title: "Waiting on " + task.client, sub: "Nothing for the team to do until they come back." };
    var open = subtasks.find(function (s) { return !s.done && !s.gate; });
    if (open) return { owner: ownerOf(open.who), whoId: open.who, title: open.title, sub: "The next open subtask" + (open.who ? ", with " + PEOPLE[open.who].name : ", not assigned yet") + ".", action: "tick-next", button: "Mark done", icon: "check" };
    return { owner: ownerOf(task.assignee), whoId: task.assignee, title: "Everything is ticked off", sub: "Mark the task complete when you are happy with it.", action: "complete", button: "Mark complete", icon: "check" };
  }
  function renderNow() {
    var n = computeNext(), st = STATUS[task.status], who;
    if (n.who) who = esc(n.who);
    else if (n.owner === "you") who = av("nm", "av--sm") + "Your move";
    else if (n.owner === "agent") who = (n.working ? '<span class="pulse"></span>' : av("ai", "av--sm")) + "Agent’s move";
    else if (n.owner === "other") who = av(n.whoId, "av--sm") + esc(PEOPLE[n.whoId].short) + "’s move";
    else who = "Nobody’s move yet";
    var el = $("now");
    el.dataset.owner = n.owner;
    el.innerHTML =
      '<div class="now__top">' +
        '<button class="status" type="button" data-field="status" data-tone="' + st.tone + '" aria-haspopup="listbox" aria-expanded="false" aria-label="Status: ' + st.label + '. Change it."><i class="tone"></i>' + st.label + ic("chevron") + "</button>" +
        '<span class="now__who">' + who + "</span>" +
      "</div>" +
      '<div class="now__main">' +
        '<div class="now__text"><span class="k now__label">Next</span><p class="now__title">' + esc(n.title) + '</p><p class="now__sub">' + esc(n.sub) + "</p></div>" +
        (n.action ? '<button class="btn btn--md' + (n.owner === "you" ? " btn--primary" : "") + '" type="button" data-action="' + n.action + '">' + esc(n.button) + ic(n.icon) + "</button>" : "") +
      "</div>";
  }

  /* ── Details: every field edited in place ────────────────────────────── */
  function row(key, inner, opts) {
    opts = opts || {};
    return '<div class="prow"><span class="prow__k">' + (opts.label || LABEL[key]) + '</span>' +
      '<button class="prow__v' + (opts.cls ? " " + opts.cls : "") + '" type="button" data-field="' + key + '"' + (opts.attrs || ' aria-haspopup="dialog" aria-expanded="false"') + ">" +
      inner + (opts.plain ? "" : ic("chevron", "chev")) + "</button></div>";
  }
  function toggleRow(key) {
    var on = task[key];
    return row(key, '<span class="box">' + ic("check") + '</span><span class="txt">' + (on ? "On" : "Off") + "</span>", { cls: on ? "is-on" : "", plain: true, attrs: ' role="switch" aria-checked="' + on + '"' });
  }
  function renderProps() {
    var st = STATUS[task.status], late = task.due && dayDiff(task.due) < 0 && task.status !== "complete";
    $("plist").innerHTML =
      row("status", '<i class="tone"></i><span class="txt">' + st.label + "</span>", { attrs: ' data-tone="' + st.tone + '" aria-haspopup="listbox" aria-expanded="false"' }) +
      row("assignee", av(task.assignee, "av--sm") + '<span class="txt">' + esc(show("assignee")) + "</span>", { cls: task.assignee ? "" : "is-empty" }) +
      row("client", '<span class="txt">' + esc(task.client) + "</span>") +
      row("due", ic("calendar", "lead") + '<span class="txt">' + esc(show("due")) + "</span>" + (task.due ? '<span class="more' + (late ? " is-late" : "") + '">' + dueHint(task.due) + "</span>" : ""), { cls: task.due ? "" : "is-empty" }) +
      row("estimate", '<span class="txt">' + esc(show("estimate")) + "</span>", { cls: task.estimate ? "" : "is-empty" }) +
      row("project", '<span class="txt">' + esc(task.project) + "</span>") +
      row("category", '<span class="txt">' + esc(task.category) + "</span>") +
      row("stage", '<span class="txt">' + esc(task.stage) + "</span>") +
      row("tags", task.tags.length ? task.tags.map(function (t) { return '<span class="tag">' + esc(t) + "</span>"; }).join("") : '<span class="txt">Add a tag…</span>', { cls: "prow__v--tags" + (task.tags.length ? "" : " is-empty") }) +
      row("pageLink", ic("link", "lead") + '<span class="txt mono">' + esc(task.pageLink || "nothing yet") + "</span>", { cls: task.pageLink ? "" : "is-empty" }) +
      toggleRow("clientAccess") + toggleRow("adHoc") +
      row("rank", '<span class="txt">#4</span><span class="more">worked out for you</span>', { label: "Rank" });
    $("crumbClient").textContent = task.client;
    $("propsSummary").innerHTML = av(task.assignee, "av--sm") + "<span>" + esc(task.assignee ? PEOPLE[task.assignee].short : "Unassigned") + " · " + (task.due ? "due " + esc(fmtDate(task.due)) : "no due date") + " · " + esc(task.category) + (timerStart !== null ? " · timer running" : "") + "</span>";
    renderTime();
    renderAgentLine();
  }
  function renderTime() {
    var over = task.estimate && task.tracked > task.estimate;
    $("timeTotal").textContent = words(task.tracked) + (task.estimate ? " of " + words(task.estimate) : " tracked");
    $("timeBar").style.width = (task.estimate ? Math.min(100, Math.round(task.tracked / task.estimate * 100)) : 0) + "%";
    $("timeBar").parentNode.classList.toggle("is-over", Boolean(over));
  }
  var PHASE = {
    gate: { label: "Waiting on your approval", say: "Version 2 is built, checked and waiting on Nathan.", state: "At human gate", now: "GATE-05 · Approve the rewritten hero", why: "Nathan’s decision on v2", next: "JOB-06 · Publish the line to the emergency page", done: 4 },
    publishing: { label: "Publishing version 2", say: "Nathan approved version 2. The run continues to publish.", state: "Approved · publishing", now: "JOB-06 · Publish the line to the emergency page", why: "Nothing", next: "Check enquiries a fortnight after it goes live", done: 5 },
    published: { label: "Run complete", say: "Version 2 went through the gate and the publish step finished. (Demo only: nothing was really published.)", state: "Run complete", now: "Nothing", why: "Nothing", next: "Check enquiries a fortnight after it goes live · Nathan", done: 6 },
    revising: { label: "Revising to version 3", say: "Nathan asked for changes to version 2. The agent is drafting version 3.", state: "Revising", now: "JOB-02 · Draft the replacement opening", why: "Nothing", next: "GATE-05 · Approve the rewritten hero", done: 1 }
  };
  function renderAgentLine() {
    var p = PHASE[agent.phase], working = agent.phase === "publishing" || agent.phase === "revising";
    $("agentLine").innerHTML = (working ? '<span class="pulse"></span>' : av("ai", "av--sm")) + "<span>" + p.label + "<small>copy-executor · attempt 1 · " + p.done + " of 6 steps</small></span>";
  }

  /* ── Description ─────────────────────────────────────────────────────── */
  function renderDesc() {
    var box = $("desc");
    $("descEditBtn").hidden = ui.descEditing;
    if (!ui.descEditing) {
      box.innerHTML = '<p class="prose" tabindex="0" role="button" data-action="edit-desc" aria-label="Description. Click to edit.">' + (task.description ? esc(task.description) : '<span class="muted">Add a description…</span>') + "</p>";
      return;
    }
    box.innerHTML = '<div class="descedit"><textarea id="descInput" rows="6" aria-label="Description">' + esc(task.description) + '</textarea><div class="rowend"><button class="btn" type="button" data-action="cancel-desc">Cancel</button><button class="btn btn--primary" type="button" data-action="save-desc">Save</button></div></div>';
    var input = $("descInput");
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  /* ── Subtasks ────────────────────────────────────────────────────────── */
  function renderSubs() {
    var done = subtasks.filter(function (s) { return s.done; }).length;
    $("subsCount").textContent = done + " of " + subtasks.length + " done";
    $("subsBar").style.width = (subtasks.length ? Math.round(done / subtasks.length * 100) : 0) + "%";
    $("subs").innerHTML = subtasks.map(function (s) {
      var who = '<button class="sub__who" type="button" data-sub-who="' + s.id + '" aria-haspopup="listbox" aria-expanded="false" aria-label="Who does this: ' + esc(s.who ? PEOPLE[s.who].name : "nobody yet") + '. Change.">' + av(s.who, "av--sm") + "</button>";
      if (s.gate && gate.state !== "approved") {
        var pending = gate.state === "pending";
        return '<li class="sub"><div class="sub__gate">' + ic("diamond") + '<span class="sub__t">' + esc(s.title) + "</span>" +
          (pending ? '<button class="textbtn" type="button" data-action="goto-gate">Decide' + ic("arrow-down") + "</button>" : '<span class="hint">Changes requested</span>') + "</div>" + who + "</li>";
      }
      return '<li class="sub' + (s.done ? " is-done" : "") + '"><label><input type="checkbox" data-sub="' + s.id + '"' + (s.done ? " checked" : "") + (s.gate ? " disabled" : "") + '><span class="box">' + ic("check") + '</span><span class="sub__t">' + esc(s.title) + "</span></label>" + who + "</li>";
    }).join("");
  }
  function tickSub(s, done) {
    s.done = done;
    log({ kind: "event", icon: done ? "check" : null, who: "nm", html: (done ? "completed" : "reopened") + " the subtask <b>" + esc(s.title) + "</b>" });
    renderAll();
  }

  /* ── The activity timeline ───────────────────────────────────────────── */
  function jobs() {
    var p = agent.phase;
    var J = function (id, title, meta, state) { return { id: id, title: title, meta: meta, state: state }; };
    if (p === "revising") return [
      J("JOB-01", "Read the live hero and 14 days of enquiries", "1 min", "done"),
      J("JOB-02", "Draft the replacement opening", "Drafting version 3", "now"),
      J("JOB-03", "Check the wording against the page copy inventory", "Waits on the draft", "wait"),
      J("JOB-04", "Check the same-day claim against Compliance & claims", "Waits on the draft", "wait"),
      J("GATE-05", "Approve the rewritten hero", "Comes back to Nathan", "wait"),
      J("JOB-06", "Publish the line to the emergency page", "Waits on approval", "wait")
    ];
    return [
      J("JOB-01", "Read the live hero and 14 days of enquiries", "1 min", "done"),
      J("JOB-02", "Draft the replacement opening", "2 min · made version 1", "done"),
      J("JOB-03", "Check the wording against the page copy inventory", "1 min", "done"),
      J("JOB-04", "Check the same-day claim against Compliance & claims", "2 min · made version 2", "done"),
      J("GATE-05", "Approve the rewritten hero", p === "gate" ? "Waiting on Nathan" : "Approved by Nathan", p === "gate" ? "now" : "done"),
      J("JOB-06", "Publish the line to the emergency page", p === "gate" ? "Starts after approval" : p === "publishing" ? "Running" : "Done", p === "gate" ? "wait" : p === "publishing" ? "now" : "done")
    ];
  }
  function stepsHTML() {
    return '<ol class="steps">' + jobs().map(function (j) {
      var gateStep = j.id.indexOf("GATE") === 0;
      return '<li class="is-' + j.state + '">' + ic(j.state === "done" ? "check" : gateStep ? "diamond" : j.state === "now" ? "sparkles" : "clock") + "<span>" + esc(j.title) + "</span><small>" + esc(j.meta) + "</small></li>";
    }).join("") + "</ol>";
  }
  function visible(e) {
    if (ui.filter === "internal") return e.kind === "comment" && e.audience === "internal";
    if (ui.filter === "client") return e.kind === "comment" && e.audience === "client";
    if (ui.filter === "agent") return e.who === "ai";
    return !(e.early && !ui.showEarly);
  }
  function dayLabel(day) {
    var n = dayDiff(day), base = fmtDate(day);
    return n === 0 ? "Today · " + base : n === -1 ? "Yesterday · " + base : base;
  }
  function entryHTML(e) {
    var p = PEOPLE[e.who], fresh = e.fresh ? " is-fresh" : "", time = "<time>" + esc(e.time) + "</time>";
    if (e.kind === "event") {
      return '<li class="tl' + fresh + '"><span class="tl__mark">' + (e.working ? '<span class="pulse"></span>' : e.icon ? ic(e.icon) : '<i class="dot"></i>') + '</span><p class="tl__line"><b>' + esc(p.name) + "</b> " + e.html + time + "</p></li>";
    }
    if (e.kind === "time") {
      return '<li class="tl' + fresh + '"><span class="tl__mark">' + ic("clock") + '</span><p class="tl__line"><b>' + esc(p.name) + "</b> logged <b>" + words(e.mins) + "</b>" + (e.note ? " — " + esc(e.note) : "") + time + "</p></li>";
    }
    if (e.kind === "comment") {
      var client = e.audience === "client", foot = "";
      if (client && p.client) {
        foot = '<footer class="msg__foot">' +
          (e.owed ? '<span class="tag tag--owed">Reply owed</span><button class="textbtn" type="button" data-action="reply-client">Reply</button>' : '<span class="tag tag--ok">Answered</span>') +
          (e.converted ? '<span class="hint">Subtask made from this</span>' : '<button class="textbtn textbtn--quiet" type="button" data-action="make-subtask" data-id="' + e.id + '">Make a subtask from this</button>') +
          "</footer>";
      }
      return '<li class="tl tl--msg' + fresh + '"><span class="tl__mark">' + av(e.who) + '</span><article class="msg' + (client ? " msg--client" : "") + '">' +
        '<header class="msg__head"><b>' + esc(p.name) + "</b>" + (p.org ? '<span class="muted">' + esc(p.org) + "</span>" : "") + time +
        (client ? '<span class="tag tag--client">' + (p.client ? "From the client" : "Sent to the client") + "</span>" : e.note ? '<span class="tag">' + esc(e.note) + "</span>" : "") + "</header>" +
        '<p class="msg__text">' + esc(e.text) + "</p>" + foot + "</article></li>";
    }
    if (e.kind === "run") {
      return '<li class="tl tl--card"><span class="tl__mark">' + av("ai") + '</span><p class="tl__line"><b>AI agent</b> ran 4 steps in 6 minutes and drafted a new opening' + time +
        '<button class="run__toggle" type="button" data-action="toggle-run" aria-expanded="' + ui.runOpen + '">' + (ui.runOpen ? "Hide steps" : "Show steps") + ic("chevron") + "</button></p>" +
        (ui.runOpen ? stepsHTML() + '<button class="textbtn" type="button" data-action="open-run">The agent’s brief, scope and spend (AUD 0.42)' + ic("arrow") + "</button>" : "") + "</li>";
    }
    if (e.kind === "approval") return approvalHTML(e);
    return "";
  }
  function approvalHTML(e) {
    var s = gate.state, foot;
    if (s === "approved") {
      foot = '<p class="decided">' + ic("check") + "Approved by Nathan · version 2</p>";
    } else if (s === "changes") {
      foot = '<p class="decided decided--changes">' + ic("reset") + "Changes requested by Nathan · the agent is on version 3</p>";
    } else if (ui.changesOpen) {
      foot = '<label class="k" for="changesInput">What should change?</label><textarea id="changesInput" rows="3" placeholder="For example: lead with the phone hours, then the same-day slots.">' + esc(ui.changesDraft) + "</textarea>" +
        '<div class="gate__actions"><button class="btn btn--md" type="button" data-action="cancel-changes">Cancel</button><button class="btn btn--md btn--primary" type="button" data-action="send-changes">Send to the agent</button></div>';
    } else {
      foot = "<p>Approving lets the agent publish this one line on the Meridian Dental emergency page. Nothing is live until you approve.</p>" +
        '<div class="gate__actions"><button class="btn btn--md" type="button" data-action="request-changes">Request changes</button><button class="btn btn--md btn--primary" type="button" data-action="approve">' + ic("check") + "Approve version 2</button></div>";
    }
    return '<li class="tl tl--card" id="approvalCard"><span class="tl__mark">' + av("ai") + "</span>" +
      '<article class="gate' + (s === "pending" ? " is-pending" : "") + '">' +
        '<header class="gate__head"><span class="k">' + (s === "pending" ? "Needs your approval" : s === "approved" ? "Approved" : "Changes requested") + "</span>" +
          "<h3>New first paragraph for the emergency page</h3><p>Staged by the AI agent · " + esc(e.time) + " · version 2</p></header>" +
        '<div class="diff">' +
          '<div class="diff__row diff__row--now"><span class="k">On the page now</span><p>' + esc(NOW_TEXT) + "</p></div>" +
          '<div class="diff__row diff__row--next"><span class="k">Would become</span><p>' + esc(NEXT_TEXT) + "</p></div>" +
        "</div>" +
        '<div class="gate__checks"><button class="run__toggle" type="button" data-action="toggle-evidence" aria-expanded="' + ui.evidenceOpen + '">' + ic("check", "ok") + "3 of 3 checks passed · " + (ui.evidenceOpen ? "hide" : "show") + " evidence" + ic("chevron") + "</button>" +
          (ui.evidenceOpen ? '<div class="evidence">' +
            '<div><h4>Version 2 · this one</h4><span class="hash">sha256:7c41e8f…05e4a2 · replaces version 1</span><ul>' +
              "<li>" + ic("check") + "No duplicate headline anywhere in the copy inventory</li>" +
              "<li>" + ic("check") + "Same-day wording states availability, not a clinical outcome</li></ul></div>" +
            '<div><h4>Version 1</h4><span class="hash">sha256:2f9c81e…b8015d</span><ul>' +
              "<li>" + ic("check") + "Opens on the reader’s problem, not the practice</li></ul></div>" +
            "</div>" : "") +
        "</div>" +
        '<footer class="gate__foot">' + foot + "</footer>" +
      "</article></li>";
  }
  function renderFilters() {
    var count = function (f) { var keep = ui.filter; ui.filter = f; var n = feed.filter(visible).length; ui.filter = keep; return n; };
    var tabs = [["all", "Everything"], ["internal", "Internal"], ["client", "Client"], ["agent", "Agent"]];
    $("filters").innerHTML = tabs.map(function (t) {
      return '<button type="button" role="tab" aria-selected="' + (ui.filter === t[0]) + '" data-filter="' + t[0] + '">' + t[1] + (t[0] === "all" ? "" : '<span class="n">' + count(t[0]) + "</span>") + "</button>";
    }).join("");
  }
  function renderFeed() {
    renderFilters();
    var html = "", lastDay = null;
    var hiddenEarly = ui.filter === "all" && !ui.showEarly ? feed.filter(function (e) { return e.early; }).length : 0;
    if (hiddenEarly) html += '<li class="tl tl--more"><span class="tl__mark"><i class="dot"></i></span><button class="textbtn" type="button" data-action="show-early">Show ' + hiddenEarly + " earlier updates from 7 and 8 Dec</button></li>";
    var list = feed.filter(visible);
    list.forEach(function (e) {
      if (e.day !== lastDay) { html += '<li class="tl tl--day"><span class="k">' + dayLabel(e.day) + "</span></li>"; lastDay = e.day; }
      html += entryHTML(e);
      e.fresh = false;
    });
    if (!list.length) html += '<li class="tl"><p class="tl__line">' + (ui.filter === "client" ? "Nothing has been said to the client on this task yet." : ui.filter === "internal" ? "No internal notes on this task yet." : "Nothing here yet.") + "</p></li>";
    $("feed").innerHTML = html;
  }

  /* ── Composer ────────────────────────────────────────────────────────── */
  function renderComposer() {
    if (!task.clientAccess && ui.audience === "client") ui.audience = "internal";
    var client = ui.audience === "client";
    $("composer").dataset.audience = ui.audience;
    document.querySelectorAll("#composer [data-audience]").forEach(function (b) {
      b.setAttribute("aria-checked", String(b.dataset.audience === ui.audience));
      if (b.dataset.audience === "client") { b.disabled = !task.clientAccess; b.title = task.clientAccess ? "" : "Client access is off for this task"; }
    });
    $("composerWho").innerHTML = client ? ic("eye") + esc(task.client) + " will see this" : "Only your team sees this";
    $("composerInput").placeholder = client ? "Reply to " + task.client + "…" : "Write an internal note…";
    $("composerSend").textContent = client ? "Send to client" : "Add note";
  }

  function renderAll() { renderNow(); renderProps(); renderSubs(); renderFeed(); renderComposer(); }

  /* ── Popovers ────────────────────────────────────────────────────────── */
  var pop = $("pop"), popState = null;
  function openPop(key, getAnchor, build) {
    closePop(false);
    popState = { key: key, getAnchor: getAnchor };
    pop.hidden = false;
    pop.scrollTop = 0;
    build();
    placePop();
    var first = pop.querySelector('[aria-selected="true"]') || (coarse ? pop.querySelector("button") : pop.querySelector("input, button"));
    if (!coarse && pop.querySelector("[data-autofocus]")) first = pop.querySelector("[data-autofocus]");
    if (first) first.focus({ preventScroll: true });
  }
  function placePop() {
    if (!popState) return;
    var a = popState.getAnchor();
    if (!a || !a.getClientRects().length) { closePop(false); return; }
    a.setAttribute("aria-expanded", "true");
    var r = a.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
    var left = Math.max(8, Math.min(r.left + r.width / 2 > vw / 2 && pw > r.width ? r.right - pw : r.left, vw - pw - 8));
    var top = r.bottom + 4;
    if (top + ph > vh - 8) { var above = r.top - 4 - ph; top = above >= 8 ? above : Math.max(8, vh - ph - 8); }
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }
  function closePop(refocus) {
    if (!popState) return;
    var a = popState.getAnchor();
    popState = null;
    pop.hidden = true;
    pop.innerHTML = "";
    if (a) { a.setAttribute("aria-expanded", "false"); if (refocus) a.focus({ preventScroll: true }); }
  }
  /* Close, apply the change (which redraws the anchor), then put focus back on the new anchor. */
  function pick(fn) {
    var getAnchor = popState && popState.getAnchor;
    closePop(false);
    fn();
    var a = getAnchor && getAnchor();
    if (a) a.focus({ preventScroll: true });
  }
  function listPop(cfg) {
    var html = cfg.title ? '<div class="pop__title">' + esc(cfg.title) + "</div>" : "";
    if (cfg.input) html += '<div class="pop__input"><form><input class="input" placeholder="' + esc(cfg.input.placeholder) + '" aria-label="' + esc(cfg.input.placeholder) + '" autocomplete="off">' + (cfg.input.button ? '<button class="btn" type="submit">' + cfg.input.button + "</button>" : "") + "</form></div>";
    html += '<div class="pop__list" role="listbox">' + cfg.options.map(function (o, i) {
      return '<button class="opt" type="button" role="option" aria-selected="' + (o.value === cfg.value) + '" data-i="' + i + '">' + (o.lead || "") + '<span class="txt">' + esc(o.label) + (o.hint ? " <small>" + esc(o.hint) + "</small>" : "") + "</span>" + ic("check", "tick") + "</button>";
    }).join("") + "</div>";
    pop.innerHTML = html;
    pop.querySelectorAll(".opt").forEach(function (b) {
      b.addEventListener("click", function () { var o = cfg.options[+b.dataset.i]; pick(function () { cfg.onPick(o.value); }); });
    });
    if (!cfg.input) return;
    var input = pop.querySelector("input");
    if (cfg.input.filter) {
      input.addEventListener("input", function () {
        var q = input.value.trim().toLowerCase();
        pop.querySelectorAll(".opt").forEach(function (b) { b.hidden = q && cfg.options[+b.dataset.i].label.toLowerCase().indexOf(q) === -1; });
        placePop();
      });
    }
    pop.querySelector("form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (cfg.input.filter) { var hit = pop.querySelector(".opt:not([hidden])"); if (hit) hit.click(); return; }
      var v = cfg.input.parse(input.value);
      if (v == null) { toast(cfg.input.error); return; }
      pick(function () { cfg.onPick(v); });
    });
  }
  function personOptions(none) {
    var list = TEAM.map(function (id) { return { value: id, label: PEOPLE[id].name, lead: av(id, "av--sm") }; });
    if (none) list.push({ value: null, label: "Unassigned", lead: av(null, "av--sm") });
    return list;
  }
  function plain(list) { return list.map(function (v) { return { value: v, label: v }; }); }
  function datePop(value, onPick) {
    var base = value ? fromIso(value) : TODAY, view = new Date(base.getFullYear(), base.getMonth(), 1);
    var nextMon = addDays(TODAY, ((8 - TODAY.getDay()) % 7) || 7);
    function draw() {
      var y = view.getFullYear(), m = view.getMonth(), start = addDays(view, -((view.getDay() + 6) % 7)), cells = "";
      for (var i = 0; i < 42; i++) {
        var d = addDays(start, i), s = iso(d);
        cells += '<button type="button" data-day="' + s + '" class="' + (d.getMonth() !== m ? "is-out " : "") + (s === iso(TODAY) ? "is-today " : "") + (s === value ? "is-picked" : "") + '" aria-label="' + fmtDate(s) + '"' + (s === value ? ' aria-selected="true"' : "") + ">" + d.getDate() + "</button>";
      }
      pop.innerHTML = '<div class="cal"><div class="cal__quick">' +
        '<button type="button" data-day="' + iso(TODAY) + '">Today</button><button type="button" data-day="' + iso(addDays(TODAY, 1)) + '">Tomorrow</button>' +
        '<button type="button" data-day="' + iso(nextMon) + '">Next Monday</button><button type="button" data-day="">No date</button></div>' +
        '<div class="cal__nav"><button class="ghost" type="button" data-nav="-1" aria-label="Previous month">' + ic("chevron-left") + "</button><b>" + MONTHS[m] + " " + y + '</b><button class="ghost" type="button" data-nav="1" aria-label="Next month">' + ic("chevron-right") + "</button></div>" +
        '<div class="cal__grid">' + ["M", "T", "W", "T", "F", "S", "S"].map(function (d) { return "<span>" + d + "</span>"; }).join("") + cells + "</div></div>";
      pop.firstChild.addEventListener("click", function (ev) {
        var nav = ev.target.closest("[data-nav]"), day = ev.target.closest("[data-day]");
        if (nav) { view = new Date(view.getFullYear(), view.getMonth() + Number(nav.dataset.nav), 1); draw(); placePop(); pop.querySelector('[data-nav="' + nav.dataset.nav + '"]').focus(); }
        else if (day) pick(function () { onPick(day.dataset.day || null); });
      });
    }
    draw();
  }
  function tagsPop() {
    function changed(text) {
      log({ kind: "event", who: "nm", html: text });
      renderProps(); renderNow(); renderFeed();
      draw(); placePop();
      var input = pop.querySelector("input");
      if (input && !coarse) input.focus({ preventScroll: true });
    }
    function add(raw) {
      var t = raw.replace(/\s+/g, " ").trim();
      if (!t) return;
      if (task.tags.some(function (x) { return x.toLowerCase() === t.toLowerCase(); })) { toast("That tag is already on the task."); return; }
      task.tags.push(t);
      changed("added the tag <b>" + esc(t) + "</b>");
    }
    function draw() {
      var rest = OPTIONS.tags.filter(function (t) { return task.tags.indexOf(t) === -1; });
      pop.innerHTML = '<div class="pop__title">Tags</div>' +
        (task.tags.length ? '<div class="poptags">' + task.tags.map(function (t, i) { return '<span class="tag">' + esc(t) + '<button type="button" data-rm="' + i + '" aria-label="Remove the tag ' + esc(t) + '">' + ic("x") + "</button></span>"; }).join("") + "</div>" : "") +
        '<div class="pop__input"><form><input class="input" data-autofocus placeholder="Add a tag…" aria-label="Add a tag" autocomplete="off"><button class="btn" type="submit">Add</button></form></div>' +
        (rest.length ? '<div class="pop__list">' + rest.map(function (t) { return '<button class="opt" type="button" data-add="' + esc(t) + '">' + ic("plus", "lead") + '<span class="txt">' + esc(t) + "</span></button>"; }).join("") + "</div>" : "");
      pop.querySelector("form").addEventListener("submit", function (ev) { ev.preventDefault(); add(pop.querySelector("input").value); });
      pop.querySelectorAll("[data-rm]").forEach(function (b) {
        b.addEventListener("click", function () { var t = task.tags.splice(+b.dataset.rm, 1)[0]; changed("removed the tag <b>" + esc(t) + "</b>"); });
      });
      pop.querySelectorAll("[data-add]").forEach(function (b) { b.addEventListener("click", function () { add(b.dataset.add); }); });
    }
    draw();
  }
  function linkPop() {
    pop.innerHTML = '<div class="pop__title">Page link</div><div class="pop__input"><form><input class="input" data-autofocus value="' + esc(task.pageLink || "") + '" placeholder="Paste the page’s address" aria-label="Page link" autocomplete="off"><button class="btn" type="submit">Save</button></form></div>' +
      (task.pageLink ? '<div class="pop__list"><button class="opt" type="button" data-do="open">' + ic("external", "lead") + '<span class="txt">Open the page</span></button><button class="opt" type="button" data-do="clear">' + ic("x", "lead") + '<span class="txt">Remove the link</span></button></div>' : "");
    pop.querySelector("form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var v = pop.querySelector("input").value.trim().replace(/^https?:\/\//, "");
      pick(function () { setField("pageLink", v); });
    });
    pop.querySelectorAll("[data-do]").forEach(function (b) {
      b.addEventListener("click", function () {
        if (b.dataset.do === "open") { closePop(true); toast("Would open " + task.pageLink + " in a new tab (demo only)."); }
        else pick(function () { setField("pageLink", ""); });
      });
    });
  }
  function openField(key, scope) {
    var id = scope + ":" + key;
    if (popState && popState.key === id) { closePop(true); return; }
    if (key === "clientAccess" || key === "adHoc") { closePop(false); setField(key, !task[key]); var again = document.querySelector('#plist [data-field="' + key + '"]'); if (again) again.focus({ preventScroll: true }); return; }
    var getAnchor = function () { return document.querySelector(scope + ' [data-field="' + key + '"]'); };
    openPop(id, getAnchor, function () {
      if (key === "status") listPop({ title: "Status", value: task.status, options: Object.keys(STATUS).map(function (k) { return { value: k, label: STATUS[k].label, lead: '<span class="optlead" data-tone="' + STATUS[k].tone + '"><i class="tone"></i></span>' }; }), onPick: function (v) { setField("status", v); } });
      else if (key === "assignee") listPop({ title: "Assignee", value: task.assignee, options: personOptions(true), onPick: function (v) { setField("assignee", v); } });
      else if (key === "client") listPop({ value: task.client, options: plain(OPTIONS.client), input: { placeholder: "Find a client…", filter: true }, onPick: function (v) { setField("client", v); } });
      else if (key === "estimate") {
        var est = OPTIONS.estimate.map(function (m) { return { value: m, label: words(m) }; });
        if (task.estimate && OPTIONS.estimate.indexOf(task.estimate) === -1) est.unshift({ value: task.estimate, label: words(task.estimate), hint: "custom" });
        est.push({ value: 0, label: "No estimate" });
        listPop({ value: task.estimate, options: est, input: { placeholder: "Or type one, eg 1h 30m", button: "Set", parse: parseDuration, error: "Try something like 45m, 2h or 1h 30m." }, onPick: function (v) { setField("estimate", v); } });
      }
      else if (key === "due") datePop(task.due, function (v) { setField("due", v); });
      else if (key === "tags") tagsPop();
      else if (key === "pageLink") linkPop();
      else if (key === "rank") pop.innerHTML = '<div class="pop__title">Rank #4 of the open tasks</div><p class="pop__note">Ops Astro works this out; you don’t set it. It moves when the task’s scores, priority or age change.</p><p class="pop__note mono">impact 8 × confidence 7 × ease 6 × priority 1.25 × age 1.05 (1 week) = 441</p>';
      else listPop({ title: LABEL[key], value: task[key], options: plain(OPTIONS[key]).map(function (o) { if (key === "stage" && o.value === "Ops") o.hint = "internal"; return o; }), onPick: function (v) { setField(key, v); } });
    });
  }

  /* ── The run sheet ───────────────────────────────────────────────────── */
  function fold(title, sub, inner, open) {
    return '<details class="fold"' + (open ? " open" : "") + "><summary><span><b>" + title + "</b><small>" + sub + "</small></span>" + ic("chevron") + '</summary><div class="fold__in">' + inner + "</div></details>";
  }
  function kv(rows, mono) {
    return '<dl class="kv' + (mono ? " kv--mono" : "") + '">' + rows.map(function (r) { return "<div><dt>" + r[0] + "</dt><dd>" + r[1] + "</dd></div>"; }).join("") + "</dl>";
  }
  function renderSheet() {
    var p = PHASE[agent.phase];
    $("sheetBody").innerHTML =
      '<div class="sheet__top"><div><span class="k">Agent run · ' + esc(p.state) + '</span><h2 id="sheetTitle">' + esc(p.label) + '</h2></div><button class="ghost" type="button" data-action="close-run" aria-label="Close">' + ic("x") + "</button></div>" +
      '<p class="sheet__say">' + esc(p.say) + "</p>" +
      '<p class="hash">run-meridian-hero-1 · attempt 1 · copy-executor</p>' +
      kv([["Now", esc(p.now)], ["Why it waits", esc(p.why)], ["Next", esc(p.next)]]) +
      '<div class="stats"><div><b>' + p.done + "<small> / 6</small></b><span>Steps complete</span></div><div><b>3</b><span>Checks recorded</span></div><div><b>6m</b><span>To the gate</span></div><div><b>AUD 0.42</b><span>Spent</span></div></div>" +
      fold("Agent brief", "Written by Nathan", kv([
        ["Objective", "Rewrite the first paragraph of the emergency page hero so it opens on the reader’s problem and states when we can see them."],
        ["Definition of done", "One paragraph staged, checked against the page copy inventory and Compliance &amp; claims, approved at the gate, then published."],
        ["Constraints", "One page, one paragraph. No clinical claim, no superlative. No price without its conditions."],
        ["Escalation", "Stop and ask if Compliance &amp; claims says no, or if the page has changed since the snapshot."]
      ], true), true) +
      fold("Steps", "6 in this run · copy.rewrite v2", stepsHTML()) +
      fold("What it was allowed to do", "This task only · can read and stage, cannot publish without approval", kv([
        ["Write access", "None. This run can read and stage, and cannot publish."],
        ["Grant", "Delegation from Nathan. Never wider than Nathan’s own live grants."],
        ["Constraints", "One page, one paragraph · No clinical claim, no superlative · No price without its conditions"]
      ]) + '<p class="k" style="margin-top:14px">What the run was given</p><ul class="plainlist">' +
        "<li>Page copy inventory<small>Doc · crawled 14 Jul · pinned at run start</small></li>" +
        "<li>Compliance &amp; claims<small>Doc · status pending · read-only · pinned at run start</small></li>" +
        "<li>Emergency page — 14 days of enquiries<small>Data · read-only</small></li>" +
        "<li>Task brief, clearance and client scope<small>Task · captured today, 8:05 am</small></li></ul>" +
        '<p>Pinned when the run began and not changed since, which is what makes the evidence checkable. <span class="hash">sha256:e30b95c…1f8c94</span></p>') +
      fold("Skills", "Page copy rewrite", "<p>Page copy rewrite. The spend allowance below is composed from this skill.</p>") +
      fold("Spend", "AUD 0.42 of AUD 20.00 · 11k tokens · 1 run", kv([
        ["Allowance", "AUD 20.00 · approved on version 1"],
        ["Spent", "AUD 0.42 · 1 run · 9.8k in, 1.6k out"],
        ["Model", "claude-haiku-4-5 · today, 8:05 am · 6m"]
      ])) +
      fold("Run log", "Append-only · " + (agent.phase === "gate" ? 5 : 6) + " entries", '<ul class="plainlist">' +
        (agent.phase === "gate" ? "" : "<li>" + (agent.phase === "revising" ? "Changes requested on version 2" : "Approve the rewritten hero") + "<small>GATE-05 · " + (agent.phase === "revising" ? "Sent back" : "Approved") + " · just now · Nathan</small></li>") +
        "<li>Approve the rewritten hero<small>GATE-05 · Waiting · today 08:11 · Nathan</small></li>" +
        "<li>Check the same-day claim against Compliance &amp; claims<small>JOB-04 · Done · today 08:09</small></li>" +
        "<li>Check the wording against the page copy inventory<small>JOB-03 · Done · today 08:08</small></li>" +
        "<li>Draft the replacement opening<small>JOB-02 · Done · today 08:06</small></li>" +
        "<li>Read the live hero and 14 days of enquiries<small>JOB-01 · Done · today 08:05</small></li></ul>");
  }

  /* ── Actions ─────────────────────────────────────────────────────────── */
  function flash(el) {
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("is-fresh");
    void el.offsetWidth;
    el.classList.add("is-fresh");
  }
  function approve() {
    gate.state = "approved"; agent.phase = "publishing"; ui.changesOpen = false;
    subtasks.forEach(function (s) { if (s.gate) s.done = true; });
    log({ kind: "event", icon: "check", who: "nm", html: "approved <b>version 2</b> of the hero paragraph" });
    if (task.status === "needs_review") { task.status = "active"; log({ kind: "event", who: "nm", html: "moved the task from <b>Needs review</b> to <b>Active</b>" }); }
    var working = log({ kind: "event", who: "ai", working: true, html: "is publishing the line to the emergency page" });
    renderAll();
    toast("Version 2 approved. The agent is publishing.");
    setTimeout(function () {
      agent.phase = "published";
      working.working = false; working.icon = "check"; working.fresh = true;
      working.html = "published the line to the <b>emergency page</b>";
      subtasks.forEach(function (s) { if (s.publish) s.done = true; });
      renderAll();
      toast("Demo only: nothing was really published.");
    }, 3500);
  }
  function sendChanges() {
    var text = ui.changesDraft.trim();
    if (!text) { toast("Say what should change first."); var input = $("changesInput"); if (input) input.focus(); return; }
    gate.state = "changes"; agent.phase = "revising"; ui.changesOpen = false; ui.changesDraft = "";
    log({ kind: "comment", audience: "internal", who: "nm", text: text, note: "Change request · version 2" });
    if (task.status === "needs_review") { task.status = "active"; log({ kind: "event", who: "nm", html: "moved the task from <b>Needs review</b> to <b>Active</b>" }); }
    log({ kind: "event", who: "ai", working: true, html: "picked up the change request and is drafting <b>version 3</b>" });
    renderAll();
    toast("Sent to the agent. You’ll get a new approval request.");
  }
  var timerStart = null, timerTick = null;
  function logTime(mins, note) {
    task.tracked += mins;
    log({ kind: "time", who: "nm", mins: mins, note: note });
    renderAll();
  }
  function toggleTimer() {
    var btn = $("timerButton"), label = btn.querySelector("span"), use = btn.querySelector("use");
    if (timerStart === null) {
      timerStart = Date.now();
      btn.classList.add("is-running");
      use.setAttribute("href", "#i-stop");
      label.textContent = "Stop · 0:00";
      timerTick = setInterval(function () {
        var s = Math.floor((Date.now() - timerStart) / 1000);
        label.textContent = "Stop · " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      }, 1000);
      renderProps();
      return;
    }
    clearInterval(timerTick);
    var mins = Math.max(1, Math.round((Date.now() - timerStart) / 60000));
    timerStart = null;
    btn.classList.remove("is-running");
    use.setAttribute("href", "#i-play");
    label.textContent = "Start timer";
    logTime(mins, "Timer");
    toast("Timer stopped. " + words(mins) + " logged.");
  }
  function setAudience(a) { ui.audience = a; renderComposer(); }

  var actions = {
    "goto-gate": function () { if (ui.filter !== "all") { ui.filter = "all"; renderFeed(); } flash($("approvalCard")); },
    "reply-client": function () { setAudience("client"); $("composer").scrollIntoView({ behavior: "smooth", block: "center" }); $("composerInput").focus({ preventScroll: true }); },
    "tick-next": function () { var s = subtasks.find(function (x) { return !x.done && !x.gate; }); if (s) tickSub(s, true); },
    "complete": function () { setField("status", "complete"); },
    "approve": approve,
    "request-changes": function () { ui.changesOpen = true; renderFeed(); var i = $("changesInput"); if (i) i.focus(); },
    "cancel-changes": function () { ui.changesOpen = false; renderFeed(); },
    "send-changes": sendChanges,
    "toggle-run": function () { ui.runOpen = !ui.runOpen; renderFeed(); },
    "toggle-evidence": function () { ui.evidenceOpen = !ui.evidenceOpen; renderFeed(); },
    "show-early": function () { ui.showEarly = true; renderFeed(); },
    "open-run": function () { renderSheet(); var d = $("runSheet"); if (d.showModal) d.showModal(); else d.setAttribute("open", ""); d.scrollTop = 0; },
    "close-run": function () { $("runSheet").close(); },
    "edit-desc": function () { ui.descEditing = true; renderDesc(); },
    "cancel-desc": function () { ui.descEditing = false; renderDesc(); },
    "save-desc": function () {
      var v = $("descInput").value.trim();
      ui.descEditing = false;
      if (v !== task.description) { task.description = v; log({ kind: "event", icon: "pencil", who: "nm", html: "edited the description" }); renderFeed(); toast("Description saved."); }
      renderDesc();
    },
    "timer": toggleTimer,
    "make-subtask": function (el) {
      var e = feed.find(function (x) { return String(x.id) === el.dataset.id; });
      if (!e || e.converted) return;
      e.converted = true;
      subtasks.push({ id: "s" + (++seq), title: "Say we answer the phone until 7pm in the first line", done: false, who: "nm" });
      log({ kind: "event", who: "nm", html: "made a subtask from <b>Dr Kate Lim’s</b> message" });
      renderAll();
      toast("Subtask added, linked to the client’s message.");
    },
    "copy-link": function () {
      var text = location.origin + location.pathname + "#T-48";
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast("Link copied."); }, function () { toast(text); });
      else toast(text);
    }
  };

  document.addEventListener("click", function (ev) {
    var field = ev.target.closest("[data-field]");
    if (field) { openField(field.dataset.field, field.closest("#now") ? "#now" : "#plist"); return; }
    var whoBtn = ev.target.closest("[data-sub-who]");
    if (whoBtn) {
      var sid = whoBtn.dataset.subWho, key = "sub:" + sid;
      if (popState && popState.key === key) { closePop(true); return; }
      var s = subtasks.find(function (x) { return x.id === sid; });
      openPop(key, function () { return document.querySelector('[data-sub-who="' + sid + '"]'); }, function () {
        listPop({ title: "Who does this", value: s.who, options: personOptions(true), onPick: function (v) {
          if (s.who === v) return;
          s.who = v;
          log({ kind: "event", who: "nm", html: "gave the subtask <b>" + esc(s.title) + "</b> to <b>" + esc(v ? PEOPLE[v].name : "nobody") + "</b>" });
          renderAll();
        } });
      });
      return;
    }
    var filter = ev.target.closest("[data-filter]");
    if (filter) {
      ui.filter = filter.dataset.filter;
      if (ui.filter === "client" && task.clientAccess) ui.audience = "client";
      if (ui.filter === "internal") ui.audience = "internal";
      renderFeed(); renderComposer();
      return;
    }
    var aud = ev.target.closest("#composer [data-audience]");
    if (aud) { setAudience(aud.dataset.audience); $("composerInput").focus(); return; }
    var act = ev.target.closest("[data-action]");
    if (act && actions[act.dataset.action]) actions[act.dataset.action](act);
  });

  /* Popover housekeeping */
  document.addEventListener("pointerdown", function (ev) {
    if (popState && !pop.contains(ev.target) && !ev.target.closest("[data-field], [data-sub-who]")) closePop(false);
  });
  document.addEventListener("keydown", function (ev) {
    if (!popState) return;
    if (ev.key === "Escape") { ev.preventDefault(); closePop(true); return; }
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    var opts = Array.prototype.slice.call(pop.querySelectorAll(".opt:not([hidden])"));
    if (!opts.length) return;
    ev.preventDefault();
    var i = opts.indexOf(document.activeElement);
    opts[(i + (ev.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length].focus();
  });
  window.addEventListener("scroll", placePop, true);
  window.addEventListener("resize", placePop);

  /* Subtasks */
  $("subs").addEventListener("change", function (ev) {
    var id = ev.target.dataset.sub;
    var s = subtasks.find(function (x) { return x.id === id; });
    if (s) tickSub(s, ev.target.checked);
  });
  $("subForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var input = $("subInput"), v = input.value.replace(/\s+/g, " ").trim();
    if (!v) return;
    subtasks.push({ id: "s" + (++seq), title: v, done: false, who: "nm" });
    log({ kind: "event", icon: "plus", who: "nm", html: "added the subtask <b>" + esc(v) + "</b>" });
    input.value = "";
    renderAll();
    input.focus();
  });

  /* Time */
  $("logForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var mins = parseDuration($("logInput").value);
    if (mins == null) { toast("Try something like 45m, 2h or 1h 30m."); return; }
    $("logInput").value = "";
    logTime(mins, "");
    toast(words(mins) + " logged.");
  });

  /* Composer */
  $("composer").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var input = $("composerInput"), text = input.value.trim();
    if (!text) { input.focus(); return; }
    var client = ui.audience === "client";
    if (client) feed.forEach(function (e) { if (e.owed) e.owed = false; });
    var entry = log({ kind: "comment", audience: ui.audience, who: "nm", text: text });
    if (ui.filter !== "all" && ui.filter !== ui.audience) ui.filter = "all";
    input.value = "";
    renderAll();
    toast(client ? "Sent to the client (demo only: nothing left this page)." : "Note added.");
    var last = $("feed").lastElementChild;
    if (last && entry) last.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  $("composerInput").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !coarse) { ev.preventDefault(); $("composer").requestSubmit(); }
  });
  $("feed").addEventListener("input", function (ev) { if (ev.target.id === "changesInput") ui.changesDraft = ev.target.value; });

  /* Title: click to rename */
  var title = $("title");
  function startTitle() {
    if (title.isContentEditable) return;
    title.contentEditable = "true";
    title.focus();
    var range = document.createRange();
    range.selectNodeContents(title);
    range.collapse(false);
    var sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  title.addEventListener("click", startTitle);
  title.addEventListener("keydown", function (ev) {
    if (!title.isContentEditable) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); startTitle(); } return; }
    if (ev.key === "Enter") { ev.preventDefault(); title.blur(); }
    if (ev.key === "Escape") { title.textContent = task.title; title.blur(); }
  });
  title.addEventListener("paste", function (ev) {
    ev.preventDefault();
    var text = (ev.clipboardData || window.clipboardData).getData("text").replace(/\s+/g, " ");
    document.execCommand("insertText", false, text);
  });
  title.addEventListener("blur", function () {
    if (!title.isContentEditable) return;
    title.contentEditable = "false";
    var v = title.textContent.replace(/\s+/g, " ").trim() || task.title;
    if (v !== task.title) {
      task.title = v;
      log({ kind: "event", icon: "pencil", who: "nm", html: "renamed the task to <b>" + esc(v) + "</b>" });
      renderFeed();
      toast("Task renamed.");
    }
    title.textContent = task.title;
    document.title = task.title + " · T-48";
  });

  /* Description: Escape cancels, Cmd/Ctrl + Enter saves */
  $("desc").addEventListener("keydown", function (ev) {
    if (ev.target.id === "descInput") {
      if (ev.key === "Escape") actions["cancel-desc"]();
      if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) actions["save-desc"]();
    } else if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); actions["edit-desc"](); }
  });

  /* Details fold (phones) */
  $("propsToggle").addEventListener("click", function () {
    ui.propsOpen = !ui.propsOpen;
    $("props").classList.toggle("is-open", ui.propsOpen);
    this.setAttribute("aria-expanded", String(ui.propsOpen));
  });

  /* Run sheet: click outside the panel to close */
  $("runSheet").addEventListener("click", function (ev) { if (ev.target === this) this.close(); });

  /* Mockup bar */
  try {
    var saved = localStorage.getItem("ops-concept-a-theme");
    if (saved) document.documentElement.dataset.theme = saved;
  } catch (e) { /* storage unavailable */ }
  $("themeToggle").addEventListener("click", function () {
    var next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("ops-concept-a-theme", next); } catch (e) { /* storage unavailable */ }
  });
  $("resetDemo").addEventListener("click", function () { window.location.reload(); });

  title.textContent = task.title;
  renderDesc();
  renderAll();
}());
