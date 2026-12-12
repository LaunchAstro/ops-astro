// SPDX-License-Identifier: AGPL-3.0-only
/* Concept B: next-action cockpit. Dependency-free. Everything lives in one in-memory
   state object (S); every change re-renders the page from it. Nothing is saved or sent. */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (name, cls = '') => `<svg class="ico${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  /* ── Dates, durations, money ───────────────────────────────────────── */
  const TODAY = new Date(2026, 11, 10);
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const fmtDate = (s) => { if (!s) return 'No date'; const d = parse(s); return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`; };
  const relDate = (s) => {
    if (!s) return '';
    const n = Math.round((parse(s) - TODAY) / 864e5);
    return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days overdue`;
  };
  const fmtDur = (m) => { const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}h ${String(r).padStart(2, '0')}m` : `${h}h`) : `${r}m`; };
  const aud = (n) => 'AUD ' + n.toFixed(2);
  const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

  /* ── People and the choices behind each pill ───────────────────────── */
  const ME = 'NM';
  const PEOPLE = {
    NM: { name: 'Nathan Mulligan', short: 'Nathan' },
    PS: { name: 'Priya Shah', short: 'Priya' },
    JT: { name: 'Jess Tran', short: 'Jess' },
    MW: { name: 'Marcus Webb', short: 'Marcus' },
  };
  const CHOICES = {
    client: ['Meridian Dental', 'Apex Fitness Studio', 'Harbour Physio', 'Northside Vet Clinic', 'Kestrel Building Co'],
    category: ['Admin', 'Branding', 'Content', 'Dev & Integrations', 'Paid Ads', 'Reporting', 'SEO', 'Videography', 'Website Edits'],
    status: ['Needs review', 'Active', 'Waiting on client', 'On hold', 'Complete'],
    estimate: [15, 30, 60, 90, 120, 240, 480, 960],
    project: ['Website Projects', 'SEO Retainer', 'Paid Ads', 'Monthly Reporting', 'Brand Refresh'],
    stage: ['Awareness', 'Trust', 'Enquiries', 'Sales', 'Retention', 'Advocacy', 'Ops'],
    allowance: [10, 20, 50, 100],
  };
  const LABEL = { assignee: 'Assignee', client: 'Client', due: 'Due date', category: 'Category', status: 'Status', estimate: 'Estimate', project: 'Project', stage: 'Stage', link: 'Page link' };
  const TONE = { 'Needs review': 'warning', Active: 'info', 'Waiting on client': 'warning', 'On hold': '', Complete: 'success' };
  const ALT_COPY = [
    'Broken tooth, lost filling or pain that will not wait? Call before 7pm. We keep same-day emergency slots every weekday.',
    'Tooth pain that will not wait? We keep same-day emergency slots every weekday, and a person answers the phone until 7pm.',
  ];
  const av = (id) => {
    if (id === 'AI') return `<span class="av av--agent">${ico('sparkles')}</span>`;
    if (id === 'KL') return '<span class="av av--client">KL</span>';
    return `<span class="av">${id ? esc(id) : '?'}</span>`;
  };
  const whoName = (id) => (id === 'AI' ? 'AI agent' : id === 'KL' ? 'Dr Kate Lim · Meridian Dental' : PEOPLE[id] ? PEOPLE[id].name : 'Unassigned');

  /* ── The sample task ───────────────────────────────────────────────── */
  const initial = () => ({
    title: 'Rewrite the emergency page hero — the first line does no work',
    desc: 'The best-converting page opens on a sentence about the practice. Rewrite the first paragraph so it opens on the thing the reader came for — a broken tooth, a lost filling, pain that will not wait — and says when we can see them. Keep the same-day wording inside what Compliance & claims allows.',
    f: { assignee: 'NM', client: 'Meridian Dental', due: '2026-12-12', category: 'Content', status: 'Needs review', estimate: 90, project: 'Website Projects', stage: 'Enquiries', tags: ['Emergency page', 'Hero copy', 'Q4 enquiries'], link: 'meridiandental.com.au/emergency', adhoc: false, clientAccess: true },
    phase: 'gate',        // gate → publishing → followup → done, or gate → revising → gate
    sub: null,            // while revising: 'draft' then 'check'
    version: 2,
    note: '', editedBy: null,
    mode: null,           // 'ask' (request changes) or 'edit' (edit the wording) inside the hero
    copy: {
      now: 'Meridian Dental has been serving the Townsville community since 2009 with a full range of general and cosmetic dentistry.',
      next: 'Broken tooth, lost filling or pain that will not wait? We keep same-day emergency slots every weekday and we answer the phone until 7pm.',
    },
    drafts: { note: '', wording: '', comment: '', subtask: '', timeNote: '', tag: '' },
    subtasks: [
      { id: 1, text: 'Pull 14 days of emergency-page enquiries', done: true, who: 'AI' },
      { id: 2, text: 'Draft the replacement opening', done: true, who: 'AI' },
      { id: 3, text: 'Check the same-day claim with Compliance & claims', done: true, who: 'PS' },
      { id: 4, text: 'Approve the rewritten hero', done: false, who: 'NM', key: 'approve' },
      { id: 5, text: 'Publish the line to the emergency page', done: false, who: 'AI', key: 'publish' },
      { id: 6, text: 'Check enquiries a fortnight after it goes live', done: false, who: 'NM', key: 'followup' },
    ],
    comments: {
      internal: [
        { who: 'AI', time: '9 Dec, 8:11 am', text: 'Version 2 is staged. Checks recorded: no duplicate headline in the copy inventory; same-day wording states availability, not a clinical outcome.' },
        { who: 'PS', time: '9 Dec, 2:14 pm', text: 'Compliance is fine with “same-day emergency slots every weekday” as long as we don\'t promise treatment on the day. v2 uses that wording.' },
      ],
      client: [
        { who: 'KL', time: '9 Dec, 4:40 pm', text: 'Could the first line say we answer the phone until 7pm? Most of our emergency calls come in after work.', owed: true },
      ],
    },
    ctab: 'internal',
    time: [
      { id: 1, who: 'PS', date: '9 Dec', note: 'Compliance check on the same-day wording', min: 25 },
      { id: 2, who: 'NM', date: '9 Dec', note: 'Read v1 with Priya', min: 15 },
      { id: 3, who: 'PS', date: '8 Dec', note: 'Pulled the enquiry numbers for the brief', min: 15 },
      { id: 4, who: 'NM', date: '6 Dec', note: 'Set up the task and wrote the brief', min: 10 },
    ],
    timer: null,          // start timestamp while the timer runs
    history: [
      { when: 'Yesterday, 4:40 pm', who: 'Dr Kate Lim', text: 'Client message' },
      { when: 'Yesterday, 2:14 pm', who: 'Priya Shah', text: 'Subtask completed: Check the same-day claim with Compliance & claims' },
      { when: 'Yesterday, 8:11 am', who: 'AI agent', text: 'Proposed version 2 for approval' },
      { when: 'Yesterday, 8:11 am', who: 'AI agent', text: 'Status changed to Needs review' },
      { when: '7 Dec', who: 'Nathan', text: 'Due date and client access changed' },
      { when: '6 Dec', who: 'Nathan', text: 'Created' },
    ],
    spend: 0.42, allowance: 20, runs: 1, tokIn: 9.8, tokOut: 1.6,
    versions: [
      { v: 2, hash: 'sha256:7c41e8f…05e4a2', by: 'AI agent', note: 'supersedes v1', checks: [{ t: 'No duplicate headline anywhere in the copy inventory', job: 'JOB-03' }, { t: 'Same-day wording states availability, not a clinical outcome', job: 'JOB-04' }] },
      { v: 1, hash: 'sha256:2f9c81e…b8015d', by: 'AI agent', note: '', checks: [{ t: 'Opens on the reader\'s problem, not the practice', job: 'JOB-02' }] },
    ],
    brief: {
      Objective: 'Rewrite the first paragraph of the emergency page hero so it opens on the reader\'s problem and states when we can see them.',
      'Definition of done': 'One paragraph staged, checked against the page copy inventory and Compliance & claims, approved at the gate, then published.',
      Constraints: 'One page, one paragraph. No clinical claim, no superlative. No price without its conditions.',
      Escalation: 'Stop and ask if Compliance & claims says no, or if the page has changed since the snapshot.',
    },
    open: null,           // which tile's panel is open
    sel: null,            // which step of the track is selected (null follows the current step)
    more: false,          // the extra facts row
    uid: 100,
  });

  let S = initial();
  let timers = [];
  const later = (ms, fn) => { timers.push(setTimeout(fn, ms)); };

  /* ── Small state helpers ───────────────────────────────────────────── */
  const log = (text, who = 'Nathan') => { S.history.unshift({ when: 'Just now', who, text }); };
  const baseMin = () => S.time.reduce((n, e) => n + e.min, 0);
  const timerSecs = () => (S.timer ? Math.floor((Date.now() - S.timer) / 1000) : 0);
  const trackedText = () => { const s = timerSecs(); return fmtDur(baseMin() + Math.floor(s / 60)) + (S.timer ? ` ${String(s % 60).padStart(2, '0')}s` : ''); };
  const checkCount = () => S.versions.reduce((n, v) => n + v.checks.length, 0);
  const subtask = (key) => S.subtasks.find((s) => s.key === key);
  const owed = () => S.comments.client.some((c) => c.owed);
  const assigneeShort = () => (PEOPLE[S.f.assignee] ? PEOPLE[S.f.assignee].short : 'No one');
  const nowIndex = () => ({ gate: 4, publishing: 5, followup: 6, done: 7 }[S.phase] ?? (S.sub === 'draft' ? 2 : 3));

  let toastTimer;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text; el.classList.add('is-on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('is-on'), 2600);
  }

  /* ── The progress track: people steps and agent steps on one line ──── */
  function steps() {
    const idx = nowIndex(), a = S.f.assignee, redo = S.version > 2 || S.phase === 'revising';
    const mine = { kind: 'person', pid: a, who: assigneeShort() };
    const agent = { kind: 'agent', pid: 'AI', who: 'AI agent' };
    const list = [
      { label: 'Write the brief', kind: 'person', pid: 'NM', who: 'Nathan', when: '6 Dec',
        info: 'Nathan set up the task and wrote the agent brief. 10 minutes logged.' },
      { label: 'Pull the enquiries', ...agent, when: '9 Dec',
        info: 'The agent read the live hero and 14 days of emergency-page enquiries (JOB-01). It took 1 minute.' },
      { label: 'Draft the opening', ...agent, when: redo ? 'Today' : '9 Dec',
        info: redo ? `The agent redrafts the opening from your note. This becomes version ${S.phase === 'revising' ? S.version + 1 : S.version}.` : 'The agent drafted the replacement opening (JOB-02), then tightened it into version 2.' },
      redo
        ? { label: 'Compliance check', ...agent, when: 'Today', info: 'The agent re-checks the new wording against the page copy inventory and Priya\'s Compliance & claims ruling (JOB-03, JOB-04).' }
        : { label: 'Compliance check', kind: 'person', pid: 'PS', who: 'Priya', when: '9 Dec', info: 'Priya confirmed the same-day wording with Compliance & claims. The agent checked for duplicate headlines (JOB-03, JOB-04). 25 minutes logged.' },
      { label: 'Approve the copy', ...mine, when: 'Today',
        info: `The human approval gate (GATE-05). ${idx === 4 ? `Waiting on ${assigneeShort()} since ${S.version > 2 ? 'just now' : 'yesterday'}. ` : ''}Approving unlocks one copy change on the emergency page, and nothing else.` },
      { label: 'Publish to the page', ...agent, when: 'Today',
        info: `The agent publishes the one paragraph to ${S.f.link || 'the page'} (JOB-06). It starts the moment the copy is approved.` },
      { label: 'Check enquiries', ...mine, when: 'Today',
        info: 'A fortnight after the line goes live, compare emergency enquiries with the 14 days before the change.' },
    ];
    list.forEach((s, i) => {
      s.n = i + 1;
      s.state = i < idx ? 'done' : i === idx ? 'now' : 'todo';
      s.line = s.state === 'done' ? s.when : s.state === 'now' ? 'Now' : i === idx + 1 ? 'Next' : i === 6 ? '24 Dec' : 'Later';
    });
    return list;
  }

  function renderTrack() {
    const list = steps(), idx = nowIndex();
    const sel = S.sel == null ? Math.min(idx, 6) : S.sel;
    $('#trackLabel').textContent = idx > 6 ? 'Where it\'s at · all 7 steps done' : `Where it's at · step ${idx + 1} of 7`;
    $('#track').innerHTML = list.map((s, i) => `
      <li><button type="button" class="step is-${s.state}" data-act="step" data-i="${i}" aria-pressed="${i === sel}" aria-label="Step ${s.n}: ${esc(s.label)}, ${esc(s.who)}, ${s.state === 'done' ? 'done' : s.state === 'now' ? 'happening now' : 'still to come'}">
        <span class="node node--${s.kind}">${s.kind === 'agent' ? ico('sparkles') : esc(s.pid || '?')}</span>
        <span class="step__txt"><span class="step__label">${esc(s.label)}</span><span class="step__who">${esc(s.who)} · ${esc(s.line)}</span></span>
      </button></li>`).join('');
    const s = list[sel];
    const stateWord = s.state === 'done' ? `Done · ${s.when}` : s.state === 'now' ? 'Happening now' : 'Still to come';
    $('#stepinfo').innerHTML = `<span class="k">Step ${s.n} of 7 · ${esc(s.who)} · ${esc(stateWord)}</span><b>${esc(s.label)}</b><p>${esc(s.info)}</p>`;
  }

  /* ── The hero: whose move it is and the one thing to do ────────────── */
  function moveBadge() {
    if (S.phase === 'done') return `<span class="move move--done">${ico('check')} Finished</span>`;
    if (S.phase === 'revising' || S.phase === 'publishing') return `<span class="move move--agent">${av('AI')} The agent's move</span>`;
    const a = S.f.assignee;
    if (!a) return '<span class="move move--agent"><span class="av">?</span> No one\'s move yet · assign someone</span>';
    return `<span class="move">${av(a)} ${a === ME ? 'Your move, Nathan' : esc(PEOPLE[a].short) + '\'s move'}</span>`;
  }

  function beforeAfter(live) {
    const editing = S.mode === 'edit';
    return `
      <div class="ba">
        <div class="ba__col"><span class="k">${live ? 'Was on the page' : 'On the page now'}</span><p>${esc(S.copy.now)}</p></div>
        <span class="ba__arrow">${ico('arrow')}</span>
        <div class="ba__col ${live ? 'ba__col--live' : 'ba__col--new'}">
          <span class="k">${live ? 'Live on the page now' : `Would become · version ${S.version}${S.editedBy ? ' · your wording' : ''}`}</span>
          ${editing
            ? `<textarea class="input" rows="4" data-draft="wording" data-keep="wording" aria-label="Edit the new wording">${esc(S.drafts.wording)}</textarea>`
            : `<p>${esc(S.copy.next)}</p>`}
        </div>
      </div>`;
  }

  function renderHero() {
    const idx = nowIndex(), link = esc(S.f.link || 'the emergency page'), client = esc(S.f.client);
    const where = (t) => `<span class="hero__where">${t}</span>`;
    let h = '';
    if (S.phase === 'gate') {
      const other = S.f.assignee && S.f.assignee !== ME;
      h = `
        <div class="hero__top">${moveBadge()}${where(`Step 5 of 7 · waiting since ${S.version > 2 ? 'just now' : 'yesterday'}`)}</div>
        <h2 class="hero__title">Approve the new hero copy</h2>
        <p class="hero__sub">The agent rewrote the opening line of ${client}'s emergency page. It is checked and ready. <b>Nothing goes live until you say so.</b>${other ? ` This is assigned to ${esc(PEOPLE[S.f.assignee].short)}; as owner you can still decide.` : ''}</p>
        ${beforeAfter(false)}`;
      if (S.mode === 'ask') {
        h += `
        <form class="askbox" data-form="sendChanges">
          <label for="askNote">What should change?</label>
          <div class="sugg">${['Make it shorter', 'Lead with the phone hours', 'Softer, less urgent tone'].map((t) => `<button type="button" data-act="suggest">${t}</button>`).join('')}</div>
          <textarea class="input" id="askNote" rows="3" data-draft="note" data-keep="note" placeholder="Tell the agent in your own words…">${esc(S.drafts.note)}</textarea>
          <div class="hero__actions"><button class="btn btn--primary btn--big" type="submit">Send back to the agent</button><button class="btn btn--big" type="button" data-act="cancelMode">Cancel</button></div>
        </form>`;
      } else if (S.mode === 'edit') {
        h += `
        <div class="hero__actions"><button class="btn btn--primary btn--big" type="button" data-act="saveWording">Save my wording</button><button class="btn btn--big" type="button" data-act="cancelMode">Cancel</button></div>
        <p class="hero__foot"><span>Your wording becomes version ${S.version + 1}. The agent re-runs its checks before you approve it.</span></p>`;
      } else {
        h += `
        <div class="hero__actions">
          <button class="btn btn--primary btn--big" type="button" data-act="approve">${ico('check')} Approve version ${S.version}</button>
          <button class="btn btn--big" type="button" data-act="ask">Request changes</button>
          <button class="linkbtn" type="button" data-act="editWording">Edit the wording myself</button>
        </div>
        <p class="hero__foot">
          <span class="ok">${ico('shield')} All ${checkCount()} checks passed · <button class="linkbtn" type="button" data-act="showEvidence">see the evidence</button></span>
          <span>Approving lets the agent publish this one paragraph to ${link}.</span>
        </p>`;
      }
    } else if (S.phase === 'revising') {
      const drafting = S.sub === 'draft';
      h = `
        <div class="hero__top">${moveBadge()}${where(`Step ${idx + 1} of 7 · started just now`)}</div>
        <h2 class="hero__title">${drafting ? 'The agent is redrafting' : 'The agent is re-checking'}</h2>
        <p class="hero__sub"><b>Nothing for you to do.</b> Version ${S.version + 1} comes back here for your approval once it has passed its checks.</p>
        <div class="quote"><span class="k">${S.editedBy ? 'Your wording, being checked' : 'Your note to the agent'}</span>${esc(S.note)}</div>
        <div class="working" role="progressbar" aria-label="Agent working"></div>`;
    } else if (S.phase === 'publishing') {
      h = `
        <div class="hero__top">${moveBadge()}${where('Step 6 of 7 · started just now')}</div>
        <h2 class="hero__title">Publishing the new line</h2>
        <p class="hero__sub"><b>Nothing for you to do.</b> You approved version ${S.version}. The agent is changing one paragraph on ${link}.</p>
        ${beforeAfter(false)}
        <div class="working" role="progressbar" aria-label="Agent publishing"></div>`;
    } else if (S.phase === 'followup') {
      h = `
        <div class="hero__top">${moveBadge()}${where('Step 7 of 7 · due Thu 24 Dec')}</div>
        <h2 class="hero__title">Check enquiries in a fortnight</h2>
        <p class="hero__sub">The new line went live today. On 24 December, compare emergency enquiries with the 14 days before the change.</p>
        ${beforeAfter(true)}
        <div class="hero__actions">
          <button class="btn btn--primary btn--big" type="button" data-act="markChecked">${ico('check')} Mark as checked</button>
          <button class="btn btn--big" type="button" data-act="remind">Move the due date to 24 Dec</button>
        </div>
        <p class="hero__foot"><span>Marking it checked completes the task.</span></p>`;
    } else {
      h = `
        <div class="hero__top">${moveBadge()}${where('7 of 7 steps done')}</div>
        <h2 class="hero__title">All done. Nothing left to do.</h2>
        <p class="hero__sub">Approved by Nathan, published by the agent, enquiries checked. ${fmtDur(baseMin())} tracked and ${aud(S.spend)} spent.</p>
        ${beforeAfter(true)}
        <div class="hero__actions"><button class="btn btn--big" type="button" data-act="reopen">Reopen the task</button></div>`;
    }
    $('#hero').innerHTML = h;
  }

  /* ── Key facts as pills ────────────────────────────────────────────── */
  const pill = (key, label, value, cls = '') => `<button class="pill${cls ? ' ' + cls : ''}" type="button" data-act="pill" data-pill="${key}" aria-haspopup="menu" aria-expanded="false"><span class="pill__k">${label}</span><span class="pill__v">${value}</span>${ico('chevron', 'chev')}</button>`;

  function renderPills() {
    const f = S.f, on = !!S.timer;
    let h = '';
    h += pill('assignee', 'Assignee', f.assignee ? `${av(f.assignee)}${esc(PEOPLE[f.assignee].name)}` : 'Unassigned');
    h += pill('client', 'Client', esc(f.client));
    h += pill('due', 'Due', `${esc(fmtDate(f.due))}${f.due ? ` <small>${esc(relDate(f.due))}</small>` : ''}`);
    h += pill('category', 'Category', esc(f.category));
    h += pill('status', 'Status', `<span class="dot" data-tone="${TONE[f.status] || ''}"></span>${esc(f.status)}`);
    h += `<span class="pill pill--time${on ? ' is-on' : ''}">
      <button class="pill__main" type="button" data-act="pill" data-pill="estimate" aria-haspopup="menu" aria-expanded="false" title="Change the estimate"><span class="pill__k">Time</span><span class="pill__v"><span data-live="tracked">${trackedText()}</span> <small>of ${fmtDur(f.estimate)}</small></span>${ico('chevron', 'chev')}</button>
      <button class="pill__go" type="button" data-act="timer" aria-label="${on ? 'Stop the timer' : 'Start the timer'}" title="${on ? 'Stop the timer' : 'Start the timer'}">${ico(on ? 'stop' : 'play')}</button>
    </span>`;
    h += `<button class="pill pill--more" type="button" data-act="more" aria-expanded="${S.more}">${S.more ? 'Fewer facts' : `${ico('plus')} 6 more facts`}</button>`;
    if (S.more) {
      h += '<span class="pills__break"></span>';
      h += pill('project', 'Project', esc(f.project), 'pill--extra');
      h += pill('stage', 'Stage', esc(f.stage), 'pill--extra');
      h += `<label class="pill pill--input pill--extra pill--wide"><span class="pill__k">Page link</span><input type="text" data-field="link" data-keep="link" value="${esc(f.link)}" placeholder="nothing yet" aria-label="Page link"></label>`;
      h += `<button class="pill pill--toggle pill--extra" type="button" data-act="toggle" data-key="adhoc" aria-pressed="${f.adhoc}"><span class="box">${ico('check')}</span>Ad hoc</button>`;
      h += `<button class="pill pill--toggle pill--extra" type="button" data-act="toggle" data-key="clientAccess" aria-pressed="${f.clientAccess}"><span class="box">${ico('check')}</span>Client access</button>`;
      h += '<span class="pills__break"></span>';
      h += f.tags.map((t, i) => `<span class="pill pill--tag pill--extra"><span class="pill__k">Tag</span><span class="pill__v">${esc(t)}</span><button class="pill__x" type="button" data-act="delTag" data-i="${i}" aria-label="Remove the tag ${esc(t)}">${ico('x')}</button></span>`).join('');
      h += `<label class="pill pill--input pill--extra"><span class="pill__k">${ico('plus')}</span><input type="text" data-draft="tag" data-keep="tag" data-enter="addTag" value="${esc(S.drafts.tag)}" placeholder="Add a tag…" aria-label="Add a tag" style="width:12ch"></label>`;
    }
    $('#pills').innerHTML = h;
    $('#crumb').innerHTML = `Tasks / <b>T-48</b> / ${esc(f.client)}`;
  }

  /* ── Everything else: eight tiles, each opening one panel ──────────── */
  const TILES = [
    { key: 'subtasks', icon: 'list', label: 'Subtasks' },
    { key: 'comments', icon: 'message', label: 'Comments' },
    { key: 'time', icon: 'clock', label: 'Time log' },
    { key: 'history', icon: 'history', label: 'History' },
    { key: 'run', icon: 'sparkles', label: 'Agent run' },
    { key: 'evidence', icon: 'shield', label: 'Evidence' },
    { key: 'brief', icon: 'file', label: 'Agent brief' },
    { key: 'spend', icon: 'dollar', label: 'Agent spend' },
  ];

  function jobsDone() { return { gate: 4, publishing: 5, followup: 6, done: 6 }[S.phase] ?? (S.sub === 'draft' ? 1 : 2); }

  function tileSummary(key) {
    if (key === 'subtasks') { const d = S.subtasks.filter((s) => s.done).length, n = S.subtasks.length; return { v: `${d} of ${n}`, n: 'done', bar: n ? d / n : 0 }; }
    if (key === 'comments') { const n = S.comments.internal.length + S.comments.client.length; return { v: String(n), n: owed() ? 'Dr Kate Lim is waiting on a reply' : 'Nothing waiting on a reply', flag: owed() }; }
    if (key === 'time') return { v: `<span data-live="tracked">${trackedText()}</span>`, n: `of ${fmtDur(S.f.estimate)} estimated${S.timer ? ' · timer running' : ''}`, bar: baseMin() / S.f.estimate, live: true, flag: !!S.timer };
    if (key === 'history') return { v: `${S.history.length} events`, n: `Latest: ${esc(S.history[0].text)}` };
    if (key === 'run') return { v: `${jobsDone()} of 6`, n: { gate: 'jobs done · waiting on your approval', revising: 'jobs done · redrafting now', publishing: 'jobs done · publishing now', followup: 'jobs done · run finished', done: 'jobs done · run finished' }[S.phase], bar: jobsDone() / 6 };
    if (key === 'evidence') { const c = checkCount(); return S.phase === 'revising' ? { v: 'Checking', n: `version ${S.version + 1} is being checked` } : { v: `${c} of ${c}`, n: `checks passed · version ${S.version} is current` }; }
    if (key === 'brief') return { v: 'Written', n: 'by Nathan · 4 parts you can edit' };
    return { v: aud(S.spend), n: `of ${aud(S.allowance)} allowed`, bar: S.spend / S.allowance };
  }

  function tileInner(t) {
    const s = tileSummary(t.key);
    return `<span class="tile__k">${ico(t.icon)}${t.label}</span>
      <span class="tile__v">${s.v}</span>
      <span class="tile__n${s.flag ? ' is-flag' : ''}">${s.n}</span>
      ${s.bar != null ? `<span class="tile__bar"><i ${s.live ? 'data-live="bar"' : ''} style="width:${Math.min(100, Math.round(s.bar * 100))}%"></i></span>` : ''}
      ${ico('chevron', 'tile__chev')}`;
  }

  function buildTiles() {
    const el = $('#tiles');
    el.innerHTML = `<h3 class="glabel glabel--a">The work</h3><h3 class="glabel glabel--b">${ico('sparkles')}The agent</h3>` +
      TILES.map((t, i) => `<button type="button" class="tile" id="tile-${t.key}" data-act="tile" data-key="${t.key}" aria-expanded="false" aria-controls="panel" style="--r4:${Math.floor(i / 4)};--r2:${Math.floor(i / 2)}"></button>`).join('');
  }

  function renderTiles() {
    TILES.forEach((t) => {
      const el = $('#tile-' + t.key);
      el.innerHTML = tileInner(t);
      el.setAttribute('aria-expanded', String(S.open === t.key));
    });
  }

  /* Panels */
  const PANELS = {
    subtasks() {
      const d = S.subtasks.filter((s) => s.done).length, n = S.subtasks.length;
      const lockNote = (s) => {
        if (s.key === 'approve') return S.phase === 'gate' ? 'Waiting on your approval, in the box at the top' : S.phase === 'revising' ? `Waiting on version ${S.version + 1}` : '';
        if (s.key === 'publish') return s.done ? '' : S.phase === 'publishing' ? 'The agent is doing this now' : 'The agent does this once the copy is approved';
        if (s.key === 'followup') return S.phase === 'followup' || S.phase === 'done' ? '' : 'Opens once the line is live';
        return '';
      };
      const locked = (s) => s.key === 'approve' || s.key === 'publish' || (s.key === 'followup' && S.phase !== 'followup' && S.phase !== 'done');
      return `
        <div class="pbar"><i style="width:${n ? Math.round((d / n) * 100) : 0}%"></i></div>
        <ul class="rows">${S.subtasks.map((s) => {
          const lk = locked(s), note = lockNote(s);
          const text = s.key === 'approve' ? `${s.text} (v${S.phase === 'revising' ? S.version + 1 : S.version})` : s.text;
          return `<li class="st${s.done ? ' is-done' : ''}">
            <button type="button" class="tick" role="checkbox" aria-checked="${s.done}" data-act="tick" data-id="${s.id}" ${lk ? 'disabled' : ''} aria-label="${esc(text)}" title="${lk ? 'Decided at the top of the page' : s.done ? 'Mark as not done' : 'Mark as done'}">${ico(lk && !s.done ? 'lock' : 'check')}</button>
            <span class="grow">${s.key ? `<span class="st__t">${esc(text)}</span>` : `<span class="st__t editable" contenteditable="plaintext-only" data-edit="sub" data-id="${s.id}">${esc(text)}</span>`}${note ? `<span class="st__note">${esc(note)}</span>` : ''}</span>
            ${av(s.who)}
            ${s.key ? '<span style="width:34px;flex:none"></span>' : `<button type="button" class="iconbtn" data-act="delSub" data-id="${s.id}" aria-label="Delete the subtask ${esc(text)}">${ico('x')}</button>`}
          </li>`;
        }).join('')}</ul>
        <form class="addrow" data-form="addSub"><input class="input" type="text" data-draft="subtask" data-keep="subtask" value="${esc(S.drafts.subtask)}" placeholder="Add a subtask…" aria-label="New subtask"><button class="btn btn--primary" type="submit">${ico('plus')} Add</button></form>
        <p class="hint">Click a subtask's words to rename it. Ticking a subtask never publishes anything.</p>`;
    },

    comments() {
      const tab = S.ctab;
      const tabs = [['internal', 'Internal', S.comments.internal.length], ['client', 'Client', S.comments.client.length], ['activity', 'All activity', null]];
      let body;
      if (tab === 'activity') {
        body = `<ul class="rows">${S.history.map((e) => `<li><span class="grow">${esc(e.text)}</span><span class="side">${esc(e.when)} · ${esc(e.who)}</span></li>`).join('')}</ul>`;
      } else {
        const list = S.comments[tab];
        body = `<ul class="thread">${list.map((c, i) => `
          <li class="msg">${av(c.who)}
            <div class="msg__meta"><b>${esc(whoName(c.who))}</b><time>${esc(c.time)}</time>${c.owed === true ? '<span class="flag">Needs a reply</span>' : c.owed === false ? '<span class="flag flag--ok">Answered</span>' : ''}</div>
            <p class="msg__body">${esc(c.text)}</p>
            ${c.who === 'KL' && !c.made ? `<div class="msg__tools"><button type="button" class="btn btn--sm" data-act="makeSub" data-i="${i}">${ico('plus')} Make this a subtask</button></div>` : ''}
          </li>`).join('') || '<li class="hint">Nothing here yet.</li>'}</ul>
          <form class="composer" data-form="comment">
            <textarea class="input" rows="2" data-draft="comment" data-keep="comment" placeholder="${tab === 'client' ? 'Reply to Dr Kate Lim…' : 'Add an internal note…'}" aria-label="Write a comment">${esc(S.drafts.comment)}</textarea>
            <div class="composer__row"><span class="hint">${tab === 'client' ? 'The client will see this.' : 'Only the team sees this.'}</span><button class="btn btn--primary" type="submit">${tab === 'client' ? 'Send to client' : 'Add note'}</button></div>
          </form>`;
      }
      return `
        <div class="ctabs" role="tablist">${tabs.map(([k, l, n]) => `<button type="button" role="tab" aria-selected="${tab === k}" data-act="ctab" data-tab="${k}">${l}${n != null ? ` <span class="n">${n}</span>` : ''}</button>`).join('')}</div>
        ${body}`;
    },

    time() {
      const on = !!S.timer;
      return `
        <div class="timehead">
          <div><div class="bigstat"><span data-live="tracked" style="font:inherit;letter-spacing:inherit;color:inherit">${trackedText()}</span> <span>of ${fmtDur(S.f.estimate)} estimated</span></div><div class="pbar"><i data-live="bar" style="width:${Math.min(100, Math.round((baseMin() / S.f.estimate) * 100))}%"></i></div></div>
          <button class="btn btn--primary btn--big" type="button" data-act="timer">${ico(on ? 'stop' : 'play')} ${on ? 'Stop the timer' : 'Start the timer'}</button>
        </div>
        <ul class="rows">${S.time.map((e) => `<li>${av(e.who)}<span class="grow"><span class="st__t editable" contenteditable="plaintext-only" data-edit="timeNote" data-id="${e.id}">${esc(e.note)}</span></span><span class="side">${esc(e.date)}</span><span class="side" style="min-width:52px;color:var(--text);font-weight:500">${fmtDur(e.min)}</span><button type="button" class="iconbtn" data-act="delTime" data-id="${e.id}" aria-label="Delete this time entry">${ico('x')}</button></li>`).join('')}</ul>
        <form class="addrow" data-form="addTime">
          <input class="input" type="text" data-draft="timeNote" data-keep="timeNote" value="${esc(S.drafts.timeNote)}" placeholder="What did you work on?" aria-label="What the time was spent on">
          <select class="input" name="min" aria-label="How long">${[5, 10, 15, 30, 45, 60, 90, 120].map((m) => `<option value="${m}"${m === 15 ? ' selected' : ''}>${fmtDur(m)}</option>`).join('')}</select>
          <button class="btn btn--primary" type="submit">${ico('plus')} Log time</button>
        </form>`;
    },

    history() {
      return `<ul class="rows">${S.history.map((e) => `<li><span class="grow">${esc(e.text)}</span><span class="side">${esc(e.when)} · ${esc(e.who)}</span></li>`).join('')}</ul>
        <p class="hint">Every change you make on this page lands here.</p>`;
    },

    run() {
      const p = S.phase, drafting = S.sub === 'draft', v = S.version;
      const stateChip = { gate: ['At human gate', 'now'], revising: ['Running', 'now'], publishing: ['Running', 'now'], followup: ['Finished', 'done'], done: ['Finished', 'done'] }[p];
      const cells = {
        gate: ['GATE-05 · Approve the rewritten hero', `${assigneeShort()}'s decision on v${v}`, 'JOB-06 · Publish the line to the emergency page'],
        revising: drafting ? ['JOB-02 · Redraft the opening', 'It is not waiting. The agent is working.', 'JOB-03 and JOB-04 · Re-run the checks'] : ['JOB-03 and JOB-04 · Re-run the checks', 'It is not waiting. The agent is working.', 'GATE-05 · Your approval'],
        publishing: ['JOB-06 · Publish the line to the emergency page', 'It is not waiting. The agent is working.', 'Nothing. This is the last job.'],
        followup: ['Nothing. The run is finished.', 'It is not waiting.', 'Nothing. The rest is the team\'s.'],
        done: ['Nothing. The run is finished.', 'It is not waiting.', 'Nothing.'],
      }[p];
      const st = (i) => {
        // i: 0..5 = JOB-01, JOB-02, JOB-03, JOB-04, GATE-05, JOB-06
        if (p === 'gate') return i < 4 ? 'Done' : i === 4 ? 'Waiting' : 'Blocked';
        if (p === 'revising') return drafting ? (i === 0 ? 'Done' : i === 1 ? 'Running' : i === 5 ? 'Blocked' : 'Queued') : (i < 2 ? 'Done' : i < 4 ? 'Running' : i === 4 ? 'Queued' : 'Blocked');
        if (p === 'publishing') return i < 4 ? 'Done' : i === 4 ? 'Approved' : 'Running';
        return i === 4 ? 'Approved' : 'Done';
      };
      const jobs = [
        ['JOB-01', 'Read the live hero and 14 days of enquiries', 'copy-executor · 1 min'],
        ['JOB-02', 'Draft the replacement opening', 'needs JOB-01'],
        ['JOB-03', 'Check the wording against the page copy inventory', 'in parallel with JOB-04'],
        ['JOB-04', 'Check the same-day claim against Compliance & claims', 'in parallel with JOB-03'],
        ['GATE-05', 'Approve the rewritten hero', `human · owner ${assigneeShort()}`],
        ['JOB-06', 'Publish the line to the emergency page', 'waits on GATE-05'],
      ];
      return `
        <p class="panel__lead"><span class="chip chip--${stateChip[1]}">${stateChip[0]}</span> &nbsp;<span class="mono">run-meridian-hero-1 · attempt ${p === 'revising' ? v : v - 1} · copy-executor</span></p>
        <div class="cells">
          <div><span class="k">Now</span><b>${esc(cells[0])}</b></div>
          <div><span class="k">Why it waits</span><b>${esc(cells[1])}</b></div>
          <div><span class="k">Next</span><b>${esc(cells[2])}</b></div>
        </div>
        <div class="stats">
          <div><b>${jobsDone()} / 6</b><span>Jobs complete</span></div>
          <div><b>${checkCount()}</b><span>Checks recorded</span></div>
          <div><b>6m</b><span>To the first gate</span></div>
          <div><b>${aud(S.spend)}</b><span>Spent</span></div>
        </div>
        <ul class="rows">${jobs.map((j, i) => { const s = st(i); return `<li><span class="job__id">${j[0]}</span><span class="grow">${esc(j[1])}<span class="hint" style="display:block">${esc(j[2])}</span></span><span class="chip ${s === 'Done' || s === 'Approved' ? 'chip--done' : s === 'Running' || s === 'Waiting' ? 'chip--now' : ''}">${s}</span></li>`; }).join('')}</ul>
        <p class="hint">This run can read and stage. It cannot publish until the gate is approved.</p>`;
    },

    evidence() {
      return S.versions.map((v, i) => `
        <div class="ver${i === 0 ? ' is-current' : ''}">
          <div class="ver__head"><b>Version ${v.v}</b>${i === 0 ? '<span class="chip chip--done">Current</span>' : '<span class="chip">Superseded</span>'}<span class="mono" style="color:var(--text-muted)">${esc(v.hash)} · ${esc(v.by)}${v.note ? ' · ' + esc(v.note) : ''}</span></div>
          ${v.text ? `<p class="ver__text">${esc(v.text)}</p>` : i === 0 ? `<p class="ver__text">${esc(S.copy.next)}</p>` : ''}
          <ul class="checks">${v.checks.map((c) => `<li>${ico('check')}<span>${esc(c.t)}</span><span class="side">${c.job}</span></li>`).join('')}</ul>
        </div>`).join('') + '<p class="hint">Your approval is tied to the exact version shown. If the wording changes, it needs approving again.</p>';
    },

    brief() {
      return `<p class="panel__lead">What the agent was told, written by Nathan. Click any part to rewrite it.</p>
        <div class="brief">${Object.keys(S.brief).map((k) => `<div><span class="k">${esc(k)}</span><div class="brief__t editable" contenteditable="plaintext-only" data-edit="brief" data-id="${esc(k)}">${esc(S.brief[k])}</div></div>`).join('')}</div>
        <p class="hint">Changes to the brief apply from the agent's next run.</p>`;
    },

    spend() {
      return `
        <div class="timehead"><div><div class="bigstat">${aud(S.spend)} <span>of ${aud(S.allowance)} allowed</span></div><div class="pbar"><i style="width:${Math.min(100, Math.round((S.spend / S.allowance) * 100))}%"></i></div></div></div>
        <dl class="kv">
          <dt>Allowance</dt><dd>${pill('allowance', 'Up to', aud(S.allowance))}</dd>
          <dt>Spent</dt><dd>${aud(S.spend)} · ${S.runs} run${S.runs > 1 ? 's' : ''} · ${S.tokIn.toFixed(1)}k tokens in, ${S.tokOut.toFixed(1)}k out</dd>
          <dt>Model</dt><dd class="mono">claude-haiku-4-5 · 9 Dec, 8:05 am · 6m</dd>
          <dt>Skill</dt><dd>Page copy rewrite</dd>
        </dl>
        <p class="hint">The agent stops and asks if it would go over the allowance.</p>`;
    },
  };

  function renderPanel() {
    const old = $('#panel');
    if (!S.open) { if (old) old.remove(); return; }
    const t = TILES.find((x) => x.key === S.open), i = TILES.indexOf(t);
    const html = `<div class="panel__head"><h3>${t.label}</h3><button type="button" class="iconbtn" data-act="closePanel" aria-label="Close ${t.label}">${ico('x')}</button></div>${PANELS[t.key]()}`;
    const el = old || document.createElement('section');
    el.id = 'panel'; el.className = 'panel'; el.setAttribute('aria-label', t.label);
    el.style.setProperty('--r4', Math.floor(i / 4)); el.style.setProperty('--r2', Math.floor(i / 2));
    el.innerHTML = html;
    $('#tile-' + t.key).after(el);
  }

  /* ── Render everything, keeping the caret where it was ─────────────── */
  function render(opts = {}) {
    closeMenu();
    const a = document.activeElement;
    const keep = a && a.dataset ? a.dataset.keep : null;
    const pos = keep && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
    const typingInPanel = a && a.isContentEditable && a.closest('#panel');
    renderHero(); renderTrack(); renderPills(); renderTiles();
    if (!(opts.soft && typingInPanel)) renderPanel();
    const target = S.refocus ? $(S.refocus) : keep ? $(`[data-keep="${keep}"]`) : null;
    S.refocus = null;
    if (target) {
      target.focus({ preventScroll: true });
      if (pos && target.setSelectionRange) { try { target.setSelectionRange(pos[0], pos[1]); } catch (e) { /* not a text field */ } }
    }
    updateLive();
  }

  function renderStatic() {
    $('#title').textContent = S.title;
    $('#desc').textContent = S.desc;
    document.querySelectorAll('[contenteditable="plaintext-only"]').forEach((el) => { if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; });
  }

  function updateLive() {
    const t = trackedText();
    document.querySelectorAll('[data-live="tracked"]').forEach((el) => { el.textContent = t; });
    const pct = Math.min(100, Math.round(((baseMin() + timerSecs() / 60) / S.f.estimate) * 100)) + '%';
    document.querySelectorAll('[data-live="bar"]').forEach((el) => { el.style.width = pct; });
  }
  setInterval(() => { if (S.timer) updateLive(); }, 1000);

  /* ── Dropdown menu (one shared popover) ────────────────────────────── */
  const menu = $('#menu');
  let anchor = null;

  function closeMenu(refocus) {
    if (menu.hidden) return;
    menu.hidden = true; menu.innerHTML = ''; menu.onclick = null;
    if (anchor) { anchor.setAttribute('aria-expanded', 'false'); if (refocus && anchor.isConnected) anchor.focus(); }
    anchor = null;
  }

  function placeMenu() {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect(), vw = document.documentElement.clientWidth;
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    const left = Math.max(12, Math.min(r.left, vw - mw - 12));
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8 && r.top - mh - 6 > 8) top = r.top - mh - 6;
    menu.style.left = left + window.scrollX + 'px';
    menu.style.top = top + window.scrollY + 'px';
  }

  function openMenu(el, html, onClick) {
    closeMenu();
    anchor = el; el.setAttribute('aria-expanded', 'true');
    menu.innerHTML = html; menu.hidden = false; menu.onclick = onClick;
    placeMenu();
    const first = $('[aria-checked="true"]', menu) || $('button', menu);
    if (first) first.focus({ preventScroll: true });
  }

  function listMenu(el, title, items, current, onPick) {
    const html = `<p class="menu__note">${title}</p>` + items.map((it) => `<button type="button" class="menu__item" role="menuitemradio" aria-checked="${String(it.value) === String(current)}" data-v="${esc(it.value)}">${it.html}${ico('check', 'sel')}</button>`).join('');
    openMenu(el, html, (e) => { const b = e.target.closest('[data-v]'); if (b) onPick(b.dataset.v); });
  }

  function calendarMenu(el) {
    const cur = S.f.due;
    const view = cur ? parse(cur) : new Date(TODAY); view.setDate(1);
    const nextMon = addDays(TODAY, ((8 - TODAY.getDay()) % 7) || 7);
    const draw = () => {
      const y = view.getFullYear(), m = view.getMonth(), lead = (new Date(y, m, 1).getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate();
      let cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<span>${d}</span>`).join('') + '<i></i>'.repeat(lead);
      for (let d = 1; d <= days; d++) {
        const v = iso(new Date(y, m, d));
        cells += `<button type="button" data-v="${v}" class="${v === cur ? 'is-sel' : ''}${v === iso(TODAY) ? ' is-today' : ''}" aria-label="${fmtDate(v)}">${d}</button>`;
      }
      menu.innerHTML = `<div class="cal">
        <div class="cal__quick">
          <button type="button" data-v="${iso(TODAY)}">Today</button><button type="button" data-v="${iso(addDays(TODAY, 1))}">Tomorrow</button><button type="button" data-v="${iso(nextMon)}">Next Monday</button><button type="button" data-v="">No date</button>
        </div>
        <div class="cal__nav"><button type="button" data-nav="-1" aria-label="Previous month">${ico('chev-left')}</button><b>${MONTHS[m]} ${y}</b><button type="button" data-nav="1" aria-label="Next month">${ico('chev-right')}</button></div>
        <div class="cal__grid">${cells}</div>
      </div>`;
    };
    openMenu(el, '', (e) => {
      const nav = e.target.closest('[data-nav]');
      if (nav) { view.setMonth(view.getMonth() + Number(nav.dataset.nav)); draw(); placeMenu(); $(`[data-nav="${nav.dataset.nav}"]`, menu).focus(); return; }
      const b = e.target.closest('[data-v]');
      if (b) setField('due', b.dataset.v);
    });
    draw(); placeMenu();
    const f = $('.is-sel', menu) || $('.is-today', menu) || $('button', menu);
    if (f) f.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !(anchor && anchor.contains(e.target))) closeMenu();
  }, true);
  window.addEventListener('resize', () => placeMenu());
  menu.addEventListener('keydown', (e) => {
    const btns = [...menu.querySelectorAll('button')], i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); (btns[i + 1] || btns[0]).focus(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); (btns[i - 1] || btns[btns.length - 1]).focus(); }
    else if (e.key === 'Tab') closeMenu();
  });

  /* ── Changing a fact ───────────────────────────────────────────────── */
  function setField(key, value) {
    if (key === 'estimate') value = Number(value);
    if (S.f[key] === value) { closeMenu(true); return; }
    S.f[key] = value;
    const shown = key === 'assignee' ? (value ? PEOPLE[value].name : 'Unassigned') : key === 'due' ? fmtDate(value) : key === 'estimate' ? fmtDur(value) : value || 'nothing';
    log(`${LABEL[key]} changed to ${shown}`);
    toast(`${LABEL[key]}: ${shown}`);
    S.refocus = `[data-pill="${key}"]`;
    render();
  }

  /* ── Moving the task forward ───────────────────────────────────────── */
  function newVersion(text, by) {
    S.version += 1;
    S.copy.next = text;
    S.versions[0].text = S.versions[0].text || null;
    S.versions.unshift({ v: S.version, hash: `sha256:${hex(7)}…${hex(6)}`, by, note: `supersedes v${S.version - 1}`, text: null,
      checks: [{ t: 'No duplicate headline anywhere in the copy inventory', job: 'JOB-03' }, { t: 'Same-day wording states availability, not a clinical outcome', job: 'JOB-04' }] });
  }

  function sendBack(note, wording) {
    const prev = S.copy.next, v = S.version;
    S.versions[0].text = prev;
    S.phase = 'revising'; S.sub = wording ? 'check' : 'draft'; S.note = wording || note; S.editedBy = wording ? 'Nathan' : null; S.mode = null; S.sel = null;
    S.drafts.note = ''; S.drafts.wording = '';
    if (wording) {
      log(`Rewrote the hero copy by hand (version ${v + 1})`);
    } else {
      S.comments.internal.push({ who: 'NM', time: 'Just now', text: `Change request on v${v}: ${note}` });
      log(`Requested changes to version ${v}`);
    }
    render();
    const finish = () => {
      newVersion(wording || ALT_COPY[(v - 2) % ALT_COPY.length], wording ? 'Nathan' : 'AI agent');
      S.phase = 'gate'; S.sub = null; S.sel = null;
      S.spend += wording ? 0.03 : 0.11; S.runs += 1; S.tokIn += wording ? 1.1 : 3.4; S.tokOut += wording ? 0.2 : 0.6;
      S.comments.internal.push({ who: 'AI', time: 'Just now', text: `Version ${S.version} is staged${wording ? ' with Nathan\'s wording' : ''}. Both checks passed again.` });
      log(`Proposed version ${S.version} for approval`, 'AI agent');
      toast(`Version ${S.version} is ready for you`);
      render({ soft: true });
    };
    if (wording) later(2400, finish);
    else { later(2400, () => { S.sub = 'check'; render({ soft: true }); }); later(4800, finish); }
  }

  const ACT = {
    approve() {
      S.phase = 'publishing'; S.mode = null; S.sel = null;
      subtask('approve').done = true;
      if (S.f.status === 'Needs review') { S.f.status = 'Active'; log('Status changed to Active'); }
      log(`Approved version ${S.version}`);
      toast(`Approved. The agent is publishing version ${S.version}.`);
      render();
      later(2800, () => {
        S.phase = 'followup'; S.sel = null;
        subtask('publish').done = true;
        S.spend += 0.05; S.tokIn += 0.9; S.tokOut += 0.1;
        log('Published the line to the emergency page', 'AI agent');
        S.comments.internal.push({ who: 'AI', time: 'Just now', text: `Version ${S.version} is live on the emergency page. Nothing else on the page changed.` });
        toast('Published. Next: check enquiries in a fortnight.');
        render({ soft: true });
      });
    },
    ask() { S.mode = 'ask'; S.refocus = '#askNote'; render(); },
    editWording() { S.mode = 'edit'; S.drafts.wording = S.copy.next; S.refocus = '[data-keep="wording"]'; render(); },
    cancelMode() { S.mode = null; render(); },
    suggest(el) { S.drafts.note = (S.drafts.note ? S.drafts.note.trim() + '. ' : '') + el.textContent; S.refocus = '#askNote'; render(); },
    saveWording() {
      const t = S.drafts.wording.trim();
      if (!t) { toast('The wording is empty.'); return; }
      if (t === S.copy.next) { S.mode = null; render(); toast('No change made.'); return; }
      sendBack('', t);
    },
    showEvidence() { S.open = 'evidence'; render(); $('#panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); },
    markChecked() {
      S.phase = 'done'; S.sel = null; subtask('followup').done = true; S.f.status = 'Complete';
      log('Subtask completed: Check enquiries a fortnight after it goes live'); log('Status changed to Complete');
      toast('Task complete.'); render();
    },
    remind() { setField('due', '2026-12-24'); },
    reopen() {
      S.phase = 'followup'; S.sel = null; subtask('followup').done = false; S.f.status = 'Active';
      log('Reopened the task'); toast('Reopened.'); render();
    },
    step(el) { const i = Number(el.dataset.i); S.sel = S.sel === i ? null : i; renderTrack(); const b = $(`.step[data-i="${i}"]`); if (b) b.focus(); },
    tile(el) {
      const key = el.dataset.key;
      S.open = S.open === key ? null : key;
      S.refocus = '#tile-' + key;
      render();
      if (S.open) $('#panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    closePanel() { const k = S.open; S.open = null; S.refocus = '#tile-' + k; render(); },
    pill(el) {
      if (anchor === el) { closeMenu(true); return; }
      const key = el.dataset.pill;
      if (key === 'due') return calendarMenu(el);
      if (key === 'assignee') {
        const items = Object.keys(PEOPLE).map((id) => ({ value: id, html: `${av(id)}<span>${esc(PEOPLE[id].name)}${id === ME ? ' (you)' : ''}</span>` })).concat({ value: '', html: '<span class="av">?</span><span>Unassigned</span>' });
        return listMenu(el, 'Assignee', items, S.f.assignee, (v) => setField('assignee', v));
      }
      if (key === 'allowance') {
        return listMenu(el, 'Agent allowance', CHOICES.allowance.map((n) => ({ value: n, html: `<span>${aud(n)}</span>` })), S.allowance, (v) => {
          S.allowance = Number(v); log(`Agent allowance changed to ${aud(S.allowance)}`); toast(`Allowance: ${aud(S.allowance)}`); S.refocus = '[data-pill="allowance"]'; render();
        });
      }
      const items = CHOICES[key].map((v) => ({
        value: v,
        html: key === 'status' ? `<span class="dot" data-tone="${TONE[v] || ''}"></span><span>${esc(v)}</span>` : `<span>${key === 'estimate' ? fmtDur(v) : esc(v)}</span>`,
      }));
      listMenu(el, LABEL[key], items, S.f[key], (v) => setField(key, v));
    },
    timer() {
      if (!S.timer) { S.timer = Date.now(); toast('Timer started.'); render(); return; }
      const min = Math.max(1, Math.round(timerSecs() / 60));
      S.timer = null;
      S.time.unshift({ id: ++S.uid, who: ME, date: 'Today', note: 'Timed session', min });
      log(`Logged ${fmtDur(min)} from the timer`);
      toast(`Logged ${fmtDur(min)}. Rename it in the time log.`);
      render();
    },
    more() { S.more = !S.more; S.refocus = '.pill--more'; render(); },
    toggle(el) {
      const k = el.dataset.key; S.f[k] = !S.f[k];
      const name = k === 'adhoc' ? 'Ad hoc' : 'Client access';
      log(`${name} turned ${S.f[k] ? 'on' : 'off'}`); toast(`${name}: ${S.f[k] ? 'on' : 'off'}`);
      S.refocus = `[data-key="${k}"]`; render();
    },
    delTag(el) { const t = S.f.tags.splice(Number(el.dataset.i), 1)[0]; log(`Tag removed: ${t}`); render(); },
    addTag() {
      const t = S.drafts.tag.trim(); if (!t) return;
      if (!S.f.tags.includes(t)) { S.f.tags.push(t); log(`Tag added: ${t}`); }
      S.drafts.tag = ''; S.refocus = '[data-keep="tag"]'; render();
    },
    tick(el) {
      const s = S.subtasks.find((x) => x.id === Number(el.dataset.id)); if (!s) return;
      if (s.key === 'followup') { if (S.phase === 'followup') ACT.markChecked(); else if (S.phase === 'done') ACT.reopen(); return; }
      s.done = !s.done;
      log(`Subtask ${s.done ? 'completed' : 'reopened'}: ${s.text}`);
      S.refocus = `.tick[data-id="${s.id}"]`; render();
    },
    delSub(el) {
      const i = S.subtasks.findIndex((x) => x.id === Number(el.dataset.id)); if (i < 0) return;
      const s = S.subtasks.splice(i, 1)[0]; log(`Subtask deleted: ${s.text}`); toast('Subtask deleted.'); render();
    },
    delTime(el) {
      const i = S.time.findIndex((x) => x.id === Number(el.dataset.id)); if (i < 0) return;
      const e = S.time.splice(i, 1)[0]; log(`Time entry deleted: ${fmtDur(e.min)}`); toast('Time entry deleted.'); render();
    },
    ctab(el) { S.ctab = el.dataset.tab; S.drafts.comment = ''; S.refocus = `[data-tab="${S.ctab}"]`; render(); },
    makeSub(el) {
      const c = S.comments.client[Number(el.dataset.i)]; if (!c) return;
      c.made = true;
      S.subtasks.push({ id: ++S.uid, text: 'Client request: say we answer the phone until 7pm', done: false, who: ME });
      log('Subtask made from Dr Kate Lim\'s message of 9 Dec'); toast('Added to subtasks.'); render();
    },
    theme() {
      const root = document.documentElement;
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    },
    reset() {
      timers.forEach(clearTimeout); timers = [];
      S = initial(); renderStatic(); render(); window.scrollTo({ top: 0 });
      toast('Back to the start.');
    },
  };

  const FORMS = {
    sendChanges() {
      const note = S.drafts.note.trim();
      if (!note) { toast('Say what should change first.'); const n = $('#askNote'); if (n) n.focus(); return; }
      sendBack(note, '');
    },
    addSub() {
      const t = S.drafts.subtask.trim(); if (!t) return;
      S.subtasks.push({ id: ++S.uid, text: t, done: false, who: ME });
      S.drafts.subtask = ''; log(`Subtask added: ${t}`); S.refocus = '[data-keep="subtask"]'; render();
    },
    addTime(form) {
      const min = Number(form.elements.min.value), note = S.drafts.timeNote.trim() || 'Time logged';
      S.time.unshift({ id: ++S.uid, who: ME, date: 'Today', note, min });
      S.drafts.timeNote = ''; log(`Logged ${fmtDur(min)}: ${note}`); toast(`Logged ${fmtDur(min)}.`); S.refocus = '[data-keep="timeNote"]'; render();
    },
    comment() {
      const t = S.drafts.comment.trim(); if (!t) return;
      const tab = S.ctab === 'client' ? 'client' : 'internal';
      S.comments[tab].push({ who: ME, time: 'Just now', text: t });
      if (tab === 'client') S.comments.client.forEach((c) => { if (c.owed) c.owed = false; });
      S.drafts.comment = ''; log(tab === 'client' ? 'Replied to the client' : 'Internal note');
      toast(tab === 'client' ? 'Sent to the client.' : 'Note added.'); S.refocus = '[data-keep="comment"]'; render();
    },
  };

  /* ── Wiring ────────────────────────────────────────────────────────── */
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && !el.disabled && ACT[el.dataset.act]) ACT[el.dataset.act](el, e);
  });
  document.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-form]');
    if (form) { e.preventDefault(); FORMS[form.dataset.form](form); }
  });
  document.addEventListener('input', (e) => {
    const k = e.target.dataset && e.target.dataset.draft;
    if (k) S.drafts[k] = e.target.value;
  });
  document.addEventListener('change', (e) => {
    const k = e.target.dataset && e.target.dataset.field;
    if (k) setField(k, e.target.value.trim());
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === 'Escape') {
      if (!menu.hidden) { closeMenu(true); return; }
      if (t.isContentEditable) { t.blur(); return; }
      if (S.mode) { ACT.cancelMode(); return; }
    }
    if (e.key === 'Enter' && t.dataset) {
      if (t.dataset.enter) { e.preventDefault(); ACT[t.dataset.enter](t); return; }
      if (t.dataset.field) { e.preventDefault(); t.blur(); return; }
      if (t.isContentEditable && t.dataset.edit !== 'desc' && t.dataset.edit !== 'brief') { e.preventDefault(); t.blur(); return; }
      if (t.tagName === 'TEXTAREA' && (e.metaKey || e.ctrlKey) && t.form) { e.preventDefault(); t.form.requestSubmit(); }
    }
  });
  // Saving text edited in place (name, description, subtask names, time notes, the brief).
  document.addEventListener('focusout', (e) => {
    const t = e.target;
    if (!t.isContentEditable || !t.dataset.edit) return;
    const text = t.textContent.replace(/\s+/g, ' ').trim(), kind = t.dataset.edit, id = t.dataset.id;
    const save = (obj, key, what) => {
      if (!text) { t.textContent = obj[key]; return; }
      if (obj[key] === text) return;
      obj[key] = text; log(what); toast('Saved.'); renderTiles();
    };
    if (kind === 'title') save(S, 'title', 'Task renamed');
    else if (kind === 'desc') { save(S, 'desc', 'Description edited'); t.scrollTop = 0; }
    else if (kind === 'brief') save(S.brief, id, `Agent brief edited: ${id}`);
    else if (kind === 'sub') { const s = S.subtasks.find((x) => x.id === Number(id)); if (s) save(s, 'text', 'Subtask renamed'); }
    else if (kind === 'timeNote') { const en = S.time.find((x) => x.id === Number(id)); if (en) save(en, 'note', 'Time entry renamed'); }
  });
  // Keep pasted text plain where the browser does not do it for us.
  document.addEventListener('paste', (e) => {
    const t = e.target.closest && e.target.closest('[contenteditable="true"]');
    if (!t) return;
    e.preventDefault();
    document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain'));
  });

  buildTiles();
  renderStatic();
  render();
})();
