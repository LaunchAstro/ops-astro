// SPDX-License-Identifier: AGPL-3.0-only
// Team chat, concept A: a clickable mockup. Everything lives in memory; a reload puts it back.
(() => {
  'use strict';
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

  // ── Sample data: a small agency ─────────────────────────────────────────
  const ME = 'nathan';
  const P = {
    nathan: { name: 'Nathan', role: 'Owner' },
    priya: { name: 'Priya', role: 'Designer' },
    sam: { name: 'Sam', role: 'Developer' },
    kate: { name: 'Kate', role: 'Account manager', away: 'At the Meridian workshop until 3 pm' },
  };
  const STATES = ['To do', 'In progress', 'Review', 'Done'];
  const EMOJI = ['👍', '✅', '👀', '🎉', '❤️', '🙏'];

  const now = new Date();
  const ago = (minutes) => new Date(now.getTime() - minutes * 60000);
  const on = (daysAgo, hm) => {
    const [h, m] = hm.split(':').map(Number);
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(h, m, 0, 0);
    return d;
  };
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const due = (days) => { const d = new Date(now); d.setDate(d.getDate() + days); return isoDay(d); };

  const T = {
    'T-39': { title: 'December Google Ads budget pacing', client: 'Harbour Physio', status: 'Review', who: 'kate', due: due(2), desc: 'Spend is running 12% over for the month. Pull the brand campaign back and check again Monday.', subs: [['Pull brand campaign to $40 a day', true], ['Re-check pacing Monday', false]] },
    'T-48': { title: 'Emergency page hero', client: 'Meridian Dental', status: 'In progress', who: 'priya', due: due(4), desc: 'New hero for the after-hours emergency page. Phone number first, map second. Two options for Kate to take to the client.', subs: [['Draft two hero options', true], ['Mobile crop of the clinic photo', true], ['Client sign-off', false]] },
    'T-52': { title: 'Booking form confirmations not sending', client: 'Meridian Dental', status: 'In progress', who: 'sam', due: due(1), desc: 'Confirmation emails stopped after the plugin update. Mail settings were reset.', subs: [['Fix mail settings on staging', true], ['Test booking', false], ['Push live', false]] },
    'T-55': { title: 'Homepage copy, round two', client: 'Harbour Physio', status: 'In progress', who: 'nathan', due: due(6), desc: 'Second round of homepage copy after the client workshop.', subs: [['Rewrite services intro', false], ['Send to Kate for review', false]] },
    'T-57': { title: 'Move blog to the new template', client: 'Meridian Dental', status: 'To do', who: 'sam', due: due(8), desc: 'Client asked whether the blog can move to the new template this month.', subs: [] },
    'T-60': { title: 'Site launch checklist', client: 'Northside Vets', status: 'To do', who: 'priya', due: due(9), desc: 'Everything that has to be true before Northside Vets goes live.', subs: [['DNS access from the client', false], ['Redirects from the old site', false], ['Homepage review', false]] },
  };
  let nextTask = 61;

  let seq = 100;
  const msg = (by, at, text, extra = {}) => ({ id: `m${seq++}`, by, at, text, rx: {}, replies: [], ...extra });
  const note = (at, text) => ({ id: `m${seq++}`, sys: true, at, text });

  const C = [
    { id: 'general', kind: 'channel', name: 'general', about: 'Whole-team announcements and day-to-day', by: 'nathan', members: ['nathan', 'priya', 'sam', 'kate'], readAt: ago(600), messages: [
      msg('nathan', on(2, '09:02'), 'Morning all. The studio is closed from Thursday 24 December and back Monday 4 January. Please get leave into the calendar by Friday.'),
      msg('kate', on(2, '09:10'), 'Done. I am out from the 22nd.', { rx: { '👍': ['nathan', 'sam'] } }),
      msg('sam', on(1, '16:40'), 'Heads up: staging will be down for about ten minutes at 5 while I update the server.'),
      msg('sam', on(1, '16:58'), 'Back up. All good.', { rx: { '✅': ['priya'] } }),
      msg('priya', ago(180), 'New brand photos for Northside Vets are in the shared drive if anyone needs them for #T-60.'),
    ] },
    { id: 'meridian-dental', kind: 'channel', name: 'meridian-dental', about: 'Internal only. Everything Meridian Dental: site, ads and the monthly report', by: 'kate', members: ['nathan', 'priya', 'kate'], readAt: ago(300), messages: [
      msg('kate', on(2, '14:05'), 'Meridian want the emergency page live before the 19th, when their after-hours service starts. That makes #T-48 the priority this week.'),
      msg('nathan', on(2, '14:20'), 'Understood. @Priya is that doable?'),
      msg('priya', on(2, '14:31'), 'Yes, if we get sign-off on the hero by Monday.', { rx: { '🙏': ['kate'] } }),
      msg('kate', ago(70), 'Client call moved to 3 pm Thursday. I will take both hero options.'),
      msg('kate', ago(68), '@Nathan they also asked whether the blog can move to the new template this month. I have added #T-57.'),
    ] },
    { id: 'seo-and-ads', kind: 'channel', name: 'seo-and-ads', about: 'Search, Google Ads and Meta across all clients', by: 'kate', members: ['nathan', 'kate'], readAt: ago(60), messages: [
      msg('kate', on(1, '09:30'), 'Harbour Physio is pacing 12% over on Google Ads for December. #T-39 has the numbers. I would pull the brand campaign back to $40 a day.'),
      msg('nathan', on(1, '09:48'), 'Do it. We can check it again Monday.', { rx: { '👍': ['kate'] } }),
    ] },
    { id: 'website-projects', kind: 'channel', name: 'website-projects', about: 'Builds, launches and fixes across client sites', by: 'nathan', members: ['nathan', 'priya', 'sam', 'kate'], readAt: ago(150), messages: [
      msg('priya', on(1, '10:15'), 'First pass of the emergency page hero is up for #T-48. Two options: phone number first, or map first.', { rx: { '🎉': ['kate'] }, replies: [
        msg('sam', on(1, '10:22'), 'Phone first. On a phone the map pushes the number below the fold.'),
        msg('nathan', on(1, '10:41'), 'Agreed, phone first. @Kate can you run both past Meridian on Thursday anyway?'),
        msg('kate', on(1, '11:20'), 'Will do.'),
      ] }),
      msg('priya', on(1, '10:16'), 'Mobile crops are in the same file.'),
      msg('sam', on(1, '11:42'), 'The booking form on the Meridian site has not sent confirmation emails since the plugin update. Logged as #T-52, looking at it this afternoon.', { rx: { '👀': ['nathan'] } }),
      msg('sam', ago(125), 'Found it. The update reset the mail settings. Fixed on staging, and it needs a test booking before I push it live.'),
      msg('sam', ago(124), '@Nathan can you make a test booking when you get a minute?'),
      msg('priya', ago(40), 'Also, the footer on the Harbour Physio homepage still has last year\'s opening hours. Someone should fix that before the new copy goes live.'),
    ] },
    { id: 'wins', kind: 'channel', name: 'wins', about: 'Good news, launches and kind words from clients', by: 'priya', members: ['priya', 'sam', 'kate'], readAt: now, messages: [
      msg('priya', on(3, '15:12'), 'Northside Vets signed off the brand in one round.', { rx: { '🎉': ['sam', 'kate'] } }),
      msg('kate', on(1, '12:05'), 'Meridian renewed for another twelve months.'),
    ] },
    { id: 'studio-admin', kind: 'channel', name: 'studio-admin', about: 'Leave, kit, invoices and the coffee order', by: 'kate', members: ['kate', 'sam'], readAt: now, messages: [
      msg('kate', on(4, '09:00'), 'Coffee order goes in on Fridays. Add yours to the list by Thursday.'),
    ] },
    { id: 'leadership', kind: 'private', name: 'leadership', about: 'Retainers, hiring and the numbers', by: 'nathan', members: ['nathan', 'kate'], readAt: ago(10), messages: [
      msg('kate', on(3, '15:10'), 'The retainer review for Harbour Physio is due in January. Worth a chat before the break?'),
      msg('nathan', on(3, '15:22'), 'Yes. Friday after stand-up.'),
    ] },
    { id: 'dm-priya', kind: 'dm', with: 'priya', members: ['nathan', 'priya'], readAt: ago(120), messages: [
      msg('priya', on(1, '17:05'), 'Can I get your eyes on the Northside Vets homepage before I send it to Kate?'),
      msg('nathan', on(1, '17:20'), 'Tomorrow morning, first thing.'),
      msg('priya', ago(25), 'The link is in #T-60 when you are ready.'),
    ] },
    { id: 'dm-sam', kind: 'dm', with: 'sam', members: ['nathan', 'sam'], readAt: ago(10), messages: [
      msg('nathan', on(2, '11:30'), 'Are we right to launch Northside on the 19th?'),
      msg('sam', on(2, '11:34'), 'Yes, as long as DNS access arrives this week.'),
    ] },
    // Agent conversations: the person's own threads, the same ones the Agent pop-out keeps.
    { id: 'ag-ops', kind: 'agent', name: 'Ops agent', model: 'hermes', members: [ME], readAt: ago(5), messages: [
      msg(ME, on(1, '08:50'), 'What is due this week for Meridian Dental?'),
      msg('agent', on(1, '08:50'), 'Three tasks are due for Meridian Dental:\n\n#T-52 is due tomorrow and still needs a test booking.\n#T-48 is due in four days and is waiting on client sign-off.\n#T-57 is due next week and has no time logged yet.', { cites: ['Projects board, Meridian Dental', 'T-48', 'T-52', 'T-57'] }),
      msg(ME, on(1, '08:53'), 'Who is carrying the most this week?'),
      msg('agent', on(1, '08:53'), 'Sam. Two of his tasks are due inside eight days: #T-52 and #T-57. Priya has #T-48 and the Northside Vets launch checklist, #T-60.', { cites: ['Projects board', 'Team'] }),
    ] },
    { id: 'ag-web', kind: 'agent', name: 'Website agent', model: 'gpt', members: [ME], readAt: ago(120), messages: [
      msg(ME, ago(100), 'Draft a task to fix the opening hours in the Harbour Physio footer.'),
      msg('agent', ago(99), 'Here is the task as I would file it. Nothing is created until you press the button.', { cites: ['Clients, Harbour Physio'], proposal: { title: 'Fix opening hours in the Harbour Physio footer', desc: 'The footer still shows last year\'s opening hours. Update them from the client\'s current hours and check the contact page matches.', made: null } }),
    ] },
    { id: 'ag-copy', kind: 'agent', name: 'Meridian hero copy', model: 'hermes', members: [ME], readAt: ago(5), messages: [
      msg(ME, on(3, '13:15'), 'Give me three headline options for the after-hours emergency page, for #T-48. Plain, calm, phone number first.'),
      msg('agent', on(3, '13:15'), '1. Dental emergency tonight? Call 02 5550 0148.\n2. In pain after hours? We answer until 10 pm.\n3. Emergency dentist, open late. Call now.', { cites: ['T-48'] }),
    ] },
    { id: 'harbour-physio', kind: 'channel', name: 'harbour-physio', about: 'Internal only. Everything Harbour Physio', by: 'kate', members: ['nathan', 'kate', 'priya'], readAt: ago(30), messages: [
      msg('kate', on(2, '10:05'), 'Workshop notes are in the client folder. Headline: they want bookings up front and the team page second.'),
      msg('nathan', on(2, '10:30'), 'Good. That shapes #T-55.'),
      msg('priya', on(1, '15:12'), 'Homepage wireframe updated to match.'),
    ] },
    { id: 'northside-vets', kind: 'channel', name: 'northside-vets', about: 'Internal only. Brand, site build and launch for Northside Vets', by: 'priya', members: ['nathan', 'priya', 'sam'], readAt: ago(400), messages: [
      msg('priya', on(2, '09:40'), 'Brand is signed off. Site build starts today.'),
      msg('sam', ago(200), 'Still waiting on DNS access from the client. Without it the 19th is at risk. See #T-60.'),
    ] },
    { id: 'design-crit', kind: 'channel', name: 'design-crit', about: 'Work in progress, shown early', by: 'priya', members: ['nathan', 'priya'], readAt: ago(500), messages: [
      msg('priya', on(1, '13:02'), 'Two directions for the Northside Vets icon set. Thoughts welcome.'),
      msg('priya', ago(240), 'Went with the rounded set.'),
    ] },
    { id: 'dev-ops', kind: 'channel', name: 'dev-ops', about: 'Hosting, deploys, domains and things that break', by: 'sam', members: ['nathan', 'sam'], readAt: ago(20), messages: [
      msg('sam', on(3, '08:15'), 'Server patched overnight. No downtime.'),
      msg('sam', on(1, '17:05'), 'Staging update done. Certificates renew on the 14th.'),
    ] },
    { id: 'dm-kate', kind: 'dm', with: 'kate', members: ['nathan', 'kate'], readAt: ago(20), messages: [
      msg('kate', on(1, '08:20'), 'I am at the Meridian workshop most of tomorrow. Anything you need before then?'),
      msg('nathan', on(1, '08:31'), 'Just the retainer numbers for Harbour Physio.'),
      msg('kate', on(1, '08:33'), 'On your desk by 4.'),
    ] },
    { id: 'ag-launch', kind: 'agent', name: 'Northside launch checklist', model: 'hermes', members: [ME], readAt: ago(5), messages: [
      msg(ME, on(2, '16:02'), 'What is still open on #T-60?'),
      msg('agent', on(2, '16:02'), 'Three items are open: DNS access from the client, redirects from the old site, and the homepage review.', { cites: ['T-60'] }),
    ] },
    { id: 'ag-report', kind: 'agent', name: 'Weekly report draft', model: 'gpt', members: [ME], readAt: ago(5), messages: [
      msg(ME, on(4, '15:30'), 'Draft three lines for the Meridian weekly report from this week\'s work.'),
      msg('agent', on(4, '15:30'), 'Draft:\n\n1. The booking form fix is on staging and goes live after a test booking.\n2. Two hero options for the emergency page are ready for Thursday\'s call.\n3. The blog move to the new template is scheduled for next week.', { cites: ['Projects board, Meridian Dental'] }),
    ] },
    { id: 'ag-ads', kind: 'agent', name: 'Ads pacing check', model: 'hermes', members: [ME], readAt: ago(5), messages: [
      msg(ME, on(1, '09:20'), 'Summarise #T-39 in one line.'),
      msg('agent', on(1, '09:21'), 'Harbour Physio is 12% over its December Google Ads budget, and the brand campaign is being cut to $40 a day.', { cites: ['T-39'] }),
    ] },
  ];
  const MODELS = [['hermes', 'Hermes Agent'], ['gpt', 'GPT (your ChatGPT plan)'], ['local', 'Local model (Ollama)']];

  // ── State ───────────────────────────────────────────────────────────────
  let cur = 'website-projects';
  let view = 'conv'; // 'conv' | 'browse'
  let side = null; // { type: 'thread', conv, msg } | { type: 'task', key } | { type: 'draft', conv, msg }
  let newFrom = null; // the first unread message when the conversation was opened
  let filter = '';

  const rail = $('#rail'), page = $('#page'), sideEl = $('#side'), shell = $('#shell'), dlg = $('#dlg');
  const conv = (id = cur) => C.find((c) => c.id === id);
  const label = (c) => (c.kind === 'dm' ? P[c.with].name : c.kind === 'channel' ? `#${c.name}` : c.name);
  const isChan = (c) => c.kind === 'channel' || c.kind === 'private';
  const agentMark = (size = '') => `<span class="av av--agent${size ? ` av--${size}` : ''}">${icon('spark')}</span>`;
  const joined = (c) => c.members.includes(ME);
  const fresh = (c) => c.messages.filter((m) => !m.sys && m.by !== ME && m.at > c.readAt);
  const lastAt = (c) => c.messages.at(-1)?.at ?? c.readAt ?? 0;
  const age = (d) => {
    const mins = Math.round((Date.now() - d) / 60000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins} m`;
    if (mins < 60 * 24) return `${Math.round(mins / 60)} h`;
    return d.toLocaleDateString('en-AU', mins < 60 * 24 * 6 ? { weekday: 'short' } : { day: 'numeric', month: 'short' });
  };
  const findMsg = (id) => {
    for (const c of C) for (const m of c.messages) {
      if (m.id === id) return { c, m };
      const r = m.replies?.find((one) => one.id === id);
      if (r) return { c, m: r, parent: m };
    }
    return null;
  };

  // ── Sidebar preferences: each person's own, never seen by anyone else ────
  // Where a conversation sits (pinned, a section the person made, or its own kind's section), its
  // place in a hand-ordered section, whether it is muted, marked unread or archived.
  let sortBy = 'recent';
  const SORTS = [['recent', 'Recent activity'], ['unread', 'Unread first'], ['az', 'A to Z']];
  const SECTS = [{ id: 's1', name: 'Clients' }]; // sections the person made, in their order
  let nextSect = 2;
  const folded = new Set();
  let menu = null; // { kind: 'row', id, pane: 'main' | 'move' | 'confirm' } | { kind: 'sort' }
  const HOME = { channel: ['channels', 'Channels'], private: ['channels', 'Channels'], dm: ['dms', 'Direct messages'], agent: ['agents', 'Agents'] };
  const nameOf = (c) => (c.kind === 'dm' ? P[c.with].name : c.name);
  const inRail = (c) => !c.archived && (!isChan(c) || joined(c));
  const isManual = (id) => id === 'pinned' || SECTS.some((s) => s.id === id);
  const sectOf = (c) => (c.sect && isManual(c.sect) ? c.sect : HOME[c.kind][0]);
  const here = (c) => view === 'conv' && cur === c.id;
  const unreadIn = (c) => (here(c) ? 0 : fresh(c).length);
  const isUnread = (c) => c.marked === true || unreadIn(c) > 0;
  // Pinned and the person's own sections keep the order they were put in; the rest follow the sort.
  function rowsOf(id) {
    const rows = C.filter((c) => inRail(c) && sectOf(c) === id);
    if (isManual(id)) return rows.sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
    if (sortBy === 'az') return rows.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const recent = (a, b) => lastAt(b) - lastAt(a);
    const loud = (c) => Number(isUnread(c) && !c.mute); // a muted conversation never jumps the queue
    return sortBy === 'unread' ? rows.sort((a, b) => loud(b) - loud(a) || recent(a, b)) : rows.sort(recent);
  }
  /** Into a section, at its end or just before another row. A row only goes home to its own kind. */
  function moveTo(c, id, before) {
    const home = HOME[c.kind][0];
    if (!isManual(id) && id !== home) return false;
    c.sect = id === home ? null : id;
    if (isManual(id)) {
      const rows = rowsOf(id).filter((one) => one !== c);
      const at = before ? rows.indexOf(before) : -1;
      rows.splice(at === -1 ? rows.length : at, 0, c);
      rows.forEach((one, i) => { one.ord = i; });
    }
    return true;
  }
  for (const [id, to] of [['website-projects', 'pinned'], ['dm-priya', 'pinned'], ['meridian-dental', 's1'], ['harbour-physio', 's1'], ['northside-vets', 's1']]) moveTo(conv(id), to);
  conv('design-crit').mute = true;

  const time = (d) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  const sameDay = (a, b) => isoDay(a) === isoDay(b);
  const dayLabel = (d) => {
    const days = Math.round((new Date(isoDay(now)) - new Date(isoDay(d))) / 86400000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
  };
  const av = (id, size = '') => `<span class="av${size ? ` av--${size}` : ''}${id === ME ? ' av--me' : ''}${P[id].away ? ' av--away' : ''}" title="${P[id].name}${P[id].away ? `, away: ${esc(P[id].away)}` : ''}">${P[id].name[0]}</span>`;

  let toastTimer;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-on'), 2600);
  }

  // ── Message text: plain words, with @people, #tasks and #channels drawn ──
  const chip = (key) => {
    const t = T[key];
    const open = side?.type === 'task' && side.key === key;
    return `<button type="button" class="tchip${open ? ' is-on' : ''}" data-task="${key}"${t.status === 'Done' ? ' data-done' : ''} title="Open ${key} in the side panel"><span class="tchip__key">${key}</span><span class="tchip__t">${esc(t.title)}</span><span class="tchip__s">${t.status}</span></button>`;
  };
  const TOKEN = /(#?T-\d+\b)|(@[A-Za-z]+)|(#[a-z0-9][a-z0-9-]*)/g;
  function rich(text) {
    let out = '', last = 0, m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(text))) {
      const tok = m[0];
      let html = esc(tok);
      if (m[1]) {
        const key = tok.replace('#', '');
        if (T[key]) html = chip(key);
      } else if (m[2]) {
        const id = Object.keys(P).find((k) => P[k].name.toLowerCase() === tok.slice(1).toLowerCase());
        if (id) html = `<span class="mention${id === ME ? ' mention--me' : ''}">@${P[id].name}</span>`;
      } else {
        const c = C.find((one) => isChan(one) && one.name === tok.slice(1) && (one.kind === 'channel' || joined(one)));
        if (c) html = `<button type="button" class="chanlink" data-goto="${c.id}">${esc(tok)}</button>`;
      }
      out += esc(text.slice(last, m.index)) + html;
      last = m.index + tok.length;
    }
    return (out + esc(text.slice(last))).replace(/\n/g, '<br>');
  }

  function msgHTML(m, cont, full) {
    const rx = Object.entries(m.rx).filter(([, who]) => who.length);
    const replies = m.replies.length;
    return `<div class="msg${cont ? ' msg--cont' : ''}" id="${m.id}" data-msg="${m.id}">
      <div class="msg__gutter">${cont ? `<time>${time(m.at).replace(/\s?[ap]m/i, '')}</time>` : av(m.by, 'lg')}</div>
      <div class="msg__body">
        ${cont ? '' : `<div class="msg__head"><b>${P[m.by].name}</b><time>${time(m.at)}</time></div>`}
        <p class="msg__text">${rich(m.text)}</p>
        ${m.made ? `<div class="msg__made">Task made from this message ${chip(m.made)}</div>` : ''}
        ${rx.length ? `<div class="msg__rx">${rx.map(([e, who]) => `<button type="button" class="rx${who.includes(ME) ? ' is-mine' : ''}" data-rx="${e}" title="${who.map((id) => (id === ME ? 'You' : P[id].name)).join(', ')}">${e}<span>${who.length}</span></button>`).join('')}${full ? `<button type="button" class="rx rx--add" data-act="react" aria-label="Add a reaction">${icon('smile')}</button>` : ''}</div>` : ''}
        ${full && replies ? `<button type="button" class="tlink" data-act="thread"><span class="avs">${[...new Set(m.replies.map((r) => r.by))].map((id) => av(id)).join('')}</span>${replies} ${replies === 1 ? 'reply' : 'replies'}<span>Last reply ${time(m.replies.at(-1).at)}</span></button>` : ''}
      </div>
      ${full ? `<div class="msg__bar" role="toolbar" aria-label="Message actions">
        <button type="button" data-act="react" aria-label="React" title="React">${icon('smile')}</button>
        <button type="button" data-act="thread" aria-label="Reply in a thread" title="Reply in a thread">${icon('thread')}</button>
        <button type="button" data-act="link" aria-label="Copy a link to this message" title="Copy link">${icon('link')}</button>
        <button type="button" data-act="task" aria-label="Make a task from this message" title="Make a task">${icon('task')}</button>
      </div>` : ''}
    </div>`;
  }

  // ── The rail: the app's own sections, then Chat ─────────────────────────
  function crow(c) {
    const n = unreadIn(c), unread = isUnread(c);
    const hit = n > 0 && fresh(c).some((m) => /@Nathan\b/i.test(m.text));
    const solo = !isChan(c); // a direct message or an agent conversation: a dot, never a count
    const quiet = c.mute && !hit; // muted: no weight and no number, unless you were mentioned
    const mark = c.kind === 'dm' ? av(c.with) : c.kind === 'agent' ? agentMark() : `<span class="crow__mark">${c.kind === 'private' ? icon('lock') : '#'}</span>`;
    let trail = '';
    if (quiet) trail = `<span class="crow__mute" title="Muted">${icon('mute')}</span>`;
    else if (unread) trail = solo || n === 0 ? `<span class="crow__dot" aria-label="Unread"></span>` : `<span class="crow__n${hit ? ' is-mention' : ''}" aria-label="${n} unread${hit ? ', you were mentioned' : ''}">${n}</span>`;
    else if (c.kind === 'dm' && P[c.with].away) trail = '<span class="crow__away">Away</span>';
    else if (c.kind === 'agent' && c.messages.length > 0) trail = `<span class="crow__away" title="Last activity">${age(lastAt(c))}</span>`;
    return `<div class="crow${unread && !quiet ? ' is-unread' : ''}${here(c) ? ' is-here' : ''}${c.mute ? ' is-muted' : ''}" data-row="${c.id}" draggable="true">
      <button type="button" class="crow__go" data-goto="${c.id}" aria-current="${here(c)}">${mark}<span class="crow__name">${esc(nameOf(c))}</span><span class="crow__trail">${trail}</span></button>
      <button type="button" class="crow__more" data-menu="${c.id}" aria-label="More for ${esc(nameOf(c))}" aria-haspopup="menu" title="More">${icon('more')}</button></div>`;
  }
  /** One foldable section of the list. Folded, it shows how many of its conversations are unread. */
  function sect(id, title, { add = '', addLabel = '', custom = false, extra = '' } = {}) {
    const rows = rowsOf(id);
    const shut = folded.has(id);
    const n = rows.filter((c) => isUnread(c) && !c.mute).length;
    const empty = isManual(id) && rows.length === 0 ? `<p class="rsec__empty">${id === 'pinned' ? 'Pin a conversation from its menu to keep it here.' : 'Empty. Move a conversation here from its menu, or drag one in.'}</p>` : '';
    return `<section class="rsec" data-sect="${id}">
      <div class="rail__sect"><button type="button" class="rsec__t" data-fold="${id}" aria-expanded="${!shut}">${icon('chev')}<span class="k">${esc(title)}</span>${shut && n ? `<span class="crow__n">${n}</span>` : ''}</button>
        ${custom ? `<button type="button" class="rail__add rsec__x" data-unsect="${id}" aria-label="Remove the section ${esc(title)}" title="Remove this section. Its conversations go back where they came from.">${icon('x')}</button>` : ''}
        ${add ? `<button type="button" class="rail__add" data-do="${add}" aria-label="${addLabel}" title="${addLabel}">${icon('plus')}</button>` : ''}</div>
      ${shut ? '' : `<div class="rail__group">${rows.map(crow).join('')}${empty}${extra}</div>`}</section>`;
  }
  function renderRail() {
    const nav = [['Dashboard'], ['Inbox', 3], ['Projects'], ['Clients'], ['Connections & signal'], ['Settings']];
    const keep = $('.rail__chat', rail)?.scrollTop ?? 0;
    const archived = C.filter((c) => c.archived).length;
    const sorted = SORTS.find(([id]) => id === sortBy)[1];
    rail.innerHTML = `
      <div class="rail__brand"><b>OPS ASTRO</b><small>Hub</small></div>
      <div class="rail__group rail__group--nav">${nav.map(([name, n]) => `<button type="button" class="rail__item" data-else="${name}">${name}${n ? `<span class="n">${n}</span>` : ''}</button>`).join('')}</div>
      <div class="rail__chat">
        <div class="rail__sect rail__sect--chat"><span class="k k--ink">Chat</span><button type="button" class="rail__add" data-menu="sort" aria-label="Sort conversations. Now: ${sorted}" title="Sort: ${sorted}" aria-haspopup="menu">${icon('sort')}</button></div>
        ${sect('pinned', 'Pinned')}
        ${SECTS.map((s) => sect(s.id, s.name, { custom: true })).join('')}
        ${sect('channels', 'Channels', { add: 'new-channel', addLabel: 'Create a channel', extra: `<button type="button" class="crow crow--quiet" data-do="browse" aria-current="${view === 'browse'}"><span class="crow__mark">${icon('grid')}</span><span class="crow__name">Browse channels</span></button>` })}
        ${sect('dms', 'Direct messages', { add: 'new-dm', addLabel: 'Start a direct message' })}
        ${sect('agents', 'Agents', { add: 'new-agent', addLabel: 'New agent chat', extra: `<button type="button" class="crow crow--quiet" data-do="new-agent"><span class="crow__mark">${icon('plus')}</span><span class="crow__name">New agent chat</span></button>` })}
        ${archived ? `<div class="rail__group rail__group--foot"><button type="button" class="crow crow--quiet" data-do="archived"><span class="crow__mark">${icon('archive')}</span><span class="crow__name">Archived</span><span class="crow__away">${archived}</span></button></div>` : ''}
      </div>
      <p class="rail__build">Concept A · mockup<br>Nothing here is saved</p>`;
    $('.rail__chat', rail).scrollTop = keep;
  }

  // ── The row menu and the sort menu, in the app's own menu dress ─────────
  const menuEl = $('#menu');
  function openMenu(next, anchor) {
    closeMenu(false);
    (anchor.closest('.crow') ?? anchor).classList.add('is-menu'); // which also shows a row's button
    const r = anchor.getBoundingClientRect();
    menu = { ...next, at: { x: r.left, y: r.bottom + 2, top: r.top } };
    renderMenu();
  }
  /** Closes it. `redraw` false leaves the rail as it is, for a click that is about to act on it. */
  function closeMenu(redraw = true) {
    if (menu === null) return;
    menu = null;
    menuEl.hidden = true;
    menuEl.innerHTML = '';
    document.querySelectorAll('.is-menu').forEach((el) => el.classList.remove('is-menu'));
    if (redraw) renderRail();
  }
  const mi = (act, text, key = '', cls = '') => `<button type="button" class="menu__opt${cls}" role="menuitem" data-mi="${act}"${key.length === 1 ? ` data-key="${key}"` : ''}><span>${text}</span>${key.length === 1 ? `<kbd>${key}</kbd>` : key}</button>`;
  function renderMenu() {
    let html;
    if (menu.kind === 'sort') {
      html = `<div class="menu__h">Sort conversations</div>${SORTS.map(([id, text]) => `<button type="button" class="menu__opt" role="menuitemradio" aria-checked="${id === sortBy}" data-mi="sort:${id}"><span>${text}</span>${id === sortBy ? icon('check') : ''}</button>`).join('')}<p class="menu__note">Pinned and your own sections keep the order you put them in.</p>`;
    } else {
      const c = conv(menu.id);
      if (menu.pane === 'move') {
        const at = sectOf(c);
        const to = (id, text) => `<button type="button" class="menu__opt" role="menuitemradio" aria-checked="${at === id}" data-mi="to:${id}"><span>${esc(text)}</span>${at === id ? icon('check') : ''}</button>`;
        html = `${mi('main', `${icon('left')}Move to section`, '', ' menu__opt--head')}${to('pinned', 'Pinned')}${SECTS.map((s) => to(s.id, s.name)).join('')}${to(...HOME[c.kind])}<hr>${mi('new-sect', `${icon('plus')}New section`)}`;
      } else if (menu.pane === 'confirm') {
        html = `<div class="menu__confirm"><b>Delete “${esc(c.name)}”?</b><p>The whole conversation goes for good. This cannot be undone.</p><div><button type="button" class="btn btn--quiet" data-mi="main">Cancel</button><button type="button" class="btn btn--danger" data-mi="delete-yes">Delete</button></div></div>`;
      } else {
        html = mi('window', 'Open in new window')
          + mi('unread', isUnread(c) ? 'Mark as read' : 'Mark as unread', 'U')
          + mi('pin', c.sect === 'pinned' ? 'Unpin' : 'Pin', 'P')
          + (c.kind === 'dm' ? '' : mi('rename', 'Rename', 'R'))
          + mi('move', 'Move to section', icon('right'))
          + mi('mute', c.mute ? 'Unmute' : 'Mute', 'M')
          + '<hr>'
          + (isChan(c) ? mi('leave', 'Leave channel', 'L') : mi('archive', 'Archive', 'A'))
          + (c.kind === 'agent' ? mi('delete', 'Delete', '', ' menu__opt--danger') : '');
      }
    }
    menuEl.innerHTML = html;
    menuEl.hidden = false;
    // Under the control that opened it, and always inside the window.
    const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.max(8, Math.min(menu.at.x, innerWidth - w - 8))}px`;
    menuEl.style.top = `${Math.max(8, Math.min(menu.at.y + h > innerHeight - 8 ? menu.at.top - h - 2 : menu.at.y, innerHeight - h - 8))}px`;
    $('button', menuEl)?.focus();
  }
  function menuAct(a) {
    if (a.startsWith('sort:')) { sortBy = a.slice(5); return closeMenu(); }
    const c = conv(menu.id);
    if (a === 'move' || a === 'main') { menu.pane = a; return renderMenu(); }
    if (a === 'delete') { menu.pane = 'confirm'; return renderMenu(); }
    closeMenu(false);
    if (a === 'new-sect') return sectionDialog(c);
    if (a === 'rename') return renameDialog(c);
    if (a === 'leave') return leave(c);
    if (a.startsWith('to:')) moveTo(c, a.slice(3));
    else if (a === 'window') window.open(`${location.pathname}#${c.id}`, '_blank', 'noopener');
    else if (a === 'unread') {
      if (isUnread(c)) { c.marked = false; c.readAt = new Date(); } else c.marked = true;
    } else if (a === 'pin') {
      const pinned = c.sect === 'pinned';
      moveTo(c, pinned ? HOME[c.kind][0] : 'pinned');
      toast(pinned ? `${label(c)} unpinned.` : `${label(c)} pinned. Only you see your pins.`);
    } else if (a === 'mute') {
      c.mute = !c.mute;
      toast(c.mute ? `${label(c)} muted. It still shows a number when someone mentions you.` : `${label(c)} unmuted.`);
    } else if (a === 'archive' || a === 'delete-yes') {
      if (a === 'archive') c.archived = true; else C.splice(C.indexOf(c), 1);
      toast(a === 'archive' ? `${label(c)} archived. Find it under Archived at the foot of the list.` : `${c.name} deleted.`);
      if (cur === c.id) return openConv(C.find(inRail).id);
    }
    renderRail();
  }
  function leave(c) {
    c.members = c.members.filter((id) => id !== ME);
    c.messages.push(note(new Date(), 'You left'));
    c.sect = null;
    if (dlg.open) dlg.close();
    if (cur === c.id) { view = 'browse'; side = side?.type === 'task' ? side : null; renderPage(); renderSide(); }
    renderRail();
    toast(c.kind === 'private' ? `You left ${c.name}. Someone in it would need to add you back.` : `You left #${c.name}. You can join again from Browse channels.`);
  }
  function renameDialog(c) {
    const chan = isChan(c);
    showDialog(`<form class="dlg" id="renamef" novalidate><h2>Rename</h2>
      <p>${chan ? 'The new name shows for everyone in the channel.' : 'Only you see this conversation, so only you see its name.'}</p>
      <label class="f"><span>Name</span>${chan ? `<div class="dlg__name"><span>${c.kind === 'private' ? '' : '#'}</span><input name="name" maxlength="40" autocomplete="off" value="${esc(c.name)}"></div>` : `<input class="input" name="name" maxlength="60" autocomplete="off" value="${esc(c.name)}">`}</label>
      <p class="dlg__err" id="rnerr" hidden></p>
      <div class="dlg__foot"><button type="button" class="btn btn--quiet" data-do="close-dlg">Cancel</button><button type="submit" class="btn btn--primary">Rename</button></div></form>`);
    const form = $('#renamef'), name = form.elements.name;
    name.select();
    if (chan) name.addEventListener('input', () => { name.value = name.value.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, ''); });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const next = chan ? name.value.replace(/^-+|-+$/g, '') : name.value.trim();
      const clash = chan && C.some((one) => one !== c && isChan(one) && one.name === next);
      if (next === '' || clash) {
        $('#rnerr').textContent = next === '' ? 'Give it a name.' : `There is already a channel called ${next}.`;
        $('#rnerr').hidden = false;
        return name.focus();
      }
      if (chan && next !== c.name) c.messages.push(note(new Date(), `You renamed the channel to ${c.kind === 'private' ? '' : '#'}${next}`));
      c.name = next;
      c.untitled = false;
      dlg.close();
      renderRail();
      if (cur === c.id && view === 'conv') renderPage();
    });
  }
  function sectionDialog(c) {
    showDialog(`<form class="dlg" id="sectf" novalidate><h2>New section</h2><p>A section is your own way to group conversations. Nobody else sees it.</p>
      <label class="f"><span>Name</span><input class="input" name="name" maxlength="30" autocomplete="off" placeholder="This week"></label>
      <div class="dlg__foot"><button type="button" class="btn btn--quiet" data-do="close-dlg">Cancel</button><button type="submit" class="btn btn--primary">Create and move ${esc(label(c))}</button></div></form>`);
    const form = $('#sectf');
    form.elements.name.focus();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = form.elements.name.value.trim();
      if (name === '') return form.elements.name.focus();
      const id = `s${nextSect++}`;
      SECTS.push({ id, name });
      moveTo(c, id);
      dlg.close();
      renderRail();
    });
  }
  function archivedDialog() {
    const rows = C.filter((c) => c.archived);
    if (rows.length === 0) { if (dlg.open) dlg.close(); return; }
    showDialog(`<div class="dlg"><h2>Archived</h2><p>Out of your list, not gone. Nobody else can tell you archived these.</p>
      <ul class="plist">${rows.map((c) => `<li>${c.kind === 'dm' ? av(c.with, 'lg') : agentMark('lg')}<b>${esc(nameOf(c))}</b><button type="button" class="btn btn--quiet" data-restore="${c.id}" style="width:auto;margin-left:auto;padding:0 12px;border:1px solid var(--border-strong)">Restore</button></li>`).join('')}</ul>
      <div class="dlg__foot"><button type="button" class="btn btn--primary" data-do="close-dlg">Done</button></div></div>`);
  }

  // Drag a row to reorder it inside Pinned or one of your sections, or onto a section to move it there.
  let dragId = null;
  const dropSpot = (e) => {
    const sec = e.target.closest('[data-sect]');
    if (!sec || dragId === null) return null;
    const id = sec.dataset.sect;
    if (!isManual(id) && id !== HOME[conv(dragId).kind][0]) return null;
    const row = e.target.closest('[data-row]');
    if (row?.dataset.row === dragId) return null;
    return { sec, id, row: row && isManual(id) ? row : null };
  };
  const clearOver = () => rail.querySelectorAll('.is-over').forEach((el) => el.classList.remove('is-over'));
  rail.addEventListener('dragstart', (e) => {
    const row = e.target.closest?.('[data-row]');
    if (!row) return;
    closeMenu(false);
    dragId = row.dataset.row;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    row.classList.add('is-drag');
  });
  rail.addEventListener('dragover', (e) => {
    clearOver();
    const spot = dropSpot(e);
    if (!spot) return;
    e.preventDefault();
    (spot.row ?? spot.sec).classList.add('is-over');
  });
  rail.addEventListener('drop', (e) => {
    const spot = dropSpot(e);
    if (!spot) return;
    e.preventDefault();
    moveTo(conv(dragId), spot.id, spot.row ? conv(spot.row.dataset.row) : undefined);
  });
  rail.addEventListener('dragend', () => { dragId = null; renderRail(); });

  // ── The page: a conversation, or Browse channels ────────────────────────
  function composerHTML(placeholder) {
    return `<form class="composer">
      <div class="ac" hidden role="listbox" aria-label="Suggestions"></div>
      <textarea rows="1" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></textarea>
      <div class="composer__foot">
        <button type="button" class="tool" data-ins="@" aria-label="Mention a person" title="Mention a person">@</button>
        <button type="button" class="tool" data-ins="#" aria-label="Mention a task" title="Mention a task">#</button>
        <span class="composer__hint">Enter to send · Shift + Enter for a new line</span>
        <button type="submit" class="btn btn--primary">Send</button>
      </div>
    </form>`;
  }

  function renderPage() {
    if (view === 'browse') return renderBrowse();
    const c = conv();
    $('#here').textContent = label(c);
    if (c.kind === 'agent') return renderAgentPage(c);
    const other = c.kind === 'dm' ? P[c.with] : null;
    // The header is slim: the name, who is in it and its actions. What the channel is for is said
    // once, in the intro at the start of the history.
    const head = other
      ? `${av(c.with, 'lg')}<div class="chead__t"><h1 class="chead__name">${other.name}${other.away ? '<span class="chead__tag">Away</span>' : ''}</h1></div>`
      : `<div class="chead__t"><h1 class="chead__name">${c.kind === 'private' ? icon('lock') : '<span class="hash">#</span>'}${esc(c.name)}</h1></div>
         <button type="button" class="chead__people" data-do="details" aria-label="${c.members.length} members. Open channel details"><span class="avs">${c.members.slice(0, 4).map((id) => av(id)).join('')}</span><span>${c.members.length}</span></button>`;
    page.innerHTML = `<header class="chead">${head}</header><div class="feed" id="feed"></div>${composerHTML(`Message ${label(c)}`)}`;
    renderFeed(true);
    wireComposer($('.composer', page), () => c.members, (text) => {
      c.messages.push(msg(ME, new Date(), text));
      c.readAt = new Date();
      newFrom = null;
      renderFeed(true);
      renderRail();
    });
  }

  // ── An agent conversation: the Agent pop-out's own thread, drawn full width ──
  // Its look is the pop-out's: your words on ink at the right, the agent's on a tint at the left,
  // what an answer read listed under it, a proposed task as a card with one button.
  function renderAgentPage(c) {
    page.innerHTML = `<header class="chead">${agentMark('lg')}
        <div class="chead__t"><h1 class="chead__name">${esc(c.name)}</h1></div>
        <select class="input chead__model" id="model" aria-label="Model for the next question">${options(MODELS, c.model)}</select></header>
      <div class="feed feed--agent" id="feed"></div>${composerHTML('Ask the agent')}`;
    renderFeed(true);
    $('#model').addEventListener('change', (e) => {
      c.model = e.target.value;
      c.messages.push(note(new Date(), `Your next question goes to ${MODELS.find(([id]) => id === c.model)[1]}.`));
      renderFeed(true);
    });
    wireComposer($('.composer', page), () => [], (text) => {
      if (c.untitled) {
        c.untitled = false;
        c.name = text.length > 32 ? `${text.slice(0, 32).replace(/\s\S*$/, '')}…` : text;
        $('.chead__name', page).textContent = c.name;
        $('.intro__name', page).textContent = c.name;
        $('#here').textContent = c.name;
      }
      const reply = msg('agent', new Date(), 'Writing…', { writing: true });
      c.messages.push(msg(ME, new Date(), text), reply);
      c.readAt = new Date();
      renderFeed(true);
      renderRail();
      setTimeout(() => {
        reply.writing = false;
        reply.at = new Date();
        reply.text = 'This is a mockup, so no agent is answering. In the app the answer is written here as it arrives, and the same conversation shows in the Agent pop-out.';
        const here = view === 'conv' && cur === c.id;
        if (here) { c.readAt = new Date(); renderFeed(atEnd()); }
        renderRail();
      }, 1300);
    });
  }
  function agentMsg(m) {
    if (m.sys) return `<p class="amsg amsg--note">${esc(m.text)}</p>`;
    if (m.by === ME) return `<div class="amsg amsg--user" id="${m.id}">${rich(m.text)}</div>`;
    const p = m.proposal;
    const card = !p ? '' : `<div class="pcard"><span class="k">Proposed task</span><b>${esc(p.title)}</b><p>${esc(p.desc)}</p>${p.made ? `<span class="msg__made">Created ${chip(p.made)}</span>` : `<button type="button" class="btn btn--primary" data-propose="${m.id}">Create task</button>`}</div>`;
    return `<div class="amsg amsg--ai${m.writing ? ' amsg--writing' : ''}" id="${m.id}">${rich(m.text)}${card}${m.cites?.length ? `<p class="amsg__cites">Read: ${m.cites.map(esc).join(' · ')}</p>` : ''}</div>`;
  }

  // The start of the history: the one place the name is big and the description lives, with its
  // icon, who started it and when, and the first things to do. It is the feed's first row, so in
  // a long conversation it is seen only when scrolled back to the beginning.
  const aboutOf = (c) => c.about || 'No description yet';
  function introHTML(c) {
    const began = (c.messages[0]?.at ?? now).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
    if (c.kind === 'dm') {
      const p = P[c.with];
      return `<section class="intro"><span class="intro__icon intro__icon--round">${p.name[0]}</span><h2 class="intro__name">${p.name}</h2>
        <p class="intro__about">${p.role}${p.away ? `. Away: ${esc(p.away)}` : ''}</p>
        <p class="intro__meta">This is the very beginning of your direct messages with ${p.name}. Only the two of you can read them.</p></section>`;
    }
    if (c.kind === 'agent') {
      return `<section class="intro"><span class="intro__icon intro__icon--agent">${icon('spark')}</span><h2 class="intro__name">${esc(c.name)}</h2>
        <p class="intro__about">Only you can see this. It is the same conversation the Agent pop-out keeps.</p>
        <p class="intro__meta">${c.messages.length === 0 ? 'Ask a question to start. Nothing is kept until you do.' : `Started by you on ${began}`}</p></section>`;
    }
    return `<section class="intro"><span class="intro__icon">${c.kind === 'private' ? icon('lock') : '#'}</span><h2 class="intro__name">${esc(c.name)}</h2>
      <p class="intro__about">${esc(aboutOf(c))} <button type="button" class="textbtn" data-do="edit-about">${c.about ? 'Edit description' : 'Add a description'}</button></p>
      <p class="intro__meta">Started by ${c.by === ME ? 'you' : P[c.by].name} on ${began} · ${c.kind === 'private' ? 'Invited people only' : 'Open to everyone on the team'}</p>
      <div class="intro__acts"><button type="button" class="btn btn--quiet" data-do="details">${icon('users')}Add people</button></div></section>`;
  }

  function renderFeed(stick) {
    const feed = $('#feed');
    if (!feed) return;
    const c = conv();
    const top = feed.scrollTop;
    if (c.kind === 'agent') {
      let out = introHTML(c);
      let before = null;
      for (const m of c.messages) {
        if (!before || !sameDay(before.at, m.at)) out += `<div class="day">${dayLabel(m.at)}</div>`;
        out += agentMsg(m);
        before = m;
      }
      feed.innerHTML = out;
      feed.scrollTop = stick ? feed.scrollHeight : top;
      return;
    }
    let html = introHTML(c);
    let prev = null;
    for (const m of c.messages) {
      if (!prev || !sameDay(prev.at, m.at)) html += `<div class="day">${dayLabel(m.at)}</div>`;
      if (m.id === newFrom) html += '<div class="day day--new">New</div>';
      if (m.sys) html += `<p class="sys">${esc(m.text)} · ${time(m.at)}</p>`;
      else {
        const cont = prev && !prev.sys && prev.by === m.by && sameDay(prev.at, m.at) && m.at - prev.at < 5 * 60000 && m.id !== newFrom;
        html += msgHTML(m, cont, true);
      }
      prev = m;
    }
    feed.innerHTML = html;
    feed.scrollTop = stick ? feed.scrollHeight : top;
  }

  function renderBrowse() {
    $('#here').textContent = 'Browse channels';
    page.innerHTML = `<header class="chead"><div class="chead__t"><h1 class="chead__name">Browse channels</h1><p class="chead__about">Every channel open to the team. Join one to read and post.</p></div>
        <button type="button" class="btn btn--primary" data-do="new-channel">${icon('plus')}Create channel</button></header>
      <div class="browse"><div class="browse__bar"><input class="input" id="bq" type="search" placeholder="Find a channel" aria-label="Find a channel" value="${esc(filter)}"></div>
        <ul class="browse__list" id="blist"></ul>
        <p class="browse__note">Invite-only channels appear here only for the people in them. Clients never see any of this.</p></div>`;
    renderBrowseList();
    $('#bq').addEventListener('input', (e) => { filter = e.target.value; renderBrowseList(); });
  }
  function renderBrowseList() {
    const q = filter.trim().toLowerCase();
    const rows = C.filter((c) => (c.kind === 'channel' || (c.kind === 'private' && joined(c))) && `${c.name} ${c.about}`.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
    $('#blist').innerHTML = rows.length === 0 ? '<li class="brow"><span class="brow__about">No channel by that name. You can create it.</span></li>' : rows.map((c) => `<li class="brow">
        <div class="brow__t"><div class="brow__name">${c.kind === 'private' ? icon('lock') : '#'}${esc(c.name)}</div><p class="brow__about">${esc(aboutOf(c))}</p>
          <span class="brow__meta">${c.members.length} ${c.members.length === 1 ? 'member' : 'members'}${joined(c) ? ' · <span class="in">Joined</span>' : ''}</span></div>
        ${joined(c) ? `<button type="button" class="btn btn--quiet" data-goto="${c.id}">Open</button>` : `<button type="button" class="btn" data-join="${c.id}">Join</button>`}</li>`).join('');
  }

  // ── Composer: Enter sends; @ lists people here, # lists tasks ───────────
  function wireComposer(form, people, onSend) {
    const ta = $('textarea', form), ac = $('.ac', form);
    let opts = [], sel = 0, tok = null;
    const close = () => { ac.hidden = true; opts = []; tok = null; };
    const size = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; };
    const draw = () => {
      ac.hidden = false;
      ac.innerHTML = `<div class="ac__h">${tok.sign === '@' ? 'People in this conversation' : 'Tasks'}</div>${opts.map((o, i) => `<button type="button" class="ac__o" role="option" aria-selected="${i === sel}" data-i="${i}">${o.html}</button>`).join('')}`;
    };
    const look = () => {
      const before = ta.value.slice(0, ta.selectionStart);
      const m = /(^|\s)([@#])([\w-]*)$/.exec(before);
      if (!m) return close();
      const q = m[3].toLowerCase();
      tok = { start: before.length - m[3].length - 1, end: before.length, sign: m[2] };
      opts = m[2] === '@'
        ? people().filter((id) => id !== ME && P[id].name.toLowerCase().startsWith(q)).map((id) => ({ ins: `@${P[id].name}`, html: `${av(id)}<span class="t">${P[id].name}</span><span class="s">${P[id].role}</span>` }))
        : Object.entries(T).filter(([key, t]) => `${key} ${t.title} ${t.client}`.toLowerCase().includes(q)).slice(0, 6).map(([key, t]) => ({ ins: `#${key}`, html: `<span class="key">${key}</span><span class="t">${esc(t.title)} · ${esc(t.client)}</span><span class="s">${t.status}</span>` }));
      if (opts.length === 0) return close();
      sel = 0;
      draw();
    };
    const pick = (i) => {
      const o = opts[i];
      if (!o) return;
      const pos = tok.start + o.ins.length + 1;
      ta.value = `${ta.value.slice(0, tok.start)}${o.ins} ${ta.value.slice(tok.end)}`;
      close();
      ta.focus();
      ta.setSelectionRange(pos, pos);
      size();
    };
    ta.addEventListener('input', () => { size(); look(); });
    ta.addEventListener('click', look);
    ta.addEventListener('blur', () => setTimeout(close, 150));
    ta.addEventListener('keydown', (e) => {
      if (!ac.hidden) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length; draw(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(sel); return; }
        if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    });
    ac.addEventListener('mousedown', (e) => {
      const o = e.target.closest('[data-i]');
      if (o) { e.preventDefault(); pick(Number(o.dataset.i)); }
    });
    form.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ins]');
      if (!b) return;
      const at = ta.selectionStart;
      const gap = at > 0 && !/\s/.test(ta.value[at - 1]) ? ' ' : '';
      ta.value = `${ta.value.slice(0, at)}${gap}${b.dataset.ins}${ta.value.slice(ta.selectionEnd)}`;
      const pos = at + gap.length + 1;
      ta.focus();
      ta.setSelectionRange(pos, pos);
      look();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (text === '') return;
      ta.value = '';
      size();
      close();
      onSend(text);
      ta.focus();
    });
  }

  // ── The side panel: a thread, the task panel, or a new-task draft ───────
  function renderSide() {
    shell.classList.toggle('has-side', side !== null);
    sideEl.hidden = side === null;
    if (side === null) { sideEl.innerHTML = ''; return; }
    if (side.type === 'thread') renderThread();
    else if (side.type === 'task') renderTask();
    else renderDraft();
  }
  const sideHead = (small, title, tools = '') => `<header class="side__head"><h2><small>${small}</small>${title}</h2>${tools}<button type="button" class="tool" data-do="close-side" aria-label="Close the panel">${icon('x')}</button></header>`;

  function renderThread() {
    const c = conv(side.conv);
    const m = c.messages.find((one) => one.id === side.msg);
    const n = m.replies.length;
    sideEl.innerHTML = `${sideHead('Thread', esc(label(c)))}
      <div class="side__body" id="tbody">${msgHTML(m, false, false)}<div class="day">${n === 0 ? 'No replies yet' : `${n} ${n === 1 ? 'reply' : 'replies'}`}</div>${m.replies.map((r) => msgHTML(r, false, false)).join('')}</div>
      ${composerHTML('Reply in the thread')}`;
    const body = $('#tbody');
    body.scrollTop = body.scrollHeight;
    wireComposer($('.composer', sideEl), () => c.members, (text) => {
      m.replies.push(msg(ME, new Date(), text));
      renderThread();
      renderFeed(false);
      $('.composer textarea', sideEl).focus();
    });
  }

  const options = (list, chosen) => list.map(([value, text]) => `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(text)}</option>`).join('');
  const peopleOptions = (chosen) => options(Object.entries(P).map(([id, p]) => [id, id === ME ? `${p.name} (you)` : p.name]), chosen);

  function renderTask() {
    const key = side.key, t = T[key];
    const done = t.subs.filter(([, d]) => d).length;
    sideEl.innerHTML = `${sideHead('Task', key, `<button type="button" class="tool" data-do="copy-task" aria-label="Copy a link to this task" title="Copy link">${icon('link')}</button>`)}
      <div class="side__body"><div class="tp">
        <textarea class="tp__title" rows="1" data-f="title" aria-label="Task name">${esc(t.title)}</textarea>
        <p class="tp__client">${esc(t.client)}</p>
        <dl class="tp__grid">
          <div><dt>Status</dt><dd><select class="input" data-f="status" aria-label="Status">${options(STATES.map((s) => [s, s]), t.status)}</select></dd></div>
          <div><dt>Assignee</dt><dd><select class="input" data-f="who" aria-label="Assignee">${peopleOptions(t.who)}</select></dd></div>
          <div><dt>Due</dt><dd><input class="input" type="date" data-f="due" aria-label="Due date" value="${t.due}"></dd></div>
        </dl>
        <section><h3>Description</h3><textarea class="input" data-f="desc" aria-label="Description">${esc(t.desc)}</textarea></section>
        <section><h3>Subtasks <span id="subn">${done} of ${t.subs.length}</span></h3>
          <ul class="ticks">${t.subs.map(([text, d], i) => `<li><label><input type="checkbox" data-sub="${i}"${d ? ' checked' : ''}><span>${esc(text)}</span></label></li>`).join('')}</ul>
          <form id="addsub" style="margin-top:8px"><input class="input" placeholder="Add a subtask and press Enter" aria-label="Add a subtask"></form></section>
      </div></div>
      <footer class="side__foot"><span class="saved" id="saved">Changes save as you make them</span><button type="button" class="textbtn" data-else="The full task page">Open the full task</button></footer>`;
    fitTitle();
  }
  function fitTitle() {
    const title = $('.tp__title', sideEl);
    const fit = () => { title.style.height = 'auto'; title.style.height = `${title.scrollHeight}px`; };
    fit();
    title.addEventListener('input', fit);
  }

  function renderDraft() {
    const { c, m } = findMsg(side.msg);
    const line = m.text.replace(/\s+/g, ' ');
    const cut = line.length > 70 ? `${line.slice(0, 70).replace(/\s\S*$/, '')}…` : line;
    sideEl.innerHTML = `${sideHead('New task', 'From a message')}
      <form class="side__body" id="draft"><div class="tp">
        <textarea class="tp__title" rows="2" name="title" aria-label="Task name" required>${esc(cut)}</textarea>
        <p class="tp__from"><b>${P[m.by].name}</b> in ${esc(label(c))}, ${dayLabel(m.at).toLowerCase()} ${time(m.at)}<br>${esc(m.text)}</p>
        <dl class="tp__grid">
          <div><dt>Assignee</dt><dd><select class="input" name="who" aria-label="Assignee">${peopleOptions(ME)}</select></dd></div>
          <div><dt>Due</dt><dd><input class="input" type="date" name="due" aria-label="Due date" value="${due(3)}"></dd></div>
        </dl>
        <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn btn--quiet" data-do="close-side">Cancel</button><button type="submit" class="btn btn--primary">Create task</button></div>
      </div></form>`;
    fitTitle();
    $('.tp__title', sideEl).select();
  }

  function saved() {
    const el = $('#saved');
    if (!el) return;
    el.textContent = 'Saved';
    el.classList.add('is-on');
    clearTimeout(saved.t);
    saved.t = setTimeout(() => { el.classList.remove('is-on'); el.textContent = 'Changes save as you make them'; }, 1400);
  }

  // ── Moves ───────────────────────────────────────────────────────────────
  function openConv(id, flash) {
    const c = conv(id);
    if (!c) return;
    view = 'conv';
    cur = id;
    c.marked = false;
    c.archived = false;
    newFrom = fresh(c)[0]?.id ?? null;
    c.readAt = new Date();
    if (side?.type === 'thread' && side.conv !== id) side = null;
    closeNav();
    renderRail(); renderPage(); renderSide();
    if (flash) {
      const el = document.getElementById(flash);
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1800); }
    }
    if (matchMedia('(min-width: 761px)').matches) $('.composer textarea', page)?.focus();
  }
  function closeNav() {
    document.body.classList.remove('nav-open');
    $('#navToggle').setAttribute('aria-expanded', 'false');
  }
  // Opening or closing the panel changes the page's width: a feed at its newest message stays there.
  function atEnd() {
    const feed = $('#feed');
    return feed !== null && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
  }
  function setSide(next) {
    const stick = atEnd();
    side = next;
    renderSide();
    renderFeed(stick);
  }
  const openTask = (key) => setSide({ type: 'task', key });
  const closeSide = () => setSide(null);
  function closePicker() {
    document.querySelector('.rxpick')?.remove();
    document.querySelectorAll('.msg.is-open').forEach((el) => el.classList.remove('is-open'));
  }
  function react(id, emoji) {
    const found = findMsg(id);
    if (!found) return;
    const who = (found.m.rx[emoji] ??= []);
    const i = who.indexOf(ME);
    if (i === -1) who.push(ME); else who.splice(i, 1);
    closePicker();
    renderFeed(false);
    if (side?.type === 'thread') renderThread();
  }

  // ── Dialogs: create a channel, start a direct message, channel details ──
  function showDialog(html) {
    dlg.innerHTML = html;
    if (!dlg.open) dlg.showModal();
  }
  function newChannelDialog() {
    const others = Object.keys(P).filter((id) => id !== ME);
    showDialog(`<form class="dlg" id="newch" novalidate>
      <h2>Create a channel</h2>
      <p>A channel is a standing place for one topic, client or project.</p>
      <label class="f"><span>Name</span><div class="dlg__name"><span>#</span><input name="name" maxlength="40" placeholder="bayside-osteo" autocomplete="off" aria-describedby="cherr"></div></label>
      <p class="dlg__err" id="cherr" hidden></p>
      <label class="f"><span>What it is for (optional)</span><input class="input" name="about" maxlength="120" placeholder="Internal only. Everything Bayside Osteo"></label>
      <div class="f" style="display:grid;gap:6px"><span class="k">Who can see it</span>
        <label class="opt"><input type="radio" name="vis" value="channel" checked><span><b>Everyone on the team</b><small>Staff can find it under Browse channels and join. Clients never see it.</small></span></label>
        <label class="opt"><input type="radio" name="vis" value="private"><span><b>Invited people only</b><small>Hidden from Browse channels. Only the people you add can read it.</small></span></label></div>
      <div id="invite" hidden style="display:grid;gap:6px"><span class="k">Add people</span><div class="picks">${others.map((id) => `<label class="pick"><input type="checkbox" name="who" value="${id}">${av(id)}${P[id].name}</label>`).join('')}</div></div>
      <div class="dlg__foot"><button type="button" class="btn btn--quiet" data-do="close-dlg">Cancel</button><button type="submit" class="btn btn--primary">Create channel</button></div>
    </form>`);
    const form = $('#newch'), name = form.elements.name, invite = $('#invite');
    invite.hidden = true;
    name.focus();
    name.addEventListener('input', () => { name.value = name.value.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, ''); $('#cherr').hidden = true; });
    form.addEventListener('change', () => { invite.hidden = form.elements.vis.value !== 'private'; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const slug = name.value.replace(/^-+|-+$/g, '');
      const err = $('#cherr');
      const clash = C.find((c) => c.kind !== 'dm' && c.name === slug);
      if (slug === '' || clash) {
        err.textContent = slug === '' ? 'Give the channel a name.' : `There is already a channel called ${slug}.${clash.kind === 'channel' && !joined(clash) ? ' You can join it from Browse channels.' : ''}`;
        err.hidden = false;
        name.focus();
        return;
      }
      const kind = form.elements.vis.value;
      const invited = kind === 'private' ? [...form.querySelectorAll('[name=who]:checked')].map((el) => el.value) : [];
      C.push({ id: slug, kind, name: slug, about: form.elements.about.value.trim(), by: ME, members: [ME, ...invited], readAt: new Date(), messages: [note(new Date(), `You created ${kind === 'private' ? '' : '#'}${slug}`)] });
      dlg.close();
      openConv(slug);
      toast(kind === 'private' ? `${slug} created. Only invited people can see it.` : `#${slug} created. The team can find it under Browse channels.`);
    });
  }
  function newDmDialog() {
    showDialog(`<div class="dlg"><h2>Direct message</h2><p>Pick a teammate. Only the two of you can read it.</p>
      <ul class="plist">${Object.keys(P).filter((id) => id !== ME).map((id) => `<li style="padding:0;border:0"><button type="button" data-dm="${id}">${av(id, 'lg')}<b>${P[id].name}</b><span class="r">${P[id].away ? 'Away' : P[id].role}</span></button></li>`).join('')}</ul>
      <div class="dlg__foot"><button type="button" class="btn btn--quiet" data-do="close-dlg">Cancel</button></div></div>`);
  }
  function aboutDialog() {
    const c = conv();
    showDialog(`<form class="dlg" id="aboutf"><h2>Description</h2><p>What ${esc(label(c))} is for. Everyone in it sees this at the start of the channel.</p>
      <label class="f"><span>Description</span><input class="input" name="about" maxlength="120" value="${esc(c.about)}" placeholder="What this channel is for"></label>
      <div class="dlg__foot"><button type="button" class="btn btn--quiet" data-do="close-dlg">Cancel</button><button type="submit" class="btn btn--primary">Save</button></div></form>`);
    const form = $('#aboutf');
    form.elements.about.select();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      c.about = form.elements.about.value.trim().replace(/\.$/, '');
      dlg.close();
      renderFeed(false);
      toast('Description saved.');
    });
  }
  function detailsDialog() {
    const c = conv();
    const out = Object.keys(P).filter((id) => !c.members.includes(id));
    showDialog(`<div class="dlg"><h2>${c.kind === 'private' ? '' : '#'}${esc(c.name)}</h2><p>${c.about ? `${esc(c.about)}. ` : ''}${c.kind === 'private' ? 'Invited people only.' : 'Open to everyone on the team.'}</p>
      <span class="k">Members · ${c.members.length}</span>
      <ul class="plist">${c.members.map((id) => `<li>${av(id, 'lg')}<b>${P[id].name}${id === ME ? ' (you)' : ''}</b><span class="r">${P[id].away ? 'Away' : P[id].role}</span></li>`).join('')}</ul>
      ${out.length ? `<div style="display:flex;gap:8px"><select class="input" id="addwho" aria-label="Add a person">${options(out.map((id) => [id, P[id].name]), '')}</select><button type="button" class="btn" data-do="add-person">Add</button></div>` : ''}
      <div class="dlg__foot"><button type="button" class="btn btn--quiet" data-do="leave">Leave channel</button><button type="button" class="btn btn--primary" data-do="close-dlg">Done</button></div></div>`);
  }

  // ── One click handler for the whole page ────────────────────────────────
  document.addEventListener('click', (e) => {
    const hit = (sel) => e.target.closest(sel);
    let el;
    const tapped = hit('.feed .msg.is-open');
    if (!hit('.rxpick') && !hit('[data-act="react"]')) closePicker();
    if (menu && !hit('#menu') && !hit('[data-menu]')) closeMenu(false);

    if ((el = hit('[data-mi]'))) return menuAct(el.dataset.mi);
    if ((el = hit('[data-menu]'))) {
      const id = el.dataset.menu;
      const same = menu !== null && (id === 'sort' ? menu.kind === 'sort' : menu.id === id);
      if (same) return closeMenu(false);
      return openMenu(id === 'sort' ? { kind: 'sort' } : { kind: 'row', id, pane: 'main' }, el);
    }
    if ((el = hit('[data-fold]'))) {
      const id = el.dataset.fold;
      if (!folded.delete(id)) folded.add(id);
      return renderRail();
    }
    if ((el = hit('[data-unsect]'))) {
      const at = SECTS.findIndex((s) => s.id === el.dataset.unsect);
      for (const c of C) if (c.sect === SECTS[at].id) c.sect = null;
      SECTS.splice(at, 1);
      return renderRail();
    }
    if ((el = hit('[data-restore]'))) {
      conv(el.dataset.restore).archived = false;
      renderRail();
      return archivedDialog();
    }

    if ((el = hit('[data-rx]'))) return react(el.closest('[data-msg]').dataset.msg, el.dataset.rx);
    if ((el = hit('[data-task]'))) return openTask(el.dataset.task);
    if ((el = hit('[data-propose]'))) {
      const { m } = findMsg(el.dataset.propose);
      const key = `T-${nextTask++}`;
      T[key] = { title: m.proposal.title, client: 'Harbour Physio', status: 'To do', who: ME, due: due(3), desc: m.proposal.desc, subs: [] };
      m.proposal.made = key;
      openTask(key);
      return toast(`${key} created from the agent's proposal.`);
    }
    if ((el = hit('[data-goto]'))) { if (dlg.open) dlg.close(); return openConv(el.dataset.goto); }
    if ((el = hit('[data-else]'))) return toast(`${el.dataset.else} is the app as it is today. This mockup covers Chat.`);
    if ((el = hit('[data-join]'))) {
      const c = conv(el.dataset.join);
      c.members.push(ME);
      c.messages.push(note(new Date(), 'You joined'));
      openConv(c.id);
      return toast(`You joined #${c.name}.`);
    }
    if ((el = hit('[data-dm]'))) {
      const who = el.dataset.dm;
      let c = C.find((one) => one.kind === 'dm' && one.with === who);
      if (!c) C.push((c = { id: `dm-${who}`, kind: 'dm', with: who, members: [ME, who], readAt: new Date(), messages: [] }));
      dlg.close();
      return openConv(c.id);
    }
    if ((el = hit('[data-act]'))) {
      const row = el.closest('[data-msg]');
      const { c, m } = findMsg(row.dataset.msg);
      const act = el.dataset.act;
      if (act === 'react') {
        const had = $('.rxpick', row);
        closePicker();
        if (had) return;
        row.classList.add('is-open');
        row.insertAdjacentHTML('beforeend', `<div class="rxpick" role="menu" aria-label="Pick a reaction">${EMOJI.map((x) => `<button type="button" data-rx="${x}" aria-label="React with ${x}">${x}</button>`).join('')}</div>`);
      } else if (act === 'thread') {
        setSide({ type: 'thread', conv: c.id, msg: m.id });
        $('.composer textarea', sideEl).focus();
      } else if (act === 'link') {
        const url = `${location.origin}${location.pathname}#${c.id}/${m.id}`;
        navigator.clipboard?.writeText(url).catch(() => {});
        toast('Link to this message copied.');
      } else if (act === 'task') {
        setSide({ type: 'draft', conv: c.id, msg: m.id });
      }
      return;
    }
    if ((el = hit('[data-do]'))) {
      const what = el.dataset.do;
      if (what === 'new-channel') newChannelDialog();
      else if (what === 'new-dm') newDmDialog();
      else if (what === 'new-agent') {
        // Like the pop-out's new tab: nothing exists on the server until the first question.
        const id = `ag-${seq++}`;
        C.push({ id, kind: 'agent', name: 'New agent chat', untitled: true, model: 'hermes', members: [ME], readAt: new Date(), messages: [] });
        openConv(id);
      }
      else if (what === 'details') detailsDialog();
      else if (what === 'edit-about') aboutDialog();
      else if (what === 'close-dlg') dlg.close();
      else if (what === 'close-side') closeSide();
      else if (what === 'browse') { view = 'browse'; side = side?.type === 'task' ? side : null; closeNav(); renderRail(); renderPage(); renderSide(); }
      else if (what === 'copy-task') { navigator.clipboard?.writeText(`${location.origin}/task/${side.key}`).catch(() => {}); toast(`Link to ${side.key} copied.`); }
      else if (what === 'add-person') {
        const c = conv(), who = $('#addwho').value;
        c.members.push(who);
        c.messages.push(note(new Date(), `You added ${P[who].name}`));
        detailsDialog(); renderPage();
      } else if (what === 'leave') leave(conv());
      else if (what === 'archived') archivedDialog();
      return;
    }
    // On a touch screen there is no hover: a tap on a message shows its action bar.
    if (matchMedia('(hover: none)').matches && (el = hit('.feed .msg')) && !hit('button, a, textarea') && el !== tapped) el.classList.add('is-open');
  });

  // The task panel edits in place; chips in the conversation follow.
  sideEl.addEventListener('input', (e) => {
    if (side?.type !== 'task') return;
    const t = T[side.key], f = e.target.dataset.f;
    if (f) { t[f] = e.target.value; saved(); renderFeed(false); }
  });
  sideEl.addEventListener('change', (e) => {
    if (side?.type !== 'task' || e.target.dataset.sub === undefined) return;
    const t = T[side.key];
    t.subs[Number(e.target.dataset.sub)][1] = e.target.checked;
    $('#subn').textContent = `${t.subs.filter(([, d]) => d).length} of ${t.subs.length}`;
    saved();
  });
  sideEl.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'addsub') {
      const text = $('input', e.target).value.trim();
      if (text === '') return;
      T[side.key].subs.push([text, false]);
      renderTask();
      saved();
      $('#addsub input').focus();
    } else if (e.target.id === 'draft') {
      const form = e.target, title = form.elements.title.value.trim();
      if (title === '') return form.elements.title.focus();
      const { c, m } = findMsg(side.msg);
      const key = `T-${nextTask++}`;
      T[key] = { title, client: c.kind === 'channel' && /dental|physio|vets/.test(c.name) ? c.name.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : 'No client', status: 'To do', who: form.elements.who.value, due: form.elements.due.value, desc: `From ${label(c)}, ${P[m.by].name}: ${m.text}`, subs: [] };
      m.made = key;
      openTask(key);
      toast(`${key} created and linked to the message.`);
    }
  });
  sideEl.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('tp__title') && e.key === 'Enter') { e.preventDefault(); if (side.type === 'task') e.target.blur(); }
  });

  // A menu that is open takes the keys: arrows move, Escape steps back, and each item's letter picks it.
  document.addEventListener('keydown', (e) => {
    if (menu === null) return;
    const opts = [...menuEl.querySelectorAll('button')];
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (menu.pane === 'move' || menu.pane === 'confirm') { menu.pane = 'main'; renderMenu(); } else closeMenu(false);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const at = opts.indexOf(document.activeElement);
      opts[(at + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus();
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const pick = menuEl.querySelector(`[data-key="${e.key.toUpperCase()}"]`);
      if (pick) { e.preventDefault(); pick.click(); }
    }
  }, true);

  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || dlg.open) return;
    if ($('.rxpick')) closePicker();
    else if (document.body.classList.contains('nav-open')) closeNav();
    else if (side) closeSide();
  });
  const toggleNav = () => {
    const open = document.body.classList.toggle('nav-open');
    $('#navToggle').setAttribute('aria-expanded', String(open));
  };
  $('#navToggle').addEventListener('click', toggleNav);
  $('#scrim').addEventListener('click', toggleNav);
  $('#theme').addEventListener('click', () => {
    const root = document.documentElement;
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  });

  // The web fonts land after the first draw and change its height: go to the newest message again.
  document.fonts?.ready.then(() => { const feed = $('#feed'); if (feed && !startMsg) feed.scrollTop = feed.scrollHeight; });

  // A copied link opens its conversation on its message: #<conversation>/<message>.
  const [startConv, startMsg] = location.hash.slice(1).split('/');
  openConv(conv(startConv) && (conv(startConv).kind === 'dm' || joined(conv(startConv))) ? startConv : cur, startMsg);
})();
