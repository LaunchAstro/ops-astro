// SPDX-License-Identifier: AGPL-3.0-only
/* Concept C: the task as a document. Everything here changes in-memory demo state only.
   Nothing is saved, sent or published. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var TODAY = new Date(2026, 11, 10); /* the mockup's "today", so the sample dates always read the same */
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  /* ── Small helpers ──────────────────────────────────────────────────── */
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return el;
  }
  function icon(name, cls) {
    var t = document.createElement("span");
    t.innerHTML = '<svg class="ic ' + (cls || "") + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
    return t.firstChild;
  }
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function parseISO(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function daysFrom(d) { return Math.round((d - TODAY) / 86400000); }
  function fmtDate(d) { return DAYS[d.getDay()] + " " + d.getDate() + " " + MON[d.getMonth()] + (d.getFullYear() !== TODAY.getFullYear() ? " " + d.getFullYear() : ""); }
  function relDay(d) {
    var n = daysFrom(d);
    if (n === 0) return "today";
    if (n === 1) return "tomorrow";
    if (n === -1) return "yesterday";
    return n > 0 ? "in " + n + " days" : -n + " days overdue";
  }
  function fmtDur(min) {
    var hrs = Math.floor(min / 60), m = Math.round(min % 60);
    if (!hrs) return m + "m";
    return hrs + "h" + (m ? " " + String(m).padStart(2, "0") + "m" : "");
  }
  function parseDur(text) {
    var t = text.toLowerCase(), hm = t.match(/(\d+(?:\.\d+)?)\s*h/), mm = t.match(/(\d+)\s*m/), total = 0;
    if (hm) total += parseFloat(hm[1]) * 60;
    if (mm) total += parseInt(mm[1], 10);
    if (!hm && !mm && /^\s*\d+\s*$/.test(t)) total = parseInt(t, 10);
    return Math.round(total);
  }
  function caretToEnd(el) {
    el.focus();
    var r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  }

  /* ── Sample data ────────────────────────────────────────────────────── */
  var people = {
    nm: { name: "Nathan Mulligan", short: "Nathan", ini: "NM" },
    ps: { name: "Priya Shah", short: "Priya Shah", ini: "PS" },
    ai: { name: "AI agent", short: "AI agent", agent: true },
    kl: { name: "Dr Kate Lim", short: "Dr Kate Lim", ini: "KL" }
  };
  var STATUS = [
    { value: "Needs review", tone: "warning" }, { value: "Active", tone: "info" },
    { value: "Waiting on client", tone: "muted" }, { value: "On hold", tone: "faint" }, { value: "Complete", tone: "success" }
  ];
  var CLIENTS = ["Meridian Dental", "Apex Fitness Studio", "Harbourline Physio", "Kestrel Roofing", "Northgate Vet"];
  var PROJECTS = ["Website Projects", "SEO Retainer", "Google Ads", "Monthly Reporting", "No project"];
  var CATEGORIES = ["Admin", "Branding", "Content", "Dev & Integrations", "Paid Ads", "Reporting", "SEO", "Videography", "Website Edits"];
  var STAGES = ["Awareness", "Trust", "Enquiries", "Sales", "Retention", "Advocacy", "Ops"];
  var ESTIMATES = [15, 30, 60, 90, 120, 180, 240, 480];
  var PROPS = [
    { id: "status", label: "Status", main: true }, { id: "assignee", label: "Assignee", main: true },
    { id: "due", label: "Due date", main: true }, { id: "estimate", label: "Estimate", main: true },
    { id: "client", label: "Client", main: true }, { id: "project", label: "Project", main: true },
    { id: "category", label: "Category" }, { id: "stage", label: "Stage" },
    { id: "tags", label: "Tags", wide: true }, { id: "link", label: "Page link", wide: true },
    { id: "clientAccess", label: "Client access", toggle: true }, { id: "adhoc", label: "Ad hoc", toggle: true },
    { id: "rank", label: "Rank" }
  ];
  var task = {
    status: "Needs review", assignee: "nm", due: "2026-12-12", estimate: 90, client: "Meridian Dental",
    project: "Website Projects", category: "Content", stage: "Enquiries",
    tags: ["Emergency page", "Hero copy", "Q4 enquiries"], link: "meridiandental.com.au/emergency",
    clientAccess: true, adhoc: true
  };
  var todos = [
    { id: "t1", text: "Pull 14 days of emergency-page enquiries", done: true, who: "ps" },
    { id: "t2", text: "Draft the replacement opening", done: true, who: "ai" },
    { id: "t3", text: "Check the same-day claim with Compliance & claims", done: true, who: "ps" },
    { id: "approve", text: "Approve the rewritten hero (v2)", done: false, who: "nm", linked: true },
    { id: "publish", text: "Publish the line to the emergency page", done: false, who: "ai", linked: true },
    { id: "t6", text: "Check enquiries a fortnight after it goes live", done: false, who: "nm" }
  ];
  var notes = [
    { who: "nm", text: "Kate says most emergency calls come in after work. That is why the 7pm line sits in the first sentence." },
    { who: "ps", text: "Use the 14 days of enquiries I pulled as the baseline when we check again a fortnight after it goes live." },
    { who: "ai", text: "The “since 2009” line is no longer in the opening. It can move to the second paragraph if you want to keep it." }
  ];
  var comments = {
    internal: [
      { who: "ps", time: "9 Dec, 2:14 pm", text: "Compliance is fine with “same-day emergency slots every weekday” as long as we don't promise treatment on the day. v2 uses that wording." },
      { who: "ai", time: "Today, 8:11 am", text: "Version 2 is ready for you. Checks recorded: no duplicate headline in the copy inventory; same-day wording states availability, not a clinical outcome." }
    ],
    client: [
      { who: "kl", name: "Dr Kate Lim · Meridian Dental", time: "9 Dec, 4:40 pm", text: "Could the first line say we answer the phone until 7pm? Most of our emergency calls come in after work.", signal: "owed" }
    ]
  };
  var activity = [
    { meta: "Today, 8:11 am · AI agent", text: "Proposed version 2 for approval" },
    { meta: "Today, 8:11 am · AI agent", text: "Status changed to Needs review" },
    { meta: "9 Dec, 4:40 pm · Dr Kate Lim", text: "Client message" },
    { meta: "9 Dec, 2:14 pm · Priya Shah", text: "Internal note" },
    { meta: "9 Dec, 1:30 pm · Priya Shah", text: "Step ticked: Check the same-day claim with Compliance & claims" }
  ];
  var history = [
    { meta: "2 hours ago · AI agent", text: "Proposed version 2" },
    { meta: "2 hours ago · AI agent", text: "Status changed to Needs review" },
    { meta: "Yesterday · Priya Shah", text: "Step ticked" },
    { meta: "3 days ago · Nathan", text: "Due date and client access changed" },
    { meta: "3 days ago · Nathan", text: "Created" }
  ];
  var timeLog = [
    { who: "ps", when: "9 Dec", what: "Compliance check on the same-day wording", min: 25 },
    { who: "nm", when: "9 Dec", what: "Read v1 with Priya", min: 15 },
    { who: "ps", when: "8 Dec", what: "Pulled the enquiry numbers for the brief", min: 15 },
    { who: "nm", when: "6 Dec", what: "Set up the task and wrote the brief", min: 10 }
  ];
  var gate = { state: "waiting", version: 2, ask: "" };

  function av(id) {
    var p = people[id];
    if (!p) return h("span", { class: "av av--none", title: "Nobody yet" });
    var el = h("span", { class: "av" + (p.agent ? " av--agent" : ""), title: (p.agent ? "The " : "") + p.name });
    if (p.agent) el.appendChild(icon("sparkles")); else el.textContent = p.ini;
    return el;
  }
  function dot(status) {
    var s = STATUS.filter(function (x) { return x.value === status; })[0];
    return h("i", { class: "dot", "data-tone": s ? s.tone : "muted" });
  }

  /* ── Saved, history, toast ──────────────────────────────────────────── */
  var savedTimer, toastTimer;
  function changed(text, who) {
    if (text) {
      history.unshift({ meta: "Just now · " + (who || "Nathan"), text: text, fresh: true });
      activity.unshift({ meta: "Just now · " + (who || "Nathan"), text: text, fresh: true });
      if (drawerOpen) renderStream();
    }
    var s = $("saved");
    s.textContent = "Saving…"; s.classList.add("is-busy");
    clearTimeout(savedTimer);
    savedTimer = setTimeout(function () { s.textContent = "Saved just now"; s.classList.remove("is-busy"); }, 600);
  }
  function toast(text) {
    var t = $("toast");
    t.textContent = text; t.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("is-on"); }, 3200);
  }

  /* ── Popover: one floating layer for every menu ─────────────────────── */
  var pop = $("pop"), popOwner = null;
  function openPop(anchor, build, opts) {
    opts = opts || {};
    var owner = opts.owner || anchor;
    if (popOwner === owner) { closePop(true); return; }
    closePop();
    pop.innerHTML = "";
    build(pop);
    pop.hidden = false;
    pop.style.position = opts.fixed ? "fixed" : "absolute";
    var r = anchor.getBoundingClientRect(), w = pop.offsetWidth, ph = pop.offsetHeight;
    var vw = document.documentElement.clientWidth, vh = window.innerHeight;
    var left = opts.alignRight ? r.right - w : r.left - 10;
    left = Math.max(12, Math.min(left, vw - w - 12));
    var top = r.bottom + 6;
    if (top + ph > vh - 12 && r.top - ph - 6 > 12) top = r.top - ph - 6;
    if (!opts.fixed) { left += window.scrollX; top += window.scrollY; }
    pop.style.left = left + "px"; pop.style.top = top + "px";
    popOwner = owner;
    owner.setAttribute("aria-expanded", "true");
    var first = pop.querySelector(".is-on") || pop.querySelector("button, input");
    if (first) first.focus({ preventScroll: true });
  }
  function closePop(refocus) {
    if (!popOwner) return;
    var o = popOwner;
    popOwner = null;
    pop.hidden = true; pop.innerHTML = "";
    o.setAttribute("aria-expanded", "false");
    if (refocus && o.focus) o.focus({ preventScroll: true });
  }
  document.addEventListener("mousedown", function (e) {
    if (popOwner && !pop.contains(e.target) && !popOwner.contains(e.target)) closePop();
  });
  window.addEventListener("resize", function () { closePop(); });
  pop.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    var items = Array.prototype.slice.call(pop.querySelectorAll(".menu__i"));
    if (!items.length) return;
    e.preventDefault();
    var i = items.indexOf(document.activeElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  });
  function menu(anchor, items, current, onPick, opts) {
    opts = opts || {};
    openPop(anchor, function (p) {
      var list = h("div", { class: "menu", role: "listbox" });
      items.forEach(function (it) {
        var on = it.value === current;
        list.appendChild(h("button", {
          class: "menu__i" + (on ? " is-on" : ""), type: "button", role: "option", "aria-selected": String(on),
          onclick: function () { closePop(true); if (!on) onPick(it.value); }
        }, [it.lead || null, h("span", { class: "menu__l", text: it.label }), it.hint ? h("span", { class: "menu__h", text: it.hint }) : null, on ? icon("check", "menu__tick") : null]));
      });
      p.appendChild(list);
      if (opts.extra) opts.extra(p);
    }, opts);
  }
  function simpleMenu(anchor, owner, list, current, onPick) {
    menu(anchor, list.map(function (x) { return { value: x, label: x }; }), current, onPick, { owner: owner });
  }

  /* ── Properties ─────────────────────────────────────────────────────── */
  function buildProp(p) {
    var v = h("span", { class: "prop__v", id: "v-" + p.id });
    var isField = p.id === "tags" || p.id === "link";
    var row = h(isField ? "div" : "button", {
      class: "prop" + (p.wide ? " prop--wide" : ""), type: isField ? null : "button", "data-prop": p.id,
      role: p.toggle ? "switch" : null, "aria-haspopup": isField || p.toggle ? null : "true"
    }, [h("span", { class: "prop__k", text: p.label }), v]);
    if (isField) row.addEventListener("click", function (e) { if (!e.target.closest("button, a, input")) { var i = row.querySelector("input"); if (i) i.focus(); } });
    else row.addEventListener("click", function () { openProp(p.id, row); });
    return row;
  }
  function fillProp(id) {
    var v = $("v-" + id);
    if (!v) return;
    v.innerHTML = "";
    var add = function () { for (var i = 0; i < arguments.length; i++) if (arguments[i]) v.appendChild(arguments[i]); };
    var t = function (text, cls) { return h("span", { class: cls || "prop__t", text: text }); };
    switch (id) {
      case "status": add(dot(task.status), t(task.status)); break;
      case "assignee": add(av(task.assignee), t(task.assignee ? people[task.assignee].name : "Nobody yet", task.assignee ? "" : "prop__empty")); break;
      case "due":
        if (!task.due) { add(t("No date", "prop__empty")); break; }
        var d = parseISO(task.due);
        add(icon("calendar", "prop__ic"), t(fmtDate(d)), t(relDay(d), "prop__hint" + (daysFrom(d) < 0 ? " is-late" : "")));
        break;
      case "estimate": add(task.estimate ? t(fmtDur(task.estimate)) : t("No estimate", "prop__empty")); break;
      case "client": case "project": case "category": case "stage": add(t(task[id])); break;
      case "tags":
        task.tags.forEach(function (tag, i) {
          add(h("span", { class: "tag" }, [tag, h("button", { class: "tag__x", type: "button", "aria-label": "Remove the tag " + tag, onclick: function () { task.tags.splice(i, 1); fillProp("tags"); changed("Tag removed: " + tag); } }, [icon("x")])]));
        });
        var tin = h("input", { class: "tag__in", type: "text", placeholder: "Add a tag…", "aria-label": "Add a tag" });
        tin.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            var val = tin.value.trim();
            if (!val) return;
            task.tags.push(val); fillProp("tags"); changed("Tag added: " + val);
            $("v-tags").querySelector("input").focus();
          } else if (e.key === "Backspace" && !tin.value && task.tags.length) {
            var gone = task.tags.pop(); fillProp("tags"); changed("Tag removed: " + gone);
            $("v-tags").querySelector("input").focus();
          }
        });
        add(tin);
        break;
      case "link":
        var lin = h("input", { class: "link__in", type: "text", value: task.link, placeholder: "Paste a page link…", "aria-label": "Page link", spellcheck: "false" });
        lin.addEventListener("keydown", function (e) { if (e.key === "Enter") lin.blur(); });
        lin.addEventListener("change", function () { task.link = lin.value.trim().replace(/^https?:\/\//, ""); fillProp("link"); renderGate(); changed(task.link ? "Page link changed" : "Page link removed"); });
        add(lin);
        if (task.link) add(h("a", { class: "link__go", href: "https://" + task.link, target: "_blank", rel: "noopener", "aria-label": "Open the page in a new tab" }, [icon("external")]));
        break;
      case "clientAccess":
        add(h("i", { class: "sw" + (task.clientAccess ? " is-on" : "") }), t(task.clientAccess ? "On" : "Off"), t(task.clientAccess ? "the client can see this" : "hidden from the client", "prop__hint prop__hint--soft"));
        break;
      case "adhoc":
        add(h("i", { class: "sw" + (task.adhoc ? " is-on" : "") }), t(task.adhoc ? "Yes" : "No"), t(task.adhoc ? "outside the plan" : "part of the plan", "prop__hint prop__hint--soft"));
        break;
      case "rank": add(t("#4"), t("worked out for you", "prop__hint prop__hint--soft")); break;
    }
    var row = v.parentNode;
    if (row.getAttribute("role") === "switch") row.setAttribute("aria-checked", String(!!task[id]));
  }
  function setProp(id, value, logText) {
    task[id] = value;
    fillProp(id);
    if (id === "estimate") renderTimer();
    if (id === "client") { $("crumbClient").textContent = value; if (gate.state !== "asking") renderGate(); }
    changed(logText);
  }
  function openProp(id, row) {
    var anchor = $("v-" + id);
    switch (id) {
      case "status":
        return menu(anchor, STATUS.map(function (s) { return { value: s.value, label: s.value, lead: dot(s.value) }; }), task.status,
          function (v) { setProp("status", v, "Status changed to " + v); }, { owner: row });
      case "assignee":
        return menu(anchor, [
          { value: "nm", label: "Nathan Mulligan", lead: av("nm") }, { value: "ps", label: "Priya Shah", lead: av("ps") },
          { value: "ai", label: "AI agent", lead: av("ai"), hint: "copy" }, { value: "", label: "Nobody yet", lead: av("") }
        ], task.assignee, function (v) { setProp("assignee", v, v ? "Assigned to " + people[v].name : "Assignee removed"); }, { owner: row });
      case "due":
        return openPop(anchor, function (p) {
          calendar(p, task.due, function (v) { closePop(true); setProp("due", v, v ? "Due date changed to " + fmtDate(parseISO(v)) : "Due date removed"); });
        }, { owner: row });
      case "estimate":
        var pick = function (m) { setProp("estimate", m, "Estimate changed to " + fmtDur(m)); };
        return menu(anchor, ESTIMATES.map(function (m) { return { value: m, label: fmtDur(m) }; }), task.estimate, pick, {
          owner: row,
          extra: function (p) {
            var inp = h("input", { class: "pop__in", type: "text", placeholder: "Or type one, like 2h 15m", "aria-label": "Type an estimate" });
            inp.addEventListener("keydown", function (e) {
              if (e.key !== "Enter") { inp.classList.remove("is-bad"); return; }
              var m = parseDur(inp.value);
              if (m > 0) { closePop(true); pick(m); } else inp.classList.add("is-bad");
            });
            p.appendChild(h("div", { class: "pop__foot" }, [inp]));
          }
        });
      case "client": return simpleMenu(anchor, row, CLIENTS, task.client, function (v) { setProp("client", v, "Client changed to " + v); });
      case "project": return simpleMenu(anchor, row, PROJECTS, task.project, function (v) { setProp("project", v, "Project changed to " + v); });
      case "category": return simpleMenu(anchor, row, CATEGORIES, task.category, function (v) { setProp("category", v, "Category changed to " + v); });
      case "stage": return simpleMenu(anchor, row, STAGES, task.stage, function (v) { setProp("stage", v, "Stage changed to " + v); });
      case "clientAccess": return setProp("clientAccess", !task.clientAccess, "Client access turned " + (task.clientAccess ? "off" : "on"));
      case "adhoc": return setProp("adhoc", !task.adhoc, "Ad hoc turned " + (task.adhoc ? "off" : "on"));
      case "rank":
        return openPop(anchor, function (p) {
          var n = h("p", { class: "pop__note" });
          n.appendChild(h("b", { text: "4th in the queue" }));
          n.appendChild(document.createTextNode("Ops Astro works this out from the task, so you don't set it by hand."));
          n.appendChild(h("span", { class: "mono", text: "impact 8 × confidence 7 × ease 6 × priority 1.25 × age 1.05 = 441" }));
          p.appendChild(n);
        }, { owner: row });
    }
  }
  function calendar(p, value, onPick) {
    var view = value ? parseISO(value) : new Date(TODAY);
    view.setDate(1);
    var box = h("div", { class: "cal" });
    p.appendChild(box);
    function draw(keepFocus) {
      box.innerHTML = "";
      var prev = h("button", { class: "cal__nav cal__nav--prev", type: "button", "aria-label": "Previous month", onclick: function () { view.setMonth(view.getMonth() - 1); draw("prev"); } }, [icon("chevron")]);
      var next = h("button", { class: "cal__nav cal__nav--next", type: "button", "aria-label": "Next month", onclick: function () { view.setMonth(view.getMonth() + 1); draw("next"); } }, [icon("chevron")]);
      box.appendChild(h("div", { class: "cal__h" }, [prev, h("b", { text: MONTHS[view.getMonth()] + " " + view.getFullYear() }), next]));
      var g = h("div", { class: "cal__g" });
      ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].forEach(function (d) { g.appendChild(h("span", { text: d })); });
      var lead = (view.getDay() + 6) % 7, count = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
      for (var i = 0; i < lead; i++) g.appendChild(h("i"));
      for (var n = 1; n <= count; n++) (function (n) {
        var d = new Date(view.getFullYear(), view.getMonth(), n), key = iso(d);
        g.appendChild(h("button", {
          class: "cal__d" + (key === iso(TODAY) ? " is-today" : "") + (key === value ? " is-on" : ""), type: "button",
          "aria-label": fmtDate(d), text: String(n), onclick: function () { onPick(key); }
        }));
      })(n);
      box.appendChild(g);
      var quick = function (label, val) { return h("button", { class: "inlink", type: "button", text: label, onclick: function () { onPick(val); } }); };
      var mon = addDays(TODAY, ((8 - TODAY.getDay()) % 7) || 7);
      box.appendChild(h("div", { class: "cal__q" }, [quick("Today", iso(TODAY)), quick("Tomorrow", iso(addDays(TODAY, 1))), quick("Next Monday", iso(mon)), quick("No date", "")]));
      if (keepFocus) box.querySelector(".cal__nav--" + keepFocus).focus();
    }
    draw();
  }
  function renderProps() {
    var main = $("propsMain"), more = $("propsMore");
    main.innerHTML = ""; more.innerHTML = "";
    PROPS.forEach(function (p) { (p.main ? main : more).appendChild(buildProp(p)); });
    PROPS.forEach(function (p) { fillProp(p.id); });
  }
  function setMore(open) {
    $("propsMore").hidden = !open;
    $("moreProps").setAttribute("aria-expanded", String(open));
    $("moreLabel").textContent = open ? "Fewer properties" : PROPS.filter(function (p) { return !p.main; }).length + " more properties";
    try { localStorage.setItem("concept-c-more", open ? "1" : ""); } catch (e) { /* storage unavailable */ }
  }
  $("moreProps").addEventListener("click", function () { closePop(); setMore($("propsMore").hidden); });

  /* ── Editable text: title, description, brief, the proposed wording ─── */
  document.addEventListener("paste", function (e) {
    var el = e.target.closest && e.target.closest("[contenteditable]");
    if (!el) return;
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData("text/plain");
    if (el.hasAttribute("data-single")) text = text.replace(/\s+/g, " ");
    document.execCommand("insertText", false, text);
  });
  document.addEventListener("keydown", function (e) {
    var el = e.target.closest && e.target.closest("[contenteditable][data-single]");
    if (el && e.key === "Enter") { e.preventDefault(); el.blur(); }
  });
  document.addEventListener("input", function (e) {
    var el = e.target.closest && e.target.closest("[contenteditable]");
    if (el && !el.textContent.trim()) el.innerHTML = "";
  });
  function watch(el, onChange) {
    var before = el.textContent;
    el.addEventListener("focus", function () { before = el.textContent; });
    el.addEventListener("blur", function () {
      var now = el.textContent.trim();
      if (now !== before.trim()) { onChange(now, before); before = now; }
    });
  }
  watch($("title"), function (now) { document.title = (now || "Untitled task") + " · T-48"; changed("Title changed"); });
  watch($("description"), function () { changed("Description changed"); });
  Array.prototype.forEach.call(document.querySelectorAll("[data-log]"), function (el) {
    watch(el, function () { changed(el.getAttribute("data-log")); });
  });
  watch($("proposal"), function (now, before) {
    if (!now) { $("proposal").textContent = before; return; }
    if (gate.state !== "waiting") { $("proposal").textContent = before; toast("Undo the decision first, then edit the wording."); return; }
    gate.version += 1;
    gate.edited = true;
    var t = todos.filter(function (x) { return x.id === "approve"; })[0];
    if (t) t.text = t.text.replace(/\(v\d+\)/, "(v" + gate.version + ")");
    $("checksMeta").textContent = "re-running on v" + gate.version;
    $("checksNote").hidden = false;
    $("checksNote").textContent = "You changed the wording, so it is now version " + gate.version + ". The two wording checks run again on it before anything is published.";
    renderGate(); renderTodos();
    var ver = gate.version;
    setTimeout(function () {
      if (gate.version !== ver) return;
      $("checksMeta").textContent = "3 of 3 passed · v" + ver;
      $("checksNote").textContent = "You changed the wording, so it became version " + ver + ". The two wording checks ran again on it (pretend, in this mockup).";
    }, 2200);
    changed("Proposed wording edited, now version " + gate.version);
    toast("Your edit is version " + gate.version + ". Approving now approves your wording.");
  });

  /* ── Checklist ──────────────────────────────────────────────────────── */
  function todoNote(t) {
    if (t.done) return null;
    if (t.id === "approve") {
      if (gate.state === "changes") return h("span", { class: "todo__note", text: "Changes requested. Back with you when the next version is ready." });
      return h("span", { class: "todo__note" }, ["Ticks itself when you approve ", h("button", { class: "inlink", type: "button", onclick: goToDeliverable }, ["the new line", icon("down")])]);
    }
    if (t.id === "publish") return h("span", { class: "todo__note", text: gate.state === "approved" ? "The agent is doing this now." : "The agent does this once you approve." });
    return null;
  }
  function renderTodos() {
    var list = $("todos");
    list.innerHTML = "";
    todos.forEach(function (t) {
      var text = h("span", { class: "todo__text", contenteditable: "true", spellcheck: "false", "data-single": true, role: "textbox", "aria-label": "Step", text: t.text });
      text.addEventListener("blur", function () {
        var now = text.textContent.trim();
        if (!now) { todos.splice(todos.indexOf(t), 1); renderTodos(); changed("Step removed: " + t.text); return; }
        if (now !== t.text) { t.text = now; changed("Step reworded"); }
      });
      var box = h("button", { class: "todo__box", type: "button", role: "checkbox", "aria-checked": String(t.done), "aria-label": (t.done ? "Untick: " : "Tick: ") + t.text, onclick: function () { tick(t); } }, [icon("check")]);
      var who = h("button", { class: "who", type: "button", "aria-haspopup": "true", "aria-label": "Who does this step: " + (people[t.who] ? people[t.who].name : "nobody yet") }, [av(t.who)]);
      who.addEventListener("click", function () {
        menu(who, [
          { value: "nm", label: "Nathan Mulligan", lead: av("nm") }, { value: "ps", label: "Priya Shah", lead: av("ps") },
          { value: "ai", label: "AI agent", lead: av("ai") }, { value: "", label: "Nobody yet", lead: av("") }
        ], t.who, function (v) { t.who = v; renderTodos(); changed("Step handed to " + (v ? people[v].name : "nobody")); }, { alignRight: true });
      });
      list.appendChild(h("li", { class: "todo" + (t.done ? " is-done" : ""), "data-id": t.id }, [box, h("div", { class: "todo__main" }, [text, todoNote(t)]), who]));
    });
    var done = todos.filter(function (t) { return t.done; }).length;
    $("todoCount").textContent = done + " of " + todos.length;
    $("todoBar").style.width = (todos.length ? Math.round(done / todos.length * 100) : 0) + "%";
  }
  function tick(t) {
    if (t.linked && !t.done) {
      goToDeliverable();
      toast(t.id === "approve" ? "This step ticks itself when you approve the new line." : "The agent ticks this once it has published.");
      return;
    }
    if (t.linked && t.done) { toast("Undo the decision under the new line to untick this."); return; }
    t.done = !t.done;
    renderTodos();
    changed((t.done ? "Step ticked: " : "Step unticked: ") + t.text);
  }
  $("todoAdd").addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    var val = this.value.trim();
    if (!val) return;
    todos.push({ id: "n" + Date.now(), text: val, done: false, who: "nm" });
    this.value = "";
    renderTodos();
    changed("Step added: " + val);
  });
  function goToDeliverable() {
    var c = $("compare");
    c.scrollIntoView({ behavior: "smooth", block: "center" });
    c.classList.add("is-flash");
    setTimeout(function () { c.classList.remove("is-flash"); }, 1400);
  }

  /* ── The deliverable and its decision ───────────────────────────────── */
  function renderGate() {
    var v = "v" + gate.version, foot = $("gate"), now = $("now");
    foot.innerHTML = ""; now.innerHTML = "";
    now.setAttribute("data-state", gate.state);
    now.appendChild(h("span", { class: "now__dot" }));
    var say = h("span");
    now.appendChild(say);
    var lead = function (bold, rest) { say.appendChild(h("b", { text: bold })); say.appendChild(document.createTextNode(" " + rest)); };
    var p = h("p", { class: "compare__say" });
    var undo = h("button", { class: "btn btn--quiet", type: "button", text: "Undo", onclick: function () { decide("waiting"); } });
    var approveTodo = todos.filter(function (t) { return t.id === "approve"; })[0];
    var publishTodo = todos.filter(function (t) { return t.id === "publish"; })[0];
    if (approveTodo) approveTodo.done = gate.state === "approved";
    if (publishTodo) publishTodo.done = false;

    $("proposal").setAttribute("contenteditable", gate.state === "waiting" ? "true" : "false");
    $("nowLabel").textContent = "On the page now";

    if (gate.state === "waiting" || gate.state === "asking") {
      lead("Your move.", "Version " + gate.version + " of the new opening line is written" + (gate.edited ? ", with your edit" : " and checked") + ". Read it, then approve it or ask for changes. ");
      say.appendChild(h("button", { class: "inlink", type: "button", onclick: goToDeliverable }, ["Jump to it", icon("down")]));
      $("newLabel").textContent = "Would become · " + v + (gate.edited ? " · your wording" : "");
      $("delivMeta").textContent = v + " · nothing published";
    }
    if (gate.state === "waiting") {
      p.textContent = "Approving lets the agent make this one change on the " + task.client + " emergency page. Nothing goes live until you do.";
      foot.appendChild(p);
      foot.appendChild(h("div", { class: "compare__acts" }, [
        h("button", { class: "btn", type: "button", text: "Request changes", onclick: function () { gate.state = "asking"; renderGate(); } }),
        h("button", { class: "btn btn--primary", type: "button", id: "approveBtn", text: "Approve " + v, onclick: function () { decide("approved"); } })
      ]));
    } else if (gate.state === "asking") {
      var ta = h("textarea", { rows: "3", id: "askInput", placeholder: "For example: lead with the 7pm phone line, then the same-day slots." });
      var send = function () {
        var val = ta.value.trim();
        if (!val) { ta.focus(); return; }
        gate.ask = val;
        gate.askComment = { who: "nm", time: "Just now", text: "Changes wanted on " + v + ": " + val };
        comments.internal.push(gate.askComment);
        decide("changes");
      };
      ta.addEventListener("keydown", function (e) { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); });
      foot.appendChild(h("div", { class: "ask" }, [
        h("label", { for: "askInput", text: "What should change? The agent reads this and writes the next version." }), ta,
        h("div", { class: "ask__row" }, [
          h("button", { class: "btn btn--quiet", type: "button", text: "Cancel", onclick: function () { gate.state = "waiting"; renderGate(); } }),
          h("button", { class: "btn btn--primary", type: "button", text: "Send to the agent", onclick: send })
        ])
      ]));
      ta.focus({ preventScroll: true });
    } else if (gate.state === "approved") {
      lead("Approved.", "The agent can now publish the new line to the emergency page. One step is left after that: check enquiries a fortnight on.");
      $("newLabel").textContent = "Approved · " + v;
      $("delivMeta").textContent = v + " · approved, publishing next";
      p.appendChild(icon("check"));
      p.appendChild(h("b", { text: "Approved by Nathan, just now." }));
      p.appendChild(document.createTextNode(" This exact wording (" + v + ") is cleared to go on " + (task.link || "the emergency page") + ". In this mockup nothing is really published."));
      foot.appendChild(p);
      foot.appendChild(h("div", { class: "compare__acts" }, [undo]));
    } else if (gate.state === "changes") {
      lead("With the agent.", "You asked for changes. Version " + (gate.version + 1) + " will come back here for your approval.");
      $("newLabel").textContent = "Changes requested · " + v;
      $("delivMeta").textContent = v + " · changes requested";
      p.appendChild(h("b", { text: "Changes requested by Nathan, just now." }));
      p.appendChild(document.createTextNode(" “" + gate.ask + "” Your note is also in the comments."));
      foot.appendChild(p);
      foot.appendChild(h("div", { class: "compare__acts" }, [undo]));
    }
    renderJobs();
    updateCounts();
  }
  function decide(state) {
    var was = gate.state;
    gate.state = state;
    if (state === "approved") { setStatusQuiet("Active"); changed("Approved version " + gate.version); toast("Approved. The step in the checklist ticked itself."); }
    else if (state === "changes") { setStatusQuiet("Active"); changed("Changes requested on version " + gate.version); toast("Sent to the agent, and added to the comments."); }
    else {
      setStatusQuiet("Needs review");
      if (was === "changes") {
        var at = comments.internal.indexOf(gate.askComment);
        if (at > -1) comments.internal.splice(at, 1);
        gate.ask = ""; gate.askComment = null;
      }
      changed("Decision undone");
    }
    renderGate();
    renderTodos();
  }
  function setStatusQuiet(v) { task.status = v; fillProp("status"); }
  function renderJobs() {
    var s = gate.state;
    var rows = [
      { n: "1", t: "Read the live hero and 14 days of enquiries", s: "Done", c: "is-done" },
      { n: "2", t: "Draft the replacement opening", s: "Done · v1", c: "is-done" },
      { n: "3", t: "Check the wording against the page copy inventory", s: "Done", c: "is-done" },
      { n: "4", t: "Check the same-day claim against Compliance & claims", s: "Done · v2", c: "is-done" },
      { n: "5", t: "Your approval of the rewritten hero",
        s: s === "approved" ? "Approved" : s === "changes" ? "Changes requested" : "Waiting on you", c: s === "approved" ? "is-done" : "is-now" },
      { n: "6", t: "Publish the line to the emergency page", s: s === "approved" ? "Up next" : "Waits on step 5", c: s === "approved" ? "is-now" : "" }
    ];
    var list = $("jobs");
    list.innerHTML = "";
    rows.forEach(function (r) {
      list.appendChild(h("li", { class: r.c }, [h("span", { class: "jobs__n", text: r.n }), h("b", { text: r.t }), h("span", { class: "jobs__s", text: r.s })]));
    });
    $("jobsMeta").textContent = (s === "approved" ? 5 : 4) + " of 6 steps done";
  }
  $("clientNote").addEventListener("click", function () { openDrawer("client", this); });

  /* ── Notes ──────────────────────────────────────────────────────────── */
  function renderNotes(focusIndex) {
    var list = $("noteList");
    list.innerHTML = "";
    notes.forEach(function (n, i) {
      var p = h("p", { class: "note__t", contenteditable: "true", spellcheck: "false", role: "textbox", "aria-label": "Note by " + people[n.who].name, text: n.text });
      p.addEventListener("input", function () { n.text = p.textContent; n.touched = true; });
      p.addEventListener("blur", function () { if (n.touched) { n.touched = false; changed(n.text.trim() ? "Note edited" : null); } });
      p.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          notes.splice(i + 1, 0, { who: "nm", text: "" });
          renderNotes(i + 1);
        } else if (e.key === "Backspace" && !p.textContent.trim() && notes.length > 0) {
          e.preventDefault();
          notes.splice(i, 1);
          renderNotes(Math.max(0, i - 1));
        }
      });
      list.appendChild(h("div", { class: "note" }, [av(n.who), p]));
    });
    if (focusIndex != null && list.children[focusIndex]) caretToEnd(list.children[focusIndex].querySelector(".note__t"));
  }
  $("noteAdd").addEventListener("click", function () { notes.push({ who: "nm", text: "" }); renderNotes(notes.length - 1); });

  /* ── Timer ──────────────────────────────────────────────────────────── */
  var timer = { running: false, started: 0, tick: null };
  function loggedSecs() { return timeLog.reduce(function (a, e) { return a + (e.secs != null ? e.secs : e.min * 60); }, 0); }
  function sessionSecs() { return timer.running ? Math.floor((Date.now() - timer.started) / 1000) : 0; }
  function fmtClock(secs, withSecs) {
    var out = fmtDur(Math.floor(secs / 60));
    return withSecs ? out + " " + String(secs % 60).padStart(2, "0") + "s" : out;
  }
  function renderTimer() {
    var total = loggedSecs() + sessionSecs();
    $("timerNow").textContent = fmtClock(total, timer.running);
    $("timerOf").textContent = task.estimate ? " / " + fmtDur(task.estimate) : "";
    $("timer").classList.toggle("is-running", timer.running);
    $("timer").classList.toggle("is-over", !!task.estimate && total > task.estimate * 60);
    $("timerGo").setAttribute("aria-label", timer.running ? "Stop the timer" : "Start the timer");
    $("timerGo").querySelector("use").setAttribute("href", timer.running ? "#i-stop" : "#i-play");
  }
  $("timerGo").addEventListener("click", function () {
    closePop();
    if (!timer.running) {
      timer.running = true; timer.started = Date.now();
      timer.tick = setInterval(renderTimer, 1000);
      toast("Timer started on this task.");
    } else {
      var secs = sessionSecs();
      clearInterval(timer.tick);
      timer.running = false;
      if (secs > 0) { timeLog.unshift({ who: "nm", when: "Today", what: "Timer", secs: secs }); changed("Time logged: " + (secs < 60 ? secs + "s" : fmtDur(Math.round(secs / 60)))); }
      toast(secs < 60 ? "Stopped. " + secs + " seconds added to the log." : "Stopped. " + fmtDur(Math.round(secs / 60)) + " added to the log.");
    }
    renderTimer();
  });
  $("timerRead").addEventListener("click", function () {
    var chip = $("timer");
    openPop(chip, function (p) {
      var draw = function () {
        p.innerHTML = "";
        var box = h("div", { class: "tlog" });
        box.appendChild(h("div", { class: "tlog__h" }, [h("b", { text: "Time on this task" }), h("span", { text: fmtClock(loggedSecs() + sessionSecs()) + (task.estimate ? " of " + fmtDur(task.estimate) : "") })]));
        var ul = h("ul");
        timeLog.forEach(function (e) {
          var len = e.secs != null ? (e.secs < 60 ? e.secs + "s" : fmtDur(Math.round(e.secs / 60))) : fmtDur(e.min);
          ul.appendChild(h("li", null, [av(e.who), h("span", null, [e.what, h("small", { text: e.when })]), h("i", { text: len })]));
        });
        box.appendChild(ul);
        var addBtn = function (min) {
          return h("button", { class: "inlink", type: "button", text: "+" + fmtDur(min), onclick: function () {
            timeLog.unshift({ who: "nm", when: "Today", what: "Added by hand", min: min });
            renderTimer(); changed("Time logged: " + fmtDur(min)); draw();
          } });
        };
        box.appendChild(h("div", { class: "tlog__add" }, ["Add time", addBtn(15), addBtn(30), addBtn(60)]));
        p.appendChild(box);
      };
      draw();
    }, { fixed: true, alignRight: true, owner: this });
  });

  /* ── Drawer: comments and history ───────────────────────────────────── */
  var drawerOpen = false, drawerTab = "internal", drawerFrom = null;
  function updateCounts() {
    $("nInternal").textContent = comments.internal.length;
    $("nClient").textContent = comments.client.length;
    $("commentCount").textContent = comments.internal.length + comments.client.length;
    var n = comments.client.length;
    $("clientNote").textContent = n + " client comment" + (n === 1 ? "" : "s");
  }
  function renderStream() {
    var s = $("stream"), isTalk = drawerTab === "internal" || drawerTab === "client";
    s.innerHTML = "";
    Array.prototype.forEach.call(document.querySelectorAll(".dtab"), function (b) {
      var on = b.getAttribute("data-tab") === drawerTab;
      b.classList.toggle("is-on", on); b.setAttribute("aria-selected", String(on));
    });
    $("composer").hidden = !isTalk;
    if (isTalk) {
      var list = comments[drawerTab];
      if (!list.length) s.appendChild(h("p", { class: "empty", text: drawerTab === "client" ? "Nothing has been said to the client on this task yet." : "No internal notes on this task yet." }));
      list.forEach(function (c) {
        var body = h("div", null, [h("div", { class: "cm__h" }, [h("b", { text: c.name || people[c.who].name }), h("time", { text: c.time })]), h("p", { text: c.text })]);
        if (c.signal) {
          var acts = h("div", { class: "cm__acts" }, [h("span", { class: "signal" + (c.signal === "answered" ? " is-ok" : ""), text: c.signal === "owed" ? "Waiting on your reply" : "Answered" })]);
          if (!c.madeStep) acts.appendChild(h("button", { class: "inlink", type: "button", text: "Add to the checklist", onclick: function () {
            c.madeStep = true;
            todos.push({ id: "n" + Date.now(), text: "Reply to Dr Kate Lim about the 7pm line", done: false, who: "nm" });
            renderTodos(); changed("Step added from a client message"); renderStream();
            toast("Added to the checklist, linked to her message.");
          } }));
          else acts.appendChild(h("span", { text: "On the checklist" }));
          body.appendChild(acts);
        }
        s.appendChild(h("article", { class: "cm" }, [av(c.who), body]));
      });
      $("composerInput").placeholder = drawerTab === "client" ? "Reply to Dr Kate Lim…" : "Add an internal note…";
      $("composerHint").textContent = drawerTab === "client" ? "The client will see this" : "Only your team sees this";
      $("composerHint").classList.toggle("is-client", drawerTab === "client");
    } else {
      var trail = h("ol", { class: "trail" });
      (drawerTab === "history" ? history : activity).forEach(function (e) {
        trail.appendChild(h("li", { class: e.fresh ? "is-new" : "" }, [h("span", { text: e.meta }), e.text]));
      });
      s.appendChild(trail);
    }
  }
  function openDrawer(tab, from) {
    closePop();
    drawerTab = tab || drawerTab;
    drawerFrom = from || null;
    drawerOpen = true;
    renderStream();
    $("scrim").hidden = false;
    $("drawer").inert = false;
    $("drawer").removeAttribute("inert");
    $("drawer").classList.add("is-open");
    document.body.style.overflow = "hidden";
    setTimeout(function () { (drawerTab === "internal" || drawerTab === "client" ? $("composerInput") : $("drawerClose")).focus({ preventScroll: true }); }, 60);
  }
  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    $("scrim").hidden = true;
    $("drawer").classList.remove("is-open");
    $("drawer").setAttribute("inert", "");
    document.body.style.overflow = "";
    if (drawerFrom && drawerFrom.focus) drawerFrom.focus({ preventScroll: true });
  }
  $("openComments").addEventListener("click", function () { openDrawer(drawerTab === "history" || drawerTab === "activity" ? "internal" : drawerTab, this); });
  $("openHistory").addEventListener("click", function () { openDrawer("history", this); });
  $("footHistory").addEventListener("click", function () { openDrawer("history", this); });
  $("drawerClose").addEventListener("click", closeDrawer);
  $("scrim").addEventListener("click", closeDrawer);
  Array.prototype.forEach.call(document.querySelectorAll(".dtab"), function (b) {
    b.addEventListener("click", function () { drawerTab = b.getAttribute("data-tab"); renderStream(); $("stream").scrollTop = 0; });
  });
  $("composer").addEventListener("submit", function (e) {
    e.preventDefault();
    var input = $("composerInput"), val = input.value.trim();
    if (!val || (drawerTab !== "internal" && drawerTab !== "client")) return;
    comments[drawerTab].push({ who: "nm", time: "Just now", text: val });
    if (drawerTab === "client") comments.client.forEach(function (c) { if (c.signal === "owed") c.signal = "answered"; });
    input.value = "";
    updateCounts();
    changed(drawerTab === "client" ? "Replied to the client" : "Internal note added");
    renderStream();
    $("stream").scrollTop = $("stream").scrollHeight;
  });
  $("composerInput").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
  });

  /* ── Keys, theme, reset ─────────────────────────────────────────────── */
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (popOwner) { closePop(true); return; }
    if (drawerOpen) { closeDrawer(); return; }
    if (gate.state === "asking") { gate.state = "waiting"; renderGate(); return; }
    var el = document.activeElement;
    if (el && el.isContentEditable) el.blur();
  });
  try {
    var savedTheme = localStorage.getItem("concept-c-theme");
    if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  } catch (e) { /* storage unavailable */ }
  $("themeBtn").addEventListener("click", function () {
    var next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("concept-c-theme", next); } catch (e) { /* storage unavailable */ }
  });
  $("resetBtn").addEventListener("click", function () {
    try { localStorage.removeItem("concept-c-more"); } catch (e) { /* storage unavailable */ }
    window.location.reload();
  });

  /* ── First paint ────────────────────────────────────────────────────── */
  renderProps();
  var moreOpen = false;
  try { moreOpen = localStorage.getItem("concept-c-more") === "1"; } catch (e) { /* storage unavailable */ }
  setMore(moreOpen);
  renderTodos();
  renderGate();
  renderNotes();
  renderTimer();
  document.title = $("title").textContent + " · T-48";
})();
