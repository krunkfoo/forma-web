(() => {
  'use strict';
  const scan = JSON.parse(document.getElementById('scan-data').textContent);
  const canvases = [document.getElementById('view3d'), document.getElementById('view2d')];
  const hits = [[], []];
  const all = [...(scan.floors || []).flatMap(f => f.outline || []), ...(scan.walls || []).flatMap(w => [
    { x: w.centre.x - w.axis.x * w.length / 2, y: w.centre.y - w.axis.y * w.length / 2 },
    { x: w.centre.x + w.axis.x * w.length / 2, y: w.centre.y + w.axis.y * w.length / 2 }])];
  const bounds = all.length ? { minX: Math.min(...all.map(p => p.x)), maxX: Math.max(...all.map(p => p.x)), minY: Math.min(...all.map(p => p.y)), maxY: Math.max(...all.map(p => p.y)) } : { minX: -2, maxX: 2, minY: -2, maxY: 2 };
  const cx = (bounds.minX + bounds.maxX) / 2, cy = (bounds.minY + bounds.maxY) / 2;
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 2);
  const feet = m => { const inches = Math.round(Math.abs(m) * 39.37007874); return `${Math.floor(inches / 12)}′ ${inches % 12}″`; };
  const flagged = item => item.mark === 'suggested' || item.mark === 'assumed';
  const category = o => o.userCategory || (o.roomPlanConfidence >= .95 ? o.category : 'object');
  const location = o => o.transform?.length === 16 ? { x: o.transform[12], y: o.transform[14] } : { x: o.legacyCentre?.x || 0, y: o.legacyCentre?.z || 0 };
  const label = (ctx, str, x, y) => { ctx.fillStyle = '#173b32'; ctx.font = '12px system-ui'; ctx.fillText(str, x + 5, y - 5); };

  function draw(canvas, index) {
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr); canvas.height = Math.round(canvas.clientHeight * dpr);
    const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const scale = Math.min(w / (span * (index ? 1.35 : 2.15)), h / (span * (index ? 1.35 : 1.8)));
    const project = index ? (x, y, z = 0) => ({ x: w / 2 + (x - cx) * scale, y: h / 2 + (y - cy) * scale - z * scale })
      : (x, y, z = 0) => ({ x: w / 2 + ((x - cx) - (y - cy)) * scale * .78, y: h * .66 + ((x - cx) + (y - cy)) * scale * .36 - z * scale * .8 });
    hits[index] = [];
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const floor of scan.floors || []) {
      if (!floor.outline?.length) continue;
      ctx.beginPath(); floor.outline.forEach((p, i) => { const q = project(p.x, p.y); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); }); ctx.closePath();
      ctx.fillStyle = '#dce8da'; ctx.fill(); ctx.strokeStyle = '#b4c9ba'; ctx.stroke();
    }
    for (const wall of scan.walls || []) {
      const openings = (scan.openings || []).filter(o => o.wallID === wall.id).map(o => ({ start: Math.max(0, o.offset - o.width / 2), end: Math.min(wall.length, o.offset + o.width / 2), o })).sort((a, b) => a.start - b.start);
      const pieces = []; let cursor = 0;
      for (const cut of openings) { if (cut.start > cursor) pieces.push([cursor, cut.start, 0, wall.height]); if (!index && cut.o.kind === 'window' && cut.o.sillHeight > 0) pieces.push([cut.start, cut.end, 0, cut.o.sillHeight]); if (!index && cut.o.sillHeight + cut.o.height < wall.height) pieces.push([cut.start, cut.end, cut.o.sillHeight + cut.o.height, wall.height]); cursor = Math.max(cursor, cut.end); }
      if (cursor < wall.length) pieces.push([cursor, wall.length, 0, wall.height]);
      for (const [start, end, low, high] of pieces) {
        const at = (t, z) => project(wall.centre.x + wall.axis.x * (t - wall.length / 2), wall.centre.y + wall.axis.y * (t - wall.length / 2), z + (wall.centreHeight || 0));
        const a = at(start, low), b = at(end, low), c = at(end, index ? low : high), d = at(start, index ? low : high);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); if (!index) { ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); } ctx.closePath();
        ctx.fillStyle = flagged(wall) ? '#f0dcc1' : '#89ad9e'; if (!index) ctx.fill();
        ctx.lineWidth = index ? 7 : 1.5; ctx.strokeStyle = flagged(wall) ? '#b47637' : '#315b4d'; ctx.setLineDash(flagged(wall) ? [7, 5] : []); ctx.stroke(); ctx.setLineDash([]);
        hits[index].push({ item: wall, type: 'wall', x: Math.min(a.x, b.x, c.x, d.x) - 8, y: Math.min(a.y, b.y, c.y, d.y) - 8, w: Math.max(a.x, b.x, c.x, d.x) - Math.min(a.x, b.x, c.x, d.x) + 16, h: Math.max(a.y, b.y, c.y, d.y) - Math.min(a.y, b.y, c.y, d.y) + 16 });
      }
      if (flagged(wall)) { const p = project(wall.centre.x, wall.centre.y, index ? 0 : wall.height); label(ctx, wall.mark, p.x, p.y); }
    }
    for (const o of scan.objects || []) {
      const p = location(o), halfX = o.size.x / 2, halfY = o.size.z / 2;
      const corners = [[-halfX,-halfY], [halfX,-halfY], [halfX,halfY], [-halfX,halfY]].map(([dx,dy]) => project(p.x+dx,p.y+dy,0));
      ctx.beginPath(); corners.forEach((q,i) => i ? ctx.lineTo(q.x,q.y) : ctx.moveTo(q.x,q.y)); ctx.closePath();
      ctx.fillStyle = flagged(o) ? '#f8e7cb' : '#c5d1c2'; ctx.fill(); ctx.strokeStyle = flagged(o) ? '#b47637' : '#4b6656'; ctx.lineWidth = 2; ctx.setLineDash(flagged(o) ? [6,4] : []); ctx.stroke(); ctx.setLineDash([]);
      if (!index) { const top = corners.map((_,i) => { const [dx,dy] = [[-halfX,-halfY], [halfX,-halfY], [halfX,halfY], [-halfX,halfY]][i]; return project(p.x+dx,p.y+dy,o.size.y); }); ctx.beginPath(); top.forEach((q,i) => i ? ctx.lineTo(q.x,q.y) : ctx.moveTo(q.x,q.y)); ctx.closePath(); ctx.fillStyle = flagged(o) ? '#f5d8a9' : '#9eb4a4'; ctx.fill(); ctx.stroke(); for(let i=0;i<4;i++){ ctx.beginPath(); ctx.moveTo(corners[i].x,corners[i].y);ctx.lineTo(top[i].x,top[i].y);ctx.stroke(); } }
      const center = project(p.x,p.y,index ? 0 : o.size.y); label(ctx, `${category(o)}${flagged(o) ? ` · ${o.mark}` : ''}`, center.x, center.y);
      const pts = index ? corners : [...corners, ...corners.map((_,i) => { const [dx,dy] = [[-halfX,-halfY], [halfX,-halfY], [halfX,halfY], [-halfX,halfY]][i]; return project(p.x+dx,p.y+dy,o.size.y); })];
      hits[index].push({ item:o,type:'object',x:Math.min(...pts.map(q=>q.x))-8,y:Math.min(...pts.map(q=>q.y))-8,w:Math.max(...pts.map(q=>q.x))-Math.min(...pts.map(q=>q.x))+16,h:Math.max(...pts.map(q=>q.y))-Math.min(...pts.map(q=>q.y))+16 });
    }
  }
  canvases.forEach((canvas,index) => canvas?.addEventListener('click', e => { const r = canvas.getBoundingClientRect(), x=e.clientX-r.left,y=e.clientY-r.top; const found=[...hits[index]].reverse().find(h => x>=h.x && x<=h.x+h.w && y>=h.y && y<=h.y+h.h); if (!found) return; const i=found.item; alert(found.type==='wall' ? `Wall: ${feet(i.length)} long × ${feet(i.height)} high${flagged(i) ? ` · ${i.mark}` : ''}` : `${category(i)}: ${feet(i.size.x)} × ${feet(i.size.z)} × ${feet(i.size.y)} high${flagged(i) ? ` · ${i.mark}` : ''}`); }));
  const render = () => canvases.forEach((canvas, index) => { if (canvas) draw(canvas, index); });
  addEventListener('resize', render); render();
})();
