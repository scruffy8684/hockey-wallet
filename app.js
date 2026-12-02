(function () {
  var LINKS = {
    login: 'https://idboiseweb.myvscloud.com/webtrac/web/',
    buy: 'https://idboiseweb.myvscloud.com/webtrac/web/search.html?module=PST&type=IIW%20PU%20TICKETS,IIW%20PU%20TICKETS%20Goalie&display=calendar',
    detailBase: 'https://idahoiceworld.cityofboise.org/event?id='
  };
  var CACHE_KEY = 'phw.v1';
  var CONN_KEY = 'phw.conn.v1';
  var CONTACT_KEY = 'phw.contact.v1';
  var API_TIMEOUT_MS = 25000;
  var ACTIONS = { apiGetWallet: 'wallet', apiSync: 'sync', apiGetSchedule: 'schedule', apiSaveContact: 'saveContact' };
  var state = {
    tab: 'wallet',
    wallet: null,
    schedule: null,
    contact: { name: '', phone: '' },
    links: LINKS,
    error: '',
    scheduleError: '',
    loading: true,
    scheduleLoading: false,
    syncing: false,
    offline: false,
    needsSetup: false,
    index: 0,
    anchorMs: 0,
    anchorAt: 0,
    nowIso: '',
    gateZoom: false,
    unlinked: false
  };
  var toastTimer = 0;
  var wakeLock = null;

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function addDays(isoDate, days) {
    var p = isoDate.split('-');
    var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  }

  function ymd(iso) {
    var p = iso.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }

  function prettyTime(hhmm) {
    if (!hhmm) return '';
    var h = Number(hhmm.slice(0, 2));
    var m = hhmm.slice(3, 5);
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12;
    if (h12 === 0) h12 = 12;
    return h12 + ':' + m + ' ' + ap;
  }

  function prettyRange(start, end) {
    if (!start) return 'Time on the ticket';
    if (!end) return prettyTime(start);
    var sameHalf = Number(start.slice(0, 2)) < 12 === Number(end.slice(0, 2)) < 12;
    if (sameHalf) return prettyTime(start).replace(/ [AP]M$/, '') + '–' + prettyTime(end);
    return prettyTime(start) + ' – ' + prettyTime(end);
  }

  function dayName(iso) {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][ymd(iso).getDay()];
  }

  function monthDay(iso) {
    var d = ymd(iso);
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return months[d.getMonth()] + ' ' + d.getDate();
  }

  function noteNow(iso) {
    if (!iso) return;
    state.nowIso = iso;
    state.anchorMs = Date.parse(iso + 'Z');
    state.anchorAt = Date.now();
  }

  function wallNowIso() {
    var ms = state.anchorMs ? state.anchorMs + (Date.now() - state.anchorAt) : Date.now();
    return new Date(ms).toISOString().slice(0, 19);
  }

  function todayIso() {
    return (state.nowIso || wallNowIso()).slice(0, 10);
  }

  function isUpcoming(ticket) {
    if (!ticket.date) return ticket.type === 'pass';
    var end = ticket.date + 'T' + (ticket.end || ticket.start || '23:59') + ':00';
    return end > wallNowIso();
  }

  function splitTickets(tickets) {
    var upcoming = [];
    var past = [];
    (tickets || []).forEach(function (ticket) {
      (isUpcoming(ticket) ? upcoming : past).push(ticket);
    });
    upcoming.sort(function (a, b) {
      if (!a.date && b.date) return 1;
      if (a.date && !b.date) return -1;
      return (a.date + a.start).localeCompare(b.date + b.start);
    });
    past.sort(function (a, b) {
      return (b.date + b.start).localeCompare(a.date + a.start);
    });
    return { upcoming: upcoming, past: past };
  }

  function startsIn(ticket) {
    if (!ticket.date || !ticket.start) return '';
    var target = Date.parse(ticket.date + 'T' + ticket.start + ':00Z');
    var diff = target - (state.anchorMs + (Date.now() - state.anchorAt));
    if (isNaN(diff)) return '';
    if (diff < 0) return 'On the ice now';
    var mins = Math.round(diff / 60000);
    if (mins < 90) return 'Starts in ' + Math.max(1, mins) + ' min';
    var hours = Math.round(mins / 60);
    if (hours < 36) return 'Starts in ' + hours + ' hr';
    return 'In ' + Math.round(hours / 24) + ' days';
  }

  function whenLabel(date) {
    var today = todayIso();
    if (date === today) return 'Today';
    if (date === addDays(today, 1)) return 'Tomorrow';
    return dayName(date);
  }

  function typeLabel(type) {
    if (type === 'goalie') return 'Goalie';
    if (type === 'skater') return 'Skater';
    if (type === 'pass') return 'Punch pass';
    return 'Ticket';
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeCache() {
    var payload = {
      wallet: slim(state.wallet),
      schedule: state.schedule,
      savedAt: Date.now(),
      nowIso: state.nowIso
    };
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    } catch (e) {
      if (payload.wallet && payload.wallet.tickets) {
        payload.wallet.tickets = payload.wallet.tickets.slice(0, 2);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(payload)); } catch (again) {}
      }
    }
  }

  function slim(wallet) {
    if (!wallet) return null;
    var copy = JSON.parse(JSON.stringify(wallet));
    if (copy.tickets && copy.tickets.length > 4) {
      copy.tickets = copy.tickets.filter(function (ticket, idx) {
        return isUpcoming(ticket) || idx < 2;
      });
    }
    return copy;
  }

  function toast(message) {
    var el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2400);
  }

  // ---- Connection to the Apps Script API (URL + key live only on this phone) ----
  function readConn() {
    try {
      var c = JSON.parse(localStorage.getItem(CONN_KEY) || 'null');
      return c && c.u && c.k ? c : null;
    } catch (e) { return null; }
  }

  function validExecUrl(u) {
    return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s#]*$/.test(u);
  }

  function saveConn(u, k) {
    u = String(u || '').trim();
    k = String(k || '').trim();
    if (!validExecUrl(u) || k.length < 20) return false;
    localStorage.setItem(CONN_KEY, JSON.stringify({ u: u, k: k, at: Date.now() }));
    state.unlinked = false;
    return true;
  }

  // Setup link: https://scruffy8684.github.io/hockey-wallet/#u=<exec url>&k=<key>
  // The fragment never leaves the phone; it is stored and then wiped from the address bar.
  function takeSetupFragment() {
    var hash = location.hash || '';
    if (hash.indexOf('k=') === -1 || hash.indexOf('u=') === -1) return null;
    var params = {};
    hash.replace(/^#/, '').split('&').forEach(function (part) {
      var i = part.indexOf('=');
      if (i > 0) {
        try { params[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1)); } catch (e) {}
      }
    });
    var ok = saveConn(params.u, params.k);
    history.replaceState(null, '', location.pathname + location.search);
    return ok;
  }

  function call(name, args, ok, fail) {
    var conn = readConn();
    if (!conn) {
      state.unlinked = true;
      fail(new Error('This phone is not linked yet.'));
      return;
    }
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, API_TIMEOUT_MS);
    fetch(conn.u, {
      method: 'POST',
      // text/plain keeps this a CORS "simple request" (no preflight Apps Script cannot answer).
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ k: conn.k, action: ACTIONS[name] || name, args: args || [] }),
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('The script answered ' + res.status + '.');
      return res.json();
    }).then(function (data) {
      clearTimeout(timer);
      if (data && data.code === 'BAD_KEY') state.unlinked = true;
      ok(data);
    }).catch(function (err) {
      clearTimeout(timer);
      fail(err || new Error('The script did not answer.'));
    });
  }

  // ---- Contact info: kept on this phone too, so copy buttons work offline ----
  function readLocalContact() {
    try { return JSON.parse(localStorage.getItem(CONTACT_KEY) || 'null'); } catch (e) { return null; }
  }

  function pickContact(server) {
    var local = readLocalContact();
    if (local && (local.name || local.phone)) return local;
    return server && (server.name || server.phone) ? server : { name: '', phone: '' };
  }

  // ---- Code 128 (same encoding as Code.gs code128Svg_), fallback when a ticket has no image ----
  var C128 = ["11011001100","11001101100","11001100110","10010011000","10010001100","10001001100","10011001000","10011000100","10001100100","11001001000","11001000100","11000100100","10110011100","10011011100","10011001110","10111001100","10011101100","10011100110","11001110010","11001011100","11001001110","11011100100","11001110100","11101101110","11101001100","11100101100","11100100110","11101100100","11100110100","11100110010","11011011000","11011000110","11000110110","10100011000","10001011000","10001000110","10110001000","10001101000","10001100010","11010001000","11000101000","11000100010","10110111000","10110001110","10001101110","10111011000","10111000110","10001110110","11101110110","11010001110","11000101110","11011101000","11011100010","11011101110","11101011000","11101000110","11100010110","11101101000","11101100010","11100011010","11101111010","11001000010","11110001010","10100110000","10100001100","10010110000","10010000110","10000101100","10000100110","10110010000","10110000100","10011010000","10011000010","10000110100","10000110010","11000010010","11001010000","11110111010","11000010100","10001111010","10100111100","10010111100","10010011110","10111100100","10011110100","10011110010","11110100100","11110010100","11110010010","11011011110","11011110110","11110110110","10101111000","10100011110","10001011110","10111101000","10111100010","11110101000","11110100010","10111011110","10111101110","11101011110","11110101110","11010000100","11010010000","11010011100"];
  var C128_STOP = '1100011101011';

  function code128DataUri(text) {
    text = String(text || '').trim();
    if (!text || /[^\x20-\x7e]/.test(text)) return '';
    var vals = [];
    var m = /^([^0-9]*)([0-9]+)$/.exec(text);
    var prefix = text, digits = '';
    if (m && m[2].length >= 4) {
      prefix = m[1]; digits = m[2];
      if (digits.length % 2) { prefix += digits.charAt(0); digits = digits.slice(1); }
    }
    var start = prefix ? 104 : 105;
    for (var i = 0; i < prefix.length; i++) vals.push(prefix.charCodeAt(i) - 32);
    if (digits) {
      if (prefix) vals.push(99);
      for (var j = 0; j < digits.length; j += 2) vals.push(parseInt(digits.substr(j, 2), 10));
    }
    var sum = start;
    for (var k = 0; k < vals.length; k++) sum += vals[k] * (k + 1);
    var bits = C128[start];
    for (var n = 0; n < vals.length; n++) bits += C128[vals[n]];
    bits += C128[sum % 103] + C128_STOP;
    var quiet = 12, h = 60, w = bits.length + quiet * 2, rects = '';
    for (var x = 0; x < bits.length; x++) {
      if (bits.charAt(x) !== '1') continue;
      var run = 1;
      while (bits.charAt(x + run) === '1') run++;
      rects += '<rect x="' + (x + quiet) + '" y="4" width="' + run + '" height="' + h + '"/>';
      x += run - 1;
    }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + (h + 20) + '" shape-rendering="crispEdges">' +
      '<rect width="100%" height="100%" fill="#fff"/><g fill="#000">' + rects + '</g>' +
      '<text x="' + (w / 2) + '" y="' + (h + 16) + '" font-family="monospace" font-size="10" text-anchor="middle" fill="#000">' + esc(text) + '</text></svg>';
    return 'data:image/svg+xml;base64,' + btoa(svg);
  }

  function fillBarcodes(wallet) {
    if (!wallet || !wallet.tickets) return wallet;
    wallet.tickets.forEach(function (t) {
      if (!t.image && t.ticketNumber) t.image = code128DataUri(t.ticketNumber);
    });
    return wallet;
  }

  function applyWallet(data) {
    state.wallet = fillBarcodes(data);
    state.contact = pickContact(data.contact);
    if (data.links) state.links = Object.assign({}, LINKS, data.links);
    if (data.now) noteNow(data.now);
    state.needsSetup = false;
    state.error = data.lastSyncError || '';
    var groups = splitTickets(data.tickets);
    if (state.index >= groups.upcoming.length) state.index = 0;
    writeCache();
  }

  function loadWallet() {
    call('apiGetWallet', [], function (data) {
      state.loading = false;
      state.offline = false;
      if (!data || data.ok === false) {
        state.needsSetup = data && data.code === 'NEEDS_SETUP';
        state.error = (data && data.error) || 'Could not load the wallet.';
        if (data && data.contact) state.contact = pickContact(data.contact);
        if (data && data.now) noteNow(data.now);
        render();
        return;
      }
      applyWallet(data);
      render();
      if (/autogate=1/.test(location.search)) openGate();
    }, function () {
      state.loading = false;
      if (state.unlinked) { render(); return; }
      if (!state.wallet) state.error = 'Could not reach the wallet. If you have loaded it before, the saved ticket will show here.';
      else {
        state.offline = true;
        toast('Showing the ticket saved on this phone');
      }
      render();
    });
  }

  function loadSchedule() {
    state.scheduleLoading = !state.schedule;
    call('apiGetSchedule', [], function (data) {
      state.scheduleLoading = false;
      if (!data || data.ok === false) {
        state.scheduleError = (data && data.error) || 'Schedule did not load.';
        if (data && data.links) state.links = Object.assign({}, LINKS, data.links);
        if (data && data.sessions) state.schedule = data;
      } else {
        state.schedule = data;
        state.scheduleError = '';
        if (data.links) state.links = Object.assign({}, LINKS, data.links);
        if (data.now) noteNow(data.now);
        writeCache();
      }
      if (state.tab === 'buy') render();
    }, function () {
      state.scheduleLoading = false;
      if (!state.schedule) state.scheduleError = 'Schedule did not load. WebTrac is still one tap away.';
      if (state.tab === 'buy') render();
    });
  }

  function syncNow() {
    if (state.syncing) return;
    state.syncing = true;
    render();
    call('apiSync', [], function (data) {
      state.syncing = false;
      state.loading = false;
      if (!data || data.ok === false) {
        state.needsSetup = data && data.code === 'NEEDS_SETUP';
        toast((data && data.error) || 'Sync failed');
        render();
        return;
      }
      applyWallet(data);
      state.offline = false;
      var summary = data.syncSummary;
      if (summary) {
        toast(summary.imported ? ('Added ' + summary.imported + ' ticket' + (summary.imported === 1 ? '' : 's')) : 'No new tickets');
      } else toast('Wallet updated');
      render();
    }, function () {
      state.syncing = false;
      state.offline = !!state.wallet;
      toast('Sync needs a connection');
      render();
    });
  }

  function render() {
    var active = document.activeElement;
    if (active && /^(contact-name|contact-phone|conn-url|conn-key)$/.test(active.id)) return;
    $('offline-banner').hidden = !state.offline;
    $('sync-btn').disabled = state.syncing;
    $('sync-btn').textContent = state.syncing ? 'Syncing' : 'Sync';
    ['wallet', 'buy', 'settings'].forEach(function (tab) {
      var button = $('nav-' + tab);
      if (tab === state.tab) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    var view = $('view');
    if (state.tab === 'buy') view.innerHTML = renderBuy();
    else if (state.tab === 'settings') view.innerHTML = renderSettings();
    else view.innerHTML = renderWallet();
  }

  function renderWallet() {
    if (state.loading && !state.wallet) {
      return '<div class="skel" aria-hidden="true"><div class="skel-line w40"></div><div class="skel-line w70 tall"></div><div class="skel-card"></div></div>';
    }
    if (state.unlinked && !(state.wallet && state.wallet.tickets && state.wallet.tickets.length)) {
      return emptyBlock(
        'Link this phone',
        'Open the setup link from Apps Script (run setApiKey, copy the link from the Execution log) on this phone. Or paste the URL and key in Settings.',
        '<button type="button" class="primary" data-action="nav" data-tab="settings">Open Settings</button>'
      );
    }
    if (state.needsSetup && !(state.wallet && state.wallet.tickets && state.wallet.tickets.length)) {
      return emptyBlock(
        'Wallet is not set up yet',
        esc(state.error || 'Run setup in Apps Script, deploy the web app, then come back.'),
        '<button type="button" class="primary" data-action="nav" data-tab="buy">Look at the schedule</button>'
      );
    }
    if (state.error && !state.wallet) {
      return emptyBlock('Could not open the wallet', esc(state.error), '<button type="button" class="primary" data-action="retry-wallet">Try again</button>');
    }
    var groups = splitTickets(state.wallet && state.wallet.tickets);
    if (!groups.upcoming.length) {
      var pastNote = groups.past.length ? '<p class="fine">Past tickets are tucked below.</p>' : '';
      return emptyBlock(
        'No upcoming ticket',
        'Buy a pickup skate, then tap Sync. The stub arrives from Boise Parks, usually within a minute.',
        '<button type="button" class="primary" data-action="nav" data-tab="buy">Find a skate</button><button type="button" class="ghost" data-action="sync">Sync Gmail</button>' + pastNote
      ) + pastList(groups.past);
    }
    if (state.index >= groups.upcoming.length) state.index = 0;
    var ticket = groups.upcoming[state.index];
    var html = '';
    html += '<p class="kicker">' + esc(whenLabel(ticket.date || todayIso())) + (ticket.date ? ' · ' + esc(monthDay(ticket.date)) : '') + '</p>';
    html += '<p class="when">' + esc(ticket.date ? prettyRange(ticket.start, ticket.end) : typeLabel(ticket.type)) + '</p>';
    html += '<p class="sub">' + esc(ticket.sessionName || 'Pickup Hockey') + (startsIn(ticket) ? ' · ' + esc(startsIn(ticket)) : '') + '</p>';
    html += '<div class="meta-row"><span class="chip ' + esc(ticket.type || 'unknown') + '">' + esc(typeLabel(ticket.type)) + '</span>';
    html += '<p class="ticket-no"><span>Ticket</span>' + esc(ticket.ticketNumber || '—') + '</p></div>';
    if (ticket.image) {
      html += '<div class="tray"><img src="' + ticket.image + '" alt="Admission ticket for ' + esc(ticket.date || 'pickup') + '"></div>';
      html += '<button type="button" class="gate-btn" data-action="gate">Show at the gate</button>';
    } else {
      html += '<div class="tray"><p class="tray-missing">The barcode image is not on this phone yet. Sync once on a good connection.</p></div>';
      if (ticket.backupUrl) html += '<a class="ghost" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="' + esc(ticket.backupUrl) + '" target="_blank" rel="noopener">Open the stub in Drive</a>';
    }
    (ticket.warnings || []).forEach(function (warning) {
      html += '<p class="warn">' + esc(warning) + '</p>';
    });
    if (groups.upcoming.length > 1) {
      html += '<div class="pager"><button type="button" class="arrow" data-action="step" data-dir="-1" aria-label="Previous ticket">‹</button><div class="dots">';
      groups.upcoming.forEach(function (_, i) {
        html += '<button type="button" class="dot" data-action="dot" data-index="' + i + '"' + (i === state.index ? ' aria-current="true"' : '') + ' aria-label="Ticket ' + (i + 1) + '"></button>';
      });
      html += '</div><span class="count">' + (state.index + 1) + ' of ' + groups.upcoming.length + '</span>';
      html += '<button type="button" class="arrow" data-action="step" data-dir="1" aria-label="Next ticket">›</button></div>';
    }
    html += pastList(groups.past);
    return html;
  }

  function pastList(past) {
    if (!past.length) return '';
    var html = '<details class="past"><summary>Past tickets (' + past.length + ')</summary>';
    past.forEach(function (ticket) {
      html += '<div class="past-item"><div><strong>' + esc(ticket.date ? monthDay(ticket.date) : 'Undated') + '</strong><span class="fine">' + esc(prettyRange(ticket.start, ticket.end)) + ' · ' + esc(typeLabel(ticket.type)) + '</span></div><div>' + esc(ticket.ticketNumber || '') + '</div></div>';
    });
    html += '</details>';
    return html;
  }

  function emptyBlock(title, body, actions) {
    return '<section class="empty"><h2>' + title + '</h2><p>' + body + '</p>' + (actions || '') + '</section>';
  }

  function renderBuy() {
    var links = state.links || LINKS;
    var html = '';
    html += '<section class="banner"><h2>Two taps to buy</h2><p>1. Log in. Chrome fills your password. WebTrac dumps you on the city home page, so come right back here.<br>2. Go to pickup tickets. You stay logged in, so checkout knows who you are.</p>';
    html += '<a class="login" id="login-link" href="' + esc(links.login) + '" target="_blank" rel="noopener">1 · Log in to WebTrac</a>';
    html += '<a class="login" href="' + esc(links.buy) + '" target="_blank" rel="noopener" style="margin-top:10px">2 · Go to pickup tickets</a>' + contactPair() + '</section>';
    if (!state.contact.name && !state.contact.phone) html += checkoutCard();
    html += '<p class="prices">$15 skater · $7.50 goalie · 20 skaters and 2 goalies · on sale up to 7 days ahead. A 10-punch pass is $135 on the same calendar.</p>';
    if (state.scheduleLoading && !state.schedule) {
      html += '<div class="skel"><div class="skel-line w70"></div><div class="skel-card"></div></div>';
      return html;
    }
    var sessions = (state.schedule && state.schedule.sessions) || [];
    if (state.scheduleError && !sessions.length) {
      html += '<section class="empty"><h2>Schedule did not load</h2><p>' + esc(state.scheduleError) + '</p><button type="button" class="ghost" data-action="retry-schedule">Try the schedule again</button></section>';
      html += '<a class="login" href="' + esc(links.buy) + '" target="_blank" rel="noopener">Open the pickup calendar</a>';
      return html;
    }
    if (!sessions.length) {
      html += '<section class="empty"><h2>No pickup in the next 10 days</h2><p>The city calendar does not list a Pick Up Hockey session in this window.</p></section>';
      return html;
    }
    var tickets = (state.wallet && state.wallet.tickets) || [];
    sessions.forEach(function (session) {
      var held = tickets.filter(function (ticket) {
        return ticket.date === session.date && ticket.start === session.start;
      });
      html += '<a class="session' + (session.onSale ? '' : ' later') + '" href="' + esc(links.buy) + '" target="_blank" rel="noopener">';
      html += '<div class="day"><small>' + esc(dayName(session.date)) + '</small>' + esc(String(ymd(session.date).getDate())) + '</div>';
      html += '<div><h3>' + esc(prettyRange(session.start, session.end)) + '</h3><div class="badges">';
      if (!session.onSale) html += '<span class="badge wait">Not on sale yet</span>';
      if (!held.length && session.onSale) html += '<span class="badge">Tap to buy</span>';
      held.forEach(function (ticket) {
        html += '<span class="badge">Have ' + esc(typeLabel(ticket.type).toLowerCase()) + '</span>';
      });
      html += '</div></div></a>';
      if (session.detailUrl) {
        html += '<a class="details" href="' + esc(session.detailUrl) + '" target="_blank" rel="noopener">Event details</a>';
      }
    });
    return html;
  }

  function contactPair() {
    var name = state.contact.name || '';
    var phone = state.contact.phone || '';
    if (!name && !phone) return '';
    var html = '<p class="step3">3 · At checkout, paste Contact Name and Contact Phone:</p><div class="copy-pair">';
    if (name) html += '<button type="button" class="copy" data-action="copy" data-copy="' + esc(name) + '">Copy name</button>';
    if (phone) html += '<button type="button" class="copy" data-action="copy" data-copy="' + esc(phone) + '">Copy phone</button>';
    return html + '</div>';
  }

  function checkoutCard() {
    var name = state.contact.name || '';
    var phone = state.contact.phone || '';
    if (!name && !phone) {
      return '<section class="card"><h2>My checkout info</h2><p>Save the name and phone WebTrac asks for. Copy buttons put them on the clipboard at guest checkout.</p><button type="button" class="ghost" data-action="nav" data-tab="settings">Add name and phone</button></section>';
    }
    var html = '<section class="card"><h2>My checkout info</h2><p>Paste these into Contact Name and Contact Phone.</p>';
    if (name) {
      html += '<div class="copy-row"><p>Name<strong id="copy-name">' + esc(name) + '</strong></p><button type="button" class="copy" data-action="copy" data-copy="' + esc(name) + '">Copy</button></div>';
    }
    if (phone) {
      html += '<div class="copy-row"><p>Phone<strong id="copy-phone">' + esc(phone) + '</strong></p><button type="button" class="copy" data-action="copy" data-copy="' + esc(phone) + '">Copy</button></div>';
    }
    html += '</section>';
    return html;
  }

  function renderSettings() {
    var last = state.wallet && state.wallet.lastSync ? state.wallet.lastSync.replace('T', ' ').slice(0, 16) + ' Boise' : 'Not yet';
    return '<section class="card"><h2>Checkout info</h2><p>Saved on this phone (so Copy works offline) and in your Apps Script account. Never in the GitHub repo.</p>' +
      '<label>Contact name<input id="contact-name" name="name" autocomplete="name" maxlength="80" value="' + esc(state.contact.name || '') + '"></label>' +
      '<label>Contact phone<input id="contact-phone" name="phone" autocomplete="tel" inputmode="tel" maxlength="32" value="' + esc(state.contact.phone || '') + '"></label>' +
      '<button type="button" class="primary" data-action="save-contact">Save</button></section>' +
      '<section class="card"><h2>Gmail sync</h2><p class="fine">After setup, a trigger checks for new Boise Parks ticket mail about every 15 minutes and labels it Pickup Hockey. Nothing is deleted or archived.</p><p class="fine">Last sync: ' + esc(last) + '</p>' +
      '<button type="button" class="ghost" data-action="sync">Sync now</button></section>' +
      '<section class="card"><h2>At the rink</h2><p class="fine">The next ticket is saved on this phone after it loads once. If the building has no signal, open the app while you still have the page, or save an offline pass and open that file from Downloads.</p>' +
      '<button type="button" class="ghost" data-action="offline-pass">Save an offline pass</button></section>' +
      connCard();
  }

  function connCard() {
    var conn = readConn();
    var html = '<section class="card"><h2>Link to Apps Script</h2>';
    if (conn && !state.unlinked) {
      html += '<p class="fine">Linked since ' + esc(new Date(conn.at || Date.now()).toLocaleDateString()) + '. The key stays on this phone.</p>';
      html += '<button type="button" class="ghost danger" data-action="unlink">Unlink this phone</button>';
    } else {
      html += '<p class="fine">' + (conn ? 'The key on this phone was rejected (rotated?). ' : '') + 'Open the setup link from Apps Script, or paste both here.</p>';
      html += '<label>Web app URL (ends in /exec)<input id="conn-url" autocomplete="off" inputmode="url" spellcheck="false"></label>';
      html += '<label>Key<input id="conn-key" autocomplete="off" spellcheck="false" type="password"></label>';
      html += '<button type="button" class="primary" data-action="link">Link</button>';
    }
    return html + '</section>';
  }

  function currentTicket() {
    var groups = splitTickets(state.wallet && state.wallet.tickets);
    return groups.upcoming[state.index] || null;
  }

  function openGate() {
    var ticket = currentTicket();
    if (!ticket || !ticket.image) return;
    state.gateZoom = false;
    $('gate-img').src = ticket.image;
    $('gate-meta').textContent = (ticket.date ? prettyRange(ticket.start, ticket.end) + ' · ' : '') + typeLabel(ticket.type) + ' · ' + (ticket.ticketNumber || '');
    $('gate-bigger').textContent = 'Bigger';
    $('gate').hidden = false;
    $('gate-scroll').classList.remove('zoomed');
    if (navigator.wakeLock && navigator.wakeLock.request) {
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
        lock.addEventListener('release', function () { if (wakeLock === lock) wakeLock = null; });
      }).catch(function () {});
    }
  }

  document.addEventListener('visibilitychange', function () {
    var gate = $('gate');
    if (document.visibilityState === 'visible' && gate && !gate.hidden && !wakeLock && navigator.wakeLock) {
      navigator.wakeLock.request('screen').then(function (lock) { wakeLock = lock; }).catch(function () {});
    }
  });

  function closeGate() {
    $('gate').hidden = true;
    if (wakeLock) {
      try { wakeLock.release(); } catch (e) {}
      wakeLock = null;
    }
  }

  function downloadPass() {
    var groups = splitTickets(state.wallet && state.wallet.tickets);
    if (!groups.upcoming.length) {
      toast('No upcoming ticket to save');
      return;
    }
    var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pickup tickets</title>';
    html += '<style>body{font-family:sans-serif;margin:0;background:#fff;color:#111}section{padding:16px;border-bottom:10px solid #eee}img{width:100%;height:auto}h1{font-size:22px}</style></head><body>';
    html += '<section><h1>Pickup Hockey</h1><p>Saved for offline. Show the barcode at the glass.</p></section>';
    groups.upcoming.forEach(function (ticket) {
      html += '<section><h2>' + esc(ticket.date || '') + ' ' + esc(prettyRange(ticket.start, ticket.end)) + '</h2>';
      html += '<p>' + esc(typeLabel(ticket.type)) + ' · Ticket ' + esc(ticket.ticketNumber || '') + '</p>';
      if (ticket.image) html += '<img alt="ticket" src="' + ticket.image + '">';
      html += '</section>';
    });
    html += '</body></html>';
    var blob = new Blob([html], { type: 'text/html' });
    var link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'pickup-tickets.html';
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast('Saved pickup-tickets.html');
  }

  function copyText(text, button) {
    function done() {
      var old = button.textContent;
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = old; }, 1200);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text); done(); });
    } else {
      fallbackCopy(text);
      done();
    }
  }

  function fallbackCopy(text) {
    var input = document.createElement('textarea');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    try { document.execCommand('copy'); } catch (e) {}
    input.remove();
  }

  function onClick(event) {
    var node = event.target.closest('[data-action]');
    if (!node) return;
    var action = node.getAttribute('data-action');
    if (action === 'nav') {
      state.tab = node.getAttribute('data-tab') || 'wallet';
      location.hash = state.tab === 'wallet' ? '' : state.tab;
      if (state.tab === 'buy' && !state.schedule) loadSchedule();
      render();
      window.scrollTo(0, 0);
    } else if (action === 'sync') {
      syncNow();
    } else if (action === 'retry-wallet') {
      state.loading = true;
      state.error = '';
      render();
      loadWallet();
    } else if (action === 'retry-schedule') {
      loadSchedule();
    } else if (action === 'step') {
      var groups = splitTickets(state.wallet && state.wallet.tickets);
      var dir = Number(node.getAttribute('data-dir'));
      state.index = (state.index + dir + groups.upcoming.length) % groups.upcoming.length;
      render();
    } else if (action === 'dot') {
      state.index = Number(node.getAttribute('data-index')) || 0;
      render();
    } else if (action === 'gate') {
      openGate();
    } else if (action === 'gate-close') {
      closeGate();
    } else if (action === 'gate-bigger') {
      state.gateZoom = !state.gateZoom;
      $('gate-scroll').classList.toggle('zoomed', state.gateZoom);
      node.textContent = state.gateZoom ? 'Fit' : 'Bigger';
    } else if (action === 'copy') {
      copyText(node.getAttribute('data-copy') || '', node);
    } else if (action === 'save-contact') {
      var name = $('contact-name').value;
      var phone = $('contact-phone').value;
      var localContact = { name: String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80), phone: String(phone || '').trim().slice(0, 32) };
      try { localStorage.setItem(CONTACT_KEY, JSON.stringify(localContact)); } catch (e) {}
      state.contact = localContact;
      call('apiSaveContact', [name, phone], function (data) {
        if (!data || data.ok === false) {
          toast('Saved on this phone');
          render();
          return;
        }
        state.contact = data.contact;
        if (state.wallet) state.wallet.contact = data.contact;
        writeCache();
        toast('Saved');
        render();
      }, function () {
        toast('Saved on this phone');
        render();
      });
    } else if (action === 'offline-pass') {
      downloadPass();
    } else if (action === 'link') {
      if (saveConn($('conn-url').value, $('conn-key').value)) {
        toast('Linked');
        state.loading = true;
        state.error = '';
        render();
        loadWallet();
        loadSchedule();
      } else {
        toast('That URL or key does not look right');
      }
    } else if (action === 'unlink') {
      if (!window.confirm('Unlink this phone? Saved tickets are wiped from it too.')) return;
      localStorage.removeItem(CONN_KEY);
      localStorage.removeItem(CACHE_KEY);
      state.wallet = null;
      state.schedule = null;
      state.unlinked = true;
      render();
    }
  }

  function boot() {
    var linked = takeSetupFragment();
    if (linked === false) setTimeout(function () { toast('That setup link looks broken'); }, 300);
    else if (linked) setTimeout(function () { toast('Phone linked'); }, 300);
    if (!readConn()) state.unlinked = true;
    state.contact = pickContact(null);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
    window.addEventListener('online', function () { loadWallet(); });
    var hash = (location.hash || '').replace('#', '');
    if (hash === 'buy' || hash === 'settings') state.tab = hash;
    var cached = readCache();
    if (cached && cached.wallet) {
      state.wallet = fillBarcodes(cached.wallet);
      state.schedule = cached.schedule || null;
      state.contact = pickContact(cached.wallet.contact);
      if (cached.wallet.links) state.links = Object.assign({}, LINKS, cached.wallet.links);
      if (cached.nowIso) {
        state.nowIso = cached.nowIso;
        state.anchorMs = Date.parse(cached.nowIso + 'Z') + (Date.now() - (cached.savedAt || Date.now()));
        state.anchorAt = Date.now();
      }
      state.loading = false;
      state.offline = false;
      render();
    } else {
      render();
    }
    loadWallet();
    loadSchedule();
    document.body.addEventListener('click', onClick);
    var startX = 0;
    var startY = 0;
    document.body.addEventListener('touchstart', function (event) {
      if (!event.touches[0]) return;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
    }, { passive: true });
    document.body.addEventListener('touchend', function (event) {
      if ($('gate') && !$('gate').hidden) return;
      if (state.tab !== 'wallet') return;
      var touch = event.changedTouches[0];
      if (!touch) return;
      var dx = touch.clientX - startX;
      var dy = touch.clientY - startY;
      if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return;
      var groups = splitTickets(state.wallet && state.wallet.tickets);
      if (groups.upcoming.length < 2) return;
      state.index = (state.index + (dx < 0 ? 1 : -1) + groups.upcoming.length) % groups.upcoming.length;
      render();
    }, { passive: true });
    window.addEventListener('hashchange', function () {
      var relinked = takeSetupFragment();
      if (relinked !== null) {
        toast(relinked ? 'Phone linked' : 'That setup link looks broken');
        if (relinked) { state.loading = !state.wallet; render(); loadWallet(); loadSchedule(); }
        return;
      }
      var next = (location.hash || '').replace('#', '');
      state.tab = next === 'buy' || next === 'settings' ? next : 'wallet';
      render();
    });
    setInterval(function () {
      var node = document.querySelector('.sub');
      var ticket = currentTicket();
      if (!node || !ticket || state.tab !== 'wallet') return;
      var label = startsIn(ticket);
      if (!label) return;
      var prefix = ticket.sessionName || 'Pickup Hockey';
      node.textContent = prefix + ' · ' + label;
    }, 30000);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
