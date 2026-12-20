/*
 * Talks to the Google Apps Script backend, or to a built-in demo backend when
 * config.apiUrl is empty. Both return the same shapes.
 */
(function () {
  var CFG = window.WEDDING_CONFIG || {};
  var DEMO = !CFG.apiUrl;

  /* ---------------- live backend (Google Apps Script) ---------------- */
  function get(params) {
    var q = Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
    return fetch(CFG.apiUrl + (CFG.apiUrl.indexOf('?') >= 0 ? '&' : '?') + q, { method: 'GET', redirect: 'follow' })
      .then(function (r) { return r.json(); });
  }
  function post(body) {
    // text/plain keeps this a "simple" request, which Apps Script accepts from any website
    return fetch(CFG.apiUrl, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  var live = {
    invite: function (code) { return get({ action: 'invite', code: code }); },
    rsvp: function (payload) { payload.action = 'rsvp'; return post(payload); },
    admin: function (token, remember) { return post({ action: 'admin', token: token, remember: remember === true }); },
    adminSignOut: function (token) { return post({ action: 'adminSignOut', token: token }); },
    adminPush: function (token, subscriptionId, enabled) {
      return post({ action: 'adminPush', token: token, subscriptionId: subscriptionId, enabled: enabled });
    },
    renameGuest: function (token, code, oldName, newName) {
      return post({ action: 'renameGuest', token: token, code: code, oldName: oldName, newName: newName });
    },
    setGuestCategory: function (token, code, slot, name, category) {
      return post({ action: 'setGuestCategory', token: token, code: code, slot: slot, name: name, category: category });
    },
    activity: function (token, code) { return post({ action: 'activity', token: token, code: code || '' }); },
    notifications: function (token) { return post({ action: 'notifications', token: token }); },
    createInvitation: function (token, invitation) {
      return post(Object.assign({ action: 'createInvitation', token: token }, invitation));
    },
    editInvitation: function (token, invitation) {
      return post(Object.assign({ action: 'editInvitation', token: token }, invitation));
    },
    setInvitationSent: function (token, code, sent) {
      return post({ action: 'setInvitationSent', token: token, code: code, sent: sent });
    },
    seating: function (token, plan) {
      return post(Object.assign({ action: 'seating', token: token }, plan));
    },
    image: function (code, id) { return get({ action: 'image', code: code, id: id }); },
    // fire-and-forget: the page never waits for this
    visit: function (code) {
      var body = JSON.stringify({ action: 'visit', code: code });
      try {
        if (navigator.sendBeacon && navigator.sendBeacon(CFG.apiUrl, new Blob([body], { type: 'text/plain;charset=utf-8' }))) return;
      } catch (e) {}
      try { fetch(CFG.apiUrl, { method: 'POST', mode: 'no-cors', keepalive: true, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body }); } catch (e) {}
    }
  };

  /* ---------------- demo backend (sample data, saved in this browser) ---------------- */
  var KEY = 'wedding-demo-state-v1';
  function load() {
    try { var s = JSON.parse(localStorage.getItem(KEY)); if (s && s.invitations) return s; } catch (e) {}
    return JSON.parse(JSON.stringify(window.WEDDING_DEMO_DATA));
  }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }
  function clean(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function later(v) { return new Promise(function (res) { setTimeout(function () { res(JSON.parse(JSON.stringify(v))); }, 450); }); }
  function find(s, code) { code = clean(code); return s.invitations.filter(function (i) { return i.code === code && i.active !== false; })[0]; }

  var demo = {
    invite: function (code) {
      var s = load(), inv = find(s, code);
      if (!inv) return later({ ok: false, error: 'not_found' });
      var resp = s.responses[inv.code] || null;
      var out = {
        ok: true,
        invite: { code: inv.code, party: inv.party, email: inv.email || '', guests: inv.guests.map(function (g) { return { name: g }; }) },
        seatNote: s.seatNote || '',
        response: resp, deadline: s.deadline, deadlineText: s.deadlineText, closed: false,
        details: s.details
      };
      return later(out);
    },
    rsvp: function (p) {
      var s = load(), inv = find(s, p.code);
      if (!inv) return later({ ok: false, error: 'not_found' });
      var given = p.guests || [];
      if (given.length !== inv.guests.length) return later({ ok: false, error: 'bad_request' });
      var guests = [];
      for (var i = 0; i < inv.guests.length; i++) {
        var a = String((given[i] || {}).attending || '');
        if (a !== 'yes' && a !== 'no') return later({ ok: false, error: 'incomplete' });
        var name = inv.guests[i];
        guests.push({ name: name, attending: a });
      }
      var email = String(p.email || '').trim();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return later({ ok: false, error: 'bad_email' });
      var resp = { guests: guests, email: email, message: String(p.message || '').trim().slice(0, 1000), updated: new Date().toISOString() };
      s.log = s.log || [];
      s.log.push({ type: 'rsvp', time: resp.updated, code: inv.code, party: inv.party, kind: s.responses[inv.code] ? 'Updated' : 'New',
        summary: guests.map(function (g) { return g.name + ': ' + (g.attending === 'yes' ? 'Yes' : 'No'); }).join('; '),
        email: email, message: resp.message });
      s.responses[inv.code] = resp; save(s);
      return later({ ok: true, response: resp, emailSent: !!email, deadline: s.deadline, deadlineText: s.deadlineText, details: s.details });
    },
    visit: function (code) {
      var s = load(), inv = find(s, code);
      if (!inv) return;
      s.visits = s.visits || {};
      var now = new Date().toISOString(), v = s.visits[inv.code] || { count: 0, first: now, last: now };
      v.count++; v.last = now; s.visits[inv.code] = v;
      s.visitLog = s.visitLog || []; s.visitLog.push({ type: 'visit', time: now, code: inv.code, party: inv.party });
      save(s);
    },
    admin: function () {
      var s = load(), st = { invitations: 0, seats: 0, responded: 0, attending: 0, declined: 0, awaiting: 0 };
      var list = s.invitations.map(function (inv) {
        var r = s.responses[inv.code] || null;
        if (inv.active !== false) {
          st.invitations++; st.seats += inv.guests.length;
          if (r) { st.responded++; r.guests.forEach(function (g) { if (g.attending === 'yes') st.attending++; else st.declined++; }); }
          else st.awaiting += inv.guests.length;
        }
        return { code: inv.code, party: inv.party, active: inv.active !== false, sentAt: inv.sentAt || '', invited: inv.guests.slice(),
          invitedSlots: inv.guests.map(function (_, index) { return String(index + 1); }),
          invitedCategories: inv.invitedCategories || [], response: r, visits: (s.visits || {})[inv.code] || null };
      });
      return later({ ok: true, admin: 'demo@example.com', couple: s.couple || window.WEDDING_DEMO_DATA.couple, stats: st, invitations: list, guestCategories: s.guestCategories || ['Family', 'Friends'], siteUrl: CFG.siteUrl || '../wedding-site/index.html', deadline: s.deadline, deadlineText: s.deadlineText, closed: false, generated: new Date().toISOString() });
    },
    setInvitationSent: function (token, code, sent) {
      var s = load(), invitation = s.invitations.find(function (inv) { return inv.code === code; });
      if (!invitation) return later({ ok: false, error: 'guest_changed' });
      invitation.sentAt = sent ? invitation.sentAt || new Date().toISOString() : '';
      save(s);
      return later({ ok: true, sentAt: invitation.sentAt });
    },
    setGuestCategory: function (token, code, slot, name, category) {
      var s = load(), index = Number(slot) - 1;
      var invitation = s.invitations.find(function (inv) { return inv.code === code; });
      if (!invitation || invitation.guests[index] !== name) return later({ ok: false, error: 'guest_changed' });
      invitation.invitedCategories = invitation.invitedCategories || [];
      invitation.invitedCategories[index] = category;
      save(s);
      return later({ ok: true, category: category });
    },
    seating: function (token, plan) {
      var s = load();
      var saved = s.seating || { assignments: {}, revision: '' };
      if (plan) {
        if (saved.revision !== plan.revision) return later({ ok: false, error: 'seating_conflict' });
        saved = { assignments: plan.assignments, revision: String(Date.now()) };
        s.seating = saved; save(s);
      }
      var guests = [];
      s.invitations.forEach(function (inv) {
        var response = s.responses[inv.code];
        if (inv.active === false || !response) return;
        response.guests.forEach(function (guest, index) {
          if (guest.attending === 'yes') guests.push({ id: JSON.stringify([inv.code, index]), name: guest.name, party: inv.party });
        });
      });
      ((s.couple || window.WEDDING_DEMO_DATA.couple || {}).names || []).slice(0, 2).forEach(function (name, index) {
        guests.push({ id: 'couple-' + (index + 1), name: name, party: 'Couple’s table', couple: true });
      });
      return later({ ok: true, guests: guests, assignments: saved.assignments, revision: saved.revision });
    },
    image: function (code, id) {
      return demoImages().then(function (imgs) {
        var url = imgs[id];
        if (!find(load(), code) || !url) return { ok: false, error: 'not_found' };
        var m = /^data:([^;]+);base64,(.*)$/.exec(url);
        return later({ ok: true, mime: m[1], data: m[2] });
      });
    },
    activity: function (token, code) {
      var s = load(), c = clean(code);
      // sample history for the replies that came with the demo data
      var seeded = Object.keys(window.WEDDING_DEMO_DATA.responses).map(function (k) {
        var r = window.WEDDING_DEMO_DATA.responses[k], inv = s.invitations.filter(function (i) { return i.code === k; })[0];
        return { type: 'rsvp', time: r.updated, code: k, party: inv ? inv.party : k, kind: 'New', email: r.email, message: r.message,
          summary: r.guests.map(function (g) { return g.name + ': ' + (g.attending === 'yes' ? 'Yes' : 'No'); }).join('; ') };
      });
      var ev = seeded.concat(s.log || [], s.visitLog || []).filter(function (e) { return !c || e.code === c; });
      ev.sort(function (a, b) { return a.time < b.time ? 1 : a.time > b.time ? -1 : 0; });
      return later({ ok: true, code: c, events: ev, total: ev.length, truncated: false });
    },
    notifications: async function () {
      var res = await demo.activity('', '');
      var first = new Map();
      res.events.forEach(function (event) { if (event.type === 'visit') first.set(event.code, event); });
      return { ok: true, notifications: res.events.filter(function (event) {
        return event.type === 'rsvp' || first.get(event.code) === event;
      }).slice(0, 50).map(function (event) {
        return { id: JSON.stringify([event.type, event.code, event.time]), time: event.time, code: event.code,
          party: event.party, title: event.type === 'rsvp' ? (event.kind === 'New' ? 'New RSVP from ' : 'RSVP updated by ') + event.party :
            'Invitation opened', body: event.summary || (event.party + ' opened their invitation for the first time.') };
      }) };
    },
    reset: function () { try { localStorage.removeItem(KEY); } catch (e) {} }
  };

  // placeholder photos are only downloaded in demo mode
  var demoImgPromise = null;
  function demoImages() {
    if (window.WEDDING_DEMO_IMAGES) return Promise.resolve(window.WEDDING_DEMO_IMAGES);
    return demoImgPromise || (demoImgPromise = new Promise(function (res) {
      var s = document.createElement('script'); s.src = 'assets/js/demo-images.js';
      s.onload = function () { res(window.WEDDING_DEMO_IMAGES || {}); }; s.onerror = function () { res({}); };
      document.head.appendChild(s);
    }));
  }

  window.WeddingAPI = DEMO ? demo : live;
  window.WeddingAPI.isDemo = DEMO;
})();
