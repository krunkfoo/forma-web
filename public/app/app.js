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

// CSV unit import: read the file here, show how its columns map, and only then post. The server side is built
// separately, so a 501 is a normal answer for now.
(function () {
  var form = document.getElementById('csv-form');
  if (!form) return;
  var FIELDS = [['property', 'Property', true], ['unit', 'Unit', true], ['floor_plan', 'Floor plan'], ['beds', 'Beds'], ['baths', 'Baths'],
    ['owner', 'Owner'], ['owner_email', 'Owner email'], ['external_id', 'External id']];
  var file = document.getElementById('csvfile'), map = document.getElementById('csv-map'), fieldsBox = document.getElementById('csv-fields');
  var table = document.getElementById('csv-preview'), note = document.getElementById('csv-note'), go = document.getElementById('csv-go'), result = document.getElementById('csv-result');
  var rows = [], pick = {};

  function parse(text) {
    var out = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); out.push(row); }
    return out.filter(function (r) { return r.some(function (x) { return x.trim() !== ''; }); });
  }
  function el(tag, text, attrs) { var e = document.createElement(tag); if (text != null) e.textContent = text; for (var k in (attrs || {})) e.setAttribute(k, attrs[k]); return e; }

  function draw() {
    var head = rows[0].map(function (h) { return h.trim(); }), body = rows.slice(1);
    var missing = FIELDS.filter(function (f) { return f[2] && pick[f[0]] == null; });
    table.textContent = '';
    var thead = el('thead'), tr = el('tr');
    FIELDS.forEach(function (f) { if (pick[f[0]] != null) tr.appendChild(el('th', f[1])); });
    thead.appendChild(tr); table.appendChild(thead);
    var tb = el('tbody');
    body.slice(0, 5).forEach(function (r) {
      var t = el('tr');
      FIELDS.forEach(function (f) { if (pick[f[0]] != null) t.appendChild(el('td', (r[pick[f[0]]] || '').trim())); });
      tb.appendChild(t);
    });
    table.appendChild(tb);
    var bad = body.filter(function (r) { return missing.length || FIELDS.some(function (f) { return f[2] && !(r[pick[f[0]]] || '').trim(); }); }).length;
    note.textContent = 'Showing 5 of ' + body.length + ' rows.' + (bad ? ' ' + bad + ' rows are missing a property or unit and would be skipped.' : '');
    go.disabled = missing.length > 0 || !body.length;
    if (missing.length) note.textContent = 'Choose a column for ' + missing.map(function (f) { return f[1].toLowerCase(); }).join(' and ') + ' to continue.';
  }

  file.addEventListener('change', function () {
    result.hidden = true;
    var f = file.files[0];
    if (!f) { map.hidden = true; return; }
    var reader = new FileReader();
    reader.onload = function () {
      rows = parse(String(reader.result));
      if (rows.length < 2) { map.hidden = true; result.className = 'msg err'; result.textContent = 'That file has no rows to import. The first row should be the column names.'; result.hidden = false; return; }
      var head = rows[0].map(function (h) { return h.trim().toLowerCase().replace(/[\s-]+/g, '_'); });
      fieldsBox.textContent = '';
      pick = {};
      FIELDS.forEach(function (fd) {
        var id = 'map_' + fd[0], idx = head.indexOf(fd[0]);
        pick[fd[0]] = idx >= 0 ? idx : null;
        var label = el('label', fd[1] + (fd[2] ? ' (required)' : ''), { for: id }), sel = el('select', null, { id: id });
        sel.appendChild(el('option', 'Not in the file', { value: '' }));
        rows[0].forEach(function (h, i) { var o = el('option', h.trim() || 'Column ' + (i + 1), { value: String(i) }); if (i === idx) o.selected = true; sel.appendChild(o); });
        sel.addEventListener('change', function () { pick[fd[0]] = sel.value === '' ? null : Number(sel.value); draw(); });
        fieldsBox.appendChild(label); fieldsBox.appendChild(sel);
      });
      map.hidden = false;
      draw();
    };
    reader.readAsText(f);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = new FormData();
    data.append('file', file.files[0]);
    data.append('mapping', JSON.stringify(pick));
    go.disabled = true;
    fetch(form.dataset.action, { method: 'POST', body: data, credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        result.className = r.ok ? 'msg' : 'msg err';
        result.textContent = r.ok ? 'Units imported.' : (b.message || 'The import did not run. Nothing was saved.');
        result.hidden = false; go.disabled = false;
      });
    }).catch(function () { result.className = 'msg err'; result.textContent = 'We could not reach MakeTurn. Nothing was saved.'; result.hidden = false; go.disabled = false; });
  });
})();
