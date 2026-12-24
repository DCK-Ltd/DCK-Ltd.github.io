/* Parser Tarser — сайт на GitHub Pages. Без сборки и внешних библиотек.
   Работает только через функции api_* в Supabase (см. pages_patch.sql). */
(function () {
  'use strict';

  var CFG = window.PT_CONFIG || {};
  var MAX_ROWS = 500;
  var ACTIVE = { queued: 1, running: 1 };
  var STATUS_RU = { queued: 'в очереди', running: 'в работе', done: 'готово', failed: 'ошибка', cancelled: 'отменена' };

  var FIELD_GROUPS = [
    ['Основное', ['Автор', 'Название', 'Ссылка', 'Тип книги', 'Наличие пары', 'Серия']],
    ['Описание', ['Продающий текст', 'Аннотация', 'Теги', 'Год выхода', 'Кол-во страниц', 'Переводчики']],
    ['Права и продажа', ['Правообладатель', 'Подписка', 'ППД', 'Цена', 'ЗАВ', 'Предупреждения']],
    ['Аудио и статистика', ['ТТС', 'Чтецы', 'Хронометраж', 'Чтений', 'Слушаний', 'Отзывов', 'Цитат']]
  ];
  var FIELDS = [].concat.apply([], FIELD_GROUPS.map(function (g) { return g[1]; }));
  var BASIC = ['Автор', 'Название', 'Ссылка', 'Тип книги', 'Правообладатель', 'Подписка', 'ППД', 'Цена'];
  var FIELD_ORDER = ['Наличие пары', 'Автор', 'Название', 'ТТС', 'Ссылка', 'Издательство', 'Продающий текст', 'Аннотация',
    'Теги', 'Год выхода', 'Правообладатель', 'Кол-во страниц', 'Чтецы', 'Чтений', 'Слушаний', 'Отзывов', 'Цитат',
    'Хронометраж', 'Переводчики', 'Цена', 'Подписка', 'ППД', 'ЗАВ', 'Предупреждения', 'Серия', 'Тип книги'];
  var LEAD = ['ASTA', 'ASTA определён по', 'Совпадение', 'Как найдено', 'Дата данных'];

  var S = { token: null, user: null, tab: 'search', job: null, openJob: null, pollSeq: 0, itemsCache: {}, adminSub: 'users' };

  /* ---------- утилиты ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ls(k, v) {
    try { if (v === undefined) return window.localStorage.getItem(k); if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch (e) { /* ignore */ }
    return null;
  }
  function toast(msg, isErr) {
    var t = $('#toast'); t.textContent = msg; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 4500);
  }
  function fmtDate(s) {
    if (!s) return '';
    var d = new Date(s); if (isNaN(d)) return s;
    return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function statusChip(st) { return '<span class="status ' + esc(st) + '">' + esc(STATUS_RU[st] || st) + '</span>'; }

  /* ---------- API ---------- */
  var NO_RETRY = { api_create_job: 1, api_admin_user_add: 1 };   // не повторяем то, что создаёт записи
  function fetchT(url, opts, ms) {
    var ctl = window.AbortController ? new AbortController() : null;
    var t = ctl ? setTimeout(function () { ctl.abort(); }, ms || 25000) : null;
    if (ctl) opts.signal = ctl.signal;
    return fetch(url, opts).then(function (r) { clearTimeout(t); return r; }, function (e) { clearTimeout(t); throw e; });
  }
  function api(name, params) {
    var body = JSON.stringify(Object.assign({}, S.token && !(params && 'p_token' in params) && name !== 'api_login' ? { p_token: S.token } : {}, params || {}));
    var attempts = NO_RETRY[name] ? 1 : 3;
    function once(n) {
      return fetchT(CFG.SUPABASE_URL + '/rest/v1/rpc/' + name, {
        method: 'POST', headers: { 'apikey': CFG.ANON_KEY, 'Content-Type': 'application/json' }, body: body
      }).then(function (r) {
        return r.text().then(function (t) {
          var j = null; try { j = JSON.parse(t); } catch (e) { /* не JSON */ }
          if (!r.ok) { var err = new Error((j && (j.message || j.hint || j.error)) || ('HTTP ' + r.status)); err.http = true; throw err; }
          return j;
        });
      }).catch(function (e) {
        if (e.http) throw e;                                   // ответ сервера — не повторяем
        if (n < attempts) return new Promise(function (res) { setTimeout(res, 700 * n); }).then(function () { return once(n + 1); });
        e.message = 'Нет связи с сервером (' + (e.name === 'AbortError' ? 'таймаут' : (e.message || 'ошибка сети')) + ')';
        throw e;
      });
    }
    return once(1).then(function (j) {
      if (j && j.ok === false && j.error === 'auth') { logout(true); throw new Error('Сессия истекла, войдите снова.'); }
      return j;
    });
  }
  function fail(e) { toast((e && e.message) || 'Ошибка связи с сервером', true); }

  /* ---------- вход / выход ---------- */
  function setTheme(t) { document.documentElement.setAttribute('data-theme', t); ls('pt_theme', t); }
  function logo() {
    return '<img src="assets/logo.png" alt="" onerror="this.outerHTML=\'<span class=&quot;fallback&quot;>📚</span>\'">';
  }
  function logout(silent) {
    var tok = S.token; S.token = null; S.user = null; ls('pt_token', null); S.pollSeq++;
    if (tok && !silent) { fetch(CFG.SUPABASE_URL + '/rest/v1/rpc/api_logout', { method: 'POST', headers: { 'apikey': CFG.ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: tok }) }).catch(function () {}); }
    renderLogin();
  }
  function renderLogin(msg) {
    $('#app').innerHTML =
      '<div class="login"><div class="brand">' + logo() + '<div><div class="t">Parser Tarser</div><div class="s">Данные по каталогу на Яндекс Книгах</div></div></div>' +
      '<form class="card" id="loginForm"><h4>Вход</h4>' +
      '<div class="field"><label class="f">Логин</label><input type="text" id="lg" autocomplete="username" autofocus></div>' +
      '<div class="field"><label class="f">Пароль</label><input type="password" id="pw" autocomplete="current-password"></div>' +
      '<div id="loginMsg" class="small" style="color:var(--bad);min-height:18px">' + esc(msg || '') + '</div>' +
      '<button class="btn primary block" type="submit">Войти</button>' +
      '<div class="muted small" style="margin-top:10px">Учётные записи создаёт администратор.</div></form></div>';
    $('#loginForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var btn = $('button', this); btn.disabled = true;
      api('api_login', { p_username: $('#lg').value, p_password: $('#pw').value }).then(function (r) {
        if (r && r.ok) { S.token = r.token; S.user = r.user; S.tab = 'search'; S.job = null; ls('pt_token', r.token); renderShell(); }
        else { $('#loginMsg').textContent = (r && r.error) || 'Ошибка входа'; btn.disabled = false; }
      }).catch(function (e) { $('#loginMsg').textContent = e.message; btn.disabled = false; });
    });
  }

  /* ---------- каркас ---------- */
  function renderShell() {
    var admin = S.user.role === 'admin';
    if (!admin && S.tab === 'admin') S.tab = 'search';
    $('#app').innerHTML =
      '<div class="page"><div class="header">' +
      '<div class="brand">' + logo() + '<div><div class="t">Parser Tarser</div><div class="s">Яндекс Книги · каталог АСТ</div></div></div>' +
      '<div class="pills"><span class="pill active">Yandex.books</span>' +
      '<span class="pill disabled" data-tip="Недоступно: источник пока не подключён">Litres</span>' +
      '<span class="pill disabled" data-tip="Недоступно: источник пока не подключён">МТС.Строки</span></div>' +
      '<div class="chips"><span class="chip" id="wchip"><span class="dot warn"></span>статус воркера…</span>' +
      '<span class="chip">👤 ' + esc(S.user.display_name) + '</span></div>' +
      '<div class="tools"><label class="switch"><input type="checkbox" id="themeSw"><span class="track"></span>Светлая тема</label>' +
      '<button class="btn sm" id="logoutBtn">Выйти</button></div></div>' +
      '<div class="tabs" id="tabs"><button class="tab" data-tab="search">🔎 Поиск</button><button class="tab" data-tab="jobs">🗂 Мои задачи</button>' +
      (admin ? '<button class="tab" data-tab="admin">⚙ Админ</button>' : '') + '</div>' +
      '<div id="tab-search"></div><div id="tab-jobs" hidden></div>' + (admin ? '<div id="tab-admin" hidden></div>' : '') + '</div>';
    $('#themeSw').checked = document.documentElement.getAttribute('data-theme') === 'light';
    $('#themeSw').addEventListener('change', function () { setTheme(this.checked ? 'light' : 'dark'); });
    $('#logoutBtn').addEventListener('click', function () { logout(); });
    $$('#tabs .tab').forEach(function (b) { b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); }); });
    renderSearch(); renderJobsTab();
    switchTab(S.tab);
    refreshStatus(); clearInterval(S.statusTimer); S.statusTimer = setInterval(refreshStatus, 20000);
    var qj = new URLSearchParams(location.search).get('job');
    if (qj) { S.job = qj; switchTab('search'); showJob($('#job-slot'), qj, 's'); }
  }
  function switchTab(t) {
    S.tab = t;
    $$('#tabs .tab').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === t); });
    ['search', 'jobs', 'admin'].forEach(function (n) { var el = $('#tab-' + n); if (el) el.hidden = n !== t; });
    if (t === 'jobs') loadJobsList();
    if (t === 'admin') renderAdmin();
  }
  function refreshStatus() {
    if (!S.token || document.hidden) return;
    api('api_status').then(function (r) {
      var el = $('#wchip'); if (!el || !r || !r.ok) return;
      var w = r.worker || {};
      if (w.online) el.innerHTML = '<span class="dot ok"></span>воркер онлайн' + (w.info ? ' · ' + esc(String(w.info).replace(/задача ([0-9a-f]{8})[0-9a-f-]*:/i, 'задача $1…:')) : '');
      else {
        var ago = w.age != null && w.age >= 60 ? ' · был ' + Math.floor(w.age / 60) + ' мин назад' : '';
        el.innerHTML = '<span class="dot bad"></span>воркер не в сети' + ago;
      }
      S.workerOnline = !!w.online;
    }).catch(function () {});
  }

  /* ---------- ввод ---------- */
  function parseInput(mode, text) {
    var items = [], seen = {}, i, m;
    var astaRe = /ASTA\d+/gi;
    if (mode === 'asta') {
      while ((m = astaRe.exec(text || '')) !== null) {
        var code = m[0].toUpperCase();
        if (!seen[code]) { seen[code] = 1; items.push({ asta: code }); }
      }
    } else {
      (text || '').split(/\r?\n/).forEach(function (line) {
        line = line.trim(); if (!line) return;
        var a = line.match(/ASTA\d+/i); var asta = a ? a[0].toUpperCase() : null;
        var parts = line.replace(/ASTA\d+/ig, '').split(/[;\t]/).map(function (p) { return p.trim(); }).filter(function (p) { return p; });
        var author = parts.length >= 2 ? parts[0] : null;
        var title = parts.length >= 2 ? parts[1] : (parts[0] || null);
        var key = (asta || '') + '|' + (title || '');
        if ((asta || title) && !seen[key]) { seen[key] = 1; items.push({ asta: asta, author: author, title: title }); }
      });
    }
    return items.slice(0, MAX_ROWS);
  }

  function fieldBoxes() {
    return FIELD_GROUPS.map(function (g) {
      return '<div><div class="group">' + esc(g[0]) + '</div>' + g[1].map(function (f) {
        return '<label class="chk"><input type="checkbox" class="fld" value="' + esc(f) + '" checked> ' + esc(f) + '</label>';
      }).join('') + '</div>';
    }).join('');
  }
  function paramsHtml() {
    return '<div class="row wrap" style="margin-bottom:10px"><b>Искать по</b>' +
      '<label class="radio"><input type="radio" name="mode" value="asta" checked> Коды ASTA</label>' +
      '<label class="radio"><input type="radio" name="mode" value="title"> Название + автор</label></div>' +
      '<div class="cols2"><div><div class="step"><b>1</b>Список</div>' +
      '<textarea id="listBox" placeholder="ASTA00000000068977\nASTA00000000066626\n..."></textarea>' +
      '<div class="field" style="margin-top:8px"><label class="f">…или файл CSV / TXT (из Excel — скопируйте ячейки и вставьте в поле выше)</label><input type="file" id="fileIn" accept=".csv,.txt"></div>' +
      '<label class="chk" title="По умолчанию данные из базы моложе 24 часов берутся без обращения к сайту. Отметьте, чтобы заново открыть каждую карточку (дольше)."><input type="checkbox" id="refreshBox"> Принудительно обновить данные с сайта</label></div>' +
      '<div><div class="step"><b>2</b>Поля выгрузки</div>' +
      '<div class="row" style="margin-bottom:6px"><button class="btn sm" data-preset="all">Все</button><button class="btn sm" data-preset="basic">Основные</button><button class="btn sm" data-preset="none">Сбросить</button></div>' +
      '<label class="chk dis"><input type="checkbox" checked disabled> Издательство — всегда</label>' +
      '<div class="groups">' + fieldBoxes() + '</div></div></div>' +
      '<div class="row between" style="margin-top:14px"><button class="btn primary" id="goBtn" style="min-width:220px" disabled>🔎 Искать</button><span class="muted small" id="cnt">Распознано строк: 0 (максимум ' + MAX_ROWS + ')</span></div>';
  }
  function hintHtml() {
    return '<div class="card"><h4>Как это работает</h4><div class="hint">1. Вставьте коды <b>ASTA</b> или пары «Автор;Название».<br>2. Отметьте нужные поля.<br>' +
      '3. Нажмите «Искать» — задача встанет в очередь, а готовый Excel появится здесь и во вкладке «Мои задачи».</div>' +
      '<ul class="plain"><li><b>Поиск по названию</b> показывает все найденные издания (текст и аудио) с правообладателем АСТ.</li>' +
      '<li><b>ASTA</b> в таблице подтягивается из базы: по ссылке или по точному совпадению названия.</li>' +
      '<li>Если кода ASTA нет в базе, после обработки появится форма: укажите автора и название.</li>' +
      '<li>За один запрос — до ' + MAX_ROWS + ' строк. Большие списки можно ставить на ночь.</li></ul></div>';
  }
  function renderSearch() {
    $('#tab-search').innerHTML =
      '<div id="params-wrap"></div><div id="job-slot"></div>';
    drawSearchLayout();
  }
  function drawSearchLayout() {
    var wrap = $('#params-wrap');
    var keep = wrap.querySelector('#listBox') ? { text: $('#listBox').value, mode: ($('input[name=mode]:checked') || {}).value } : null;
    if (S.job) {
      wrap.innerHTML = '<div class="row" style="align-items:flex-start;gap:12px"><details class="card" style="flex:1"><summary>⚙ Параметры поиска — изменить / новый поиск</summary>' +
        '<div id="params">' + paramsHtml() + '</div></details>' +
        '<button class="btn" id="closeJob" style="margin-top:2px">✕ Закрыть результат</button></div>';
      $('#closeJob').addEventListener('click', function () { S.job = null; S.pollSeq++; $('#job-slot').innerHTML = ''; history.replaceState(null, '', location.pathname); drawSearchLayout(); });
    } else {
      wrap.innerHTML = '<div class="grid-search"><div class="card"><h4>Параметры поиска</h4><div id="params">' + paramsHtml() + '</div></div>' + hintHtml() + '</div>';
    }
    bindParams();
    if (keep) { $('#listBox').value = keep.text; if (keep.mode) { var r = $('input[name=mode][value=' + keep.mode + ']'); if (r) r.checked = true; } updateCount(); }
  }
  function curMode() { return ($('input[name=mode]:checked') || { value: 'asta' }).value; }
  function updateCount() {
    var items = parseInput(curMode(), $('#listBox').value);
    $('#cnt').textContent = 'Распознано строк: ' + items.length + ' (максимум ' + MAX_ROWS + ')';
    $('#goBtn').disabled = !items.length;
    $('#listBox').placeholder = curMode() === 'asta' ? 'ASTA00000000068977\nASTA00000000066626\n...' : 'Автор;Название\nАвтор;Название;ASTA00000000068977\nНазвание';
    return items;
  }
  function bindParams() {
    $('#listBox').addEventListener('input', updateCount);
    $$('input[name=mode]').forEach(function (r) { r.addEventListener('change', updateCount); });
    $('#fileIn').addEventListener('change', function () {
      var f = this.files[0]; if (!f) return;
      var rd = new FileReader(); rd.onload = function () { $('#listBox').value = String(rd.result || ''); updateCount(); }; rd.readAsText(f, 'utf-8');
    });
    $$('[data-preset]').forEach(function (b) {
      b.addEventListener('click', function () {
        var p = b.getAttribute('data-preset');
        $$('.fld').forEach(function (c) { c.checked = p === 'all' ? true : p === 'basic' ? BASIC.indexOf(c.value) >= 0 : false; });
      });
    });
    $('#goBtn').addEventListener('click', function () {
      var items = updateCount(); if (!items.length) return;
      var cols = $$('.fld').filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
      var btn = this; btn.disabled = true;
      api('api_create_job', { p_fields: { columns: cols, refresh: $('#refreshBox').checked }, p_items: items }).then(function (r) {
        if (!r.ok) { toast(r.error || 'Не удалось создать задачу', true); btn.disabled = false; return; }
        S.job = r.job_id; history.replaceState(null, '', location.pathname + '?job=' + r.job_id);
        drawSearchLayout(); showJob($('#job-slot'), r.job_id, 's');
      }).catch(function (e) { fail(e); btn.disabled = false; });
    });
  }

  /* ---------- задача: прогресс и результат ---------- */
  function showJob(slot, jobId, scope) {
    var seq = ++S.pollSeq;
    slot.innerHTML = '<div class="card"><div class="muted">Загрузка…</div></div>';
    (function tick() {
      if (seq !== S.pollSeq) return;
      api('api_job', { p_job_id: jobId }).then(function (r) {
        if (seq !== S.pollSeq) return;
        if (!r.ok) { slot.innerHTML = '<div class="card"><div class="alert err">' + esc(r.error) + '</div></div>'; return; }
        var job = r.job; drawJob(slot, job, scope);
        if (ACTIVE[job.status]) setTimeout(tick, document.hidden ? 8000 : 4000);
        else loadResult(slot, job, scope);
      }).catch(function (e) {
        if (seq !== S.pollSeq) return;
        if (!slot.querySelector('[data-net]')) slot.insertAdjacentHTML('afterbegin', '<div class="alert warn" data-net>Нет связи с сервером — повторяю попытку… <span class="muted small">' + esc(e.message || '') + '</span></div>');
        setTimeout(tick, 5000);
      });
    })();
  }
  function drawJob(slot, job, scope) {
    var pct = Math.min(parseInt(job.progress || 0, 10), 100);
    var h = '<div class="card"><div class="row between"><h4 style="margin:0">Прогресс &nbsp;' + statusChip(job.status) + '</h4>' +
      (job.status === 'queued' ? '<span>№ в очереди: <b>' + (job.ahead + 1) + '</b></span>' : '') + '</div>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
      '<div class="muted small">' + pct + '% · создана ' + esc(fmtDate(job.created_at)) + (job.total_items ? ' · строк: ' + job.total_items : '') + '</div>';
    if (job.status === 'queued' && S.workerOnline === false) h += '<div class="alert warn">Воркер сейчас не в сети — задача выполнится, как только он включится.</div>';
    h += '<div class="row" style="margin-top:8px">';
    if (ACTIVE[job.status]) h += '<button class="btn sm" data-act="cancel">Отменить</button>';
    if (job.status === 'failed') h += '<button class="btn sm" data-act="retry">Повторить</button>';
    h += '</div></div><div id="out-' + scope + '"></div>';
    slot.innerHTML = h;
    var out = $('#out-' + scope, slot);
    if (job.status === 'failed') out.innerHTML = '<div class="card"><h4>Вывод</h4><div class="alert err">Задача завершилась с ошибкой: ' + esc(job.error || '') + '</div></div>';
    else if (job.status === 'cancelled') out.innerHTML = '<div class="card"><h4>Вывод</h4><div class="alert info">Задача отменена.</div></div>';
    else if (ACTIVE[job.status]) out.innerHTML = '<div class="card"><h4>Вывод</h4><div class="empty"><div class="big">⏳</div>Результаты появятся здесь после обработки. Страница обновляется сама.</div></div>';
    $$('[data-act]', slot).forEach(function (b) {
      b.addEventListener('click', function () {
        api(b.getAttribute('data-act') === 'cancel' ? 'api_cancel_job' : 'api_retry_job', { p_job_id: job.id }).then(function () { showJob(slot, job.id, scope); }).catch(fail);
      });
    });
  }
  function colsFor(job, rows) {
    var wanted = (job.fields && job.fields.columns) || [];
    var base = LEAD.concat(FIELD_ORDER.filter(function (f) { return !wanted.length || wanted.indexOf(f) >= 0 || f === 'Издательство'; }));
    return base.filter(function (c) { return c === 'ASTA' || rows.some(function (r) { return r[c] != null && r[c] !== ''; }); });
  }
  function tableHtml(cols, rows, maxCell) {
    maxCell = maxCell || 160;
    var th = cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('');
    var body = rows.map(function (r) {
      return '<tr>' + cols.map(function (c) {
        var v = r[c]; var s = v == null ? '' : String(v);
        if (c === 'Ссылка' && s.indexOf('https://books.yandex.ru/') === 0) return '<td><a href="' + esc(s) + '" target="_blank" rel="noopener">открыть</a></td>';
        var shown = s.length > maxCell ? s.slice(0, maxCell - 1) + '…' : s;
        return '<td title="' + esc(s) + '"><div class="cell">' + esc(shown) + '</div></td>';
      }).join('') + '</tr>';
    }).join('');
    return '<div class="twrap"><table class="t"><thead><tr>' + th + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }
  function loadResult(slot, job, scope) {
    var out = $('#out-' + scope, slot); if (!out || job.status !== 'done') return;
    var cached = S.itemsCache[job.id];
    var p = cached ? Promise.resolve({ ok: true, items: cached }) : api('api_job_items', { p_job_id: job.id });
    p.then(function (r) {
      if (!r.ok) { out.innerHTML = '<div class="card"><div class="alert err">' + esc(r.error) + '</div></div>'; return; }
      S.itemsCache[job.id] = r.items;
      var rows = [], bad = [], need = [];
      r.items.forEach(function (it) {
        if (it.state === 'found' && it.result && it.result.length) rows = rows.concat(it.result);
        else { bad.push({ '№': it.n, ASTA: it.asta, 'Автор': it.author, 'Название': it.title, 'Причина': it.notes || it.state }); if (it.state === 'needs_info') need.push(it); }
      });
      var cols = colsFor(job, rows);
      var h = '<div class="card"><div class="row between"><h4 style="margin:0">Вывод</h4>' +
        (job.has_file ? '<button class="btn primary" id="dl-' + scope + '">⬇ Скачать .xlsx</button>' : '<span class="muted small">Файл недоступен (срок хранения истёк)</span>') + '</div>' +
        '<div class="muted small" style="margin:6px 0 8px">Найдено строк: ' + rows.length + (rows.length > 50 ? ' (показаны первые 50)' : '') +
        '. ASTA подтягивается из базы — по ссылке или по точному совпадению названия.</div>' +
        (rows.length ? tableHtml(cols, rows.slice(0, 50)) : '<div class="empty">Ничего не найдено.</div>');
      if (bad.length) h += '<div class="alert warn" style="margin-top:12px">Не найдено / требует внимания: ' + bad.length + '</div>' + tableHtml(['№', 'ASTA', 'Автор', 'Название', 'Причина'], bad);
      if (need.length) {
        h += '<h5 style="margin-top:16px">Для этих ASTA нет данных в базе</h5><div class="muted small" style="margin-bottom:6px">Укажите автора и название — найденные книги будут добавлены в базу с пометкой «вручную».</div>' +
          '<div class="twrap"><table class="t"><thead><tr><th>ASTA</th><th>Автор</th><th>Название</th></tr></thead><tbody>' +
          need.map(function (it, i) { return '<tr><td>' + esc(it.asta) + '</td><td><input type="text" data-need="a' + i + '"></td><td><input type="text" data-need="t' + i + '"></td></tr>'; }).join('') +
          '</tbody></table></div><div style="margin-top:10px"><button class="btn primary" id="needGo-' + scope + '">Искать эти книги</button></div>';
      }
      h += '</div>';
      out.innerHTML = h;
      var dl = $('#dl-' + scope, out);
      if (dl) dl.addEventListener('click', function () { downloadXlsx(job.id, dl); });
      var ng = $('#needGo-' + scope, out);
      if (ng) ng.addEventListener('click', function () {
        var todo = need.map(function (it, i) {
          return { asta: it.asta, author: $('[data-need=a' + i + ']', out).value.trim() || null, title: $('[data-need=t' + i + ']', out).value.trim() };
        }).filter(function (x) { return x.title; });
        if (!todo.length) { toast('Заполните название хотя бы у одной строки.', true); return; }
        api('api_create_job', { p_fields: job.fields || {}, p_items: todo }).then(function (r2) {
          if (!r2.ok) { toast(r2.error, true); return; }
          S.job = r2.job_id; switchTab('search'); drawSearchLayout(); showJob($('#job-slot'), r2.job_id, 's');
        }).catch(fail);
      });
    }).catch(function (e) {
      out.innerHTML = '<div class="card"><div class="alert err">Не удалось загрузить результат: ' + esc(e.message || '') +
        ' <button class="btn sm" data-retry>Повторить</button></div></div>';
      $('[data-retry]', out).addEventListener('click', function () { out.innerHTML = '<div class="card"><div class="muted">Загрузка…</div></div>'; loadResult(slot, job, scope); });
    });
  }
  function downloadXlsx(jobId, btn) {
    btn.disabled = true;
    api('api_job_file', { p_job_id: jobId }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) { toast(r.error, true); return; }
      var bin = atob(r.b64), arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      var blob = new Blob([arr], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = r.filename || 'ybooks.xlsx';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    }).catch(function (e) { btn.disabled = false; fail(e); });
  }

  /* ---------- мои задачи ---------- */
  function renderJobsTab() {
    $('#tab-jobs').innerHTML = '<div class="cols2e" style="grid-template-columns:minmax(250px,1fr) minmax(0,2.6fr)"><div><h4>Мои задачи</h4><div class="joblist" id="jobList"><div class="muted">Загрузка…</div></div></div><div id="job-slot-j"><div class="empty"><div class="big">👈</div>Выберите задачу слева.</div></div></div>';
  }
  function loadJobsList() {
    api('api_jobs', { p_scope: 'mine' }).then(function (r) {
      var el = $('#jobList'); if (!el || !r.ok) return;
      if (!r.jobs.length) { el.innerHTML = '<div class="empty"><div class="big">🗂</div>Пока нет задач.</div>'; return; }
      el.innerHTML = r.jobs.map(function (j) {
        return '<div class="item' + (S.openJob === j.id ? ' sel' : '') + '"><div><b>' + esc(fmtDate(j.created_at)) + '</b> &nbsp;' + statusChip(j.status) +
          '<div class="muted small">строк: ' + (j.total_items || '—') + ' · ' + parseInt(j.progress || 0, 10) + '%</div></div>' +
          '<button class="btn sm" data-open="' + esc(j.id) + '">Открыть</button></div>';
      }).join('');
      $$('[data-open]', el).forEach(function (b) {
        b.addEventListener('click', function () { S.openJob = b.getAttribute('data-open'); loadJobsList(); showJob($('#job-slot-j'), S.openJob, 'j'); });
      });
    }).catch(function (e) { var el = $('#jobList'); if (el) el.innerHTML = '<div class="alert err">Не удалось загрузить список: ' + esc(e.message || '') + '</div>'; });
  }

  /* ---------- админ ---------- */
  function renderAdmin() {
    var el = $('#tab-admin'); if (!el) return;
    var subs = [['users', 'Пользователи'], ['queue', 'Очередь и воркер'], ['db', 'База'], ['svc', 'Обслуживание']];
    el.innerHTML = '<div class="subtabs">' + subs.map(function (s) { return '<button class="tab' + (S.adminSub === s[0] ? ' on' : '') + '" data-sub="' + s[0] + '">' + s[1] + '</button>'; }).join('') + '</div><div id="adm-body"></div>';
    $$('[data-sub]', el).forEach(function (b) { b.addEventListener('click', function () { S.adminSub = b.getAttribute('data-sub'); renderAdmin(); }); });
    var body = $('#adm-body');
    if (S.adminSub === 'users') adminUsers(body);
    else if (S.adminSub === 'queue') adminQueue(body);
    else if (S.adminSub === 'db') adminDb(body);
    else body.innerHTML = '<div class="sp"></div><h5>Очистка файлов старше 7 дней</h5><button class="btn" id="clean">Удалить старые результаты</button>';
    var c = $('#clean'); if (c) c.addEventListener('click', function () { api('api_admin_cleanup', { p_days: 7 }).then(function (r) { toast('Удалено файлов: ' + (r.deleted || 0)); }).catch(fail); });
  }
  function adminUsers(body) {
    body.innerHTML = '<div class="muted" style="padding:10px">Загрузка…</div>';
    api('api_admin_users').then(function (r) {
      if (!r.ok) { body.innerHTML = '<div class="alert err">' + esc(r.error) + '</div>'; return; }
      var rows = r.users.map(function (u) { return { 'Логин': u.username, 'Имя': u.display_name, 'Роль': u.role, 'Активен': u.active ? 'да' : 'нет', 'Пароль задан': u.has_password ? 'да' : 'нет', 'Последний вход': u.last_login ? fmtDate(u.last_login) : '—' }; });
      body.innerHTML = tableHtml(['Логин', 'Имя', 'Роль', 'Активен', 'Пароль задан', 'Последний вход'], rows) +
        '<div class="sp"></div><div class="cols2e">' +
        '<div class="card flat"><h5>Новый пользователь</h5><div class="field"><label class="f">Логин</label><input type="text" id="nu-l"></div><div class="field"><label class="f">Имя для отображения</label><input type="text" id="nu-n"></div>' +
        '<div class="field"><label class="f">Пароль (от 8 символов)</label><input type="password" id="nu-p"></div><div class="field"><label class="f">Роль</label><select id="nu-r"><option>user</option><option>admin</option></select></div><button class="btn primary" id="nu-go">Создать</button></div>' +
        '<div class="card flat"><h5>Пароль и доступ</h5><div class="field"><label class="f">Пользователь</label><select id="eu-u">' + r.users.map(function (u) { return '<option value="' + u.id + '">' + esc(u.username) + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label class="f">Новый пароль (пусто — не менять)</label><input type="password" id="eu-p"></div><div class="field"><label class="f">Доступ</label>' +
        '<label class="radio"><input type="radio" name="eu-a" value="" checked> не менять</label><label class="radio"><input type="radio" name="eu-a" value="1"> включить</label><label class="radio"><input type="radio" name="eu-a" value="0"> отключить</label></div><button class="btn" id="eu-go">Применить</button></div></div>';
      $('#nu-go').addEventListener('click', function () {
        api('api_admin_user_add', { p_username: $('#nu-l').value, p_display: $('#nu-n').value, p_password: $('#nu-p').value, p_role: $('#nu-r').value }).then(function (x) {
          if (x.ok) { toast('Пользователь создан.'); adminUsers(body); } else toast(x.error, true);
        }).catch(fail);
      });
      $('#eu-go').addEventListener('click', function () {
        var a = $('input[name=eu-a]:checked').value;
        api('api_admin_user_update', { p_user_id: parseInt($('#eu-u').value, 10), p_password: $('#eu-p').value || null, p_active: a === '' ? null : a === '1' }).then(function (x) {
          if (x.ok) { toast('Готово.'); adminUsers(body); } else toast(x.error, true);
        }).catch(fail);
      });
    }).catch(function (e) { adminErr(body, e); });
  }
  function adminErr(body, e) {
    body.innerHTML = '<div class="alert err">Не удалось загрузить: ' + esc(e.message || '') +
      '<div class="small muted" style="margin-top:6px">Если здесь «Could not find the function…», выполните pages_patch.sql в Supabase ещё раз.</div></div>';
  }
  function adminQueue(body) {
    api('api_admin_queue').then(function (r) {
      if (!r.ok) { body.innerHTML = '<div class="alert err">' + esc(r.error) + '</div>'; return; }
      body.innerHTML = '<div class="sp"></div>' + (r.jobs.length ? r.jobs.map(function (j) {
        return '<div class="row between" style="margin-bottom:8px">' + statusChip(j.status) + '<span><b>' + esc(j.owner) + '</b> · ' + esc(fmtDate(j.created_at)) + ' · строк: ' + (j.total_items || '—') + ' · ' + parseInt(j.progress || 0, 10) + '%</span><button class="btn sm" data-cx="' + esc(j.id) + '">Отменить</button></div>';
      }).join('') : '<div class="alert info">Очередь пуста.</div>');
      $$('[data-cx]', body).forEach(function (b) { b.addEventListener('click', function () { api('api_cancel_job', { p_job_id: b.getAttribute('data-cx') }).then(function () { adminQueue(body); }).catch(fail); }); });
    }).catch(function (e) { adminErr(body, e); });
  }
  function adminDb(body) {
    api('api_admin_stats').then(function (r) {
      if (!r.ok) { body.innerHTML = '<div class="alert err">' + esc(r.error) + '</div>'; return; }
      var st = r.stats.map(function (s) { return { 'Тип': s.edition_type, 'Статус': s.availability, 'Всего': s.total, 'Со ссылкой': s.with_uuid }; });
      var rv = r.review.map(function (x) { return { ASTA: x.asta, 'Тип': x.edition_type, 'Название': x.title, 'Пометка': x.search_note }; });
      body.innerHTML = '<div class="sp"></div>' + tableHtml(['Тип', 'Статус', 'Всего', 'Со ссылкой'], st) + '<div class="sp"></div><h5>Книги на ручную проверку (последние 100)</h5>' +
        (rv.length ? tableHtml(['ASTA', 'Тип', 'Название', 'Пометка'], rv, 240) : '<div class="muted">Пока нет.</div>') +
        '<div class="muted small" style="margin-top:10px">Ежемесячная загрузка новой выгрузки Яндекса выполняется локально скриптом import_export.py.</div>';
    }).catch(function (e) { adminErr(body, e); });
  }

  /* ---------- запуск ---------- */
  function injectFixes() {
    var st = document.createElement('style');
    st.textContent = '.cols2>*,.cols2e>*,.grid-search>*,.card{min-width:0}.twrap{max-width:100%}.page{overflow-x:hidden}';
    document.head.appendChild(st);
  }
  function boot() {
    injectFixes();
    setTheme(ls('pt_theme') === 'light' ? 'light' : 'dark');
    if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.indexOf('ВАШ') >= 0) {
      $('#app').innerHTML = '<div class="login"><div class="card"><h4>Сайт не настроен</h4><p class="muted">Заполните SUPABASE_URL и ANON_KEY в файле config.js.</p></div></div>'; return;
    }
    var tok = ls('pt_token');
    if (!tok) { renderLogin(); return; }
    S.token = tok;
    api('api_me').then(function (r) {
      if (r && r.ok) { S.user = r.user; renderShell(); } else { S.token = null; ls('pt_token', null); renderLogin(); }
    }).catch(function (e) { S.token = null; renderLogin(e.message); });
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshStatus(); });
  boot();

  // для тестов
  window.__pt = { parseInput: parseInput, esc: esc, tableHtml: tableHtml };
})();
