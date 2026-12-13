// SPDX-License-Identifier: AGPL-3.0-only
/* Concept D: the split task page. Everything here changes in-memory demo state only.
   Nothing is saved, sent or published. Markup mirrors Ops Astro's own components
   (PanelFields, StyledSelect, DatePicker, TagField, Ticks, Subtasks, Time, Comments,
   Thread, CommentComposer, TabStrip). */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var NOW = new Date(2026, 11, 10, 9, 40); /* the mockup's "now", so sample dates always read the same */
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function icon(name, size) { return '<svg class="icon icon--' + (size || "xs") + '"><use href="#i-' + name + '"/></svg>'; }
  function at(d, hh, mm) { return new Date(2026, 11, d, hh, mm); }
  function now() { return new Date(); }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function clock(d) { var h = d.getHours(), m = d.getMinutes(); return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "am" : "pm"); }
  function stamp(d) { return d.getDate() + " " + MON[d.getMonth()] + ", " + clock(d); }
  function dayWord(d) {
    var today = new Date(NOW), y = new Date(NOW); y.setDate(y.getDate() - 1);
    if (sameDay(d, today)) return "Today";
    if (sameDay(d, y)) return "Yesterday";
    return DAYS[d.getDay()] + " " + d.getDate() + " " + MON[d.getMonth()];
  }
  function minutesText(min) { var h = Math.floor(min / 60), r = min % 60; return h === 0 ? r + "m" : (r === 0 ? h + "h" : h + "h " + r + "m"); }
  function parseDur(text) {
    var t = text.toLowerCase().trim(), hm = t.match(/(\d+(?:\.\d+)?)\s*h/), mm = t.match(/(\d+)\s*m/), total = 0;
    if (hm) total += parseFloat(hm[1]) * 60;
    if (mm) total += parseInt(mm[1], 10);
    if (!hm && !mm && /^\d+$/.test(t)) total = parseInt(t, 10);
    return Math.round(total);
  }
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function fromIso(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }

  /* ── People ─────────────────────────────────────────────────────────── */
  var PEOPLE = {
    nm: { name: "Nathan Mulligan", first: "Nathan" },
    rc: { name: "Theo Cole", first: "Theo" },
    ps: { name: "Priya Shah", first: "Priya" },
    so: { name: "Sam Ortiz", first: "Sam" },
    kb: { name: "Kate Byrne", first: "Kate" },
    al: { name: "Dr Alana Lim", first: "Dr Alana Lim", client: true },
    ai: { name: "Agent", first: "The agent", agent: true }
  };
  var TEAM = ["nm", "rc", "ps", "so", "kb"];
  var ME = "nm";
  function initials(name) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(function (p) { return p[0].toUpperCase(); }).join(""); }
  function avatar(id) {
    var p = PEOPLE[id];
    if (p.agent) return '<span class="av av--person" role="img" aria-label="Agent" title="Agent">' + icon("sparkles") + "</span>";
    return '<span class="av av--person" role="img" aria-label="' + esc(p.name) + '" title="' + esc(p.name) + '">' + initials(p.name) + "</span>";
  }

  /* ── The task ───────────────────────────────────────────────────────── */
  var OPTIONS = {
    assignee: [{ value: "", label: "Unassigned" }].concat(TEAM.map(function (id) { return { value: id, label: PEOPLE[id].name }; })),
    estimate: [{ value: "", label: "Not set" }].concat([15, 30, 60, 90, 120, 180, 240, 480].map(function (m) { return { value: String(m), label: minutesText(m) }; })),
    category: ["", "Admin", "Branding", "Content", "Dev & Integrations", "Paid Ads", "Reporting", "SEO", "Videography", "Website Edits"].map(function (v) { return { value: v, label: v || "Not set" }; }),
    stage: ["", "Awareness", "Trust", "Enquiries", "Sales", "Retention", "Advocacy", "Ops"].map(function (v) { return { value: v, label: v || "Not set" }; }),
    status: ["Active", "Needs review", "Waiting on client", "On hold", "Complete"].map(function (v) { return { value: v, label: v }; })
  };
  var LABELS = { assignee: "assignee", estimate: "estimate", category: "category", stage: "stage", status: "status" };
  var task = { assignee: "nm", estimate: "90", category: "Content", stage: "Enquiries", status: "Needs review", due: "2026-12-12", tags: ["Emergency page", "Hero copy", "Q4 enquiries"] };
  var TAG_SUGGESTIONS = ["Emergency page", "Hero copy", "Q4 enquiries", "Homepage", "Compliance", "Monthly report", "Quick win", "Mobile speed"];

  var steps = [
    { id: "s1", title: "Pull 14 days of emergency-page enquiries", done: true, who: "ps" },
    { id: "s2", title: "Draft the replacement opening", done: true, who: "ai" },
    { id: "s3", title: "Check the same-day claim with Compliance & claims", done: true, who: "ps" },
    { id: "s4", title: "Approve the rewritten hero (v2)", done: false, who: "nm" },
    { id: "s5", title: "Publish the line to the emergency page", done: false, who: "ai" },
    { id: "s6", title: "Check enquiries a fortnight after it goes live", done: false, who: "rc" }
  ];
  var showFinished = false;

  var entries = [
    { id: "e4", who: "ps", on: at(9, 13, 32), note: "Compliance check on the same-day wording", min: 25 },
    { id: "e3", who: "nm", on: at(9, 11, 20), note: "Read v1 with Priya", min: 15 },
    { id: "e2", who: "ps", on: at(8, 15, 5), note: "Pulled the enquiry numbers for the brief", min: 15 },
    { id: "e1", who: "nm", on: at(7, 9, 24), note: "Set up the task and wrote the brief", min: 10 }
  ];
  var entriesOpen = false;

  var comments = [
    { id: "c1", who: "ps", audience: "internal", at: at(9, 14, 14), body: "Compliance is fine with “same-day emergency slots every weekday” as long as we don't promise treatment on the day. v2 uses that wording." },
    { id: "c2", who: "rc", audience: "internal", at: at(9, 15, 2), body: "Once it's live I can turn the 14 days of enquiries into a before-and-after for the monthly report." },
    { id: "c3", who: "rc", audience: "internal", at: at(9, 15, 4), body: "Also worth knowing: the emergency page takes about 4 seconds to load on a phone." },
    { id: "c4", who: "al", audience: "client", at: at(9, 16, 40), body: "Could the first line say we answer the phone until 7pm? Most of our emergency calls come in after work.", signal: "owed" },
    { id: "c5", who: "ai", audience: "internal", at: at(10, 8, 11), body: "Version 2 is ready for approval. Checks recorded: no duplicate headline in the copy inventory; same-day wording states availability, not a clinical outcome." },
    { id: "c6", who: "nm", audience: "internal", at: at(10, 8, 40), body: "@Priya thanks, v2 reads well. I'll approve once Alana's 7pm line is in. @Theo can you look at the load time before we publish?" }
  ];
  var replyTo = null;

  /* Activity: what was done, who did it and when. Read-only. kind "work" or "chat" (a pointer into the chat). */
  var activity = [
    { at: at(7, 9, 12), who: "nm", kind: "work", html: "created the task" },
    { at: at(7, 9, 14), who: "nm", kind: "work", html: "set the due date to <b>Sat 12 December</b> and turned on <b>client access</b>" },
    { at: at(7, 9, 24), who: "nm", kind: "work", html: "logged <b>10m</b> · set up the task and wrote the brief" },
    { at: at(8, 15, 5), who: "ps", kind: "work", html: "logged <b>15m</b> · pulled the enquiry numbers" },
    { at: at(8, 15, 6), who: "ps", kind: "work", html: "completed <b>Pull 14 days of emergency-page enquiries</b>" },
    { at: at(9, 11, 20), who: "nm", kind: "work", html: "logged <b>15m</b> · read v1 with Priya" },
    { at: at(9, 13, 30), who: "ps", kind: "work", html: "completed <b>Check the same-day claim with Compliance &amp; claims</b>" },
    { at: at(9, 13, 32), who: "ps", kind: "work", html: "logged <b>25m</b> · compliance check" },
    { at: at(9, 14, 14), who: "ps", kind: "chat", ref: "c1", html: "messaged in chat" },
    { at: at(9, 15, 2), who: "rc", kind: "chat", ref: "c2", html: "messaged in chat" },
    { at: at(9, 16, 40), who: "al", kind: "chat", ref: "c4", html: "messaged from the client side" },
    { at: at(10, 8, 5), who: "ai", kind: "work", html: "started a run · <b>Page copy rewrite</b>" },
    { at: at(10, 8, 9), who: "ai", kind: "work", html: "completed <b>Draft the replacement opening</b> (v2)" },
    { at: at(10, 8, 11), who: "ai", kind: "work", html: "asked for approval on <b>v2</b> and moved the task from <b>Active</b> to <b>Needs review</b>" },
    { at: at(10, 8, 40), who: "nm", kind: "chat", ref: "c6", html: "messaged in chat" }
  ];
  var showOnly = "all";
  var olderOpen = false;
  function log(html, kind, ref) { activity.push({ at: now(), who: ME, kind: kind || "work", html: html, ref: ref, fresh: true }); renderActivity(); }

  /* ── StyledSelect (SelectControl + SelectMenu) ───────────────────────── */
  var openMenu = null;
  function closeMenu() {
    if (!openMenu) return;
    var m = openMenu; openMenu = null;
    m.root.classList.remove("is-open");
    m.btn.setAttribute("aria-expanded", "false");
    var ul = m.root.querySelector(".menu"); if (ul) ul.remove();
  }
  function renderSelect(key) {
    var host = document.querySelector('[data-select="' + key + '"]');
    var opts = OPTIONS[key], value = task[key];
    var cur = opts.filter(function (o) { return o.value === value; })[0] || opts[0];
    var lead = key === "assignee" && value ? avatar(value) : "";
    host.innerHTML = '<div class="sel"><button type="button" class="sel__btn" id="' + host.id + '-control" aria-haspopup="listbox" aria-expanded="false">' + lead +
      '<span class="sel__value">' + esc(cur.label) + '</span><span class="sel__caret" aria-hidden="true"></span></button></div>';
    var root = host.firstChild, btn = root.firstChild;
    btn.addEventListener("click", function (e) { e.stopPropagation(); if (openMenu && openMenu.btn === btn) closeMenu(); else openSelect(key, root, btn); });
    btn.addEventListener("keydown", function (e) {
      if ((e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") && !(openMenu && openMenu.btn === btn)) { e.preventDefault(); openSelect(key, root, btn); return; }
      if (!(openMenu && openMenu.btn === btn)) return;
      var m = openMenu;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); m.active = (m.active + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length; paintActive(m); }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(key, opts[m.active].value); }
    });
  }
  function openSelect(key, root, btn) {
    closeMenu();
    var opts = OPTIONS[key];
    var ul = document.createElement("ul");
    ul.className = "menu menu--select"; ul.setAttribute("role", "listbox");
    ul.innerHTML = opts.map(function (o, i) {
      var sel = o.value === task[key];
      var lead = key === "assignee" && o.value ? avatar(o.value) : "";
      return '<li role="option" class="menu__opt" data-i="' + i + '" aria-selected="' + sel + '"><span class="menu__check" aria-hidden="true">' + (sel ? icon("check") : "") + "</span>" + lead + "<span>" + esc(o.label) + "</span></li>";
    }).join("");
    ul.addEventListener("mousedown", function (e) { e.preventDefault(); });
    ul.addEventListener("click", function (e) { var li = e.target.closest("[data-i]"); if (li) choose(key, opts[+li.dataset.i].value); });
    root.appendChild(ul); root.classList.add("is-open"); btn.setAttribute("aria-expanded", "true");
    openMenu = { root: root, btn: btn, key: key, active: Math.max(0, opts.findIndex(function (o) { return o.value === task[key]; })) };
    paintActive(openMenu);
    btn.focus();
  }
  function paintActive(m) {
    m.root.querySelectorAll(".menu__opt").forEach(function (li, i) { li.classList.toggle("is-active", i === m.active); if (i === m.active) li.scrollIntoView({ block: "nearest" }); });
  }
  function choose(key, value) {
    closeMenu();
    if (task[key] === value) return;
    task[key] = value;
    renderSelect(key);
    var label = OPTIONS[key].filter(function (o) { return o.value === value; })[0].label;
    log("changed the " + LABELS[key] + " to <b>" + esc(label) + "</b>");
    if (key === "status") renderWhoseMove();
    if (key === "estimate") renderTime();
    document.getElementById("f-" + key + "-control").focus();
  }
  function renderWhoseMove() {
    var who = task.status === "Waiting on client" ? "Client" : "Team";
    $("whoseMove").innerHTML = icon("users") + who;
  }
  document.addEventListener("click", function (e) {
    if (openMenu && !openMenu.root.contains(e.target)) closeMenu();
    if (!$("picker").hidden && !$("picker").contains(e.target) && !$("dueBtn").contains(e.target)) closePicker();
    if (!$("panel-tag-menu").hidden && !e.target.closest(".tf__tags")) $("panel-tag-menu").hidden = true;
    if (!$("mentionMenu").hidden && !e.target.closest(".comment-editor")) closeMentions();
  });

  /* ── Name, pin and the two handling ticks ───────────────────────────── */
  var nameAtFocus = "";
  $("panel-field-name").addEventListener("focus", function () { nameAtFocus = this.value; });
  $("panel-field-name").addEventListener("keydown", function (e) { if (e.key === "Enter") this.blur(); if (e.key === "Escape") { this.value = nameAtFocus; this.blur(); } });
  $("panel-field-name").addEventListener("blur", function () {
    var v = this.value.trim();
    if (!v) { this.value = nameAtFocus; return; }
    if (v !== nameAtFocus) log("renamed the task to <b>" + esc(v) + "</b>");
  });
  $("pin").addEventListener("click", function () {
    var on = this.getAttribute("aria-pressed") !== "true";
    this.setAttribute("aria-pressed", String(on));
    this.style.color = on ? "var(--accent)" : "";
    this.querySelector("svg").style.fill = on ? "currentColor" : "none";
  });
  document.querySelectorAll(".tpr__tick[data-tick]").forEach(function (t) {
    function turn() {
      var on = t.getAttribute("aria-checked") !== "true";
      t.setAttribute("aria-checked", String(on));
      t.textContent = on ? "✓" : "";
      log("turned " + (on ? "on" : "off") + " <b>" + esc(t.getAttribute("aria-label").toLowerCase()) + "</b>");
    }
    t.addEventListener("click", turn);
    t.addEventListener("keydown", function (e) { if (e.key === " " || e.key === "Enter") { e.preventDefault(); turn(); } });
  });


  /* ── More: Copy link, Duplicate, Archive, Delete (task.trash to the bin, task.restore by its batch) ── */
  var taskState = "live", noticeTimer = null;
  function notice(html, onUndo, sticky) {
    var n = $("taskNotice");
    clearTimeout(noticeTimer);
    n.innerHTML = html + (onUndo ? ' <button type="button" class="btn btn--ghost" id="noticeAct">' + (sticky ? "Restore" : "Undo") + "</button>" : "");
    n.hidden = false;
    n.dataset.state = sticky ? "held" : "receipt";
    if (onUndo) $("noticeAct").addEventListener("click", onUndo);
    if (!sticky) noticeTimer = setTimeout(function () { if (taskState === "live") n.hidden = true; else showHeld(); }, 6000);
  }
  function showHeld() {
    if (taskState === "archived") notice("Archived · this task is out of every list until it is restored.", restore, true);
    else if (taskState === "binned") notice("In the bin · it is removed for good when the business's retention window ends.", restore, true);
    else $("taskNotice").hidden = true;
  }
  function setState(next) {
    taskState = next;
    document.querySelector(".dsplit").dataset.taskState = next;
    $("archiveItem").textContent = next === "archived" ? "Restore from archive" : "Archive";
  }
  function restore() {
    var was = taskState; setState("live");
    notice(was === "binned" ? "Restored from the bin." : "Restored from the archive.");
    log(was === "binned" ? "restored the task from the bin" : "restored the task from the archive");
  }
  function closeMore() { $("moreMenu").hidden = true; $("moreBtn").setAttribute("aria-expanded", "false"); }
  $("moreBtn").addEventListener("click", function (e) {
    e.stopPropagation(); $("deleteConfirm").hidden = true;
    var open = $("moreMenu").hidden; $("moreMenu").hidden = !open; this.setAttribute("aria-expanded", String(open));
    if (open) $("moreMenu").querySelector("[role=menuitem]").focus();
  });
  $("moreMenu").addEventListener("keydown", function (e) {
    var items = Array.prototype.slice.call(this.querySelectorAll("[role=menuitem]")), i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); document.activeElement.click(); }
    else if (e.key === "Escape") { closeMore(); $("moreBtn").focus(); }
  });
  $("moreMenu").addEventListener("click", function (e) {
    var it = e.target.closest("[data-act]"); if (!it) return;
    closeMore();
    var act = it.dataset.act;
    if (act === "copy") {
      var url = location.origin + "/task/T-48";
      var done = function (ok) { notice(ok ? "Link copied." : "Copy did not work. The address is " + esc(url)); };
      try { navigator.clipboard.writeText(url).then(function () { done(true); }, function () { done(false); }); } catch (err) { done(false); }
    } else if (act === "duplicate") {
      notice("Duplicated as <b>T-49</b>, without its comments, time or history.");
      log("duplicated the task as <b>T-49</b>");
    } else if (act === "archive") {
      if (taskState === "archived") return restore();
      setState("archived");
      notice("Task archived.", function () { setState("live"); $("taskNotice").hidden = true; log("undid the archive"); });
      log("archived the task");
    } else if (act === "delete") {
      $("deleteConfirm").hidden = false; $("deleteCancel").focus();
    }
  });
  $("deleteCancel").addEventListener("click", function () { $("deleteConfirm").hidden = true; $("moreBtn").focus(); });
  $("deleteGo").addEventListener("click", function () {
    $("deleteConfirm").hidden = true;
    setState("binned");
    notice("1 task moved to the bin.", function () { setState("live"); $("taskNotice").hidden = true; log("undid moving the task to the bin"); });
    log("moved the task to the bin");
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest("#moreWrap")) { closeMore(); $("deleteConfirm").hidden = true; }
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("deleteConfirm").hidden) { $("deleteConfirm").hidden = true; $("moreBtn").focus(); } });

  /* ── Team / Agent perspectives and the sliding tab mark ─────────────── */
  function placeMark(strip) {
    var on = strip.querySelector('[aria-selected="true"]'), mark = strip.querySelector(".cmtabs__mark");
    if (!on || !mark) return;
    mark.style.left = on.offsetLeft + "px"; mark.style.width = on.offsetWidth + "px";
  }
  function wireTabs(strip, onSelect) {
    var tabs = Array.prototype.slice.call(strip.querySelectorAll('[role="tab"]'));
    function select(tab) {
      tabs.forEach(function (t) { var on = t === tab; t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1; });
      placeMark(strip); onSelect(tab.dataset.tab);
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { select(t); });
      t.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        var next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
        next.focus(); select(next);
      });
    });
    placeMark(strip);
    return select;
  }
  wireTabs($("perspTabs"), function (id) { $("pane-team").hidden = id !== "team"; $("pane-agent").hidden = id !== "agent"; });

  /* ── Due date (PanelDue + DatePicker) ───────────────────────────────── */
  var pickMonth = null;
  function renderDue() {
    $("dueText").textContent = task.due ? (function (d) { return DAYS[d.getDay()] + " " + d.getDate() + " " + MONTHS[d.getMonth()]; })(fromIso(task.due)) : "Not set";
  }
  function openPicker() {
    var d = task.due ? fromIso(task.due) : new Date(NOW);
    pickMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    renderPicker();
    var p = $("picker"), r = $("dueBtn").getBoundingClientRect();
    p.hidden = false;
    var left = Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - p.offsetWidth - 16);
    p.style.left = Math.max(16, left) + "px";
    p.style.top = (r.bottom + window.scrollY + 4) + "px";
    $("dueBtn").setAttribute("aria-expanded", "true");
  }
  function closePicker() { $("picker").hidden = true; $("dueBtn").setAttribute("aria-expanded", "false"); }
  function renderPicker() {
    $("pkMonth").textContent = MONTHS[pickMonth.getMonth()] + " " + pickMonth.getFullYear();
    var first = (pickMonth.getDay() + 6) % 7, days = new Date(pickMonth.getFullYear(), pickMonth.getMonth() + 1, 0).getDate();
    var html = "", cell = 0, row = "<tr>";
    for (var i = 0; i < first; i++) { row += "<td></td>"; cell++; }
    for (var d = 1; d <= days; d++) {
      var day = iso(new Date(pickMonth.getFullYear(), pickMonth.getMonth(), d));
      row += '<td role="gridcell" class="dpk__day" data-day="' + day + '" data-today="' + (day === iso(NOW)) + '" aria-selected="' + (day === task.due) + '" tabindex="-1">' + d + "</td>";
      if (++cell % 7 === 0) { html += row + "</tr>"; row = "<tr>"; }
    }
    if (cell % 7) html += row + "</tr>";
    $("pkDays").innerHTML = html;
  }
  function setDue(day) {
    closePicker();
    if (day === task.due) return;
    task.due = day; renderDue();
    log(day ? "set the due date to <b>" + esc($("dueText").textContent) + "</b>" : "cleared the due date");
  }
  $("dueBtn").addEventListener("click", function () { if ($("picker").hidden) openPicker(); else closePicker(); });
  $("pkPrev").addEventListener("click", function () { pickMonth.setMonth(pickMonth.getMonth() - 1); renderPicker(); });
  $("pkNext").addEventListener("click", function () { pickMonth.setMonth(pickMonth.getMonth() + 1); renderPicker(); });
  $("pkDays").addEventListener("click", function (e) { var td = e.target.closest("[data-day]"); if (td) setDue(td.dataset.day); });
  $("picker").addEventListener("click", function (e) {
    var b = e.target.closest("[data-quick]"); if (!b) return;
    if (b.dataset.quick === "clear") return setDue(null);
    var d = new Date(NOW); d.setDate(d.getDate() + +b.dataset.quick); setDue(iso(d));
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("picker").hidden) { closePicker(); $("dueBtn").focus(); } });

  /* ── Tags (TagField: input, menu, chips) ────────────────────────────── */
  function renderTags() {
    $("tagChips").innerHTML = task.tags.map(function (t, i) {
      return '<span class="chip chip--soft chip--tag">' + esc(t) + '<button type="button" class="chip__x" data-i="' + i + '" aria-label="Remove the tag ' + esc(t) + '">' + icon("x") + "</button></span>";
    }).join("");
    $("panel-tag-input").placeholder = task.tags.length ? "Add another…" : "Add a tag…";
  }
  $("tagChips").addEventListener("click", function (e) {
    var b = e.target.closest(".chip__x"); if (!b) return;
    var t = task.tags.splice(+b.dataset.i, 1)[0]; renderTags(); log("removed the tag <b>" + esc(t) + "</b>");
  });
  function addTag(t) {
    t = t.trim(); $("panel-tag-menu").hidden = true; $("panel-tag-input").value = "";
    if (!t || task.tags.indexOf(t) >= 0) return;
    task.tags.push(t); renderTags(); log("added the tag <b>" + esc(t) + "</b>");
  }
  function tagMenu() {
    var q = $("panel-tag-input").value.trim().toLowerCase();
    var list = TAG_SUGGESTIONS.filter(function (t) { return task.tags.indexOf(t) < 0 && t.toLowerCase().indexOf(q) >= 0; });
    if (q && !list.some(function (t) { return t.toLowerCase() === q; })) list.push("Create “" + $("panel-tag-input").value.trim() + "”");
    var ul = $("panel-tag-menu");
    ul.innerHTML = list.map(function (t, i) { return '<li role="option" class="menu__opt' + (i === 0 ? " is-active" : "") + '" data-t="' + esc(t) + '"><span class="menu__check"></span><span>' + esc(t) + "</span></li>"; }).join("");
    ul.hidden = list.length === 0;
  }
  function tagValue(li) { var t = li.dataset.t; return t.indexOf("Create “") === 0 ? t.slice(8, -1) : t; }
  $("panel-tag-input").addEventListener("focus", tagMenu);
  $("panel-tag-input").addEventListener("input", tagMenu);
  $("panel-tag-input").addEventListener("keydown", function (e) {
    var ul = $("panel-tag-menu"), opts = Array.prototype.slice.call(ul.children), a = opts.findIndex(function (li) { return li.classList.contains("is-active"); });
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && opts.length) {
      e.preventDefault(); if (a >= 0) opts[a].classList.remove("is-active");
      a = (a + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length; opts[a].classList.add("is-active");
    } else if (e.key === "Enter") { e.preventDefault(); if (!ul.hidden && a >= 0) addTag(tagValue(opts[a])); else addTag(this.value); }
    else if (e.key === "Escape") { ul.hidden = true; }
  });
  $("panel-tag-menu").addEventListener("mousedown", function (e) { e.preventDefault(); });
  $("panel-tag-menu").addEventListener("click", function (e) { var li = e.target.closest("[data-t]"); if (li) addTag(tagValue(li)); });

  /* ── Description ────────────────────────────────────────────────────── */
  var desc = $("task-description"), descAtFocus = "", savedRange = null;
  function inDesc(node) { return node && desc.contains(node.nodeType === 1 ? node : node.parentNode); }
  function blockOf() {
    var sel = window.getSelection(); if (!sel.rangeCount || !inDesc(sel.anchorNode)) return null;
    var n = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode;
    while (n && n !== desc && !/^(P|H1|H2|H3|LI|DIV|BLOCKQUOTE)$/.test(n.tagName)) n = n.parentNode;
    return n === desc ? null : n;
  }
  function isHeading(b) { return !!b && /^H[123]$/.test(b.tagName); }
  function inQuote() { var b = blockOf(); while (b && b !== desc) { if (b.tagName === "BLOCKQUOTE") return true; b = b.parentNode; } return false; }
  function unquote() {
    var q = blockOf(); while (q && q.tagName !== "BLOCKQUOTE") q = q.parentNode;
    if (!q) return;
    var frag = document.createDocumentFragment(), loose = null, first = null;
    Array.prototype.slice.call(q.childNodes).forEach(function (n) {
      var block = n.nodeType === 1 && /^(P|H1|H2|H3|UL|OL|DIV)$/.test(n.tagName);
      if (block) { loose = null; frag.appendChild(n); first = first || n; return; }
      if (!loose) { loose = document.createElement("p"); frag.appendChild(loose); first = first || loose; }
      loose.appendChild(n);
    });
    q.replaceWith(frag);
    if (first) { var r = document.createRange(); r.selectNodeContents(first); r.collapse(false); var sl = window.getSelection(); sl.removeAllRanges(); sl.addRange(r); }
  }
  var STYLES = [{ tag: "p", label: "Normal text" }, { tag: "h1", label: "Heading 1" }, { tag: "h2", label: "Heading 2" }, { tag: "h3", label: "Heading 3" }];
  function currentStyle() { var b = blockOf(); return b && isHeading(b) ? b.tagName.toLowerCase() : "p"; }
  function closeStyles() {
    var ul = $("rtHeading").querySelector(".menu"); if (ul) ul.remove();
    $("rtHeading").classList.remove("is-open"); $("rtHeadingBtn").setAttribute("aria-expanded", "false");
  }
  function openStyles() {
    closeStyles();
    var cur = currentStyle(), ul = document.createElement("ul");
    ul.className = "menu menu--select drt__styles md"; ul.setAttribute("role", "listbox"); ul.setAttribute("aria-label", "Text style");
    ul.innerHTML = STYLES.map(function (st, i) {
      var on = st.tag === cur;
      return '<li role="option" class="menu__opt' + (on ? " is-active" : "") + '" aria-selected="' + on + '" data-style="' + st.tag + '"><span class="menu__check" aria-hidden="true">' + (on ? icon("check") : "") + '</span><span class="drt__opt drt__opt--' + st.tag + '">' + st.label + "</span></li>";
    }).join("");
    ul.addEventListener("mousedown", function (e) { e.preventDefault(); });
    ul.addEventListener("click", function (e) { var li = e.target.closest("[data-style]"); if (li) applyStyle(li.dataset.style); });
    $("rtHeading").appendChild(ul); $("rtHeading").classList.add("is-open"); $("rtHeadingBtn").setAttribute("aria-expanded", "true");
  }
  function applyStyle(tag) {
    closeStyles(); desc.focus();
    document.execCommand("formatBlock", false, tag);
    paintBar();
  }
  document.addEventListener("mousedown", function (e) { if (!e.target.closest("#rtHeading")) closeStyles(); });
  function paintBar() {
    var b = blockOf();
    document.querySelectorAll("#rtBar [data-cmd]").forEach(function (btn) {
      var c = btn.dataset.cmd, on = false;
      try {
        if (c === "bold" || c === "italic" || c === "underline" || c === "insertUnorderedList" || c === "insertOrderedList") on = document.queryCommandState(c);
      } catch (e) { on = false; }
      if (c === "heading") { on = isHeading(b); $("rtHeadingWord").textContent = on ? b.tagName : "H"; }
      if (c === "quote") on = inQuote();
      if (btn.hasAttribute("aria-pressed")) btn.setAttribute("aria-pressed", String(!!on));
    });
  }
  document.addEventListener("selectionchange", function () { if (document.activeElement === desc) paintBar(); });
  desc.addEventListener("focus", function () { descAtFocus = desc.innerHTML; });
  $("descField").addEventListener("focusout", function (e) {
    if ($("descField").contains(e.relatedTarget)) return;
    $("rtLink").hidden = true;
    if (desc.innerHTML !== descAtFocus) { descAtFocus = desc.innerHTML; log("edited the <b>description</b>"); }
  });
  desc.addEventListener("keydown", function (e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    var k = e.key.toLowerCase(), cmd = k === "b" ? "bold" : k === "i" ? "italic" : k === "u" ? "underline" : null;
    if (!cmd) return;
    e.preventDefault(); document.execCommand(cmd, false, null); paintBar();
  });
  desc.addEventListener("paste", function (e) {
    e.preventDefault();
    document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain"));
  });
  $("rtBar").addEventListener("mousedown", function (e) { if (e.target.closest("[data-cmd]")) e.preventDefault(); });
  $("rtBar").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-cmd]"); if (!btn) return;
    var c = btn.dataset.cmd;
    if (document.activeElement !== desc) desc.focus();
    if (c === "heading") {
      if ($("rtHeading").classList.contains("is-open")) closeStyles(); else openStyles();
      return;
    } else if (c === "quote") {
      if (inQuote()) unquote(); else document.execCommand("formatBlock", false, "blockquote");
    } else if (c === "link") {
      var sel = window.getSelection();
      savedRange = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      $("rtLink").hidden = false; $("rtLinkInput").value = ""; $("rtLinkInput").focus();
      return;
    } else document.execCommand(c, false, null);
    paintBar();
  });
  $("rtLinkInput").addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    var url = this.value.trim();
    $("rtLink").hidden = true; desc.focus();
    if (savedRange) { var s2 = window.getSelection(); s2.removeAllRanges(); s2.addRange(savedRange); }
    if (e.key === "Enter" && url) {
      if (!/^https?:\/\//i.test(url)) url = "https://" + url;
      if (savedRange && savedRange.collapsed) document.execCommand("insertHTML", false, '<a href="' + esc(url) + '">' + esc(url.replace(/^https?:\/\//, "")) + "</a>");
      else document.execCommand("createLink", false, url);
    }
  });

  /* ── Subtasks (SubtaskList + SubtaskRows) ───────────────────────────── */
  function renderSteps() {
    var live = steps.filter(function (s) { return !s.done; }), finished = steps.filter(function (s) { return s.done; });
    var shown = live.concat(showFinished ? finished : []);
    $("steps").innerHTML = shown.map(function (s) {
      return '<li class="sb__step" data-step="' + s.id + '" data-done="' + s.done + '">' +
        '<span class="tpr__tick" role="checkbox" tabindex="0" data-step-tick="' + s.id + '" aria-label="' + esc(s.title) + '" aria-checked="' + s.done + '">' + (s.done ? "✓" : "") + "</span>" +
        '<a class="sb__step-title" href="#" data-open="' + s.id + '">' + esc(s.title) + "</a>" + avatar(s.who) +
        '<button class="row-remove" type="button" data-step-remove="' + s.id + '" aria-label="Remove subtask ' + esc(s.title) + '" title="Remove subtask">×</button></li>';
    }).join("");
    var done = finished.length, pct = steps.length ? Math.round(done / steps.length * 100) : 0;
    $("stepCount").textContent = done + " of " + steps.length + " done · " + pct + "%";
    $("teamCount").textContent = live.length || "";
    var fold = $("finishedFold");
    fold.hidden = finished.length === 0;
    fold.textContent = showFinished ? "Hide finished" : "Show finished (" + finished.length + ")";
    fold.setAttribute("aria-expanded", String(showFinished));
  }
  function tick(id) {
    var s = steps.filter(function (x) { return x.id === id; })[0]; if (!s) return;
    s.done = !s.done; renderSteps();
    log((s.done ? "completed " : "reopened ") + "<b>" + esc(s.title) + "</b>");
  }
  $("steps").addEventListener("click", function (e) {
    var t = e.target.closest("[data-step-tick]"); if (t) return tick(t.dataset.stepTick);
    var r = e.target.closest("[data-step-remove]");
    if (r) { var i = steps.findIndex(function (s) { return s.id === r.dataset.stepRemove; }); var s = steps.splice(i, 1)[0]; renderSteps(); log("removed the subtask <b>" + esc(s.title) + "</b>"); return; }
    if (e.target.closest("[data-open]")) e.preventDefault();
  });
  $("steps").addEventListener("keydown", function (e) { var t = e.target.closest("[data-step-tick]"); if (t && (e.key === " " || e.key === "Enter")) { e.preventDefault(); tick(t.dataset.stepTick); var again = document.querySelector('[data-step-tick="' + t.dataset.stepTick + '"]'); if (again) again.focus(); } });
  $("finishedFold").addEventListener("click", function () { showFinished = !showFinished; renderSteps(); });
  var stepSeq = 7;
  $("stepAdd").addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    var v = this.value.trim(); if (!v) return;
    steps.push({ id: "s" + stepSeq++, title: v, done: false, who: ME }); this.value = "";
    renderSteps(); log("added the subtask <b>" + esc(v) + "</b>");
  });

  /* ── Activity (read-only log, grouped by day, older days folded) ────── */
  function renderActivity() {
    var rows = activity.filter(function (a) { return showOnly === "all" || a.kind === "work"; }).slice().sort(function (a, b) { return b.at - a.at; });
    var days = [];
    rows.forEach(function (a) {
      var last = days[days.length - 1];
      if (last && sameDay(last.date, a.at)) last.rows.push(a); else days.push({ date: a.at, rows: [a] });
    });
    var KEEP = 2;
    var html = days.map(function (d, i) {
      if (i >= KEEP && !olderOpen) return "";
      return '<div class="dact__day"><div class="dact__date sbact__meta">' + dayWord(d.date) + '</div><div class="sbact">' + d.rows.map(function (a) {
        var p = PEOPLE[a.who];
        var pointer = a.kind === "chat" ? ' <button type="button" class="btn btn--text" data-jump="' + a.ref + '">view</button>' : "";
        return '<div class="sbact__row dact__row' + (a.fresh ? " is-fresh" : "") + '" data-kind="' + a.kind + '">' + avatar(a.who) +
          '<span class="sb__state"><b>' + esc(a.who === ME ? "You" : p.first) + "</b> " + a.html + pointer + "</span>" +
          '<time class="sbact__meta">' + (a.fresh ? "just now" : clock(a.at)) + "</time></div>";
      }).join("") + "</div></div>";
    }).join("");
    var hidden = days.length - KEEP;
    if (hidden > 0) html += '<button class="tt__more" type="button" id="olderFold" aria-expanded="' + olderOpen + '">' + (olderOpen ? "Hide earlier days" : "Show " + hidden + " earlier " + (hidden === 1 ? "day" : "days")) + "</button>";
    if (!rows.length) html = '<div class="empty empty--inline"><p class="empty__title">Nothing has happened on this one yet.</p></div>';
    $("activity").innerHTML = html;
  }
  $("activity").addEventListener("click", function (e) {
    if (e.target.closest("#olderFold")) { olderOpen = !olderOpen; renderActivity(); return; }
    var j = e.target.closest("[data-jump]"); if (j) jumpTo(j.dataset.jump);
  });
  document.querySelectorAll("[data-show]").forEach(function (b) {
    b.addEventListener("click", function () {
      showOnly = b.dataset.show;
      document.querySelectorAll("[data-show]").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      renderActivity();
    });
  });

  /* ── Time: one line (TaskTimerButton + LogBox + Totals), entries folded ── */
  var timer = null;
  function total() { return entries.reduce(function (s, e) { return s + e.min; }, 0); }
  function renderTime() {
    var t = total(), est = task.estimate ? +task.estimate : null;
    var running = timer ? " · running " + Math.floor((Date.now() - timer.start) / 60000) + "m " + String(Math.floor((Date.now() - timer.start) / 1000) % 60).padStart(2, "0") + "s" : "";
    $("timeTotal").textContent = minutesText(t) + (est === null ? " logged" : " of " + minutesText(est)) + running;
    var burn = $("burn");
    burn.hidden = est === null;
    if (est !== null) { burn.firstChild.style.width = Math.min(100, Math.round(t / est * 100)) + "%"; burn.dataset.danger = String(t > est); }
    var fold = $("entriesFold");
    var words = (entriesOpen ? "Hide the " : "Show the ") + entries.length + (entries.length === 1 ? " time entry" : " time entries");
    fold.setAttribute("aria-label", words); fold.title = words;
    fold.style.color = entriesOpen ? "var(--text)" : "";
    fold.setAttribute("aria-expanded", String(entriesOpen));
    $("entries").hidden = !entriesOpen;
    $("entries").innerHTML = entries.map(function (e) {
      return '<li class="sb__step" data-time-entry="' + e.id + '">' + avatar(e.who) +
        '<span class="sb__step-title">' + e.on.getDate() + " " + MON[e.on.getMonth()] + "</span>" +
        '<span class="card__sub" data-time-note title="' + esc(e.note) + '">' + esc(e.note || "Add a note") + "</span>" +
        '<span class="ttime__duration">' + minutesText(e.min) + "</span>" +
        '<button type="button" class="row-remove" aria-label="Delete time entry" title="Delete time entry" data-time-delete="' + e.id + '">×</button></li>';
    }).join("");
  }
  var entrySeq = 5;
  function addEntry(min, note) {
    entries.unshift({ id: "e" + entrySeq++, who: ME, on: now(), note: note, min: min });
    renderTime(); log("logged <b>" + minutesText(min) + "</b>" + (note ? " · " + esc(note.toLowerCase()) : ""));
  }
  $("timerBtn").addEventListener("click", function () {
    if (!timer) {
      timer = { start: Date.now(), tick: setInterval(renderTime, 1000) };
      this.innerHTML = icon("stop") + "<span>Stop</span>";
      this.classList.add("btn--primary");
    } else {
      clearInterval(timer.tick);
      var min = Math.max(1, Math.ceil((Date.now() - timer.start) / 60000));
      timer = null;
      this.innerHTML = icon("play") + "<span>Start timer</span>";
      this.classList.remove("btn--primary");
      addEntry(min, "");
    }
    renderTime();
  });
  function logTyped() {
    var v = $("logInput").value, min = parseDur(v), err = $("logError");
    if (!v.trim()) return;
    if (!min) { err.textContent = "Write it like 1h 30m, 45m or 90."; err.hidden = false; $("logInput").setAttribute("aria-invalid", "true"); return; }
    err.hidden = true; $("logInput").removeAttribute("aria-invalid"); $("logInput").value = "";
    addEntry(min, "");
  }
  $("logBtn").addEventListener("click", logTyped);
  $("logInput").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); logTyped(); } });
  $("entriesFold").addEventListener("click", function () { entriesOpen = !entriesOpen; renderTime(); });
  $("entries").addEventListener("click", function (e) {
    var d = e.target.closest("[data-time-delete]"); if (!d) return;
    var i = entries.findIndex(function (x) { return x.id === d.dataset.timeDelete; }); var gone = entries.splice(i, 1)[0];
    renderTime(); log("deleted a <b>" + minutesText(gone.min) + "</b> time entry");
  });

  /* ── Conversation (Comments + Thread) ───────────────────────────────── */
  var talkTab = "internal";
  var mentionRe = new RegExp("@(" + TEAM.map(function (id) { return PEOPLE[id].first; }).join("|") + ")\\b", "g");
  function bodyHtml(text) { return esc(text).replace(mentionRe, '<b class="dmention">@$1</b>'); }
  function msgHtml(c, prev) {
    var p = PEOPLE[c.who];
    var cont = prev && prev.who === c.who && prev.audience === c.audience && (c.at - prev.at) < 10 * 60000 && !c.parent;
    var replies = comments.filter(function (r) { return r.parent === c.id; });
    var own = c.who === ME;
    return '<article class="msg msg--' + c.audience + (cont ? " msg--cont" : "") + '" data-comment-id="' + c.id + '" data-audience="' + c.audience + '">' +
      '<span class="msg__avatar" aria-hidden="true">' + (cont ? "" : avatar(c.who)) + "</span>" +
      '<div class="msg__body">' +
      (cont ? "" : '<div class="msg__meta"><b>' + esc(p.client ? p.name + " · Meridian Dental" : p.name) + '</b><time class="msg__at">' + stamp(c.at) + "</time>" +
        '<span class="msg__audience" data-comment-audience="' + c.audience + '">' + (c.audience === "internal" ? "Internal" : "Client") + "</span>" +
        (c.signal === "owed" ? '<span> · </span><span class="msg__signal" data-signal="owed" title="The client is waiting on a reply from the team.">Reply owed</span>' : "") + "</div>") +
      '<p class="card__body">' + bodyHtml(c.body) + "</p>" +
      '<div class="msg__acts">' + (c.parent ? "" : '<button type="button" class="btn btn--ghost" data-comment-act="reply" data-reply="' + c.id + '">Reply</button>') +
      (own ? '<button type="button" class="btn btn--ghost" data-comment-act="delete" data-delete="' + c.id + '" aria-label="Delete your message" title="Delete your message">×</button>' : "") + "</div>" +
      (replies.length ? '<div class="msg__replies" data-replies="">' + replies.map(function (r) { return msgHtml(r, null); }).join("") + "</div>" : "") +
      "</div></article>";
  }
  function renderTalk(keepScroll) {
    var panel = $("talkPanel");
    var list = comments.filter(function (c) { return !c.parent && (talkTab === "all" || c.audience === talkTab); }).sort(function (a, b) { return a.at - b.at; });
    $("nInternal").textContent = comments.filter(function (c) { return c.audience === "internal"; }).length;
    $("nClient").textContent = comments.filter(function (c) { return c.audience === "client"; }).length;
    if (!list.length) {
      var empty = { internal: "No internal notes on this task yet.", client: "Nothing has been said to the client on this task yet.", all: "Nothing has been said on this task yet." }[talkTab];
      panel.innerHTML = '<div class="empty empty--inline"><p class="empty__title">' + empty + "</p></div>";
    } else {
      panel.innerHTML = '<div class="thread" data-comments="list">' + list.map(function (c, i) { return msgHtml(c, list[i - 1]); }).join("") + "</div>";
    }
    if (!keepScroll) panel.scrollTop = panel.scrollHeight;
    var box = $("commentBody");
    var aud = audience();
    box.placeholder = aud === "internal" ? "Add an internal note… @mention someone" : "Reply to the client…";
    renderReplying();
  }
  function audience() { if (replyTo) return comments.filter(function (c) { return c.id === replyTo; })[0].audience; return talkTab === "client" ? "client" : "internal"; }
  var selectTalk = wireTabs($("talkTabs"), function (id) { talkTab = id; renderTalk(); });

  function renderReplying() {
    var old = document.querySelector('[data-comment="replying"]'); if (old) old.remove();
    if (!replyTo) return;
    var c = comments.filter(function (x) { return x.id === replyTo; })[0];
    var line = c.body.replace(/\s+/g, " "); if (line.length > 60) line = line.slice(0, 59) + "…";
    var p = document.createElement("p");
    p.className = "card__sub"; p.dataset.comment = "replying";
    p.innerHTML = "Replying to “" + esc(line) + "” " + '<button type="button" class="btn btn--ghost" id="cancelReply">Cancel</button>';
    $("composer").insertBefore(p, $("composer").firstChild);
    $("cancelReply").addEventListener("click", function () { replyTo = null; renderTalk(true); $("commentBody").focus(); });
  }
  $("talkPanel").addEventListener("click", function (e) {
    var r = e.target.closest("[data-reply]");
    if (r) { replyTo = r.dataset.reply; renderTalk(true); $("commentBody").focus(); return; }
    var d = e.target.closest("[data-delete]");
    if (d) { comments = comments.filter(function (c) { return c.id !== d.dataset.delete && c.parent !== d.dataset.delete; }); activity = activity.filter(function (a) { return a.ref !== d.dataset.delete; }); renderTalk(true); renderActivity(); }
  });

  function jumpTo(id) {
    var c = comments.filter(function (x) { return x.id === id; })[0]; if (!c) return;
    var tabId = c.audience;
    if (talkTab !== tabId && talkTab !== "all") selectTalk(document.querySelector('#talkTabs [data-tab="' + tabId + '"]'));
    var el = document.querySelector('#talkPanel [data-comment-id="' + id + '"]'); if (!el) return;
    var panel = $("talkPanel");
    if (window.matchMedia("(max-width: 900px)").matches) el.scrollIntoView({ behavior: "smooth", block: "center" });
    else panel.scrollTo({ top: el.offsetTop - panel.offsetTop - 24, behavior: "smooth" });
    el.classList.remove("is-flash"); void el.offsetWidth; el.classList.add("is-flash");
  }

  /* Composer with @mention suggestions (CommentComposer). */
  var box = $("commentBody"), mention = null;
  function fit() { box.style.height = "auto"; box.style.height = Math.min(160, Math.max(39, box.scrollHeight + 2)) + "px"; }
  function closeMentions() { mention = null; $("mentionMenu").hidden = true; box.removeAttribute("aria-controls"); box.removeAttribute("aria-activedescendant"); }
  function findMention() {
    if (audience() !== "internal") return null;
    var upto = box.value.slice(0, box.selectionStart), m = upto.match(/(^|\s)@([A-Za-z]*)$/);
    return m ? { start: upto.length - m[2].length - 1, query: m[2].toLowerCase() } : null;
  }
  function renderMentions() {
    var found = findMention();
    if (!found) return closeMentions();
    var list = TEAM.filter(function (id) { return PEOPLE[id].name.toLowerCase().split(" ").some(function (w) { return w.indexOf(found.query) === 0; }); });
    var active = mention && mention.query === found.query ? Math.min(mention.active, Math.max(0, list.length - 1)) : 0;
    mention = { start: found.start, query: found.query, list: list, active: active };
    $("mentionList").innerHTML = list.length ? list.map(function (id, i) {
      return '<li role="option" id="mention-' + i + '" class="menu__opt' + (i === active ? " is-active" : "") + '" aria-selected="' + (i === active) + '" data-person="' + id + '">@' + esc(PEOPLE[id].name) + "</li>";
    }).join("") : '<li class="menu__empty">No matching people</li>';
    $("mentionMenu").hidden = false;
    box.setAttribute("aria-controls", "mentionList");
    if (list.length) box.setAttribute("aria-activedescendant", "mention-" + active);
  }
  function pickMention(id) {
    var first = PEOPLE[id].first, end = box.selectionStart;
    box.value = box.value.slice(0, mention.start) + "@" + first + " " + box.value.slice(end);
    var caret = mention.start + first.length + 2;
    box.setSelectionRange(caret, caret); closeMentions(); box.focus(); fit();
  }
  box.addEventListener("input", function () { fit(); renderMentions(); });
  box.addEventListener("click", renderMentions);
  box.addEventListener("keydown", function (e) {
    if (mention && !$("mentionMenu").hidden && mention.list.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); mention.active = (mention.active + (e.key === "ArrowDown" ? 1 : -1) + mention.list.length) % mention.list.length; renderMentions(); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mention.list[mention.active]); return; }
    }
    if (e.key === "Escape" && mention) { e.preventDefault(); closeMentions(); return; }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
  $("mentionList").addEventListener("mousedown", function (e) { e.preventDefault(); });
  $("mentionList").addEventListener("click", function (e) { var li = e.target.closest("[data-person]"); if (li) pickMention(li.dataset.person); });

  var commentSeq = 7;
  function send() {
    var text = box.value.trim(); if (!text) { box.focus(); return; }
    var aud = audience(), id = "c" + commentSeq++;
    var c = { id: id, who: ME, audience: aud, at: now(), body: text };
    if (replyTo) c.parent = replyTo;
    comments.push(c);
    if (aud === "client") comments.forEach(function (x) { if (x.signal === "owed") x.signal = null; });
    replyTo = null; box.value = ""; fit(); closeMentions();
    renderTalk();
    var named = (text.match(mentionRe) || []).map(function (m) { return "<b>" + esc(m) + "</b>"; });
    log((aud === "client" ? "replied to the client" : "messaged in chat") + (named.length ? ", mentioning " + named.join(", ") : ""), "chat", c.parent || id);
    box.focus();
  }
  $("composer").addEventListener("submit", function (e) { e.preventDefault(); send(); });


  /* ── Resizable chat column: EdgeGrip's behaviour (edge "left": drag, ArrowLeft widens, ArrowRight narrows,
        16px a step, 64px with Shift, Home resets), plus double-click to reset. Width remembered per viewer. ── */
  (function () {
    var KEY = "opsastro.mockD.chatWidth.v8", MIN = 300, STEP = 16, BIG_STEP = 64;
    var grip = $("splitHandle"), split = document.querySelector(".dsplit"), drag = null;
    function maxW() { return Math.round(window.innerWidth * 0.6); }
    function dflt() { return Math.round(window.innerWidth * 0.3); }
    function held(w) { return Math.max(MIN, Math.min(Math.round(w), maxW())); }
    var width = dflt(), chosen = false;
    try { var saved = parseInt(localStorage.getItem(KEY), 10); if (saved) { width = saved; chosen = true; } } catch (e) { /* storage blocked: the default */ }
    function apply(commit) {
      width = held(width);
      split.style.setProperty("--chat-w", width + "px");
      grip.setAttribute("aria-valuenow", String(width)); grip.setAttribute("aria-valuemin", String(MIN)); grip.setAttribute("aria-valuemax", String(maxW()));
      placeMark($("talkTabs"));
      if (commit) chosen = true;
      if (commit) { try { localStorage.setItem(KEY, String(width)); } catch (e) { /* not remembered */ } }
    }
    grip.addEventListener("pointerdown", function (e) {
      if (drag) return;
      drag = { pointer: e.pointerId, at: e.clientX, value: width };
      grip.setPointerCapture(e.pointerId); split.setAttribute("data-dragging", "");
    });
    grip.addEventListener("pointermove", function (e) {
      if (!drag || drag.pointer !== e.pointerId) return;
      width = drag.value - (e.clientX - drag.at); apply(false);
    });
    function end(e) {
      if (!drag || drag.pointer !== e.pointerId) return;
      width = drag.value - (e.clientX - drag.at); drag = null;
      split.removeAttribute("data-dragging"); apply(true);
    }
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", function () { width = dflt(); apply(true); });
    grip.addEventListener("keydown", function (e) {
      var step = e.shiftKey ? BIG_STEP : STEP;
      if (e.key === "ArrowLeft") width += step;
      else if (e.key === "ArrowRight") width -= step;
      else if (e.key === "Home") width = dflt();
      else return;
      e.preventDefault(); apply(true);
    });
    window.addEventListener("resize", function () { if (!chosen) width = dflt(); apply(false); });
    apply(false);
  })();

  /* ── First paint ────────────────────────────────────────────────────── */
  ["assignee", "estimate", "category", "stage", "status"].forEach(renderSelect);
  renderWhoseMove(); renderDue(); renderTags(); renderSteps(); renderTime(); renderActivity(); renderTalk();
  window.addEventListener("resize", function () { placeMark($("perspTabs")); placeMark($("talkTabs")); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { placeMark($("perspTabs")); placeMark($("talkTabs")); });
})();
