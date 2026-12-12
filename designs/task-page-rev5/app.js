// SPDX-License-Identifier: AGPL-3.0-only
(function () {
  "use strict";

  var comments = {
    internal: [
      { initials: "PS", name: "Priya Shah", time: "9 Dec, 2:14 pm", text: "Compliance is fine with “same-day emergency slots every weekday” as long as we don't promise treatment on the day. v2 uses that wording." },
      { initials: "AI", agent: true, name: "AI agent", time: "Today, 8:11 am", text: "Version 2 is staged. Checks recorded: no duplicate headline in the copy inventory; same-day wording states availability, not a clinical outcome." }
    ],
    client: [
      { initials: "KL", name: "Dr Kate Lim · Meridian Dental", time: "9 Dec, 4:40 pm", text: "Could the first line say we answer the phone until 7pm? Most of our emergency calls come in after work.", signal: "owed" }
    ],
    activity: [
      { meta: "Today, 8:11 am · AI agent", text: "Proposed version 2 for approval" },
      { meta: "Today, 8:11 am · AI agent", text: "Status changed to Needs review" },
      { meta: "9 Dec, 4:40 pm · Dr Kate Lim", text: "Client message" },
      { meta: "9 Dec, 2:14 pm · Priya Shah", text: "Internal note" },
      { meta: "9 Dec, 1:30 pm · Priya Shah", text: "Subtask completed: Check the same-day claim with Compliance & claims" }
    ]
  };
  var activeComments = "internal";
  var toastTimer;
  var $ = function (id) { return document.getElementById(id); };

  function showToast(message) {
    var toast = $("toast");
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove("is-visible"); }, 2600);
  }

  function addHistory(text, who) {
    var li = document.createElement("li");
    li.innerHTML = '<span class="meta"></span><span></span>';
    li.firstChild.textContent = "Just now · " + (who || "Nathan");
    li.lastChild.textContent = text;
    $("historyTrail").prepend(li);
    $("historyLine").textContent = "Just now · " + (who || "Nathan") + " · " + text;
  }

  document.querySelectorAll(".view-button").forEach(function (button) {
    button.addEventListener("click", function () {
      document.querySelectorAll(".view-button").forEach(function (item) { item.classList.toggle("is-active", item === button); });
      document.querySelectorAll(".page").forEach(function (page) { page.classList.toggle("is-visible", page.dataset.page === button.dataset.view); });
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  function showSurface(isTeam) {
    $("teamTab").setAttribute("aria-selected", String(isTeam));
    $("agentTab").setAttribute("aria-selected", String(!isTeam));
    $("teamPanel").classList.toggle("is-visible", isTeam);
    $("teamPanel").hidden = !isTeam;
    $("agentPanel").classList.toggle("is-visible", !isTeam);
    $("agentPanel").hidden = isTeam;
  }
  document.querySelectorAll("[data-surface]").forEach(function (button) {
    button.addEventListener("click", function () { showSurface(button.dataset.surface === "team"); });
  });

  document.querySelectorAll(".accordion-button").forEach(function (button) {
    button.addEventListener("click", function () {
      var open = button.getAttribute("aria-expanded") === "true";
      button.setAttribute("aria-expanded", String(!open));
      $(button.getAttribute("aria-controls")).hidden = open;
    });
  });

  /* Subtasks: progress counts every live subtask; the gate step is decided at the gate, not ticked. */
  function updateProgress() {
    var items = Array.from(document.querySelectorAll("#subtaskList .step"));
    var done = items.filter(function (item) {
      var box = item.querySelector("input");
      return box ? box.checked : item.classList.contains("is-approved");
    }).length;
    var pct = items.length ? Math.round((done / items.length) * 100) : 0;
    $("progressText").textContent = done + " of " + items.length + " done · " + pct + "%";
    $("progressBar").style.width = pct + "%";
    var open = items.length - done;
    $("teamCount").textContent = open;
    $("teamCount").hidden = open === 0;
  }

  $("subtaskList").addEventListener("change", function (event) {
    if (!event.target.matches("input[type=checkbox]")) return;
    var row = event.target.closest(".step");
    row.classList.toggle("is-done", event.target.checked);
    addHistory(event.target.checked ? "Subtask completed" : "Subtask reopened");
    updateProgress();
  });

  function addSubtask(title, ownerInitials) {
    var li = document.createElement("li");
    li.className = "step";
    li.innerHTML = '<label><input type="checkbox"><span class="tick"><svg><use href="#i-check"/></svg></span><span class="step__title"></span></label><span class="av"></span>';
    li.querySelector(".step__title").textContent = title;
    li.querySelector(".av").textContent = ownerInitials || "NM";
    $("subtaskList").appendChild(li);
    updateProgress();
  }

  $("subtaskForm").addEventListener("submit", function (event) {
    event.preventDefault();
    var input = $("subtaskInput");
    if (!input.value.trim()) return;
    addSubtask(input.value.trim());
    addHistory("Subtask added");
    input.value = "";
    showToast("Subtask added (demo only).");
  });

  /* Time: the task's own timer, and a typed log. */
  var timerStart = null, timerTick;
  $("timerButton").addEventListener("click", function () {
    var label = this.querySelector("span");
    if (timerStart === null) {
      timerStart = Date.now();
      this.classList.add("is-running");
      timerTick = setInterval(function () {
        var s = Math.floor((Date.now() - timerStart) / 1000);
        label.textContent = "Stop · " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      }, 1000);
      label.textContent = "Stop · 0:00";
    } else {
      clearInterval(timerTick);
      var mins = Math.max(1, Math.round((Date.now() - timerStart) / 60000));
      timerStart = null;
      this.classList.remove("is-running");
      label.textContent = "Start timer";
      addTimeRow(mins + "m", "Add a note");
      showToast("Timer stopped and logged (demo only).");
    }
  });
  function addTimeRow(mins, note) {
    var li = document.createElement("li");
    li.innerHTML = '<span class="av">NM</span><span class="date">Today</span><span class="note"></span><span class="mins"></span>';
    li.querySelector(".note").textContent = note;
    li.querySelector(".mins").textContent = mins;
    $("timeRows").prepend(li);
    updateTimeMore();
  }
  function updateTimeMore() {
    var count = $("timeRows").children.length;
    var open = $("timeMore").getAttribute("aria-expanded") === "true";
    $("timeMore").hidden = count <= 3;
    $("timeMore").textContent = open ? "Show fewer" : "Show all " + count + " entries";
  }
  $("timeMore").addEventListener("click", function () {
    var open = this.getAttribute("aria-expanded") !== "true";
    this.setAttribute("aria-expanded", String(open));
    this.closest(".tf__time").classList.toggle("is-open", open);
    updateTimeMore();
  });
  $("logForm").addEventListener("submit", function (event) {
    event.preventDefault();
    var value = $("logInput").value.trim();
    if (!value) return;
    addTimeRow(value, "Add a note");
    $("logInput").value = "";
    showToast("Time logged (demo only).");
  });

  /* Comments: Internal, Client and All activity. */
  function renderComments() {
    var stream = $("commentsStream");
    stream.innerHTML = "";
    var list = comments[activeComments];
    if (!list.length) {
      var empty = document.createElement("p");
      empty.className = "microcopy";
      empty.textContent = activeComments === "client" ? "Nothing has been said to the client on this task yet." : "No internal notes on this task yet.";
      stream.appendChild(empty);
    }
    list.forEach(function (item) {
      if (activeComments === "activity") {
        var ev = document.createElement("div");
        ev.className = "event";
        ev.innerHTML = '<span class="meta"></span><span></span>';
        ev.firstChild.textContent = item.meta;
        ev.lastChild.textContent = item.text;
        stream.appendChild(ev);
        return;
      }
      var msg = document.createElement("article");
      msg.className = "msg";
      msg.innerHTML = '<span class="av"></span><div><div class="msg__head"><b></b><time></time></div><p></p></div>';
      var av = msg.querySelector(".av");
      if (item.agent) { av.classList.add("av--agent"); av.innerHTML = '<svg><use href="#i-sparkles"/></svg>'; } else { av.textContent = item.initials; }
      msg.querySelector("b").textContent = item.name;
      msg.querySelector("time").textContent = item.time;
      msg.querySelector("p").textContent = item.text;
      if (item.signal) {
        var foot = document.createElement("div");
        foot.className = "msg__foot";
        var signal = document.createElement("span");
        signal.className = "signal";
        signal.dataset.tone = item.signal;
        signal.textContent = item.signal === "owed" ? "Reply owed" : "Answered";
        signal.title = item.signal === "owed" ? "The client is waiting on a reply from the team." : "The client and the team have each had their say.";
        foot.appendChild(signal);
        /* Planned, not built: turning a client message into a change request that becomes a task (capability CS-15.13, C57). */
        var action = document.createElement("button");
        action.type = "button";
        action.className = "textbtn";
        action.textContent = item.converted ? "Subtask made from this message" : "Make a subtask from this";
        action.disabled = Boolean(item.converted);
        action.addEventListener("click", function () {
          item.converted = true;
          addSubtask("Say we answer the phone until 7pm in the first line", "NM");
          comments.activity.unshift({ meta: "Just now · Nathan", text: "Subtask made from Dr Kate Lim's message of 9 Dec" });
          addHistory("Subtask added from a client message");
          renderComments();
          showToast("Subtask added, linked to the client's message (demo only).");
        });
        foot.appendChild(action);
        msg.lastElementChild.appendChild(foot);
      }
      stream.appendChild(msg);
    });
  }

  document.querySelectorAll("[data-comments]").forEach(function (button) {
    button.addEventListener("click", function () {
      activeComments = button.dataset.comments;
      document.querySelectorAll("[data-comments]").forEach(function (item) { item.classList.toggle("is-active", item === button); });
      var input = $("commentInput");
      input.placeholder = activeComments === "client" ? "Reply to the client…" : "Add an internal note… @mention someone";
      input.disabled = activeComments === "activity";
      $("sendButton").disabled = activeComments === "activity";
      if (activeComments === "activity") input.placeholder = "Pick Internal or Client to write";
      renderComments();
    });
  });

  $("commentForm").addEventListener("submit", function (event) {
    event.preventDefault();
    var input = $("commentInput");
    if (!input.value.trim() || activeComments === "activity") return;
    var target = activeComments;
    comments[target].push({ initials: "NM", name: "Nathan", time: "Just now", text: input.value.trim() });
    if (target === "client") comments.client.forEach(function (c) { if (c.signal === "owed") c.signal = "answered"; });
    comments.activity.unshift({ meta: "Just now · Nathan", text: target === "client" ? "Client message" : "Internal note" });
    input.value = "";
    renderComments();
    showToast("Comment added to this demo only.");
  });
  $("commentInput").addEventListener("keydown", function (event) {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $("commentForm").requestSubmit(); }
  });

  /* The gate: approve the exact version shown. After a decision the row shows who and when. */
  $("approveButton").addEventListener("click", function () {
    $("runStateWord").textContent = "Approved · publishing";
    $("runSay").textContent = "Nathan approved version 2. The run continues to publish.";
    $("runHero").classList.add("is-approved");
    $("currentJob").textContent = "JOB-06 · Publish the line to the emergency page";
    $("blockedReason").textContent = "Nothing";
    $("nextJob").textContent = "Check enquiries a fortnight after it goes live";
    $("jobsDone").innerHTML = "5<small> / 6</small>";
    $("gateBox").classList.add("is-approved");
    $("gateSay").textContent = "Approve the rewritten hero — approved.";
    $("gateWhy").textContent = "Decided. Publish the line to the emergency page can start.";
    $("gateActions").innerHTML = '<span class="decided">Approved v2 · Nathan · just now</span>';
    $("gateJob").classList.remove("is-current"); $("gateJob").classList.add("is-done");
    $("gateJob").querySelector(".job__st").textContent = "Approved";
    $("publishJob").classList.add("is-current");
    $("publishJob").querySelector(".job__st").textContent = "Running";
    $("gateStep").classList.add("is-approved");
    $("gateNote").textContent = "Approved at the gate";
    $("agentCount").hidden = true;
    $("statusWord").textContent = "Active"; $("statusWord").dataset.tone = "info";
    $("statusField").textContent = "Active";
    var move = $("whoseMove");
    move.className = "mstrip__v is-agent";
    move.innerHTML = '<svg><use href="#i-sparkles"/></svg>Agent';
    $("runLine").textContent = "Meridian Dental · Attempt 1 · Publishing · 6 jobs · Revision 8";
    var ops = document.createElement("li");
    ops.innerHTML = '<span class="meta">GATE-05 · Approved · just now · Nathan</span><span>Approve the rewritten hero</span>';
    $("opsTrail").prepend(ops);
    addHistory("Approved version 2");
    updateProgress();
    showToast("Version 2 approved in this demo. Nothing was published.");
  });

  $("discussButton").addEventListener("click", function () {
    showSurface(true);
    document.querySelector('[data-comments="internal"]').click();
    $("commentInput").value = "Changes wanted on v2: ";
    $("commentInput").focus();
  });

  $("refreshButton").addEventListener("click", function () { showToast("Up to date (demo only)."); });
  $("copyAddress").addEventListener("click", function () {
    var text = location.origin + location.pathname + "#T-48";
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { showToast("Address copied."); }, function () { showToast(text); });
    else showToast(text);
  });

  $("annotationToggle").addEventListener("click", function () {
    var isOn = this.getAttribute("aria-pressed") === "true";
    this.setAttribute("aria-pressed", String(!isOn));
    this.textContent = isOn ? "Notes off" : "Notes on";
    document.querySelectorAll(".annotation").forEach(function (note) { note.classList.toggle("is-hidden", isOn); });
  });

  try {
    var savedTheme = localStorage.getItem("hub-rev5-theme");
    if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  } catch (e) { /* storage unavailable */ }
  $("themeToggle").addEventListener("click", function () {
    var dark = document.documentElement.dataset.theme === "dark" ||
      (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    var next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("hub-rev5-theme", next); } catch (e) { /* storage unavailable */ }
  });

  $("resetDemo").addEventListener("click", function () { window.location.reload(); });

  renderComments();
  updateProgress();
  updateTimeMore();

  var startParams = new URLSearchParams(window.location.search);
  var startView = startParams.get("view");
  if (["prototype", "architecture", "specification"].indexOf(startView) !== -1) {
    document.querySelector('[data-view="' + startView + '"]').click();
  }
  if (startParams.get("surface") === "agent") showSurface(false);
}());
