/* Reception layout coordinates share the floor plan’s 1122 × 1402 view box. */
window.createSeatingPlanner = function (api, token, el) {
  var byId = function (id) { return document.getElementById('seating-' + id); };
  var map = byId('map'), roster = byId('guests'), picker = byId('picker');
  var save = byId('save'), remove = byId('remove'), search = byId('search');
  var exportButton = byId('export');
  var unseatedTab = byId('unseated'), seatedTab = byId('seated'), showSeated = false;
  var scroll = map.parentElement, zoom = 1, landscape = false;
  var pan = null;
  var pinch = null;
  var seatTap = null;
  var zoomOut = byId('zoom-out'), zoomIn = byId('zoom-in'), fit = byId('fit');
  var portraitButton = byId('portrait'), landscapeButton = byId('landscape');
  var portraitWidth = 1122, portraitHeight = 1402;
  var guests = new Map(), seats = new Map(), assignments = {};
  var tablePicker = byId('table-picker'), tableList = byId('table-seats');
  var tablePanel = byId('table-panel'), floorView = byId('floor-view'), tableView = byId('table-view');
  var tableSeats = new Map();
  var revision = '', selected = '', dragging = '', request = 0, loaded = false, busy = false, dirty = false;
  var saveTimer, saveFailed = false, conflicted = false, draftStored = false;
  var saving = false, editVersion = 0;

  function editingBlocked() { return (busy && !saving) || conflicted; }
  var tables = [
    ['VIP1', 'VIP 1', 365, 274, 78], ['VIP2', 'VIP 2', 717, 274, 77],
    ['VIP3', 'VIP 3', 719, 650], ['T1', 'Table 1', 131, 494], ['T2', 'Table 2', 359, 649],
    ['T3', 'Table 3', 151, 838], ['T4', 'Table 4', 360, 1013], ['T5', 'Table 5', 953, 494],
    ['T6', 'Table 6', 929, 838], ['T7', 'Table 7', 720, 1013],
    ['BL', 'Buffer left', 173, 1227], ['BR', 'Buffer right', 912, 1227]
  ];

  function status(message) { byId('status').textContent = message; }
  function seatOf(id) {
    return Object.keys(assignments).find(function (seat) { return assignments[seat] === id; });
  }
  function assign(id, seat) {
    if (editingBlocked() || !guests.has(id) || !seats.has(seat)) return;
    if (!canSit(id, seat)) {
      status('The two chairs at the couple’s table are reserved for the couple.');
      return;
    }
    if (assignments[seat] === id) return;
    if (assignments[seat]) {
      status('That seat is occupied. Choose an open seat or unseat its guest first.');
      return;
    }
    var former = seatOf(id);
    if (former) delete assignments[former];
    assignments[seat] = id;
    selected = id;
    dirty = true;
    scheduleSave();
    render();
  }

  function canSit(id, seat) {
    return seat.startsWith('COUPLE-') === !!guests.get(id)?.couple;
  }

  function swap(id, target) {
    var source = seatOf(id), other = assignments[target];
    if (editingBlocked() || !guests.has(id) || !other || source === target) return;
    if (!canSit(id, target) || (source && !canSit(other, source))) {
      status('The two chairs at the couple’s table are reserved for the couple.');
      return;
    }
    if (source) assignments[source] = other;
    assignments[target] = id;
    selected = id;
    dirty = true;
    scheduleSave();
    render();
  }

  var svg = map.querySelector('.seating-layout');
  var drawing = svg.querySelector('.seating-drawing');
  function draw(tag, attrs, label) {
    var element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach(function (key) { element.setAttribute(key, attrs[key]); });
    if (label) element.textContent = label;
    drawing.appendChild(element);
  }
  tables.forEach(function (table) {
    var x = table[2], y = table[3];
    if (table[4]) {
      draw('rect', { class: 'seating-table', x: x - 55, y: y - 27, width: 110, height: 233, rx: 5 });
      y += 89;
    } else {
      draw('circle', { class: 'seating-table', cx: x, cy: y, r: 59 });
    }
    var label = table[0].startsWith('T') ? table[0].slice(1) : table[1].split(' ')[0] === 'Buffer' ? 'Buffer' : table[1];
    draw('text', { x: x, y: y }, label);
  });

  tables.concat([['COUPLE', 'Couple’s table']]).forEach(function (table) {
    var couple = table[0] === 'COUPLE';
    var options = el('optgroup', { label: table[1] });
    picker.appendChild(options);
    var tableOption = el('option', { value: table[0], text: table[1] });
    tablePicker.appendChild(tableOption);
    var group = { name: table[1], option: tableOption, seats: [] };
    tableSeats.set(table[0], group);
    for (let i = 0; i < (couple ? 2 : 10); i++) {
      let id = table[0] + '-' + (i + 1);
      var angle = i * Math.PI / 5;
      var x = couple ? 784 + i * 41 : table[2] + (table[4] ? (i < 5 ? -table[4] : table[4]) : 81 * Math.sin(angle));
      var y = couple ? 138 + i * 4 : table[3] + (table[4] ? (i % 5) * 46 : -82 * Math.cos(angle));
      var label = table[1] + ', seat ' + (i + 1);
      var button = el('button', {
        type: 'button', class: 'seating-chair',
        onclick: function (event) {
          var previousTap = seatTap;
          seatTap = null;
          if (assignments[id]) {
            var now = performance.now();
            if (event.detail > 0 && previousTap && previousTap.seat === id && now - previousTap.time <= 500) {
              swap(previousTap.selected, id);
              return;
            }
            var previousGuest = selected;
            selectGuest(assignments[id]);
            if (event.detail > 0) seatTap = { seat: id, time: now, selected: previousGuest };
          } else if (selected) assign(selected, id);
          else status('Select a confirmed guest first.');
        },
        ondragstart: function (event) {
          if (editingBlocked() || !assignments[id]) { event.preventDefault(); return; }
          dragging = assignments[id];
          event.dataTransfer.setData('application/x-wedding-guest', 'guest');
          event.dataTransfer.effectAllowed = 'move';
          selectGuest(dragging);
        },
        ondragend: function () { dragging = ''; },
        ondragover: function (e) {
          var other = assignments[id], source = seatOf(dragging);
          if (dragging && !editingBlocked() && canSit(dragging, id) &&
              (!other || !source || (source !== id && canSit(other, source)))) e.preventDefault();
        },
        ondrop: function (e) {
          e.preventDefault();
          var guest = dragging;
          dragging = '';
          if (guest && assignments[id]) swap(guest, id);
          else if (guest) assign(guest, id);
        }
      });
      var rotation = couple ? 8 : table[4] ? 0 : i * 36;
      map.appendChild(button);
      var option = el('option', { value: id, text: 'Seat ' + (i + 1) });
      options.appendChild(option);
      seats.set(id, { button: button, label: label, table: table[1], option: option, x: x, y: y, rotation: rotation });
      group.seats.push(id);
    }
  });

  function resizePlan() {
    var width = landscape ? portraitHeight : portraitWidth;
    var height = landscape ? portraitWidth : portraitHeight;
    var availableWidth = scroll.getBoundingClientRect().width - 2;
    var availableHeight = parseFloat(getComputedStyle(scroll).maxHeight) - 2;
    if (availableWidth <= 0 || availableHeight <= 0) return;
    var fittedWidth = Math.min(availableWidth, availableHeight * width / height);
    map.style.width = Math.floor(fittedWidth * zoom) + 'px';
    scroll.classList.toggle('can-pan', scroll.scrollWidth > scroll.clientWidth || scroll.scrollHeight > scroll.clientHeight);
  }

  function orientPlan(next) {
    landscape = next;
    svg.setAttribute('viewBox', landscape ? '0 0 1402 1122' : '0 0 1122 1402');
    drawing.setAttribute('transform', landscape ? 'translate(1402 0) rotate(90)' : '');
    drawing.querySelectorAll('text').forEach(function (label) {
      var center = label.getAttribute('x') + ' ' + label.getAttribute('y');
      var offset = label.dataset.landscapeOffset;
      var shift = offset ? 'translate(' + offset + ') ' : '';
      label.setAttribute('transform', landscape ? shift + 'rotate(-90 ' + center + ')' : '');
    });
    map.style.setProperty('--chair-width', landscape ? (3.5 * portraitWidth / portraitHeight) + '%' : '3.5%');
    seats.forEach(function (seat) {
      var x = landscape ? (portraitHeight - seat.y) / portraitHeight : seat.x / portraitWidth;
      var y = landscape ? seat.x / portraitWidth : seat.y / portraitHeight;
      seat.button.style.left = x * 100 + '%';
      seat.button.style.top = y * 100 + '%';
      seat.button.style.setProperty('--chair-angle', (seat.rotation + (landscape ? 90 : 0)) + 'deg');
    });
    portraitButton.classList.toggle('is-on', !landscape);
    landscapeButton.classList.toggle('is-on', landscape);
    portraitButton.setAttribute('aria-pressed', String(!landscape));
    landscapeButton.setAttribute('aria-pressed', String(landscape));
    changeZoom(1);
  }

  function changeZoom(next) {
    zoom = Math.min(4, Math.max(0.5, next));
    resizePlan();
    fit.setAttribute('aria-pressed', String(zoom === 1));
    zoomOut.disabled = zoom <= 0.5;
    zoomIn.disabled = zoom >= 4;
  }

  function setTableView(showTable) {
    tablePanel.hidden = !showTable;
    scroll.hidden = byId('map-controls').hidden = byId('map-legend').hidden = showTable;
    [[floorView, !showTable], [tableView, showTable]].forEach(function (entry) {
      entry[0].classList.toggle('is-on', entry[1]);
      entry[0].setAttribute('aria-pressed', String(entry[1]));
    });
    if (showTable) renderTableSeats();
    else resizePlan();
  }

  function renderTableSeats() {
    tableSeats.forEach(function (table) {
      var count = table.seats.filter(function (id) { return guests.has(assignments[id]); }).length;
      table.option.textContent = table.name + ' · ' + count + ' of ' + table.seats.length + ' seated';
    });
    if (tablePanel.hidden) return;
    var table = tableSeats.get(tablePicker.value);
    var focused = tableList.contains(document.activeElement) ? document.activeElement.dataset.seatAction : null;
    tableList.replaceChildren(...table.seats.map(function (id, index) {
      var guest = guests.get(assignments[id]);
      var label = 'Seat ' + (index + 1) + ' · ' + (guest ? guest.name : 'Open seat');
      var seatButton = el('button', { type: 'button', class: 'btn btn-ghost', text: label,
        'data-seat-action': id, disabled: busy && !saving || (!guest && editingBlocked()),
        'aria-pressed': guest ? String(guest.id === selected) : null,
        onclick: function () {
          if (guest) selectGuest(guest.id);
          else if (selected) assign(selected, id);
          else status('Select a confirmed guest first.');
        } });
      var canSwap = guest && selected && guest.id !== selected && !editingBlocked() && canSit(selected, id) &&
        (!seatOf(selected) || canSit(guest.id, seatOf(selected)));
      return el('li', {}, [seatButton, canSwap ? el('button', { type: 'button', class: 'btn btn-ghost',
        text: 'Swap with selected', 'aria-label': 'Swap selected guest with ' + guest.name,
        'data-seat-action': id + '-swap', onclick: function () { swap(selected, id); } }) : null]);
    }));
    if (focused) {
      var next = Array.from(tableList.querySelectorAll('button')).find(function (button) {
        return button.dataset.seatAction === focused || button.dataset.seatAction === focused.replace(/-swap$/, '');
      });
      if (next) next.focus({ preventScroll: true });
    }
  }

  function showTableOnPlan() {
    var table = tableSeats.get(tablePicker.value);
    setTableView(false);
    changeZoom(Math.max(zoom, 2.25));
    seats.forEach(function (seat, id) { seat.button.classList.toggle('is-table-highlighted', table.seats.includes(id)); });
    var frame = scroll.getBoundingClientRect();
    var markers = table.seats.map(function (id) { return seats.get(id).button.getBoundingClientRect(); });
    var center = markers.reduce(function (point, rect) {
      return [point[0] + rect.left + rect.width / 2, point[1] + rect.top + rect.height / 2];
    }, [0, 0]).map(function (sum) { return sum / markers.length; });
    scroll.scrollLeft += center[0] - frame.left - scroll.clientWidth / 2;
    scroll.scrollTop += center[1] - frame.top - scroll.clientHeight / 2;
    scroll.focus({ preventScroll: true });
    scroll.scrollIntoView({ block: 'nearest' });
  }

  floorView.addEventListener('click', function () { setTableView(false); });
  tableView.addEventListener('click', function () { setTableView(true); });
  tablePicker.addEventListener('change', renderTableSeats);
  byId('show-table').addEventListener('click', showTableOnPlan);

  portraitButton.addEventListener('click', function () { orientPlan(false); });
  landscapeButton.addEventListener('click', function () { orientPlan(true); });
  zoomOut.addEventListener('click', function () { changeZoom(zoom / 1.25); });
  zoomIn.addEventListener('click', function () { changeZoom(zoom * 1.25); });
  fit.addEventListener('click', function () { changeZoom(1); });
  orientPlan(window.matchMedia('(min-width: 900px)').matches);
  if (window.ResizeObserver) new ResizeObserver(resizePlan).observe(scroll.parentElement);
  window.addEventListener('resize', resizePlan);

  function pinchPoint(touches) {
    var first = touches[0], second = touches[1];
    return {
      x: (first.clientX + second.clientX) / 2,
      y: (first.clientY + second.clientY) / 2,
      distance: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)
    };
  }

  scroll.addEventListener('touchstart', function (event) {
    if (event.touches.length !== 2 || event.targetTouches.length !== 2) {
      pinch = null;
      return;
    }
    var point = pinchPoint(event.touches), bounds = map.getBoundingClientRect();
    if (!point.distance || !bounds.width || !bounds.height) return;
    event.preventDefault();
    pinch = { distance: point.distance, zoom: zoom,
      x: (point.x - bounds.left) / bounds.width, y: (point.y - bounds.top) / bounds.height };
  }, { passive: false });

  scroll.addEventListener('touchmove', function (event) {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    var point = pinchPoint(event.touches);
    changeZoom(pinch.zoom * point.distance / pinch.distance);
    var bounds = map.getBoundingClientRect();
    scroll.scrollLeft += bounds.left + pinch.x * bounds.width - point.x;
    scroll.scrollTop += bounds.top + pinch.y * bounds.height - point.y;
  }, { passive: false });

  scroll.addEventListener('touchend', function () { pinch = null; });
  scroll.addEventListener('touchcancel', function () { pinch = null; });

  scroll.addEventListener('pointerdown', function (event) {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !scroll.classList.contains('can-pan') ||
        !map.contains(event.target) || event.target.closest('.seating-chair')) return;
    event.preventDefault();
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
    scroll.setPointerCapture(event.pointerId);
    scroll.classList.add('is-panning');
  });
  scroll.addEventListener('pointermove', function (event) {
    if (!pan || event.pointerId !== pan.id) return;
    scroll.scrollLeft = pan.left + pan.x - event.clientX;
    scroll.scrollTop = pan.top + pan.y - event.clientY;
  });
  scroll.addEventListener('lostpointercapture', function (event) {
    if (!pan || event.pointerId !== pan.id) return;
    pan = null;
    scroll.classList.remove('is-panning');
  });

  function selectGuest(id) {
    if (busy && !saving) return;
    seatTap = null;
    selected = id;
    if (!dirty) status(guests.get(id).name + ' selected. Choose an open seat.');
    renderControls();
    roster.querySelectorAll('[data-guest]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.guest === selected));
    });
  }

  function renderRoster() {
    var focused = document.activeElement && document.activeElement.dataset.guest;
    var query = search.value.trim().toLowerCase();
    var list = Array.from(guests.values()).filter(function (guest) {
      var seat = seatOf(guest.id);
      if (Boolean(seat) !== showSeated) return false;
      return [guest.name, guest.party, seat ? seats.get(seat).label : ''].join(' ').toLowerCase().includes(query);
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    roster.replaceChildren();
    list.forEach(function (guest) {
      var seat = seatOf(guest.id);
      var button = el('button', {
        type: 'button', class: 'seating-guest', 'data-guest': guest.id, 'aria-pressed': String(guest.id === selected),
        draggable: 'true', disabled: busy && !saving,
        onclick: function () { selectGuest(guest.id); },
        ondragstart: function (e) {
          if (editingBlocked()) { e.preventDefault(); return; }
          dragging = guest.id;
          e.dataTransfer.setData('application/x-wedding-guest', 'guest');
          e.dataTransfer.effectAllowed = 'move';
          selectGuest(guest.id);
        },
        ondragend: function () { dragging = ''; }
      }, [
        el('strong', { text: guest.name }),
        el('span', { text: guest.party + (seat ? ' · ' + seats.get(seat).label : '') })
      ]);
      roster.appendChild(button);
      if (focused === guest.id) button.focus({ preventScroll: true });
    });
    if (!list.length) roster.appendChild(el('p', { class: 'meta', text: query ? 'No matching guests.' :
      showSeated ? 'No guests are seated yet.' : guests.size ? 'Everyone has a seat.' : 'No confirmed guests yet.' }));
    if (focused && !list.some(function (guest) { return guest.id === focused; })) {
      (showSeated ? seatedTab : unseatedTab).focus({ preventScroll: true });
    }
  }

  function setRosterView(seated) {
    showSeated = seated;
    renderRoster();
    roster.scrollTop = 0;
    renderControls();
  }

  unseatedTab.addEventListener('click', function () { setRosterView(false); });
  seatedTab.addEventListener('click', function () { setRosterView(true); });

  function renderControls() {
    seats.forEach(function (seat, id) {
      var guest = guests.get(assignments[id]);
      var label = seat.label + (guest ? ' · ' + guest.name : ' · Open');
      seat.button.title = label;
      seat.button.setAttribute('aria-label', label);
      seat.button.textContent = guest ? guest.name.trim().split(/\s+/).slice(0, 2).map(function (name) {
        return name.charAt(0).toUpperCase();
      }).join('') : '';
      seat.button.classList.toggle('is-occupied', !!guest);
      seat.button.draggable = !!guest;
      seat.button.classList.toggle('is-selected', !!guest && guest.id === selected);
      seat.button.disabled = busy && !saving;
      seat.option.disabled = !!guest || !canSit(selected, id);
    });
    picker.disabled = editingBlocked() || !selected;
    remove.disabled = editingBlocked() || !selected || !seatOf(selected);
    save.hidden = !saveFailed || !dirty || conflicted;
    save.disabled = busy || save.hidden;
    exportButton.disabled = busy || !loaded || dirty;
    exportButton.title = dirty ? 'Save the seating plan before exporting' : '';
    var assigned = Object.keys(assignments).length;
    unseatedTab.querySelector('span').textContent = guests.size - assigned;
    seatedTab.querySelector('span').textContent = assigned;
    unseatedTab.classList.toggle('is-on', !showSeated);
    seatedTab.classList.toggle('is-on', showSeated);
    unseatedTab.setAttribute('aria-pressed', String(!showSeated));
    seatedTab.setAttribute('aria-pressed', String(showSeated));
    search.placeholder = showSeated ? 'Search seated guests' : 'Search unseated guests';
    var selection = byId('selection'), guest = guests.get(selected);
    selection.hidden = !guest;
    var selectedSeat = guest && seats.get(seatOf(selected));
    selection.textContent = guest ? 'Selected: ' + guest.name +
      (selectedSeat ? ' · ' + selectedSeat.label : '') +
      (guest.party && guest.party !== guest.name ? ' · ' + guest.party : '') : '';
    byId('count').textContent = (guests.size - assigned) + ' unseated · ' + assigned + ' seated · ' + (seats.size - assigned) + ' open seats';
    renderTableSeats();
  }

  function render() { renderControls(); renderRoster(); }
  function draftKey() {
    return 'wedding-seating-draft:' + document.getElementById('who-email').textContent;
  }
  function storeDraft() {
    var plan = { revision: revision, assignments: assignments };
    draftStored = false;
    try { localStorage.setItem(draftKey(), JSON.stringify(plan)); draftStored = true; } catch (e) {}
  }
  function scheduleSave() {
    editVersion++;
    clearTimeout(saveTimer);
    storeDraft();
    saveFailed = false;
    if (saving) return;
    status(draftStored ? 'Draft saved on this device. Autosave pending…' : 'Autosave pending…');
    saveTimer = setTimeout(saveNow, 750);
  }
  function saveNow() {
    if (dirty && !conflicted) sync({ revision: revision, assignments: { ...assignments } });
  }
  function sync(plan) {
    if (busy) return;
    clearTimeout(saveTimer);
    var key = draftKey();
    var restored = false;
    var saveAgain = false;
    var submittedVersion = editVersion;
    var attempt = ++request;
    busy = true;
    saving = !!plan;
    if (saving) renderControls();
    else render();
    status(plan ? 'Saving seating plan…' : 'Loading seating plan…');
    api.seating(token(), plan).then(function (res) {
      if (attempt !== request) return;
      if (!res.ok) {
        saveFailed = !!plan;
        conflicted = res.error === 'seating_conflict' || res.error === 'seating_guest_changed';
        var messages = {
          unknown_action: 'Deploy the updated Apps Script to enable the seating plan.',
          seating_conflict: 'Another admin saved a newer plan. Your draft is still here. Use Refresh to load their plan before editing again.',
          seating_guest_changed: 'A guest’s RSVP or invitation changed. Use Refresh to reload confirmed guests.',
          seating_sheet_layout: 'The Seating Plan tab already contains other data. Rename that tab to keep it, then refresh.',
          token_expired: 'Your sign-in expired. Sign in again, then reload the plan.'
        };
        status(messages[res.error] || 'Couldn’t load or save the seating plan. Try again.');
        return;
      }
      if (plan && editVersion !== submittedVersion) {
        revision = res.revision;
        storeDraft();
        saveAgain = true;
        return;
      }
      guests = new Map(res.guests.map(function (guest) { return [guest.id, guest]; }));
      assignments = Object.fromEntries(Object.entries(res.assignments).filter(function (entry) {
        return seats.has(entry[0]) && guests.has(entry[1]);
      }));
      revision = res.revision;
      if (!guests.has(selected)) selected = '';
      dirty = false;
      saveFailed = conflicted = draftStored = false;
      var draft;
      try {
        if (plan && localStorage.getItem(key) === JSON.stringify(plan)) localStorage.removeItem(key);
        if (!plan) draft = JSON.parse(localStorage.getItem(key));
      } catch (e) {}
      if (draft && draft.assignments && typeof draft.revision === 'string') {
        var entries = Object.entries(draft.assignments);
        var alreadySaved = entries.length === Object.keys(assignments).length &&
          entries.every(function (entry) { return assignments[entry[0]] === entry[1]; });
        if (alreadySaved) {
          try { localStorage.removeItem(key); } catch (e) {}
        } else {
          var valid = entries.every(function (entry) { return seats.has(entry[0]) && guests.has(entry[1]) && canSit(entry[1], entry[0]); });
          if (valid) assignments = draft.assignments;
          dirty = draftStored = true;
          conflicted = !valid || draft.revision !== revision;
          restored = !conflicted;
        }
      }
      loaded = true;
      byId('editor').hidden = false;
      resizePlan();
      status(conflicted ? 'The shared plan or guest list changed. Your draft is saved on this device. Refresh to discard it and load the shared plan.' :
        dirty ? 'Restored your draft. Autosave pending…' : 'All changes saved.');
    }).catch(function () {
      if (attempt === request) {
        saveFailed = !!plan;
        status(plan ? 'Couldn’t confirm the save. Select Retry save.' : 'Couldn’t load the seating plan. Try Refresh.');
      }
    }).finally(function () {
      if (attempt !== request) return;
      busy = false;
      saving = false;
      if (dragging) renderControls();
      else render();
      if (saveAgain) saveNow();
      else if (restored) scheduleSave();
    });
  }

  save.addEventListener('click', saveNow);
  exportButton.addEventListener('click', function () {
    if (!loaded || busy || dirty) return;
    var rows = [];
    guests.forEach(function (guest) {
      if (guest.couple) return;
      var fullName = guest.name.trim().replace(/\s+/g, ' ');
      var parts = fullName.split(' ');
      var suffix = parts.length > 2 && /^(?:jr\.?|sr\.?|ii|iii|iv|v)$/i.test(parts[parts.length - 1]) ? parts.pop() : '';
      var lastName = guest.lastName ? guest.lastName.trim().replace(/\s+/g, ' ') : parts[parts.length - 1];
      var given = parts.join(' ');
      if (given.toLowerCase() === lastName.toLowerCase()) given = '';
      else if (given.toLowerCase().endsWith(' ' + lastName.toLowerCase())) given = given.slice(0, -lastName.length).trim();
      var display = lastName + (given ? ', ' + given : '') + (suffix ? ' ' + suffix : '');
      var seat = seats.get(seatOf(guest.id));
      rows.push({ lastName: lastName, name: display, table: seat ? seat.table : '' });
    });
    rows.sort(function (a, b) { return a.lastName.localeCompare(b.lastName) || a.name.localeCompare(b.name); });
    function csvCell(value) {
      if (/^[=+\-@]/.test(value)) value = "'" + value;
      return '"' + value.replace(/"/g, '""') + '"';
    }
    var csv = ['No.,Guest Name,Table'].concat(rows.map(function (row, index) {
      return [index + 1, csvCell(row.name), csvCell(row.table)].join(',');
    })).join('\r\n');
    var url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    var link = el('a', { href: url, download: 'registration-list.csv' });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });
  search.addEventListener('input', renderRoster);
  picker.addEventListener('change', function () {
    if (picker.value) assign(selected, picker.value);
    picker.value = '';
  });
  remove.addEventListener('click', function () {
    var seat = seatOf(selected);
    if (!seat || editingBlocked()) return;
    delete assignments[seat];
    dirty = true;
    scheduleSave();
    render();
  });
  window.addEventListener('beforeunload', function (event) {
    if (!dirty || draftStored) return;
    event.preventDefault();
    event.returnValue = '';
  });

  return {
    open: function () { if (!loaded || !dirty) sync(); },
    reload: function () {
      if (busy) return;
      if (dirty) {
        if (!window.confirm('Discard your unsaved seating changes and reload the shared plan?')) return;
        try { localStorage.removeItem(draftKey()); } catch (e) {}
      }
      sync();
    },
    reset: function () {
      request++;
      saving = false;
      clearTimeout(saveTimer);
      saveFailed = conflicted = draftStored = false;
      seatTap = null;
      guests.clear();
      assignments = {};
      selected = dragging = revision = search.value = '';
      showSeated = false;
      loaded = busy = dirty = false;
      byId('editor').hidden = true;
      status('');
      render();
    }
  };
};
