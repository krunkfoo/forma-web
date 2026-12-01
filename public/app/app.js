// Small helpers for the manager app. Everything else is plain server-rendered HTML.
(function () {
  // Sign-in code: the same endpoint the phone uses. It sets the session cookie, then we open the board.
  var form = document.getElementById('code-form');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var box = document.getElementById('code-error');
      box.hidden = true;
      fetch('/api/mt/auth/verify', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ email: form.dataset.email, code: document.getElementById('code').value.trim() }),
      }).then(function (r) {
        if (r.ok) { location.href = '/app/board'; return; }
        box.textContent = r.status === 401 ? 'That code did not work. Check it and try again, or ask for a new one.' : 'Something went wrong. Please try again.';
        box.hidden = false;
      }).catch(function () { box.textContent = 'We could not reach MakeTurn. Please try again.'; box.hidden = false; });
    });
  }
})();

// Filters apply as soon as one changes. The Apply button stays for anyone without JavaScript.
document.querySelectorAll('form[data-autosubmit] select, form[data-autosubmit] input[type=checkbox]').forEach(function (s) { s.addEventListener('change', function () { s.form.submit(); }); });

// CSV unit import: the server reads the file and guesses the columns (POST <action>/preview), the page shows the first 10
// rows with a dropdown for each field, and only then posts the file and the chosen mapping to save.
(function () {
  var form = document.getElementById('csv-form');
  if (!form) return;
  var file = document.getElementById('csvfile'), map = document.getElementById('csv-map'), fieldsBox = document.getElementById('csv-fields');
  var table = document.getElementById('csv-preview'), note = document.getElementById('csv-note'), go = document.getElementById('csv-go'), result = document.getElementById('csv-result');
  var preview = null, pick = {};

  function el(tag, text, attrs) { var e = document.createElement(tag); if (text != null) e.textContent = text; for (var k in (attrs || {})) e.setAttribute(k, attrs[k]); return e; }
  function show(ok, text) { result.className = ok ? 'msg' : 'msg err'; result.textContent = text; result.hidden = false; }
  function failure(r) { return r.json().catch(function () { return {}; }).then(function (b) { return b.message || 'The import did not run. Nothing was saved.'; }); }

  function draw() {
    var shown = preview.fields.filter(function (f) { return pick[f.key] != null; });
    var missing = preview.fields.filter(function (f) { return f.required && pick[f.key] == null; });
    table.textContent = '';
    var thead = el('thead'), tr = el('tr');
    shown.forEach(function (f) { tr.appendChild(el('th', f.label)); });
    thead.appendChild(tr); table.appendChild(thead);
    var tb = el('tbody');
    preview.rows.forEach(function (r) {
      var t = el('tr');
      shown.forEach(function (f) { t.appendChild(el('td', r[pick[f.key]] || '')); });
      tb.appendChild(t);
    });
    table.appendChild(tb);
    note.textContent = missing.length ? 'Choose a column for ' + missing.map(function (f) { return f.label.toLowerCase(); }).join(' and ') + ' to continue.'
      : 'Showing ' + preview.rows.length + ' of ' + preview.total + ' rows. Rows with no address or unit are left out, and units already imported are skipped.';
    go.disabled = missing.length > 0;
  }

  file.addEventListener('change', function () {
    result.hidden = true; map.hidden = true;
    if (!file.files[0]) return;
    var data = new FormData();
    data.append('file', file.files[0]);
    fetch(form.dataset.action + '/preview', { method: 'POST', body: data, credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) return failure(r).then(function (m) { show(false, m); });
      return r.json().then(function (p) {
        preview = p; pick = p.mapping;
        fieldsBox.textContent = '';
        p.fields.forEach(function (f) {
          var id = 'map_' + f.key, sel = el('select', null, { id: id });
          sel.appendChild(el('option', 'Not in the file', { value: '' }));
          p.headers.forEach(function (h, i) { var o = el('option', h || 'Column ' + (i + 1), { value: String(i) }); if (i === pick[f.key]) o.selected = true; sel.appendChild(o); });
          sel.addEventListener('change', function () { pick[f.key] = sel.value === '' ? null : Number(sel.value); draw(); });
          fieldsBox.appendChild(el('label', f.label + (f.required ? ' (required)' : ''), { for: id })); fieldsBox.appendChild(sel);
        });
        map.hidden = false;
        draw();
      });
    }).catch(function () { show(false, 'We could not reach MakeTurn. Nothing was saved.'); });
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = new FormData();
    data.append('file', file.files[0]);
    data.append('mapping', JSON.stringify(pick));
    go.disabled = true;
    fetch(form.dataset.action, { method: 'POST', body: data, credentials: 'same-origin' }).then(function (r) {
      return (r.ok ? r.json().then(function (b) { return b.message; }) : failure(r)).then(function (m) { show(r.ok, m); go.disabled = false; });
    }).catch(function () { show(false, 'We could not reach MakeTurn. Nothing was saved.'); go.disabled = false; });
  });
})();

// Brochure editor (views/app/brochure.ejs): the instruction box and the Details form both go through /api/brochure,
// then the preview frame reloads. The form is read into a copy of the saved doc, so facts it has no field for stay as saved.
(function () {
  var root = document.getElementById('bro');
  if (!root) return;
  var doc = JSON.parse(document.getElementById('bro-doc').textContent);
  var url = '/api/brochure/' + root.dataset.id;
  var headers = { 'Content-Type': 'application/json', 'X-Company-Id': root.dataset.company };
  var frame = document.getElementById('bro-frame'), frameSrc = frame.getAttribute('src');
  var fields = Array.prototype.slice.call(document.querySelectorAll('#bro-details [data-path]'));

  function el(tag, text) { var e = document.createElement(tag); if (text != null) e.textContent = text; return e; }
  function say(id, ok, text) { var b = document.getElementById(id); b.className = ok ? 'msg' : 'msg err'; b.textContent = text; b.hidden = false; }
  function refresh() { frame.src = frameSrc + (frameSrc.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(); }
  function get(path) { return path.split('.').reduce(function (o, k) { return o == null ? o : o[k]; }, doc); }
  function problems(r) {
    return r.json().catch(function () { return {}; }).then(function (b) {
      return b.errors ? b.errors.map(function (e) { return e.path + ' ' + e.message; }).join('. ') : 'That did not work. Please try again.';
    });
  }

  function fill() { fields.forEach(function (f) { var v = get(f.dataset.path); f.value = v == null ? '' : v; }); }

  function read() {
    var next = JSON.parse(JSON.stringify(doc));
    fields.forEach(function (f) {
      var keys = f.dataset.path.split('.'), o = next, v = f.value.trim();
      for (var i = 0; i < keys.length - 1; i++) o = o[keys[i]] = o[keys[i]] || {};
      var last = keys[keys.length - 1];
      if (v === '') delete o[last]; else o[last] = f.type === 'number' ? Number(v) : v;
    });
    var l = next.property.listing;
    ['sale', 'lease'].forEach(function (k) { if (l[k] && !l[k].display) delete l[k]; });
    return next;
  }

  document.getElementById('bro-details').addEventListener('submit', function (e) {
    e.preventDefault();
    fetch(url, { method: 'PUT', headers: headers, credentials: 'same-origin', body: JSON.stringify({ doc: read() }) }).then(function (r) {
      if (!r.ok) return problems(r).then(function (m) { say('bro-save', false, m); });
      return r.json().then(function (b) { doc = b.doc; say('bro-save', true, 'Saved.'); refresh(); });
    }).catch(function () { say('bro-save', false, 'We could not reach the server. Please try again.'); });
  });

  document.getElementById('bro-compose').addEventListener('submit', function (e) {
    e.preventDefault();
    var box = document.getElementById('bro-text'), text = box.value.trim(), go = e.target.querySelector('button');
    if (!text) return;
    go.disabled = true;
    fetch(url + '/compose', { method: 'POST', headers: headers, credentials: 'same-origin', body: JSON.stringify({ instruction: text }) }).then(function (r) {
      if (!r.ok) return problems(r).then(function (m) { say('bro-msg', false, m); });
      return r.json().then(function (b) {
        doc = b.doc; box.value = ''; fill(); refresh();
        document.getElementById('bro-msg').hidden = true;
        var qs = document.getElementById('bro-questions');
        qs.textContent = '';
        b.questions.forEach(function (q) { qs.appendChild(el('li', q)); });
        qs.hidden = !b.questions.length;
        var item = el('li'), list = el('ul');
        item.appendChild(el('b', text));
        (b.changes.length ? b.changes : ['No changes']).forEach(function (c) { list.appendChild(el('li', c)); });
        item.appendChild(list);
        var history = document.getElementById('bro-history');
        history.insertBefore(item, history.firstChild);
        document.getElementById('bro-none').hidden = true;
      });
    }).catch(function () { say('bro-msg', false, 'We could not reach the server. Please try again.'); }).then(function () { go.disabled = false; });
  });
})();
