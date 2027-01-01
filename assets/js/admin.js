/* RSVP dashboard: Sign in with Google → responses from the Sheet (via the Apps Script). */
(function () {
  var CFG = window.WEDDING_CONFIG || {};
  var API = window.WeddingAPI;
  var TOKEN_KEY = 'wedding-admin-token';
  var REMEMBER_KEY = 'wedding-admin-remembered-session';
  var activeToken = '', signingOut = false, authGeneration = 0;
  var $ = function (id) { return document.getElementById(id); };
  var data = null, filter = 'all', query = '', layout = 'cards';
  var guestSort = 'name', guestSortDirection = 1;
  var activity = null, feedFilter = 'all', feedQuery = '', view = 'responses';
  var seating;
  var pushSdk, pushLoading = false;
  var categoryEdits = new Map();
  var invitationOptionEdits = new Map();
  var notificationState;
  var activeTopbarButton;
  var invitationDraft, invitationSaving = false;
  var pendingInvitationEdits = new Set();
  var editingInvitation, invitationBaseline;
  var nameEdit, nameSaving = false;
  var invitationGuestFieldId = 0;

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null && attrs[k] !== false) n.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function toast(t, duration) { var n = $('toast'); n.textContent = t; n.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(function () { n.classList.remove('on'); }, duration || 2200); }
  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso); if (isNaN(d)) return String(iso);
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function link(code) {
    var base = (data && data.siteUrl) || CFG.siteUrl || '';
    return base ? base + (base.indexOf('?') >= 0 ? '&' : '?') + 'c=' + code : '';
  }

  /* ---------------- sign-in ---------------- */
  function signinMessage(t) { $('signin-msg').textContent = t || ''; }
  function showSignin() {
    setTopbarPanel(null);
    $('invitation-dialog').close();
    $('edit-name-dialog').close();
    invitationDraft = null;
    notificationState = null;
    renderNotifications();
    $('dash').hidden = true; $('who').hidden = true; $('signin').hidden = false; seating.reset(); setNames('');
  }
  // the couple's names come from the Sheet and only show while signed in
  function setNames(names) {
    $('brand-text').textContent = names || 'RSVP Dashboard';
    document.title = names ? 'RSVP Dashboard · ' + names : 'RSVP Dashboard';
  }

  function errorText(res) {
    switch (res.error) {
      case 'not_allowed': return (res.email || 'This account') + ' isn’t on the Admins tab of your Sheet.';
      case 'not_configured': return 'Add your Google sign-in client ID to the Settings tab of your Sheet.';
      case 'token_invalid': return 'Sign-in couldn’t be verified. Check that the client ID in config.js matches the one in your Sheet’s Settings tab.';
      case 'token_expired': case 'signin_required': return 'Please sign in again.';
      default: return 'Couldn’t load the responses. Please try again.';
    }
  }

  function clearSession(token) {
    activeToken = '';
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) {}
    try { if (localStorage.getItem(REMEMBER_KEY) === token) localStorage.removeItem(REMEMBER_KEY); } catch (e) {}
  }

  function fetchData(token, quiet, remember) {
    if (signingOut) return;
    var attempt = ++authGeneration;
    if (!quiet) signinMessage('Loading…');
    return API.admin(token, remember).then(function (res) {
      if (attempt !== authGeneration) {
        if (res.sessionToken) API.adminSignOut(res.sessionToken).catch(function () {});
        return;
      }
      if (!res.ok) {
        clearSession(token);
        showSignin(); signinMessage(errorText(res)); return;
      }
      activeToken = res.sessionToken || token;
      try { sessionStorage.setItem(TOKEN_KEY, activeToken); } catch (e) {}
      if (res.sessionToken) {
        try { localStorage.setItem(REMEMBER_KEY, activeToken); }
        catch (e) { toast('This browser blocked remembering your sign-in.'); }
      }
      data = res; signinMessage('');
      $('signin').hidden = true; $('dash').hidden = false; $('who').hidden = false;
      $('who-email').textContent = res.admin;
      setNames(res.couple && res.couple.full);
      render();
      setupPush(res.pushAppId);
      if (!notificationState || notificationState.account !== res.admin) {
        var key = 'wedding-notifications-read:' + res.admin;
        var read = [];
        try {
          var stored = JSON.parse(localStorage.getItem(key));
          if (Array.isArray(stored)) read = stored;
        } catch (error) {}
        notificationState = { account: res.admin, key: key, read: new Set(read), items: null };
        renderNotifications();
      }
      loadNotifications();
      if (view === 'seating' && !quiet) seating.open();
      if (quiet) toast('Updated');
    }).catch(function () {
      if (attempt === authGeneration) signinMessage('Couldn’t reach the RSVP service. Check your connection.');
    });
  }

  function renderNotifications() {
    var state = notificationState;
    var items = state && state.items || [];
    var unread = items.filter(function (item) { return !state.read.has(item.id); }).length;
    var badge = $('notifications-badge');
    badge.textContent = String(unread);
    badge.hidden = !unread;
    $('notifications-open').setAttribute('aria-label', unread ? 'Notifications, ' + unread + ' unread' : 'Notifications');
    $('notifications-read').disabled = !unread;
    $('notifications-retry').hidden = !state || !state.error;
    $('notifications-status').textContent = !state ? '' : state.error ||
      (!state.items ? 'Loading notifications…' : items.length ? '' : 'No notifications yet.');
    $('notifications-list').replaceChildren(...items.map(function (item) {
      return el('li', {}, [
        el('strong', { text: item.title }),
        state.read.has(item.id) ? null : el('span', { class: 'notification-unread', text: 'New' }),
        item.body ? el('p', { text: item.body }) : null,
        el('p', { class: 'meta', text: fmtDate(item.time) }),
        item.code && data && data.invitations.some(function (inv) { return inv.code === item.code; }) ?
          el('button', { type: 'button', class: 'feed-party', text: 'View invitation history',
            'aria-label': 'View invitation history for ' + (item.party || item.code), onclick: function () {
              markNotificationsRead([item]);
              setTopbarPanel(null);
              openHistory(item.code, item.party);
            } }) : null
      ]);
    }));
  }

  function markNotificationsRead(items) {
    var state = notificationState;
    items.forEach(function (item) { state.read.add(item.id); });
    state.read = new Set(Array.from(state.read).slice(-100));
    try { localStorage.setItem(state.key, JSON.stringify(Array.from(state.read))); } catch (error) {}
    renderNotifications();
  }

  async function loadNotifications() {
    var state = notificationState, currentToken = token();
    if (!state || state.loading || !currentToken) return;
    state.loading = true;
    var oldError = state.error;
    try {
      var result = await API.notifications(currentToken);
      if (!result.ok) {
        state.error = result.error === 'unknown_action' ? 'Deploy the updated Apps Script to view notifications.' :
          'Couldn’t load notifications. Try again.';
      } else {
        state.error = '';
        if (JSON.stringify(state.items) !== JSON.stringify(result.notifications)) {
          state.items = result.notifications;
          if (notificationState === state && token() === currentToken) renderNotifications();
          return;
        }
      }
    } catch (error) {
      state.error = 'Couldn’t load notifications. Try again.';
    } finally {
      state.loading = false;
    }
    if (oldError !== state.error && notificationState === state && token() === currentToken) renderNotifications();
  }

  function setupPush(appId) {
    if (!appId) {
      $('push-switch').hidden = true;
      $('notification-push-status').textContent = 'Phone push notifications are unavailable.';
      return;
    }
    if (pushLoading || pushSdk) return;
    pushLoading = true;
    $('notification-push-status').textContent = 'Checking push notification status…';
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(async function (sdk) {
      try {
        await sdk.init({ appId: appId, welcomeNotification: { disable: true }, notifyButton: { enable: false } });
        if (!sdk.Notifications.isPushSupported()) {
          $('push-switch').hidden = true;
          $('notification-push-status').textContent = 'Push notifications are unavailable on this device.';
          return;
        }
        pushSdk = sdk;
        $('push-switch').hidden = false;
        updatePushStatus();
      } catch (error) {
        $('notification-push-status').textContent = 'Push setup failed. Check the OneSignal configuration.';
      }
    });
    var script = el('script', { src: 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js' });
    script.onerror = function () { $('notification-push-status').textContent = 'Couldn’t load push notifications. Reload to try again.'; };
    document.head.appendChild(script);
  }

  function updatePushStatus() {
    var subscribed = !!pushSdk.User.PushSubscription.optedIn;
    $('push-switch').setAttribute('aria-checked', String(subscribed));
    $('push-switch-label').textContent = subscribed ? 'On' : 'Off';
    $('notification-push-status').textContent = subscribed ?
      'Push notifications are enabled on this device.' : 'Push notifications are disabled on this device.';
  }

  async function changePush(enabled) {
    if (!pushSdk || !token()) return;
    var adminToken = token(), subscription = pushSdk.User.PushSubscription;
    var toggle = $('push-switch');
    toggle.disabled = true;
    try {
      if (enabled) {
        await subscription.optIn();
        for (var attempt = 0; attempt < 20 && !subscription.id; attempt++) {
          await new Promise(function (resolve) { setTimeout(resolve, 250); });
        }
        if (!subscription.optedIn || !subscription.id) {
          $('notification-push-status').textContent = 'Allow notifications in your device settings, then try again.';
          return;
        }
      }
      if (token() !== adminToken) return;
      if (subscription.id) {
        var result = await API.adminPush(adminToken, subscription.id, enabled);
        if (!result.ok) throw new Error('Push registration failed.');
      }
      if (!enabled) await subscription.optOut();
      updatePushStatus();
    } catch (error) {
      $('notification-push-status').textContent = 'Couldn’t update push notifications. Check your sign-in and try again.';
    } finally {
      toggle.disabled = false;
    }
  }

  function setupGoogle() {
    if (!CFG.googleClientId) {
      signinMessage('Add your Google sign-in client ID to config.js to enable sign-in.');
      return;
    }
    var s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
    s.onload = function () {
      google.accounts.id.initialize({
        client_id: CFG.googleClientId,
        callback: function (r) { fetchData(r.credential, false, $('remember-signin').checked); },
        auto_select: true,
        use_fedcm_for_prompt: true
      });
      google.accounts.id.renderButton($('gsi-button'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', logo_alignment: 'left' });
    };
    s.onerror = function () {
      var cur = $('signin-msg').textContent;
      if (!cur || cur === 'Loading…' || cur === 'Signed out.') signinMessage('Couldn’t load Google sign-in. Check your connection.');
    };
    document.head.appendChild(s);
  }

  async function signOut() {
    if (signingOut) return;
    var current = token();
    signingOut = true;
    authGeneration++;
    $('signout').disabled = true;
    try {
      if (current.startsWith('wa_')) {
        var result = await API.adminSignOut(current);
        if (!result.ok) throw new Error('Sign-out failed');
      }
    } catch (e) {
      toast('Couldn’t end the remembered session. Try signing out again.');
      return;
    } finally {
      signingOut = false;
      $('signout').disabled = false;
    }
    clearSession(current);
    $('remember-signin').checked = false;
    if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    data = null; showSignin(); signinMessage('Signed out.');
  }

  /* ---------------- dashboard ---------------- */
  function statusOf(inv) {
    if (!inv.response) return isNoResponse(inv) ? 'no-response' : 'wait';
    var y = countOf(inv, 'yes'), n = inv.response.guests.length;
    return y === n ? 'yes' : y === 0 ? 'no' : 'mixed';
  }
  function countOf(inv, val) {
    return inv.response ? inv.response.guests.filter(function (g) { return g.attending === val; }).length : 0;
  }
  function isAwaitingReply(inv) {
    return inv.active && !inv.response && !inv.closed && !inv.deadlineInvalid;
  }

  function isNoResponse(inv) {
    return inv.active && !inv.response && inv.closed && !inv.deadlineInvalid;
  }

  function responseGuests(inv) {
    var categories = new Map();
    inv.invited.forEach(function (name, index) {
      if (!categories.has(name)) categories.set(name, []);
      var category = (inv.invitedCategories || [])[index] || '';
      categories.get(name).push(category.toLowerCase() === 'guests - courtesy' ? 'courtesy' : 'regular');
    });
    var guests = inv.response ? inv.response.guests : inv.invited.map(function (name) { return { name: name }; });
    return guests.map(function (guest) {
      var matches = categories.get(guest.name);
      return { name: guest.name, attending: guest.attending, category: (matches && matches.shift()) || 'regular' };
    });
  }

  function render(keepGuestRows) {
    var s = data.stats;
    $('meta').replaceChildren('Default RSVP deadline: ', el('strong', { text: data.deadlineText || '—' }));
    if (data.generated) $('meta').append(' · Updated ' + fmtDate(data.generated));
    var stats = $('stats'); stats.innerHTML = '';
    var categories = {
      regular: { attending: 0, declined: 0, awaiting: 0 },
      courtesy: { attending: 0, declined: 0, awaiting: 0 }
    };
    data.invitations.forEach(function (inv) {
      if (!inv.active) return;
      responseGuests(inv).forEach(function (guest) {
        var counts = categories[guest.category];
        if (guest.attending === 'yes') counts.attending++;
        else if (guest.attending === 'no') counts.declined++;
        else if (isAwaitingReply(inv)) counts.awaiting++;
      });
    });
    var ageGroups = data.attendingAgeGroups;
    var planning = $('seat-planning');
    planning.hidden = false;
    planning.textContent = (s.attending + categories.regular.awaiting) + ' seats to plan for · ' +
      s.attending + ' confirmed across both categories + ' + categories.regular.awaiting + ' regular guests awaiting reply';
    [
      ['Attending', s.attending, 'people', 'yes', 'attending'],
      ['Declined', s.declined, 'people', 'no', 'declined'],
      ['Awaiting reply', s.awaiting, 'people', 'wait', 'awaiting'],
      ['Replied', s.responded + ' / ' + s.invitations, 'invitations', 'all']
    ].forEach(function (x) {
      stats.appendChild(el('button', { type: 'button', class: 'stat stat-' + x[3], onclick: function () {
        setLayout(x[3] === 'all' ? 'cards' : 'list');
        setFilter(x[3]);
      } }, [
        el('span', { class: 'stat-label', text: x[0] }),
        el('span', { class: 'stat-num', text: String(x[1]) }),
        el('span', { class: 'stat-unit', text: x[2] }),
        x[4] ? el('span', { class: 'stat-unit', text: categories.regular[x[4]] + ' regular · ' + categories.courtesy[x[4]] + ' courtesy' }) : null,
        x[3] === 'yes' && ageGroups ? el('span', { class: 'stat-unit', text:
          ageGroups.adult + (ageGroups.adult === 1 ? ' adult' : ' adults') + ' · ' +
          ageGroups.kid + (ageGroups.kid === 1 ? ' kid' : ' kids') + ' · ' +
          ageGroups.toddler + (ageGroups.toddler === 1 ? ' toddler' : ' toddlers') }) : null
      ]));
    });
    var pct = s.invitations ? Math.round(100 * s.responded / s.invitations) : 0;
    $('progress-bar').style.width = pct + '%';
    $('progress-label').textContent = pct + '% (' + s.responded + ' of ' + s.invitations + ' replied)';
    renderList();
    if (view === 'guests' && !keepGuestRows) renderGuestsByCategory();
  }

  function guestRsvpStatus(invitation, answer) {
    var text = answer === 'yes' ? 'Attending' : answer === 'no' ? 'Declined'
      : invitation.deadlineInvalid ? 'Invalid deadline' : isNoResponse(invitation) ? 'No response' : 'Awaiting reply';
    if (!invitation.active) return { text: answer ? text + ' · Switched off' : 'Switched off', pill: 'off' };
    return { text: text, pill: answer || (isNoResponse(invitation) ? 'no-response' : 'wait') };
  }

  function guestRsvpCell(status) {
    return el('td', { role: 'cell', class: 'guest-list-status' }, [
      el('span', { class: 'pill pill-' + status.pill, text: status.text })
    ]);
  }

  function renderGuestsByCategory() {
    var categories = new Map((data.guestCategories || []).map(function (name) {
      return [name.toLowerCase(), { name: name, filter: 'category:' + name.toLowerCase(), rows: [] }];
    }));
    var uncategorized = { name: 'Uncategorized', filter: 'uncategorized', rows: [] };
    var regular = { attending: 0, awaiting: 0 };
    var courtesy = { attending: 0, awaiting: 0 };
    var invitationCount = 0;
    data.invitations.slice().sort(function (a, b) { return a.party.localeCompare(b.party); })
      .forEach(function (invitation) {
        if (invitation.invited.length) invitationCount++;
        var answers = new Map();
        (invitation.response ? invitation.response.guests : []).forEach(function (guest) {
          if (!answers.has(guest.name)) answers.set(guest.name, []);
          answers.get(guest.name).push(guest.attending);
        });
        invitation.invited.forEach(function (name, index) {
          var slot = (invitation.invitedSlots || [])[index];
          var id = JSON.stringify([invitation.code, slot, name]);
          var edit = categoryEdits.get(id);
          var assigned = edit && edit.pending ? edit.category : ((invitation.invitedCategories || [])[index] || '');
          var key = assigned.toLowerCase();
          var group = categories.get(key) || uncategorized;
          var saved = answers.get(name);
          var answer = saved && saved.shift();
          var ageGroup = (invitation.invitedAgeGroups || [])[index];
          if (group !== uncategorized && invitation.active) {
            var counts = key === 'guests - courtesy' ? courtesy : regular;
            if (answer === 'yes') counts.attending++;
            else if (isAwaitingReply(invitation)) counts.awaiting++;
          }
          group.rows.push(el('tr', { role: 'row' }, [
            el('td', { role: 'cell', class: 'guest-list-name', text: name }),
            el('td', { role: 'cell', 'data-label': 'Party Name', text: invitation.party }),
            guestRsvpCell(guestRsvpStatus(invitation, answer)),
            el('td', { role: 'cell', 'data-label': 'Age Group',
              text: ageGroup === 'kid' ? 'Kid' : ageGroup === 'toddler' ? 'Toddler' : 'Adult' }),
            guestCategoryCell(invitation.code, slot, name, assigned, categories, id, edit)
          ]));
        });
      });
    var groups = Array.from(categories.values());
    var categorized = groups.reduce(function (total, group) { return total + group.rows.length; }, 0);
    var courtesyGroup = categories.get('guests - courtesy');
    var courtesyCount = courtesyGroup ? courtesyGroup.rows.length : 0;
    $('guest-stats').replaceChildren(...[
      ['Total guests', categorized + uncategorized.rows.length,
        'Across ' + invitationCount + (invitationCount === 1 ? ' invitation' : ' invitations')],
      ['Regular guests', categorized - courtesyCount, regular.attending + ' attending · ' + regular.awaiting + ' awaiting reply'],
      ['Courtesy guests', courtesyCount, courtesy.attending + ' attending · ' + courtesy.awaiting + ' awaiting reply'],
      ['Uncategorized', uncategorized.rows.length, !uncategorized.rows.length ? 'All guests categorized' :
        uncategorized.rows.length + (uncategorized.rows.length === 1 ? ' needs a category' : ' need a category')]
    ].map(function (stat) {
      return el('div', { class: 'stat' }, [
        el('span', { class: 'stat-label', text: stat[0] }),
        el('span', { class: 'stat-num', text: String(stat[1]) }),
        el('span', { class: 'stat-unit', text: stat[2] })
      ]);
    }));
    var filter = $('guest-category-filter');
    var selected = filter.value;
    var options = [{ filter: '', name: 'All categories' }].concat(groups, uncategorized);
    if (options.length !== filter.options.length || options.some(function (option, index) {
      return option.filter !== filter.options[index].value || option.name !== filter.options[index].text;
    })) {
      filter.replaceChildren(...options.map(function (option) {
        return el('option', { value: option.filter, text: option.name });
      }));
      filter.value = options.some(function (option) { return option.filter === selected; }) ? selected : '';
    }
    if (uncategorized.rows.length || filter.value === uncategorized.filter) groups.push(uncategorized);
    var container = $('guest-category-groups');
    container.replaceChildren(...groups.filter(function (group) {
      return !filter.value || filter.value === group.filter;
    }).map(function (group) {
      var rows = group.rows.sort(function (a, b) {
        return a.cells[0].textContent.localeCompare(b.cells[0].textContent, undefined, { sensitivity: 'base' });
      });
      return el('section', {}, [
        el('h2', { text: group.name + ' (' + rows.length + ')' }),
        rows.length ? el('table', { role: 'table', class: 'guest-table category-guest-table', 'aria-label': group.name }, [
          el('thead', { role: 'rowgroup' }, [el('tr', { role: 'row' }, ['Guest Name', 'Party Name', 'RSVP Status', 'Age Group', 'Category'].map(function (label) {
            return el('th', { role: 'columnheader', scope: 'col', text: label });
          }))]),
          el('tbody', { role: 'rowgroup' }, rows)
        ]) :
          el('p', { class: 'meta', text: 'No guests in this category.' })
      ]);
    }));
    if (!groups.length) container.appendChild(el('p', { class: 'meta', text: 'No guest categories or invitations yet.' }));
  }


  $('guest-category-filter').addEventListener('change', renderGuestsByCategory);

  function guestCategoryCell(code, slot, name, assigned, categories, id, edit) {
    var current = categories.get(assigned.toLowerCase());
    var cell = el('td', { role: 'cell', class: 'guest-category-cell', 'data-label': 'Category' });
    if (!slot) {
      cell.textContent = current ? current.name : 'Uncategorized';
      return cell;
    }
    var options = [el('option', { value: '', text: 'Uncategorized' })];
    categories.forEach(function (group) {
      options.push(el('option', { value: group.name, text: group.name }));
    });
    if (assigned && !current) options.push(el('option', { value: assigned, text: assigned + ' (unlisted)', disabled: true }));
    var select = el('select', { class: 'invite-category', 'aria-label': 'Category for ' + name,
      disabled: edit && edit.pending, onchange: function () {
        saveGuestCategory(code, slot, name, select.value, id);
      } }, options);
    select.value = current ? current.name : assigned;
    if (edit) edit.select = select;
    cell.append(select, el('span', { class: 'guest-category-status', role: 'status',
      text: edit && edit.error ? edit.error : '' }));
    return cell;
  }

  function showGuestCategoryError(edit, currentToken) {
    if (token() !== currentToken || view !== 'guests' || !edit.select.disabled) return;
    var focused = document.activeElement;
    if (focused && focused.matches('#view-guests select')) {
      focused.addEventListener('blur', function () {
        setTimeout(function () { showGuestCategoryError(edit, currentToken); }, 0);
      }, { once: true });
      return;
    }
    renderGuestsByCategory();
  }

  async function saveGuestCategory(code, slot, name, category, id) {
    var currentToken = token();
    var edit = { pending: true, category: category };
    categoryEdits.set(id, edit);
    renderGuestsByCategory();
    try {
      var result = await API.setGuestCategory(currentToken, code, slot, name, category);
      if (token() !== currentToken) return;
      if (result.ok) {
        var invitation = data.invitations.find(function (item) { return item.code === code; });
        var index = invitation ? (invitation.invitedSlots || []).indexOf(slot) : -1;
        if (index >= 0 && invitation.invited[index] === name) {
          invitation.invitedCategories[index] = result.category;
          render(true);
        }
        return;
      }
      var messages = {
        busy: 'The dashboard is busy. Try again.',
        guest_changed: 'This guest changed. Refresh the dashboard and try again.',
        bad_category: 'This category is no longer available. Refresh the dashboard.',
        category_setup_required: 'Run Wedding → Set up guest categories in Sheets.',
        unknown_action: 'Deploy the updated Apps Script to edit categories.',
        signin_required: 'Sign in again to edit categories.',
        token_expired: 'Sign in again to edit categories.'
      };
      edit.error = messages[result.error] || 'Couldn’t confirm the category was saved. Refresh to check.';
    } catch (error) {
      edit.error = 'Couldn’t confirm the category was saved. Refresh to check.';
    } finally {
      edit.pending = false;
      if (token() !== currentToken) {
        if (categoryEdits.get(id) === edit) categoryEdits.delete(id);
      } else if (edit.error) {
        showGuestCategoryError(edit, currentToken);
      } else {
        categoryEdits.delete(id);
        edit.select.disabled = false;
      }
    }
  }

  function renderInvitationDistribution() {
    var sentCount = data.invitations.filter(function (inv) { return !!inv.sentAt; }).length;
    $('invitation-distribution').textContent = sentCount + ' sent · ' +
      (data.invitations.length - sentCount) + ' not sent';
  }

  function renderList() {
    if (!data) return;
    renderInvitationDistribution();
    var sentFilter = $('invite-sent-filter').value;
    var q = query.toLowerCase();
    var category = $('invite-category').value;
    var items = data.invitations.slice().sort(function (a, b) {
      var ua = a.response && a.response.updated ? Date.parse(a.response.updated) : 0;
      var ub = b.response && b.response.updated ? Date.parse(b.response.updated) : 0;
      if (ua !== ub) return ub - ua;
      return a.party.localeCompare(b.party);
    }).filter(function (inv) {
      if (sentFilter !== 'all' && (sentFilter === 'sent') !== !!inv.sentAt) return false;
      if (category !== 'all' && !responseGuests(inv).some(function (guest) {
        return guest.category === category && ((filter !== 'yes' && filter !== 'no') || guest.attending === filter);
      })) return false;
      if (filter === 'yes' && !countOf(inv, 'yes')) return false;      // anyone attending (incl. split invitations)
      if (filter === 'no' && !countOf(inv, 'no')) return false;        // anyone declining (incl. split invitations)
      if (filter === 'wait' && !isAwaitingReply(inv)) return false;
      if (filter === 'no-response' && !isNoResponse(inv)) return false;
      if (filter === 'msg' && !(inv.response && inv.response.message)) return false;
      if (filter === 'opened' && (!isAwaitingReply(inv) || !inv.visits)) return false;
      if (filter === 'unopened' && (!isAwaitingReply(inv) || inv.visits)) return false;
      if (!q || layout === 'list') return true;
      var hay = [inv.party, inv.code].concat(inv.invited)
        .concat(inv.response ? inv.response.guests.map(function (g) { return g.name; }).concat([inv.response.message, inv.response.email]) : [])
        .join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    $('list').hidden = layout === 'list';
    $('guest-list').hidden = layout !== 'list';
    $('guest-list-sort-control').hidden = layout !== 'list';
    $('guest-list-sort').value = guestSort + ':' + guestSortDirection;
    if (layout === 'list') { renderGuestList(items, q, category); return; }
    var people = items.reduce(function (sum, inv) {
      if (category !== 'all') return sum + responseGuests(inv).filter(function (guest) {
        return guest.category === category && ((filter !== 'yes' && filter !== 'no') || guest.attending === filter);
      }).length;
      if (filter === 'yes') return sum + countOf(inv, 'yes');
      if (filter === 'no') return sum + countOf(inv, 'no');
      if (filter === 'wait' || filter === 'opened' || filter === 'unopened') return sum + inv.invited.length;
      return sum;
    }, 0);
    var what = { yes: ' attending', no: ' declined', wait: ' awaiting reply', opened: ' awaiting reply', unopened: ' awaiting reply' }[filter];
    $('count').textContent = items.length + (items.length === 1 ? ' invitation' : ' invitations') +
      (what ? ' · ' + people + (people === 1 ? ' person' : ' people') + what : '');
    var list = $('list'); list.innerHTML = '';
    if (!items.length) { list.appendChild(el('p', { class: 'empty', text: 'Nothing here yet.' })); return; }
    items.forEach(function (inv) { list.appendChild(card(inv)); });
  }

  function renderGuestList(items, q, category) {
    var rows = [];
    items.forEach(function (inv) {
      var response = inv.response;
      var shared = [inv.party, inv.code, response && response.message, response && response.email].join(' ').toLowerCase();
      var guests = responseGuests(inv);
      guests.forEach(function (guest) {
        if (category !== 'all' && category !== guest.category) return;
        if ((filter === 'yes' || filter === 'no') && guest.attending !== filter) return;
        if (q && !shared.includes(q) && !guest.name.toLowerCase().includes(q)) return;
        var status = guestRsvpStatus(inv, guest.attending);
        rows.push({ name: guest.name, party: inv.party, status: status.text, pill: status.pill, deadline: invitationDeadline(inv),
          cutoff: inv.deadlineInvalid ? NaN : Date.parse(inv.deadlineText ?? data.deadlineText ?? '') });
      });
    });
    $('count').textContent = rows.length + (rows.length === 1 ? ' guest' : ' guests');
    if (!rows.length) {
      $('guest-list').replaceChildren(el('p', { class: 'empty', text: 'No guests match this view.' }));
      return;
    }
    rows.sort(function (a, b) {
      if (guestSort !== 'cutoff') {
        return guestSortDirection * a[guestSort].localeCompare(b[guestSort], undefined, { sensitivity: 'base' });
      }
      var aMissing = Number.isNaN(a.cutoff), bMissing = Number.isNaN(b.cutoff);
      if (aMissing || bMissing) return Number(aMissing) - Number(bMissing);
      return guestSortDirection * (a.cutoff - b.cutoff);
    });
    var headings = [[null, 'No.'], ['name', 'Guest name'], ['party', 'Party Name'], ['status', 'RSVP status'], ['cutoff', 'RSVP deadline']];
    $('guest-list').replaceChildren(el('table', { role: 'table', class: 'guest-table', 'aria-label': 'Guest RSVP list' }, [
      el('thead', { role: 'rowgroup' }, [el('tr', { role: 'row' }, headings.map(function (heading) {
        var key = heading[0], active = key === guestSort;
        if (!key) return el('th', { role: 'columnheader', scope: 'col', class: 'guest-list-number', text: heading[1] });
        var direction = guestSortDirection === 1 ? 'ascending' : 'descending';
        return el('th', { role: 'columnheader', scope: 'col', 'aria-sort': active ? direction : null }, [
          el('button', { type: 'button', class: 'guest-sort', 'data-sort': key, onclick: function () {
            guestSortDirection = key === guestSort ? -guestSortDirection : 1;
            guestSort = key;
            renderList();
            $('guest-list').querySelector('[data-sort="' + key + '"]').focus({ preventScroll: true });
          } }, [
            heading[1], el('span', { 'aria-hidden': 'true', text: active ? (direction === 'ascending' ? '↑' : '↓') : '↕' })
          ])
        ]);
      }))]),
      el('tbody', { role: 'rowgroup' }, rows.map(function (row, index) {
        return el('tr', { role: 'row' }, [
          el('td', { role: 'cell', class: 'guest-list-number', text: String(index + 1) }),
          el('td', { role: 'cell', class: 'guest-list-name', text: row.name }),
          el('td', { role: 'cell', class: 'response-list-party', 'data-label': 'Party Name', text: row.party }),
          guestRsvpCell({ text: row.status, pill: row.pill }),
          el('td', { role: 'cell', class: 'response-list-deadline', 'data-label': 'RSVP deadline', text: row.deadline })
        ]);
      }))
    ]));
  }

  function invitationDeadline(inv) {
    if (inv.deadlineInvalid) return 'Invalid date';
    return ((inv.deadlineText ?? data.deadlineText) || '—') + (inv.closed ? ' (closed)' : '');
  }

  function card(inv) {
    var st = statusOf(inv), r = inv.response;
    var guests = responseGuests(inv).map(function (g) {
      var cls = g.attending === 'yes' ? 'g-yes' : g.attending === 'no' ? 'g-no' : 'g-wait';
      if (view === 'responses' && (filter === 'yes' || filter === 'no') && g.attending !== filter) cls += ' g-dim';
      var mark = g.attending === 'yes' ? '✓' : g.attending === 'no' ? '✕' : '…';
      return el('li', { class: cls }, [el('span', { class: 'mark', 'aria-hidden': 'true', text: mark }), el('span', { text: g.name + (g.category === 'courtesy' ? ' · Courtesy' : '') }),
        el('span', { class: 'guest-status', text: guestRsvpStatus(inv, g.attending).text }),
        API.renameGuest ? el('button', { type: 'button', class: 'link guest-edit', text: 'Edit name',
          'aria-label': 'Edit name for ' + g.name, onclick: function () { editGuestName(inv, g.name); } }) : null]);
    });
    var url = link(inv.code);
    var previewUrl = url && data.visitPreviewKey ? url + '&preview=' + encodeURIComponent(data.visitPreviewKey) : url;
    var label = !inv.active ? 'Switched off' : st === 'yes' ? 'Attending' : st === 'no' ? 'Declined'
      : st === 'mixed' ? countOf(inv, 'yes') + ' of ' + inv.response.guests.length + ' attending'
      : guestRsvpStatus(inv, '').text;
    var options = [];
    if (API.setInvitationSent && inv.sentAt !== undefined) options.push(invitationOption(inv, 'sentAt', 'Sent'));
    if (API.editInvitation && inv.allowDetailsAfterDeadline !== undefined) {
      options.push(invitationOption(inv, 'allowDetailsAfterDeadline', 'Allow details after RSVP closes'));
    }
    return el('article', { class: 'inv inv-' + st + (inv.active ? '' : ' inv-off') }, [
      el('div', { class: 'inv-head' }, [
        el('div', {}, [el('h2', { text: inv.party }), el('span', { class: 'code', text: inv.code })]),
        el('span', { class: 'pill pill-' + (inv.active ? st : 'off'), text: label })
      ]),
      el('p', { class: 'inv-deadline', text: inv.deadlineInvalid ? 'RSVP deadline needs a valid date' :
        'RSVP deadline: ' + invitationDeadline(inv) }),
      options.length ? el('div', { class: 'inv-options' }, options) : null,
      el('ul', { class: 'guests' }, guests),
      r && r.message ? el('blockquote', { text: r.message }) : null,
      el('div', { class: 'inv-foot' }, [
        r && r.email ? el('span', { class: 'foot-meta', text: r.email }) : null,
        el('span', { class: 'foot-actions' }, [
          API.editInvitation && inv.invitedLastNames ? el('button', { type: 'button', class: 'btn btn-ghost', text: 'Edit invitation',
            disabled: pendingInvitationEdits.has(inv.code),
            onclick: function () { openInvitationForm(inv); } }) : null,
          url ? el('button', { type: 'button', class: 'btn btn-ghost', text: 'History', onclick: function () { openHistory(inv.code, inv.party); } }) : null,
          url ? el('button', { type: 'button', class: 'btn btn-ghost', text: 'Copy link', onclick: function () { copy(url); } }) : null,
          url ? el('a', { class: 'btn', href: previewUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open', title: data.visitPreviewKey ? 'Preview without logging a visit' : 'Open invitation (logs a visit)' }) : null
        ])
      ])
    ]);
  }

  function invitationOption(inv, field, label) {
    var key = inv.code + ':' + field;
    var pending = invitationOptionEdits.get(key);
    var input = el('input', { type: 'checkbox', name: field, checked: pending ? pending.checked : !!inv[field],
      disabled: !!pending || (field === 'allowDetailsAfterDeadline' && pendingInvitationEdits.has(inv.code)), onchange: function (event) {
        saveInvitationOption(inv, field, key, event.currentTarget);
      } });
    if (pending) pending.input = input;
    return el('label', {}, [input, label]);
  }

  async function saveInvitationOption(inv, field, key, input) {
    var currentToken = token(), code = inv.code;
    if (invitationOptionEdits.has(key)) return;
    var checked = input.checked;
    var pending = { checked: checked, input: input };
    invitationOptionEdits.set(key, pending);
    input.disabled = true;
    var sent = field === 'sentAt';
    var saved = false;
    try {
      var result = sent ? await API.setInvitationSent(currentToken, code, checked) :
        await API.editInvitation(currentToken, {
          code: code, allowDetailsAfterDeadline: checked,
          guests: inv.invited.map(function (name, index) { return { name: name, slot: inv.invitedSlots[index] }; })
        });
      if (token() !== currentToken) return;
      if (!result.ok) {
        toast('Couldn’t confirm the invitation update. Refresh to check.');
        return;
      }
      var current = data.invitations.find(function (item) { return item.code === code; });
      if (current) current[field] = sent ? result.sentAt : checked;
      saved = true;
    } catch (error) {
      if (token() === currentToken) toast('Couldn’t confirm the invitation update. Refresh to check.');
    } finally {
      invitationOptionEdits.delete(key);
      if (token() === currentToken && data) {
        var latest = data.invitations.find(function (item) { return item.code === code; });
        pending.input.checked = !!(latest || inv)[field];
        pending.input.disabled = false;
        if (saved && sent) {
          if ($('invite-sent-filter').value === 'all') renderInvitationDistribution();
          else renderList();
        }
      }
    }
  }

  function editGuestName(inv, oldName) {
    nameEdit = { code: inv.code, name: oldName };
    $('edit-name-input').value = oldName;
    $('edit-name-status').textContent = '';
    openFormDialog($('edit-name-dialog'));
    $('edit-name-input').select();
    document.body.classList.add('no-scroll');
  }

  function closeNameEdit() {
    if (nameSaving) return;
    if ($('edit-name-input').value.trim() !== nameEdit.name && !window.confirm('Discard the changes to this guest name?')) return;
    $('edit-name-dialog').close();
  }

  async function saveGuestName(event) {
    event.preventDefault();
    if (nameSaving) return;
    var input = $('edit-name-input'), status = $('edit-name-status');
    var newName = input.value.trim();
    if (newName === nameEdit.name) { $('edit-name-dialog').close(); return; }
    if (!newName) { status.textContent = 'Enter a guest name.'; input.focus(); return; }
    var currentToken = token();
    nameSaving = true;
    input.disabled = $('edit-name-submit').disabled = $('edit-name-close').disabled = true;
    status.textContent = 'Saving name…';
    try {
      var result = await API.renameGuest(currentToken, nameEdit.code, nameEdit.name, newName);
      if (token() !== currentToken) return;
      if (result.ok) {
        $('edit-name-dialog').close();
        await fetchData(currentToken, true);
        return;
      }
      var messages = {
        guest_changed: 'This guest could not be matched. Refresh and check the invitation.',
        duplicate_name: 'That name is already on this invitation.',
        busy: 'The dashboard is busy. Try again.',
        unknown_action: 'Deploy the updated Apps Script to enable name editing.'
      };
      status.textContent = messages[result.error] || 'Couldn’t confirm the name change. Refresh before trying again.';
    } catch (error) {
      status.textContent = 'Couldn’t confirm the name change. Refresh before trying again.';
    } finally {
      nameSaving = false;
      input.disabled = $('edit-name-submit').disabled = $('edit-name-close').disabled = false;
    }
  }

  function copy(text) {
    function done() { toast('Link copied'); }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
    function fallback() {
      var t = el('textarea'); t.value = text; document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); done(); } catch (e) { prompt('Copy this link:', text); }
      t.remove();
    }
  }

  function updateInvitationGuestControls() {
    var rows = $('invitation-guests').children;
    $('invitation-add-guest').disabled = rows.length >= Math.min(6, data.invitationGuestLimit);
    Array.from(rows).forEach(function (row, index) {
      row.querySelector('legend').textContent = 'Guest ' + (index + 1);
      row.querySelector('button').hidden = !!editingInvitation || rows.length === 1;
    });
  }

  function addInvitationGuest(guest) {
    var guests = $('invitation-guests');
    if (!guest && guests.children.length >= Math.min(6, data.invitationGuestLimit)) return;
    var name = el('input', { name: 'guestName', required: true, maxlength: 150 });
    var fieldId = 'registration-surname-' + (++invitationGuestFieldId);
    var lastName = el('input', { id: fieldId, name: 'lastName', maxlength: 150,
      'aria-describedby': fieldId + '-hint ' + fieldId + '-warning' });
    var warning = el('p', { id: fieldId + '-warning', class: 'meta surname-warning', role: 'status' });
    function checkSurname() {
      var fullName = name.value.trim().replace(/\s+/g, ' ').toLowerCase().split(' ');
      if (fullName.length > 2 && /^(?:jr\.?|sr\.?|ii|iii|iv|v)$/i.test(fullName[fullName.length - 1])) fullName.pop();
      var surname = lastName.value.trim().replace(/\s+/g, ' ').toLowerCase();
      var guestName = fullName.join(' ');
      warning.textContent = surname && guestName && guestName !== surname && !guestName.endsWith(' ' + surname)
        ? 'This surname differs from the end of the guest’s name. The registration CSV will use it as entered.' : '';
    }
    name.addEventListener('blur', checkSurname);
    lastName.addEventListener('blur', checkSurname);
    lastName.addEventListener('input', function () { if (warning.textContent) checkSurname(); });
    var row = el('fieldset', { class: 'invitation-guest' }, [
      el('legend'),
      el('label', {}, ['Guest name', name]),
      el('label', {}, ['Guest category', el('select', { name: 'category' },
        [el('option', { value: '', text: 'Uncategorized' })].concat((data.guestCategories || []).map(function (category) {
          return el('option', { value: category, text: category });
        })))]),
      el('label', {}, ['Age group', el('select', { name: 'ageGroup' }, ['Adult', 'Kid', 'Toddler'].map(function (age) {
        return el('option', { value: age.toLowerCase(), text: age });
      }))]),
      el('div', { class: 'registration-surname' }, [
        el('label', { for: fieldId, text: 'Last name for registration' }),
        el('details', { class: 'surname-help' }, [
          el('summary', { 'aria-label': 'About the registration surname', text: '?' }),
          el('p', { class: 'meta', text: 'The registration CSV displays and sorts guests by surname. Common suffixes such as Jr. and III are skipped when choosing a default. Enter a multi-word surname, such as De la Cruz, in full.' })
        ]),
        lastName,
        el('p', { id: fieldId + '-hint', class: 'meta', text: 'Optional. Leave blank to use the last word of the guest’s name for registration.' }),
        warning
      ]),
      el('button', { type: 'button', class: 'btn btn-ghost', text: 'Remove guest', onclick: function () {
        row.remove();
        updateInvitationGuestControls();
        $('invitation-add-guest').focus();
      } })
    ]);
    guests.appendChild(row);
    if (guest) {
      name.value = guest.name;
      name.readOnly = true;
      lastName.value = guest.lastName;
      var category = row.querySelector('[name=category]');
      if (guest.category && !Array.from(category.options).some(function (option) { return option.value === guest.category; })) {
        category.appendChild(el('option', { value: guest.category, text: guest.category }));
      }
      category.value = guest.category;
      row.querySelector('[name=ageGroup]').value = guest.ageGroup;
      if (guest.response) row.querySelector('legend').after(el('p', { class: 'meta', text: guest.response }));
    }
    updateInvitationGuestControls();
    return name;
  }

  function openInvitationForm(inv) {
    editingInvitation = inv || null;
    setInvitationDiscard(false);
    if (!invitationDraft) {
      $('invitation-form').reset();
      $('invitation-form').hidden = false;
      $('invitation-submit').hidden = false;
      $('invitation-result').hidden = true;
      $('invitation-fields').disabled = !data.invitationGuestLimit;
      $('invitation-submit').disabled = !data.invitationGuestLimit;
      $('invitation-title').textContent = inv ? 'Edit invitation' : 'New invitation';
      $('invitation-close').setAttribute('aria-label', inv ? 'Close edit invitation' : 'Close new invitation');
      $('invitation-submit').textContent = inv ? 'Save changes' : 'Create invitation';
      $('invitation-add-guest').hidden = !!inv;
      $('invitation-details-access').hidden = !inv;
      $('invitation-status').textContent = data.invitationGuestLimit ? '' :
        'Deploy the updated Apps Script and check that Guests has at least one guest name column.';
      $('invitation-deadline-default').textContent = data.deadlineText ? 'Default: ' + data.deadlineText : 'Uses the default when left blank.';
      setInvitationDeadlineBounds(data.invitationDeadlineBounds);
      $('invitation-guests').replaceChildren();
      if (inv) {
        var form = $('invitation-form');
        form.elements.party.value = inv.party;
        form.elements.deadline.value = inv.deadlineOverride || '';
        form.elements.allowDetailsAfterDeadline.checked = !!inv.allowDetailsAfterDeadline;
        var answers = new Map();
        (inv.response ? inv.response.guests : []).forEach(function (guest) {
          if (!answers.has(guest.name)) answers.set(guest.name, []);
          answers.get(guest.name).push(guest.attending);
        });
        inv.invited.forEach(function (name, index) {
          var answer = (answers.get(name) || []).shift();
          addInvitationGuest({ name: name, lastName: inv.invitedLastNames[index] || '',
            category: (inv.invitedCategories || [])[index] || '', ageGroup: (inv.invitedAgeGroups || [])[index] || 'adult',
            response: answer ? guestRsvpStatus(inv, answer).text : '' });
        });
      } else addInvitationGuest();
      invitationBaseline = invitationValues();
    }
    openFormDialog($('invitation-dialog'));
    if (!invitationDraft) $('invitation-body').scrollTop = 0;
    document.body.classList.add('no-scroll');
  }

  function setInvitationDeadlineBounds(bounds) {
    var input = $('invitation-form').elements.deadline;
    input.min = bounds ? bounds.min : '';
    input.max = bounds ? bounds.max : '';
    if (editingInvitation && input.value === editingInvitation.deadlineOverride) input.min = input.max = '';
  }

  function invitationValues() {
    var form = $('invitation-form');
    return { party: form.elements.party.value.trim(), deadline: form.elements.deadline.value,
      allowDetailsAfterDeadline: form.elements.allowDetailsAfterDeadline.checked,
      guests: Array.from($('invitation-guests').children).map(function (row) {
        return { name: row.querySelector('[name=guestName]').value.trim(), category: row.querySelector('[name=category]').value,
          ageGroup: row.querySelector('[name=ageGroup]').value, lastName: row.querySelector('[name=lastName]').value.trim() };
      }) };
  }

  function closeInvitationForm() {
    if (invitationSaving) return;
    var form = $('invitation-form');
    var changed = !form.hidden && JSON.stringify(invitationValues()) !== JSON.stringify(invitationBaseline);
    if (changed || invitationDraft) {
      setInvitationDiscard(true);
      $('invitation-keep').focus();
      return;
    }
    discardInvitation();
  }

  function setInvitationDiscard(open) {
    $('invitation-discard').hidden = !open;
    $('invitation-body').inert = open;
    $('invitation-submit').hidden = open || $('invitation-form').hidden;
    $('invitation-status').hidden = open;
    if (open) $('invitation-discard-message').textContent = invitationDraft
      ? 'Your changes may already be saved. Check Responses before trying again.'
      : 'The details you entered will be lost.';
  }

  function discardInvitation() {
    invitationDraft = null;
    $('invitation-dialog').close();
  }

  async function saveInvitationEdit(invitation, draft, currentToken) {
    pendingInvitationEdits.add(invitation.code);
    renderList();
    var reason = '';
    try {
      var result = await API.editInvitation(currentToken, draft);
      if (!result.ok) {
        reason = result.message || (result.error === 'unknown_action' ? 'Deploy the updated Apps Script.' :
          /^(signin_required|token_expired)$/.test(result.error) ? 'Sign in again before retrying.' :
          'Refresh to check the invitation before retrying.');
      }
    } catch (error) {
      reason = 'The connection was interrupted. Refresh to check whether the edit was saved.';
    } finally {
      pendingInvitationEdits.delete(invitation.code);
      if (token() === currentToken && data) {
        renderList();
        if (reason) toast('Couldn’t save ' + invitation.party + '. ' + reason, 10000);
        else fetchData(currentToken, true);
      }
    }
  }

  async function createInvitation(event) {
    event.preventDefault();
    if (invitationSaving || !$('invitation-discard').hidden) return;
    var form = event.currentTarget, currentToken = token();
    if (!invitationDraft) {
      var values = invitationValues(), party = values.party, guests = values.guests;
      if (!party || guests.some(function (guest) { return !guest.name; })) {
        $('invitation-status').textContent = 'Enter a party name and a name for each guest.';
        var invalid = !party ? form.elements.party : Array.from(form.querySelectorAll('[name=guestName]')).find(function (input) {
          return !input.value.trim();
        });
        invalid.focus();
        invalid.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (editingInvitation) {
        var draft = { code: editingInvitation.code, notifyOnFailure: true, guests: guests.map(function (guest, index) {
          var change = { name: guest.name, slot: editingInvitation.invitedSlots[index] };
          ['category', 'ageGroup', 'lastName'].forEach(function (key) {
            if (guest[key] !== invitationBaseline.guests[index][key]) change[key] = guest[key];
          });
          return change;
        }) };
        ['party', 'deadline', 'allowDetailsAfterDeadline'].forEach(function (key) {
          if (values[key] !== invitationBaseline[key]) draft[key] = values[key];
        });
        $('invitation-dialog').close();
        saveInvitationEdit(editingInvitation, draft, currentToken);
        return;
      } else invitationDraft = { requestId: crypto.randomUUID(), party: party, deadline: values.deadline, guests: guests };
    }
    invitationSaving = true;
    $('invitation-fields').disabled = $('invitation-submit').disabled = $('invitation-close').disabled = true;
    $('invitation-status').textContent = 'Creating invitation…';
    try {
      var result = await API.createInvitation(currentToken, invitationDraft);
      if (token() !== currentToken) return;
      if (result.ok) {
        invitationDraft = null;
        form.hidden = true;
        $('invitation-submit').hidden = true;
        $('invitation-link').value = result.url;
        $('invitation-result').hidden = false;
        $('invitation-status').textContent = 'Invitation created.';
        $('invitation-copy').focus();
        fetchData(currentToken, true);
        return;
      }
      var messages = {
        bad_invitation: 'Check the party and guest names.',
        guest_changed: 'The guest list changed. Refresh and reopen the invitation before editing it.',
        bad_deadline: 'Choose an RSVP deadline from today through the wedding day.',
        bad_default_deadline: 'The default RSVP deadline is outside the allowed range. Choose a date from today through the wedding day.',
        wedding_date_required: 'Set a valid Wedding Date in the Settings sheet.',
        bad_category: 'A selected category is no longer available. Refresh and try again.',
        guest_limit: 'This invitation exceeds the guest slots in Sheets.',
        busy: 'The dashboard is busy. Try again.',
        missing_columns: 'Add the missing Guests columns in Sheets: ' + (result.columns || []).join(', '),
        unknown_action: 'Deploy the updated Apps Script to save invitations.',
        site_url_required: 'Set the HTTPS Site URL in the Settings sheet.',
        signin_required: 'Sign in again to create invitations.',
        token_expired: 'Sign in again to create invitations.'
      };
      if (messages[result.error]) {
        invitationDraft = null;
        if (result.bounds) setInvitationDeadlineBounds(result.bounds);
        $('invitation-status').textContent = messages[result.error];
        return;
      }
      $('invitation-status').textContent = 'Couldn’t confirm the save. Retry to check the same invitation.';
    } catch (error) {
      $('invitation-status').textContent = 'Couldn’t confirm the save. Retry to check the same invitation.';
    } finally {
      invitationSaving = false;
      $('invitation-submit').disabled = $('invitation-close').disabled = false;
      $('invitation-fields').disabled = !!invitationDraft;
      $('invitation-submit').textContent = invitationDraft ? 'Retry' : 'Create invitation';
    }
  }

  function setLayout(next) {
    layout = next;
    document.querySelectorAll('[data-layout]').forEach(function (button) {
      var active = button.dataset.layout === layout;
      button.classList.toggle('is-on', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function setFilter(f) {
    filter = f;
    document.querySelectorAll('.chip[data-filter]').forEach(function (c) { c.classList.toggle('is-on', c.getAttribute('data-filter') === f); });
    renderList();
  }

  function csv() {
    var rows = [['Party', 'Code', 'Guest', 'Attending', 'Email', 'Message', 'Replied', 'Times opened', 'Last opened', 'Personal link']];
    data.invitations.forEach(function (inv) {
      var r = inv.response;
      var guests = r ? r.guests : inv.invited.map(function (n) { return { name: n, attending: '' }; });
      guests.forEach(function (g) {
        rows.push([inv.party, inv.code, g.name, g.attending === 'yes' ? 'Yes' : g.attending === 'no' ? 'No' : 'Awaiting',
          r ? r.email : '', r ? r.message : '', r ? fmtDate(r.updated) : '',
          inv.visits ? inv.visits.count : 0, inv.visits ? fmtDate(inv.visits.last) : '', link(inv.code)]);
      });
    });
    var text = rows.map(function (row) {
      return row.map(function (v) {
        v = String(v == null ? '' : v);
        if (/^[=+\-@]/.test(v)) v = "'" + v;            // keep spreadsheet apps from running it as a formula
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(',');
    }).join('\r\n');
    var a = el('a', { href: URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })), download: 'rsvp-responses.csv' });
    document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------------- activity & history ---------------- */
  function token() {
    if (API.isDemo) return 'demo';
    return activeToken;
  }

  function showView(v) {
    view = v;
    document.querySelectorAll('.view-btn').forEach(function (b) {
      var active = b.getAttribute('data-view') === v;
      b.classList.toggle('is-on', active);
      b.setAttribute('aria-pressed', String(active));
    });
    $('view-responses').hidden = v !== 'responses';
    $('view-guests').hidden = v !== 'guests';
    $('view-activity').hidden = v !== 'activity';
    $('view-seating').hidden = v !== 'seating';
    $('csv').hidden = v !== 'responses';
    $('new-invitation').hidden = v !== 'responses' || !API.createInvitation;
    if (v === 'activity') loadActivity();
    if (v === 'guests' && data) renderGuestsByCategory();
    if (v === 'seating') seating.open();
  }

  function loadActivity(quiet) {
    if (!quiet) { $('feed').innerHTML = ''; $('feed').appendChild(el('p', { class: 'empty', text: 'Loading activity…' })); }
    return API.activity(token()).then(function (res) {
      if (!res.ok) { $('feed').innerHTML = ''; $('feed').appendChild(el('p', { class: 'empty', text: errorText(res) })); return; }
      activity = res; renderFeed();
    }).catch(function () { $('feed').innerHTML = ''; $('feed').appendChild(el('p', { class: 'empty', text: 'Couldn’t load the activity. Please try again.' })); });
  }

  function activityDayFormatter(timeZone) {
    return new Intl.DateTimeFormat('en', { timeZone: timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  }

  function activityDay(date, formatter) {
    if (isNaN(date)) return '';
    var parts = formatter.formatToParts(date);
    return ['year', 'month', 'day'].map(function (type) {
      return parts.find(function (part) { return part.type === type; }).value;
    }).join('-');
  }

  function earlierActivityDay(day, days) {
    return new Date(Date.parse(day + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10);
  }

  function renderFeed() {
    var q = feedQuery.toLowerCase();
    var dateFilter = $('feed-date').value, zone = activity.timeZone;
    var formatter = activityDayFormatter(zone);
    var today = activityDay(new Date(), formatter), yesterday = earlierActivityDay(today, 1);
    var from = { today: today, yesterday: yesterday, week: earlierActivityDay(today, 6),
      custom: $('feed-date-from').value }[dateFilter];
    var to = { today: today, yesterday: yesterday, week: today, custom: $('feed-date-to').value }[dateFilter];
    if (from && to && from > to) {
      $('feed-count').textContent = 'Choose an end date on or after the start date.';
      $('feed').replaceChildren();
      return;
    }
    var ev = activity.events.filter(function (e) {
      if (feedFilter !== 'all' && e.type !== feedFilter) return false;
      if (from || to) {
        var day = activityDay(new Date(e.time), formatter);
        if (!day || (from && day < from) || (to && day > to)) return false;
      }
      if (!q) return true;
      return [e.party, e.code, e.summary, e.message, e.email].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var rsvps = ev.filter(function (e) { return e.type === 'rsvp'; }).length;
    $('feed-count').textContent = rsvps + (rsvps === 1 ? ' RSVP or change' : ' RSVPs & changes') + ' · ' + (ev.length - rsvps) +
      (ev.length - rsvps === 1 ? ' visit' : ' visits') + (activity.truncated ? ' (showing the most recent)' : '');
    timeline($('feed'), ev, true, zone, today, yesterday);
  }

  function timeline(box, events, showParty, timeZone, today, yesterday) {
    box.innerHTML = '';
    if (!events.length) { box.appendChild(el('p', { class: 'empty', text: 'Nothing here yet.' })); return; }
    var lastDay = null;
    var dayFormatter = activityDayFormatter(timeZone);
    var timeFormatter = new Intl.DateTimeFormat(undefined, { timeZone: timeZone, hour: 'numeric', minute: '2-digit' });
    events.forEach(function (e) {
      var d = new Date(e.time), day = activityDay(d, dayFormatter);
      if (day !== lastDay) {
        var heading = !day ? 'Date unavailable' : day === today ? 'Today' : day === yesterday ? 'Yesterday' :
          d.toLocaleDateString(undefined, { timeZone: timeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
        box.appendChild(el('h3', { class: 'feed-day', text: heading }));
        lastDay = day;
      }
      var time = !day ? '' : timeFormatter.format(d);
      var who = showParty
        ? el('button', { type: 'button', class: 'feed-party', text: e.party || e.code, onclick: function () { openHistory(e.code, e.party); } })
        : null;
      var body;
      if (e.type === 'visit') {
        body = [who, el('span', { class: 'feed-what', text: showParty ? ' opened their invitation' : 'Opened their invitation' })];
      } else {
        var answers = String(e.summary || '').split(/;\s*/).filter(Boolean).map(function (part) {
          var m = /^(.*):\s*(Yes|No)$/i.exec(part.trim()), yes = m && /yes/i.test(m[2]);
          return el('span', { class: 'ans ' + (m ? (yes ? 'ans-yes' : 'ans-no') : '') }, [m ? m[1] + (yes ? ' ✓' : ' ✕') : part]);
        });
        body = [who, el('span', { class: 'feed-what', text: (showParty ? ' ' : '') + (/updated/i.test(e.kind) ? 'changed their RSVP' : 'sent their RSVP') }),
          el('div', { class: 'ans-row' }, answers),
          e.message ? el('blockquote', { text: e.message }) : null,
          e.email ? el('div', { class: 'feed-email', text: e.email }) : null];
      }
      box.appendChild(el('div', { class: 'feed-item feed-' + e.type }, [
        el('span', { class: 'feed-time', text: time }),
        el('span', { class: 'feed-dot', 'aria-hidden': 'true' }),
        el('div', { class: 'feed-body' }, body)
      ]));
    });
  }

  function openHistory(code, party) {
    $('history-title').textContent = party || code;
    $('history-meta').textContent = code + ' · loading…';
    $('history-body').innerHTML = '';
    $('history').hidden = false; document.body.classList.add('no-scroll');
    API.activity(token(), code).then(function (res) {
      if (!res.ok) { $('history-meta').textContent = errorText(res); return; }
      var r = res.events.filter(function (e) { return e.type === 'rsvp'; }).length, v = res.events.length - r;
      $('history-meta').textContent = code + ' · ' + r + (r === 1 ? ' RSVP or change' : ' RSVPs & changes') + ' · ' + v + (v === 1 ? ' visit' : ' visits');
      timeline($('history-body'), res.events, false, res.timeZone);
    }).catch(function () { $('history-meta').textContent = 'Couldn’t load the history. Please try again.'; });
  }
  function closeHistory() { $('history').hidden = true; document.body.classList.remove('no-scroll'); }

  /* ---------------- start ---------------- */
  function setTopbarPanel(button) {
    if (activeTopbarButton) {
      $(activeTopbarButton.getAttribute('aria-controls')).hidden = true;
      activeTopbarButton.setAttribute('aria-expanded', 'false');
    }
    activeTopbarButton = button;
    if (button) {
      $(button.getAttribute('aria-controls')).hidden = false;
      button.setAttribute('aria-expanded', 'true');
    }
  }

  function sizeFormDialog(dialog) {
    var viewport = window.visualViewport;
    if (!viewport || !viewport.height) return;
    dialog.style.setProperty('--form-viewport-height', viewport.height + 'px');
    dialog.style.setProperty('--form-viewport-top', viewport.offsetTop + 'px');
  }

  function openFormDialog(dialog) {
    sizeFormDialog(dialog);
    dialog.showModal();
  }

  function bindFormDialog(dialog, closeButton, requestClose) {
    var startedOutside = false;
    if (window.visualViewport) {
      function resizeOpenDialog() { if (dialog.open) sizeFormDialog(dialog); }
      window.visualViewport.addEventListener('resize', resizeOpenDialog);
      window.visualViewport.addEventListener('scroll', resizeOpenDialog);
    }
    function isBackdrop(event) {
      if (event.target !== dialog) return false;
      var bounds = dialog.getBoundingClientRect();
      return event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom;
    }
    closeButton.addEventListener('click', requestClose);
    dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      requestClose();
    });
    dialog.addEventListener('pointerdown', function (event) { startedOutside = isBackdrop(event); });
    dialog.addEventListener('click', function (event) {
      if (startedOutside && isBackdrop(event)) requestClose();
      startedOutside = false;
    });
    dialog.addEventListener('close', function () { document.body.classList.remove('no-scroll'); });
  }

  function init() {
    $('guest-list-sort').addEventListener('change', function (event) {
      var order = event.currentTarget.value.split(':');
      guestSort = order[0];
      guestSortDirection = Number(order[1]);
      renderList();
    });
    var invitationDialog = $('invitation-dialog');
    $('new-invitation').hidden = !API.createInvitation;
    $('new-invitation').addEventListener('click', function () { openInvitationForm(); });
    $('invitation-form').elements.deadline.addEventListener('change', function () {
      setInvitationDeadlineBounds(data.invitationDeadlineBounds);
    });
    $('invitation-add-guest').addEventListener('click', function () {
      var name = addInvitationGuest();
      if (name) name.focus();
    });
    $('invitation-form').addEventListener('submit', createInvitation);
    $('invitation-keep').addEventListener('click', function () {
      setInvitationDiscard(false);
      $('invitation-close').focus();
    });
    $('invitation-discard-confirm').addEventListener('click', discardInvitation);
    bindFormDialog(invitationDialog, $('invitation-close'), closeInvitationForm);
    bindFormDialog($('edit-name-dialog'), $('edit-name-close'), closeNameEdit);
    $('edit-name-form').addEventListener('submit', saveGuestName);
    $('invitation-copy').addEventListener('click', async function () {
      var input = $('invitation-link');
      try {
        await navigator.clipboard.writeText(input.value);
        $('invitation-status').textContent = 'Invitation link copied.';
      } catch (error) {
        input.select();
        $('invitation-status').textContent = 'Select and copy the invitation link.';
      }
    });
    ['notifications-open', 'settings-open', 'profile-open'].forEach(function (id) {
      var button = $(id);
      button.addEventListener('click', function () {
        setTopbarPanel(activeTopbarButton === button ? null : button);
        if (activeTopbarButton === button && id === 'notifications-open') loadNotifications();
      });
    });
    document.addEventListener('click', function (event) {
      if (activeTopbarButton && !activeTopbarButton.contains(event.target) &&
          !$(activeTopbarButton.getAttribute('aria-controls')).contains(event.target)) setTopbarPanel(null);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && activeTopbarButton) {
        var button = activeTopbarButton;
        setTopbarPanel(null);
        button.focus();
      }
    });
    $('notifications-read').addEventListener('click', function () { markNotificationsRead(notificationState.items); });
    $('notifications-retry').addEventListener('click', loadNotifications);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) loadNotifications(); });
    setInterval(function () { if (!document.hidden) loadNotifications(); }, 60000);
    $('push-switch').addEventListener('click', function (event) {
      changePush(event.currentTarget.getAttribute('aria-checked') !== 'true');
    });
    seating = window.createSeatingPlanner(API, token, el);
    $('signout').addEventListener('click', signOut);
    $('refresh').addEventListener('click', function () {
      if (view === 'seating') { seating.reload(); return; }
      fetchData(token(), true);
      if (view === 'activity') loadActivity(true);
    });
    document.querySelectorAll('.view-btn').forEach(function (b) { b.addEventListener('click', function () { showView(b.getAttribute('data-view')); }); });
    document.querySelectorAll('.feed-chip').forEach(function (c) {
      c.addEventListener('click', function () {
        feedFilter = c.getAttribute('data-feed');
        document.querySelectorAll('.feed-chip').forEach(function (x) { x.classList.toggle('is-on', x === c); });
        if (activity) renderFeed();
      });
    });
    $('feed-search').addEventListener('input', function (e) { feedQuery = e.target.value.trim(); if (activity) renderFeed(); });
    ['feed-date', 'feed-date-from', 'feed-date-to'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        $('feed-date-range').hidden = $('feed-date').value !== 'custom';
        if (activity) renderFeed();
      });
    });
    $('history-close').addEventListener('click', closeHistory);
    $('history').addEventListener('click', function (e) { if (e.target === $('history')) closeHistory(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('history').hidden) closeHistory(); });
    $('csv').addEventListener('click', csv);
    $('search').addEventListener('input', function (e) { query = e.target.value.trim(); renderList(); });
    $('invite-category').addEventListener('change', renderList);
    $('invite-sent-filter').addEventListener('change', renderList);
    document.querySelectorAll('[data-layout]').forEach(function (button) {
      button.addEventListener('click', function () { setLayout(button.dataset.layout); renderList(); });
    });
    document.querySelectorAll('.chip[data-filter]').forEach(function (c) { c.addEventListener('click', function () { setFilter(c.getAttribute('data-filter')); }); });

    if (API.isDemo) {
      $('remember-signin').parentElement.hidden = true;
      $('signin-help').textContent = 'Demo mode: sample data, no Google account needed. Add your Apps Script URL and Google client ID in config.js to go live.';
      var b = $('demo-signin'); b.hidden = false;
      b.addEventListener('click', function () { fetchData('demo'); });
      return;
    }
    var saved = '';
    try { saved = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}
    try { if (!saved) saved = localStorage.getItem(REMEMBER_KEY) || ''; } catch (e) {}
    setupGoogle();
    if (saved) fetchData(saved);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
