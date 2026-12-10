// SPDX-License-Identifier: AGPL-3.0-only
// Team chat, concept B: a clickable mockup. Everything here is made-up sample data held in
// memory; Reset (top right) or a reload puts it back.
(() => {
  'use strict';

  const ME = 'nathan';
  const PEOPLE = {
    nathan: { name: 'Nathan', initials: 'NM' },
    priya: { name: 'Priya', initials: 'PR' },
    sam: { name: 'Sam', initials: 'SO' },
    kate: { name: 'Kate', initials: 'KW', away: 'At Hartwell until 2 pm' },
  };
  const STATES = ['To do', 'In progress', 'In review', 'Done'];
  const TONE = { 'To do': 'todo', 'In progress': 'prog', 'In review': 'review', Done: 'done' };
  const CLIENTS = {
    meridian: { name: 'Meridian Dental', contact: 'Dr Amara Osei', plan: 'Website care and SEO retainer' },
    hartwell: { name: 'Hartwell Legal', contact: 'Jo Hartwell', plan: 'New site build' },
    coastline: { name: 'Coastline Physio', contact: 'Ben Tran', plan: 'Website care' },
  };
  const PROJECTS = { launch: { name: 'Hartwell Legal · Site launch', client: 'hartwell', due: '19 Dec' } };
  const REACTIONS = [
    { id: 'ack', icon: 'check', label: 'Got it' },
    { id: 'up', icon: 'up', label: 'Agree' },
    { id: 'eye', icon: 'eye', label: 'Looking' },
    { id: 'heart', icon: 'heart', label: 'Thanks' },
  ];

  const TASKS = {
    'T-214': { title: 'Rebuild the booking form for mobile', client: 'meridian', state: 'In progress', who: 'sam', due: '12 Dec',
      desc: 'The booking form loses a third of people on phones. Rebuild it as three short steps, with a date picker that works on small screens.',
      steps: [['Three-step layout', true], ['Phone and email checks', true], ['Date picker on small phones', false], ['Test on the clinic iPad', false]] },
    'T-209': { title: 'Homepage hero: swap stock photos for the clinic shoot', client: 'meridian', state: 'In review', who: 'priya', due: '11 Dec',
      desc: 'Replace the three stock images in the homepage hero with the photos from the November clinic shoot.',
      steps: [['Pick six candidates', true], ['Crop for phone and desktop', true], ['Nathan signs off', false]] },
    'T-221': { title: 'Fix Google Business hours before the holiday closure', client: 'meridian', state: 'To do', who: 'kate', due: '15 Dec',
      desc: 'The clinic closes 24 December to 5 January. Google still shows normal hours.', steps: [['Confirm dates with Dr Osei', false], ['Update the listing', false]] },
    'T-198': { title: 'Monthly SEO report, November', client: 'meridian', state: 'Done', who: 'kate', due: '5 Dec',
      desc: 'The November report for Meridian Dental.', steps: [['Pull the numbers', true], ['Send to client', true]] },
    'T-230': { title: 'Staging site for partner review', client: 'hartwell', project: 'launch', state: 'In progress', who: 'sam', due: '16 Dec',
      desc: 'Stand up the new Hartwell site on staging so the partners can walk through it.', steps: [['Deploy to staging', true], ['Partner bios in', false], ['Walkthrough booked', false]] },
    'T-233': { title: 'Redirect map from the old site', client: 'hartwell', project: 'launch', state: 'To do', who: 'sam', due: '18 Dec',
      desc: 'Every old Hartwell address needs somewhere to land on the new site.', steps: [['Export old addresses', false], ['Map and test', false]] },
    'T-226': { title: 'New patient intake page', client: 'coastline', state: 'To do', who: 'priya', due: '20 Dec',
      desc: 'A single page for new Coastline patients: what to bring, forms, parking.', steps: [['Wireframe', true], ['Design', false], ['Build', false]] },
  };

  let seq = 100;
  const msg = (id, by, day, at, text, more = {}) => ({ id, by, day, at, text, quote: null, reactions: {}, ...more });
  const CONVS = [
    { id: 'meridian', kind: 'channel', name: 'meridian-dental', open: true, link: { kind: 'client', id: 'meridian' },
      members: ['nathan', 'priya', 'sam', 'kate'], joined: true, last: 9, unreadFrom: 'm4', messages: [
        msg('m1', 'kate', 'Yesterday', '4:48 pm', 'Dr Osei rang. They want the booking form live before Tuesday the 16th, when the holiday ads start.'),
        msg('m2', 'sam', 'Today', '9:20 am', 'Doable. T-214 is the one. The date picker is the last piece, it breaks on small phones.', { reactions: { ack: ['kate'] } }),
        msg('m3', 'priya', 'Today', '9:41 am', 'Hero photos are in for review on T-209. @Nathan can you look before I send them to the client?'),
        msg('m4', 'kate', 'Today', '10:05 am', 'Can I tell them Thursday for the form?', { quote: 'm2' }),
        msg('m5', 'sam', 'Today', '10:07 am', 'Thursday is safe. I will move it to review tonight.', { reactions: { up: ['kate'] } }),
      ] },
    { id: 'general', kind: 'channel', name: 'general', open: true, link: null,
      members: ['nathan', 'priya', 'sam', 'kate'], joined: true, last: 6, unreadFrom: null, messages: [
        msg('g1', 'nathan', 'Yesterday', '3:02 pm', 'Friday stand-up moves to 9:30 this week. Same room.', { reactions: { up: ['priya', 'sam', 'kate'] } }),
        msg('g2', 'priya', 'Yesterday', '3:10 pm', 'Works for me.'),
        msg('g3', 'nathan', 'Today', '8:55 am', 'Office is closed 24 Dec to 5 Jan. Leave requests to me by Friday please.', { reactions: { ack: ['sam', 'priya'] } }),
      ] },
    { id: 'web', kind: 'channel', name: 'website-projects', open: true, link: null,
      members: ['nathan', 'priya', 'sam'], joined: true, last: 8, unreadFrom: 'w2', messages: [
        msg('w1', 'sam', 'Yesterday', '2:15 pm', 'Hartwell staging is up. T-230 needs the partner bios before I can hand it over.'),
        msg('w2', 'priya', 'Today', '9:58 am', 'Coastline intake wireframe is done. Starting T-226 properly tomorrow.'),
      ] },
    { id: 'launch', kind: 'channel', name: 'hartwell-site-launch', open: true, link: { kind: 'project', id: 'launch' },
      members: ['sam', 'kate'], joined: false, last: 4, unreadFrom: null, messages: [] },
    { id: 'seo', kind: 'channel', name: 'seo-retainers', open: true, link: null,
      members: ['kate', 'priya'], joined: false, last: 2, unreadFrom: null, messages: [] },
    { id: 'dm-priya', kind: 'dm', with: 'priya', members: ['nathan', 'priya'], joined: true, last: 10, unreadFrom: 'p2', messages: [
        msg('p1', 'nathan', 'Yesterday', '5:20 pm', 'Nice work on the Coastline wireframes.'),
        msg('p2', 'priya', 'Today', '10:12 am', 'Thanks. Got ten minutes to go through the Meridian hero options? I have two I cannot pick between.'),
      ] },
    { id: 'dm-sam', kind: 'dm', with: 'sam', members: ['nathan', 'sam'], joined: true, last: 5, unreadFrom: null, messages: [
        msg('s1', 'nathan', 'Yesterday', '8:40 am', 'Thanks for jumping on the form bug last night.'),
        msg('s2', 'sam', 'Yesterday', '8:52 am', 'No worries. The date library was the cause, I noted it on T-214.'),
      ] },
    { id: 'dm-kate', kind: 'dm', with: 'kate', members: ['nathan', 'kate'], joined: true, last: 3, unreadFrom: null, messages: [
        msg('k1', 'kate', 'Yesterday', '11:30 am', 'I am at Hartwell until 2 tomorrow, back on chat after that.'),
        msg('k2', 'nathan', 'Yesterday', '11:34 am', 'All good, I will cover the Meridian call.'),
      ] },
  ];

  // What is on screen. `view` is the panel's one view; in full-page mode the list is always beside it.
  const S = { open: true, full: false, view: 'conv', conv: null, page: 'task', task: 'T-214', client: 'meridian', quoting: null,
    reactFor: null, ctxOpen: false, membersOpen: false, newMark: null, drafts: {}, edited: {}, fresh: {} };
  let pick = null;

  const $ = (sel) => document.querySelector(sel);
  const narrow = matchMedia('(max-width: 760px)');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const av = (id) => `<span class="av${PEOPLE[id].away ? ' is-away' : ''}">${PEOPLE[id].initials}</span>`;
  const who = (id) => (id === ME ? 'You' : PEOPLE[id].name);
  const conv = (id = S.conv) => CONVS.find((c) => c.id === id);
  const title = (c) => (c.kind === 'dm' ? PEOPLE[c.with].name : `#${c.name}`);
  const linkName = (link) => (link.kind === 'client' ? CLIENTS[link.id].name : PROJECTS[link.id].name);
  const linkTasks = (link) => Object.entries(TASKS).filter(([, t]) => t[link.kind] === link.id && t.state !== 'Done');
  const unread = (c) => {
    if (!c.unreadFrom) return 0;
    const from = c.messages.findIndex((m) => m.id === c.unreadFrom);
    return c.messages.slice(from).filter((m) => m.by !== ME).length;
  };
  const totalUnread = () => CONVS.filter((c) => c.joined).reduce((n, c) => n + unread(c), 0);
  const nowTime = () => new Date().toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  const state = (name) => `<span class="state" data-tone="${TONE[name]}">${name}</span>`;

  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('is-visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('is-visible'), 2400);
  }

  // ── The page behind ────────────────────────────────────────────────────
  const taskRow = (key) => `<li><button class="trow" data-act="open-task" data-task="${key}"><span class="key">${key}</span><span class="t">${esc(TASKS[key].title)}</span>${state(TASKS[key].state)}</button></li>`;
  const tryCard = () => `<aside class="try"><span class="k">Try this</span><ol>
    <li>In the chat, change <b>T-214</b>'s status on its card. This task page updates with it.</li>
    <li>Hover a message (tap it on a phone) to <b>React</b> or <b>Quote</b>.</li>
    <li>Type <b>#</b> in the message box to name a task, <b>@</b> for a person, then send.</li>
    <li>Back arrow: the list, unread first. <b>Browse</b> to join a channel, <b>+</b> to make one.</li>
    <li>The expand icon turns the panel into a full page, and back.</li>
    <li>Switch to the Client or Project page up top: the chat stays where it is.</li></ol></aside>`;

  function pageHTML() {
    if (S.page === 'client') {
      const client = CLIENTS[S.client];
      const open = Object.keys(TASKS).filter((k) => TASKS[k].client === S.client && TASKS[k].state !== 'Done');
      const c = CONVS.find((x) => x.link && x.link.kind === 'client' && x.link.id === S.client && (x.joined || x.open));
      const door = c ? `<button class="btn" data-act="${c.joined ? 'open-conv' : 'join'}" data-id="${c.id}">${icon('chat')}${c.joined ? '' : 'Join '}#${c.name}</button>` : '';
      return `<div class="topbar"><h1 class="topbar__title">${client.name}</h1>${door}</div>
        <div class="shell"><div class="crumb"><span>Clients</span><span>/</span><span>${client.name}</span></div>
        <h2 class="rec__title">${client.name}</h2>
        <div class="mstrip"><div class="mstrip__c"><span class="k">Contact</span><span class="mstrip__v">${client.contact}</span></div>
        <div class="mstrip__c"><span class="k">Plan</span><span class="mstrip__v">${client.plan}</span></div>
        <div class="mstrip__c"><span class="k">Open tasks</span><span class="mstrip__v">${open.length}</span></div></div>
        <section class="sect"><span class="k">Open tasks</span><ul class="rows">${open.map(taskRow).join('') || '<li>Nothing open.</li>'}</ul></section>${tryCard()}</div>`;
    }
    if (S.page === 'project') {
      const keys = Object.keys(TASKS).filter((k) => TASKS[k].project === 'launch');
      const c = conv('launch');
      return `<div class="topbar"><h1 class="topbar__title">${PROJECTS.launch.name}</h1>
        <button class="btn" data-act="${c.joined ? 'open-conv' : 'join'}" data-id="launch">${icon('chat')}${c.joined ? '' : 'Join '}#${c.name}</button></div>
        <div class="shell"><div class="crumb"><span>Projects</span><span>/</span><span>Hartwell Legal</span></div>
        <h2 class="rec__title">${PROJECTS.launch.name}</h2>
        <div class="mstrip"><div class="mstrip__c"><span class="k">Client</span><span class="mstrip__v">Hartwell Legal</span></div>
        <div class="mstrip__c"><span class="k">Due</span><span class="mstrip__v">${PROJECTS.launch.due}</span></div>
        <div class="mstrip__c"><span class="k">Tasks</span><span class="mstrip__v">${keys.length}</span></div></div>
        <section class="sect"><span class="k">Tasks</span><ul class="rows">${keys.map(taskRow).join('')}</ul></section>${tryCard()}</div>`;
    }
    const key = S.task;
    const t = TASKS[key];
    const fresh = (field) => (S.fresh[key] === field ? ' is-fresh' : '');
    return `<div class="topbar"><h1 class="topbar__title">${esc(t.title)}</h1>
      <button class="btn" data-act="discuss" data-task="${key}">${icon('chat')}Discuss in chat</button></div>
      <div class="shell"><div class="crumb"><span>${CLIENTS[t.client].name}</span><span>/</span><span>${key}</span></div>
      <h2 class="rec__title">${esc(t.title)}</h2>
      <div class="mstrip"><div class="mstrip__c"><span class="k">Status</span><span class="mstrip__v${fresh('state')}">${state(t.state)}</span></div>
      <div class="mstrip__c"><span class="k">Assignee</span><span class="mstrip__v${fresh('who')}">${av(t.who)}${PEOPLE[t.who].name}</span></div>
      <div class="mstrip__c"><span class="k">Due</span><span class="mstrip__v">${t.due}</span></div>
      <div class="mstrip__c"><span class="k">Client</span><span class="mstrip__v">${CLIENTS[t.client].name}</span></div></div>
      <section class="sect"><span class="k">Description</span><p>${esc(t.desc)}</p></section>
      <section class="sect"><span class="k">Subtasks</span><ul class="rows">${t.steps.map(([text, done]) =>
        `<li class="${done ? 'is-done' : ''}"><span class="tick">${done ? icon('check') : ''}</span><span class="t">${esc(text)}</span></li>`).join('')}</ul></section>
      ${tryCard()}</div>`;
  }

  // ── The chat panel ─────────────────────────────────────────────────────
  function rowHTML(c) {
    const n = unread(c);
    const last = c.messages.at(-1);
    const sub = last ? `${who(last.by)}: ${last.text}` : 'No messages yet';
    const mark = c.kind === 'dm' ? av(c.with) : '<span class="row__mark">#</span>';
    const tag = c.link ? `<i class="chip">${c.link.kind}</i>` : c.kind === 'channel' && !c.open ? '<i class="chip">Private</i>' : '';
    const away = c.kind === 'dm' && PEOPLE[c.with].away ? '<i class="chip">Away</i>' : '';
    return `<button class="row${n ? ' is-unread' : ''}${c.id === S.conv && twoCol() ? ' is-on' : ''}" data-act="open-conv" data-id="${c.id}">
      ${mark}<span class="row__main"><span class="row__name"><span>${c.kind === 'dm' ? PEOPLE[c.with].name : c.name}</span>${tag}${away}</span>
      <span class="row__sub">${esc(sub)}</span></span>${n ? `<span class="row__n" aria-label="${n} unread">${n}</span>` : '<span></span>'}</button>`;
  }

  function listHTML() {
    const sorted = (kind) => CONVS.filter((c) => c.joined && c.kind === kind)
      .sort((a, b) => (unread(b) > 0) - (unread(a) > 0) || b.last - a.last);
    return `<div class="list"><div class="list__head"><span class="k">Channels</span><span class="acts">
        <button class="textbtn" data-act="browse">Browse</button>
        <button class="tool" data-act="new" aria-label="New channel" title="New channel">${icon('plus')}</button></span></div>
      ${sorted('channel').map(rowHTML).join('')}
      <div class="list__head"><span class="k">Direct messages</span></div>
      ${sorted('dm').map(rowHTML).join('')}
      <p class="list__foot">Unread first. New messages are checked every 30 seconds.</p></div>`;
  }

  function textHTML(text) {
    return esc(text)
      .replace(/@(\w+)/g, (all, name) => (Object.values(PEOPLE).some((p) => p.name === name) ? `<span class="mention">@${name}</span>` : all))
      .replace(/\bT-\d+\b/g, (key) => (TASKS[key] ? `<button class="tref" data-act="open-task" data-task="${key}">${key}</button>` : key));
  }

  function cardHTML(key) {
    const t = TASKS[key];
    const options = (list, now, label) => list.map((v) => `<option value="${v}"${v === now ? ' selected' : ''}>${label(v)}</option>`).join('');
    return `<div class="tcard" data-tone="${TONE[t.state]}">
      <div class="tcard__top"><span>${key}</span><span>${CLIENTS[t.client].name}</span><span>Due ${t.due}</span></div>
      <button class="tcard__title" data-act="open-task" data-task="${key}">${esc(t.title)}</button>
      <div class="tcard__edit">
        <label><span class="k">Status</span><select class="sel" data-change="state" data-task="${key}">${options(STATES, t.state, (v) => v)}</select></label>
        <label><span class="k">Assignee</span><select class="sel" data-change="who" data-task="${key}">${options(Object.keys(PEOPLE), t.who, (v) => PEOPLE[v].name)}</select></label>
      </div>${S.edited[key] ? `<p class="tcard__note">${S.edited[key]}</p>` : ''}</div>`;
  }

  function msgHTML(c, m) {
    const quoted = m.quote ? c.messages.find((x) => x.id === m.quote) : null;
    const keys = [...new Set((m.text.match(/\bT-\d+\b/g) || []).filter((k) => TASKS[k]))];
    const reacts = REACTIONS.filter((r) => (m.reactions[r.id] || []).length).map((r) => {
      const by = m.reactions[r.id];
      return `<button class="react${by.includes(ME) ? ' is-mine' : ''}" data-act="react" data-msg="${m.id}" data-r="${r.id}" title="${r.label}: ${by.map(who).join(', ')}">${icon(r.icon)}<span>${r.label} ${by.length}</span></button>`;
    }).join('');
    const bar = S.reactFor === m.id ? `<div class="reactbar">${REACTIONS.map((r) =>
      `<button class="react" data-act="react" data-msg="${m.id}" data-r="${r.id}">${icon(r.icon)}<span>${r.label}</span></button>`).join('')}</div>` : '';
    return `<div class="msg" data-mid="${m.id}">${av(m.by)}<div class="msg__body">
      <div class="msg__head"><b>${who(m.by)}</b><time>${m.at}</time></div>
      ${quoted ? `<button class="quote" data-act="jump" data-msg="${quoted.id}"><b>${who(quoted.by)}</b> ${quoted.at}<span>${esc(quoted.text)}</span></button>` : ''}
      <p class="msg__text">${textHTML(m.text)}</p>
      ${keys.map(cardHTML).join('')}${reacts ? `<div class="reacts">${reacts}</div>` : ''}${bar}
      <div class="msg__tools"><button data-act="react-open" data-msg="${m.id}">${icon('react')}React</button>
        <button data-act="quote" data-msg="${m.id}">${icon('quote')}Quote</button></div></div></div>`;
  }

  function threadHTML(c) {
    let day = null;
    const rows = c.messages.map((m) => {
      const out = [];
      if (m.day !== day) { day = m.day; out.push(`<div class="day">${m.day}</div>`); }
      if (S.newMark && S.newMark.conv === c.id && S.newMark.msg === m.id) out.push('<div class="day day--new">New</div>');
      out.push(msgHTML(c, m));
      return out.join('');
    }).join('');
    const note = c.note ? `<p class="joined">${c.note}</p>` : '';
    const none = c.messages.length === 0 && !c.note ? '<p class="joined">No messages yet. Say what this channel is for.</p>' : '';
    return `<div class="thread" id="thread">${note}${none}${rows}</div>`;
  }

  function ctxHTML(c) {
    if (!c.link) return '';
    const open = linkTasks(c.link);
    const list = S.ctxOpen ? `<ul class="ctx__tasks">${open.map(([key, t]) =>
      `<li><button class="trow" data-act="open-task" data-task="${key}"><span class="key">${key}</span><span class="t">${esc(t.title)}</span>${state(t.state)}</button>
       <button class="textbtn" data-act="mention-task" data-task="${key}">Mention</button></li>`).join('')}</ul>` : '';
    return `<div class="ctx"><div class="ctx__row"><span class="k">${c.link.kind}</span>
      <button class="door" data-act="page" data-page="${c.link.kind}" data-id="${c.link.id}"><span>${linkName(c.link)}</span>${icon('door')}</button>
      <button class="ctx__toggle" data-act="toggle-ctx" aria-expanded="${S.ctxOpen}">${open.length} open task${open.length === 1 ? '' : 's'}${icon('chevron')}</button></div>${list}</div>`;
  }

  function composeHTML(c) {
    const q = S.quoting ? c.messages.find((m) => m.id === S.quoting) : null;
    return `<form class="compose" data-form="send">
      ${q ? `<div class="compose__quote"><span>Quoting <b>${who(q.by)}</b>: ${esc(q.text)}</span><button type="button" class="tool" data-act="unquote" aria-label="Stop quoting">${icon('x')}</button></div>` : ''}
      <div class="picker" id="picker" hidden></div>
      <div class="compose__box"><textarea id="composer" rows="1" placeholder="Message ${title(c)}" aria-label="Message ${title(c)}"></textarea>
        <button class="btn btn--md btn--primary" type="submit">Send</button></div>
      <div class="compose__hint"><button type="button" class="textbtn" data-act="trigger" data-t="#"># task</button>
        <button type="button" class="textbtn" data-act="trigger" data-t="@">@ person</button><span>Enter to send</span></div></form>`;
  }

  const subline = (c) => (c.kind === 'dm'
    ? (PEOPLE[c.with].away ? `<span class="sub">Away: ${PEOPLE[c.with].away}</span>` : '<span class="sub">Direct message</span>')
    : `<button class="textbtn sub" data-act="toggle-members">${c.members.length} ${c.members.length === 1 ? 'person' : 'people'}</button>`);

  function convHTML(c) {
    const members = S.membersOpen && c.kind === 'channel'
      ? `<div class="members">${c.members.map((id) => `<span>${who(id)}</span>`).join('')}<button class="textbtn" data-act="leave">Leave channel</button></div>` : '';
    return `${members}${ctxHTML(c)}${threadHTML(c)}${composeHTML(c)}`;
  }

  function browseHTML() {
    const out = CONVS.filter((c) => c.kind === 'channel' && !c.joined && c.open);
    return `<div class="pane"><h2>Browse channels</h2><p>Open channels anyone on the team can join. Private ones are invite only and never listed here.</p>
      <ul class="found">${out.map((c) => `<li><span class="name"><span>#${c.name}</span>${c.link ? `<i class="chip">${c.link.kind}</i>` : ''}</span>
        <small>${c.link ? `${linkName(c.link)} · ` : ''}${c.members.map(who).join(', ') || 'Nobody yet'}</small>
        <button class="btn" data-act="join" data-id="${c.id}">Join</button></li>`).join('') || '<li><small>You are in every open channel.</small></li>'}</ul>
      <div><button class="btn" data-act="new">${icon('plus')}New channel</button></div></div>`;
  }

  function newHTML() {
    const ties = [['', 'Nothing']].concat(Object.entries(CLIENTS).map(([id, c]) => [`client:${id}`, `Client: ${c.name}`]),
      Object.entries(PROJECTS).map(([id, p]) => [`project:${id}`, `Project: ${p.name}`]));
    return `<form class="pane form" data-form="new"><h2>New channel</h2>
      <label><span class="k">Name</span><input class="input" id="newName" placeholder="e.g. coastline-physio" autocomplete="off" maxlength="80">
        <span class="preview" id="newPreview">Lower case, hyphens for spaces.</span></label>
      <label><span class="k">Tie it to</span><select class="sel" id="newTie">${ties.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <div><span class="k">Add now</span><div class="checks">${Object.keys(PEOPLE).filter((id) => id !== ME).map((id) =>
        `<label><input type="checkbox" name="member" value="${id}" checked>${PEOPLE[id].name}</label>`).join('')}</div></div>
      <div class="checks"><label><input type="checkbox" id="newOpen" checked>Open: anyone on the team can find and join it</label></div>
      <div class="actions"><button class="btn btn--md btn--primary" type="submit">Create channel</button>
        <button class="btn btn--md" type="button" data-act="back">Cancel</button></div></form>`;
  }

  const twoCol = () => S.full && !narrow.matches;

  function chatHTML() {
    const two = twoCol();
    const c = S.view === 'conv' ? conv() : null;
    const mainTitle = c ? `<span class="chat__title"><b>${title(c)}</b>${subline(c)}</span>`
      : `<span class="chat__title"><b>${S.view === 'browse' ? 'Browse channels' : S.view === 'new' ? 'New channel' : 'Chat'}</b></span>`;
    const main = c ? convHTML(c) : S.view === 'browse' ? browseHTML() : S.view === 'new' ? newHTML() : '';
    const acts = `<button class="tool" data-act="full" aria-label="${S.full ? 'Back to the side panel' : 'Open as a full page'}" title="${S.full ? 'Back to the side panel' : 'Open as a full page'}">${icon(S.full ? 'collapse' : 'expand')}</button>
      <button class="tool" data-act="close" aria-label="Close chat" title="Close chat">${icon('x')}</button>`;
    if (two) {
      return `<div class="chat__head"><span class="chat__title"><b>Chat</b></span>${acts}</div>
        <div class="chat__body is-two">${listHTML()}<div class="main">${main
          ? `<div class="main__head">${mainTitle}</div>${main}` : '<p class="empty">Pick a conversation.</p>'}</div></div>`;
    }
    const back = S.view === 'list' ? '' : `<button class="tool" data-act="back" aria-label="Back to the list" title="Back to the list">${icon('back')}</button>`;
    return `<div class="chat__head">${back}${mainTitle}${acts}</div>
      <div class="chat__body">${S.view === 'list' ? listHTML() : `<div class="main">${main}</div>`}</div>`;
  }

  // ── Drawing ────────────────────────────────────────────────────────────
  function drawRail() {
    const n = totalUnread();
    const tab = (act, name, label, count, on) => `<button class="rail__tab${on ? ' is-on' : ''}" data-act="${act}" aria-label="${label}" title="${label}">${icon(name)}${count ? `<span class="rail__n">${count}</span>` : ''}</button>`;
    $('#rail').innerHTML = tab('other', 'bell', 'Notifications', 3) + tab('toggle', 'chat', `Chat${n ? `, ${n} unread` : ''}`, n, S.open)
      + tab('other', 'users', 'Clients') + tab('other', 'briefcase', 'To-dos');
  }

  function drawPage() {
    $('#page').innerHTML = pageHTML();
    document.querySelectorAll('.view-button').forEach((b) => b.classList.toggle('is-active', b.dataset.page === S.page));
  }

  function drawChat(keep) {
    const was = $('#thread');
    const top = was ? was.scrollTop : 0;
    const focused = document.activeElement && document.activeElement.id === 'composer';
    document.body.classList.toggle('is-full', S.full);
    document.body.classList.toggle('chat-open', S.open);
    const el = $('#chat');
    el.hidden = !S.open;
    el.innerHTML = S.open ? chatHTML() : '';
    const thread = $('#thread');
    if (thread) thread.scrollTop = keep ? top : thread.scrollHeight;
    const box = $('#composer');
    if (box) {
      box.value = S.drafts[S.conv] || '';
      grow(box);
      if (focused || drawChat.focus) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }
    drawChat.focus = false;
    pick = null;
    drawRail();
  }

  const draw = (keep) => { drawPage(); drawChat(keep); };
  const grow = (box) => { box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight + 2, 120)}px`; };

  // ── What a click does ──────────────────────────────────────────────────
  function openConv(id) {
    const c = conv(id);
    Object.assign(S, { open: true, view: 'conv', conv: id, quoting: null, reactFor: null, ctxOpen: false, membersOpen: false });
    S.newMark = c.unreadFrom ? { conv: id, msg: c.unreadFrom } : null;
    c.unreadFrom = null;
  }

  function send() {
    const box = $('#composer');
    const text = box.value.trim();
    if (!text) return;
    const c = conv();
    c.messages.push(msg(`n${++seq}`, ME, 'Today', nowTime(), text, { quote: S.quoting }));
    c.last = ++seq;
    Object.assign(S, { quoting: null, reactFor: null, newMark: null });
    S.drafts[c.id] = '';
    drawChat.focus = true;
    drawChat();
  }

  function addToDraft(text) {
    const now = S.drafts[S.conv] || '';
    S.drafts[S.conv] = `${now}${now && !now.endsWith(' ') ? ' ' : ''}${text} `;
    drawChat.focus = !narrow.matches;
  }

  const ACTS = {
    theme: () => {
      const root = document.documentElement;
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    },
    reset: () => location.reload(),
    other: () => toast('Only Chat is part of this mockup.'),
    toggle: () => { S.open = !S.open; if (S.open && !S.conv) S.view = 'list'; if (!S.open) S.full = false; draw(); },
    close: () => { S.open = false; S.full = false; draw(); },
    full: () => { S.full = !S.full; if (S.full && S.view === 'list' && S.conv) S.view = 'conv'; draw(); },
    back: () => { Object.assign(S, { view: twoCol() && S.conv ? 'conv' : 'list', newMark: null, quoting: null }); drawChat(); },
    browse: () => { S.view = 'browse'; drawChat(); },
    new: () => { S.view = 'new'; drawChat(); const name = $('#newName'); if (name && !narrow.matches) name.focus(); },
    page: (el) => { S.page = el.dataset.page; if (el.dataset.id && S.page === 'client') S.client = el.dataset.id; showPage(); },
    'open-conv': (el) => { openConv(el.dataset.id); draw(); },
    'open-task': (el) => { S.page = 'task'; S.task = el.dataset.task; showPage(); },
    discuss: (el) => {
      const t = TASKS[el.dataset.task];
      const home = CONVS.find((c) => c.joined && c.link && t[c.link.kind] === c.link.id) || conv('general');
      openConv(home.id);
      addToDraft(el.dataset.task);
      draw();
    },
    'mention-task': (el) => { addToDraft(el.dataset.task); drawChat(true); },
    'toggle-ctx': () => { S.ctxOpen = !S.ctxOpen; drawChat(true); },
    'toggle-members': () => { S.membersOpen = !S.membersOpen; drawChat(true); },
    join: (el) => {
      const c = conv(el.dataset.id);
      c.joined = true;
      c.members.push(ME);
      c.last = ++seq;
      c.note = 'You joined just now. In this first version you see messages from the moment you join, not the ones before.';
      openConv(c.id);
      draw();
      toast(`Joined #${c.name}`);
    },
    leave: () => {
      const c = conv();
      c.joined = false;
      c.members = c.members.filter((id) => id !== ME);
      c.messages = [];
      Object.assign(S, { conv: null, view: 'list', membersOpen: false });
      draw();
      toast(`Left #${c.name}`);
    },
    'react-open': (el) => {
      S.reactFor = S.reactFor === el.dataset.msg ? null : el.dataset.msg;
      drawChat(true);
      document.querySelector('.reactbar')?.scrollIntoView({ block: 'nearest' });
    },
    react: (el) => {
      const m = conv().messages.find((x) => x.id === el.dataset.msg);
      const by = m.reactions[el.dataset.r] || [];
      m.reactions[el.dataset.r] = by.includes(ME) ? by.filter((id) => id !== ME) : [...by, ME];
      S.reactFor = null;
      drawChat(true);
    },
    quote: (el) => { S.quoting = el.dataset.msg; S.reactFor = null; drawChat.focus = true; drawChat(true); },
    unquote: () => { S.quoting = null; drawChat(true); },
    jump: (el) => {
      const target = document.querySelector(`[data-mid="${el.dataset.msg}"]`);
      if (!target) return;
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.add('is-flash');
      setTimeout(() => target.classList.remove('is-flash'), 1400);
    },
    trigger: (el) => {
      const box = $('#composer');
      const at = box.selectionStart;
      const before = box.value.slice(0, at);
      const ins = `${before && !/\s$/.test(before) ? ' ' : ''}${el.dataset.t}`;
      box.value = before + ins + box.value.slice(at);
      box.focus();
      box.setSelectionRange(at + ins.length, at + ins.length);
      S.drafts[S.conv] = box.value;
      drawPicker();
    },
    pick: (el) => choose(Number(el.dataset.i)),
  };

  // The page changed under the chat: on a phone or in full-page mode the chat steps aside to show it.
  function showPage() {
    if (S.full) S.full = false;
    if (narrow.matches) S.open = false;
    draw(true);
    $('#page').scrollTop = 0;
  }

  // ── The # task and @ person picker ─────────────────────────────────────
  function pickerAt(box) {
    const upto = box.value.slice(0, box.selectionStart);
    const found = upto.match(/(^|\s)([#@])([\w-]*)$/);
    return found ? { type: found[2], q: found[3].toLowerCase(), start: upto.length - found[3].length - 1 } : null;
  }

  function drawPicker() {
    const box = $('#composer');
    const el = $('#picker');
    if (!box || !el) return;
    const at = pickerAt(box);
    if (!at) { el.hidden = true; pick = null; return; }
    const c = conv();
    let items;
    if (at.type === '#') {
      // The tied client's or project's tasks first: the ones this channel is most likely about.
      const near = (t) => (c.link && t[c.link.kind] === c.link.id ? 0 : 1);
      items = Object.entries(TASKS)
        .filter(([key, t]) => `${key} ${t.title} ${CLIENTS[t.client].name}`.toLowerCase().includes(at.q))
        .sort((a, b) => near(a[1]) - near(b[1])).slice(0, 5)
        .map(([key, t]) => ({ ins: key, html: `<span class="key">${key}</span><span class="t">${esc(t.title)}</span>${state(t.state)}` }));
    } else {
      items = c.members.filter((id) => id !== ME && PEOPLE[id].name.toLowerCase().startsWith(at.q))
        .map((id) => ({ ins: `@${PEOPLE[id].name}`, html: `${av(id)}<span class="t">${PEOPLE[id].name}</span><span></span>` }));
    }
    pick = { ...at, items, i: Math.min(pick ? pick.i : 0, Math.max(items.length - 1, 0)) };
    el.innerHTML = `<span class="k">${at.type === '#' ? 'Mention a task' : 'Mention a person'}</span>${items.map((it, i) =>
      `<button type="button" class="${i === pick.i ? 'is-on' : ''}" data-act="pick" data-i="${i}">${it.html}</button>`).join('') || '<p class="none">No match.</p>'}`;
    el.hidden = false;
  }

  function choose(i) {
    const box = $('#composer');
    if (!pick || !pick.items[i]) return;
    const ins = `${pick.items[i].ins} `;
    const end = box.selectionStart;
    box.value = box.value.slice(0, pick.start) + ins + box.value.slice(end);
    const caret = pick.start + ins.length;
    box.focus();
    box.setSelectionRange(caret, caret);
    S.drafts[S.conv] = box.value;
    grow(box);
    drawPicker();
  }

  // ── Listeners ──────────────────────────────────────────────────────────
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-act]');
    if (el) { ACTS[el.dataset.act]?.(el); return; }
    // A tap on a message shows its React and Quote (a phone has no hover).
    const row = event.target.closest('.msg');
    if (row && !event.target.closest('button, select, a')) {
      document.querySelectorAll('.msg.is-picked').forEach((m) => m !== row && m.classList.remove('is-picked'));
      row.classList.toggle('is-picked');
      if (row.classList.contains('is-picked') && narrow.matches) row.querySelector('.msg__tools').scrollIntoView({ block: 'nearest' });
    }
  });
  // Keep the message box focused while a picker row is pressed.
  document.addEventListener('mousedown', (event) => { if (event.target.closest('#picker')) event.preventDefault(); });

  document.addEventListener('change', (event) => {
    const el = event.target.closest('[data-change]');
    if (!el) return;
    const key = el.dataset.task;
    const t = TASKS[key];
    if (el.dataset.change === 'state') { t.state = el.value; toast(`${key} moved to ${el.value}`); }
    else { t.who = el.value; toast(`${key} assigned to ${PEOPLE[el.value].name}`); }
    S.edited[key] = `Changed by you at ${nowTime()}`;
    S.fresh[key] = el.dataset.change;
    draw(true);
  });

  document.addEventListener('input', (event) => {
    if (event.target.id === 'composer') { S.drafts[S.conv] = event.target.value; grow(event.target); drawPicker(); }
    if (event.target.id === 'newName') {
      const slug = slugOf(event.target.value);
      $('#newPreview').textContent = slug ? `It will be called #${slug}` : 'Lower case, hyphens for spaces.';
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.target.id !== 'composer') return;
    if (pick && pick.items.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        pick.i = (pick.i + (event.key === 'ArrowDown' ? 1 : pick.items.length - 1)) % pick.items.length;
        drawPicker();
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(pick.i); return; }
    }
    if (event.key === 'Escape' && pick) { $('#picker').hidden = true; pick = null; return; }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); }
  });

  const slugOf = (value) => value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  document.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.target.dataset.form === 'send') { send(); return; }
    const name = slugOf($('#newName').value);
    if (!name) { toast('Give the channel a name.'); $('#newName').focus(); return; }
    if (CONVS.some((c) => c.kind === 'channel' && c.name === name)) { toast(`#${name} already exists.`); return; }
    const [kind, id] = $('#newTie').value.split(':');
    const members = [...event.target.querySelectorAll('[name="member"]:checked')].map((box) => box.value);
    const made = { id: `c${++seq}`, kind: 'channel', name, open: $('#newOpen').checked, link: kind ? { kind, id } : null,
      members: [ME, ...members], joined: true, last: ++seq, unreadFrom: null, messages: [] };
    CONVS.push(made);
    openConv(made.id);
    drawChat.focus = !narrow.matches;
    draw();
    toast(`Created #${name}`);
  });

  narrow.addEventListener('change', () => draw(true));

  // Start where the idea shows: a task page, with its client's channel open beside it.
  // On a phone the panel covers the page, so start on the task and let the Chat tab open it.
  if (narrow.matches) S.open = false;
  else openConv('meridian');
  if (!S.conv) S.view = 'list';
  draw();
})();
