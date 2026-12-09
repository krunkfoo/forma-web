(() => {
  const read = id => JSON.parse(document.getElementById(id).textContent);
  const rooms = read('rooms-data'), furniture = read('furniture-data');
  const width = document.getElementById('item-width'), depth = document.getElementById('item-depth');
  const selector = document.getElementById('common-item'), results = document.getElementById('fit-results');
  document.getElementById('size-source').textContent = furniture.sourceNote;
  function show() {
    const w = Number(width.value), d = Number(depth.value);
    results.replaceChildren();
    if (!(w > 0 && d > 0)) return;
    for (const room of rooms) {
      const fits = (w + 4 <= room.widthInches && d + 4 <= room.depthInches) || (d + 4 <= room.widthInches && w + 4 <= room.depthInches);
      const li = document.createElement('p'); li.textContent = `${room.name}: ${fits ? 'Fits' : 'Almost fits · measure first'}`; li.className = fits ? 'fits' : 'almost'; results.append(li);
    }
    if (!rooms.length) results.textContent = 'No measured room sizes available.';
  }
  selector.addEventListener('change', () => { const item = furniture.items[selector.value]; width.value = item?.widthInches || ''; depth.value = item?.depthInches || ''; show(); });
  for (const input of [width, depth]) input.addEventListener('input', () => { selector.value = ''; show(); });
  const track = document.querySelector('.carousel');
  for (const button of document.querySelectorAll('[data-slide]')) button.addEventListener('click', () => track.scrollBy({ left: (button.dataset.slide === 'next' ? 1 : -1) * track.clientWidth, behavior: 'smooth' }));
  const toggle = document.getElementById('staging-toggle');
  if (toggle) toggle.addEventListener('click', () => { const staged = document.getElementById('staged-images'), photographed = document.getElementById('photographed-images'); staged.hidden = !staged.hidden; photographed.hidden = !staged.hidden; toggle.setAttribute('aria-pressed', String(!staged.hidden)); });
  const share = document.getElementById('share-listing');
  if (share) share.addEventListener('click', async () => {
    if (navigator.share) {
      try { await navigator.share({ title: document.title, url: location.href }); } catch (_) {}
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(location.href);
      share.textContent = 'Link copied';
    }
  });
})();
