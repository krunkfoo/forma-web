/* Sample turn demo. Vanilla JS, no storage, no network. Data comes from sample-data.js (window.SAMPLE). */
(function () {
  var pins = window.SAMPLE.pins;
  var PLAN = { P1: [31, 38], P2: [78, 38], P3: [50, 82] };  // pin positions on the plan, in percent
  var CHOICES = [['touchup', 'Touch up'], ['repaint', 'Repaint']];
  var state;

  function $(id) { return document.getElementById(id); }
  function money(n) { return '$' + n.toLocaleString('en-US'); }
  function img(pin, kind) { return 'img/sample-' + pin.img + '-' + kind + '.svg'; }
  function list(items) { return '<ul>' + items.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>'; }
  function reset() { state = { sel: null, choice: {}, rev: 0, view: 'contractor' }; }
  function count() { return Object.keys(state.choice).length; }
  function done() { return count() === pins.length; }

  function renderPins() {
    $('pins').innerHTML = pins.map(function (p, i) {
      var pos = PLAN[p.id];
      var cls = 'pin-btn' + (state.choice[i] ? ' seen' : '');
      var label = 'Pin ' + p.id + ', ' + p.room + (state.choice[i] ? ', work chosen' : ', not chosen yet');
      return '<button type="button" class="' + cls + '" data-i="' + i + '" style="left:' + pos[0] + '%;top:' + pos[1] + '%" aria-pressed="' + (state.sel === i) + '" aria-label="' + label + '"><span>' + p.id + '</span></button>';
    }).join('');
  }

  function renderDetail() {
    var el = $('detail');
    if (state.sel === null) {
      el.innerHTML = '<h2>2. Choose the work</h2><p>Tap a pin on the plan to begin.</p>';
      return;
    }
    var p = pins[state.sel];
    el.innerHTML =
      '<h2>2. Choose the work</h2>' +
      '<p><strong>' + p.id + ' &middot; ' + p.room + ' ' + p.surface + '</strong></p>' +
      '<div class="condition"><img src="' + img(p, 'before') + '" width="600" height="400" alt="' + p.alt + '">' +
      '<span class="pin-dot" style="left:' + p.pin[0] + '%;top:' + p.pin[1] + '%" aria-hidden="true">' + p.id + '</span>' +
      '<span class="tag">Sample photo</span></div>' +
      '<p class="small" style="margin-top:8px">Note: ' + p.note + '</p>' +
      '<fieldset class="pick"><legend>What should happen to the ' + p.surface + '?</legend><div class="seg">' +
      CHOICES.map(function (c) {
        return '<label><input type="radio" name="choice" value="' + c[0] + '"' + (state.choice[state.sel] === c[0] ? ' checked' : '') + '><span>' + c[1] + '</span></label>';
      }).join('') + '</div></fieldset>';
  }

  function contractorView() {
    return '<ol class="lines">' + pins.map(function (p, i) {
      var c = state.choice[i];
      if (!c) return '<li class="ln empty"><div class="ln-top"><strong>' + p.id + ' &middot; ' + p.room + '</strong></div><p class="small">Not chosen yet. Tap pin ' + p.id + ' on the plan.</p></li>';
      var o = p[c];
      var qty = o.qty === 'Measure on site' ? '<strong>' + o.qty + '</strong>' : o.qty;
      return '<li class="ln"><div class="ln-top"><strong>' + p.id + ' &middot; ' + p.room + '</strong><span class="qty">' + qty + '</span></div>' +
        '<p class="act">' + o.action + '</p>' +
        '<p class="small">Prep: ' + o.prep + '. Coats: ' + o.coats + '. ' + o.finish + '. Note: ' + p.note + '</p>' +
        '<div class="incl"><div><h4>Included</h4>' + list(o.included) + '</div><div><h4>Not included</h4>' + list(o.excluded) + '</div></div></li>';
    }).join('') + '</ol>';
  }

  function ownerView() {
    var total = 0;
    var rooms = pins.map(function (p, i) {
      var c = state.choice[i];
      var after = c
        ? '<img src="' + img(p, c) + '" width="600" height="400" alt="Sample preview of the ' + p.surface + ' after ' + (c === 'repaint' ? 'repainting' : 'touch up') + '.">'
        : '<div class="none">Choose the work to see a preview</div>';
      var text = '<p>Work not chosen yet.</p>';
      if (c) {
        total += p[c].price;
        text = '<p>' + p[c].action + '. ' + p[c].finish + '.</p><p class="small">Not included: ' + p[c].excluded.join(', ').toLowerCase() + '.</p>';
      }
      return '<li><h4>' + p.room + '</h4><div class="own-pics">' +
        '<figure><img src="' + img(p, 'before') + '" width="600" height="400" alt="' + p.alt + '"><figcaption>Current condition. Sample photo.</figcaption></figure>' +
        '<figure>' + after + '<figcaption>Proposed finish. Sample preview.</figcaption></figure></div>' + text + '</li>';
    }).join('');
    return '<ul class="own">' + rooms + '</ul>' +
      '<p class="total-line"><span>Selected bid total</span><strong>' + (count() ? money(total) : 'Nothing chosen yet') + '</strong></p>' +
      '<p class="small" style="margin:0">Sample data. Prices are made up. Photos and previews are illustrations.</p>';
  }

  function renderScope() {
    $('rev').textContent = state.rev ? 'Rev ' + state.rev : 'Draft';
    $('view').innerHTML = state.view === 'owner' ? ownerView() : contractorView();
    $('v-contractor').setAttribute('aria-pressed', state.view === 'contractor');
    $('v-owner').setAttribute('aria-pressed', state.view === 'owner');
    $('progress').textContent = done()
      ? 'Walkthrough finished. All ' + pins.length + ' pins have work chosen.'
      : count() + ' of ' + pins.length + ' pins have work chosen.';
    $('finish-text').textContent = done() ? 'Walkthrough finished. The door is open.' : 'Choose work for every pin to finish the walkthrough.';
    $('mk').setAttribute('class', 'mk' + (done() ? ' open' : ''));
    renderPins();
  }

  function render() { renderDetail(); renderScope(); }

  function choose(i, c) {
    var was = state.choice[i];
    if (was === c) return;
    state.choice[i] = c;
    if (done() && !state.rev) state.rev = 1;           // the first complete scope is Rev 1
    else if (state.rev) state.rev += 1;                // any later change makes a new revision
    renderScope();
  }

  $('pins').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-i]');
    if (!b) return;
    state.sel = Number(b.getAttribute('data-i'));
    render();
    $('pins').querySelector('[data-i="' + state.sel + '"]').focus({ preventScroll: true });
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    $('detail').scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  });
  $('detail').addEventListener('change', function (e) {
    if (e.target.name === 'choice') choose(state.sel, e.target.value);
  });
  $('v-contractor').addEventListener('click', function () { state.view = 'contractor'; renderScope(); });
  $('v-owner').addEventListener('click', function () { state.view = 'owner'; renderScope(); });
  $('reset').addEventListener('click', function () { reset(); render(); });

  reset();
  render();
})();
