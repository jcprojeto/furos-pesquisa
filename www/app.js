// ===== App principal =====
const $ = s => document.querySelector(s);
const toast = (m, t = 2600) => { const e = $('#toast'); e.textContent = m; e.style.display = 'block'; clearTimeout(e._t); e._t = setTimeout(() => e.style.display = 'none', t); };

// Paleta para os metros (cada metro uma cor; pode ser alterada)
const PALETTE = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f0', '#f032e6', '#bcf60c', '#fabebe', '#008080', '#e6beff', '#9a6324', '#fffac8', '#800000', '#aaffc3', '#808000', '#ffd8b1', '#000075', '#808080'];
const meterColor = i => PALETTE[i % PALETTE.length];

const App = window.App = {
  holes: [], current: null, markers: {}, gps: null, tapMode: false,

  async init() {
    this.initNav();
    this.initMap();
    await this.reload();
    this.initGPS();
    this.bindUI();
  },

  initNav() {
    document.querySelectorAll('nav button').forEach(b => b.onclick = () => this.show(b.dataset.view));
  },
  show(v) {
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    document.querySelectorAll('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
    if (v === 'map') setTimeout(() => this.map.invalidateSize(), 50);
    if (v === 'list') this.renderList();
    if (v === 'photos') this.renderPhotos();
    if (v === '3d') window.Viewer3D && Viewer3D.onShow();
  },

  // ---------- MAPA ----------
  initMap() {
    this.map = L.map('map', { zoomControl: true }).setView([-15.8, -47.9], 4);
    this.layers = {
      sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Esri' }),
      osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }),
      topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: 'OpenTopoMap' })
    };
    this.layerOrder = ['sat', 'topo', 'osm']; this.layerIdx = 0;
    this.layers.sat.addTo(this.map);
    this.map.on('click', e => {
      if (!this.tapMode) return;
      this.tapMode = false; $('#btn-add-tap').classList.remove('on');
      this.newHole({ lat: e.latlng.lat, lon: e.latlng.lng });
    });
  },
  holeIcon(h) {
    return L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11],
      html: `<div style="width:22px;height:22px;border-radius:50%;background:#f0a830;border:3px solid #111;box-shadow:0 0 0 2px #fff"></div>` });
  },
  drawMarkers() {
    Object.values(this.markers).forEach(m => m.remove()); this.markers = {};
    this.holes.forEach(h => {
      const m = L.marker([h.lat, h.lon], { icon: this.holeIcon(h), draggable: false }).addTo(this.map)
        .bindTooltip(h.name, { permanent: true, direction: 'right', className: 'hole-label', offset: [12, 0] });
      m.on('click', () => this.openHole(h.id));
      this.markers[h.id] = m;
    });
  },

  // ---------- GPS ----------
  initGPS() {
    if (!navigator.geolocation) return $('#gps-info').textContent = 'GPS indisponível';
    navigator.geolocation.watchPosition(p => {
      const c = p.coords; this.gps = c;
      const u = Geo.latLonToUtm(c.latitude, c.longitude);
      $('#gps-info').innerHTML = `${c.latitude.toFixed(6)}, ${c.longitude.toFixed(6)} ±${Math.round(c.accuracy)}m` +
        `${c.altitude != null ? ' | Alt ' + c.altitude.toFixed(1) + 'm' : ''}<br>UTM ${u.zone}${u.hem} E ${u.E.toFixed(1)} N ${u.N.toFixed(1)}`;
      const ll = [c.latitude, c.longitude];
      if (!this.gpsMarker) {
        this.gpsMarker = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#1e90ff', fillOpacity: 1 }).addTo(this.map);
        this.gpsCircle = L.circle(ll, { radius: c.accuracy, color: '#1e90ff', weight: 1, fillOpacity: .1 }).addTo(this.map);
      } else { this.gpsMarker.setLatLng(ll); this.gpsCircle.setLatLng(ll).setRadius(c.accuracy); }
    }, e => $('#gps-info').textContent = 'GPS: ' + e.message, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  },

  // ---------- DADOS ----------
  async reload() {
    this.holes = (await DB.allHoles()).sort((a, b) => a.name.localeCompare(b.name, 'pt', { numeric: true }));
    this.drawMarkers();
    this.fill3DSelect();
    if (this.holes.length && !this._fitted) { this._fitted = true; this.fitAll(); }
  },
  fitAll() {
    if (!this.holes.length) return;
    this.map.fitBounds(L.latLngBounds(this.holes.map(h => [h.lat, h.lon])).pad(0.3), { maxZoom: 17 });
  },
  fill3DSelect() {
    const s = $('#sel-3d-hole'); if (!s) return;
    const v = s.value;
    s.innerHTML = '<option value="">Todos os furos</option>' + this.holes.map(h => `<option value="${h.id}">${h.name}</option>`).join('');
    s.value = v;
  },
  makeHole(o) {
    return { id: uid(), name: o.name || `FURO-${String(this.holes.length + 1).padStart(3, '0')}`, lat: o.lat, lon: o.lon,
      alt: o.alt ?? null, diameter: 3, depth: 0, azimuth: 0, dip: 90, date: new Date().toISOString().slice(0, 10),
      notes: '', meters: [], created: Date.now() };
  },
  async newHole(o) {
    const h = this.makeHole(o);
    if (!o.name) { const n = prompt('Nome do furo:', h.name); if (n === null) return; h.name = n.trim() || h.name; }
    await DB.putHole(h); await this.reload();
    this.openHole(h.id); toast('Furo criado: ' + h.name);
  },
  async save() {
    const h = this.current; if (!h) return;
    h.depth = h.meters.length;
    await DB.putHole(h);
    const idx = this.holes.findIndex(x => x.id === h.id); if (idx >= 0) this.holes[idx] = h;
    this.markers[h.id] && this.markers[h.id].setLatLng([h.lat, h.lon]).setTooltipContent(h.name);
    this.fill3DSelect();
    window.Viewer3D && Viewer3D.refreshHole(h);
  },

  // ---------- PAINEL LATERAL ----------
  async openHole(id, meterIdx = null) {
    const h = await DB.getHole(id); if (!h) return;
    this.current = h;
    $('#side-title').textContent = h.name;
    $('#side').classList.add('open');
    await this.renderSide(meterIdx);
  },
  closeSide() { $('#side').classList.remove('open'); this.current = null; },

  async renderSide(openMeter = null) {
    const h = this.current, b = $('#side-body');
    const photos = await DB.photosOf(h.id);
    const u = Geo.latLonToUtm(h.lat, h.lon);
    b.innerHTML = `
      <label>Nome <input id="f-name" value="${h.name}"></label>
      <div class="grid2">
        <label>Latitude <input id="f-lat" type="number" step="any" value="${h.lat}"></label>
        <label>Longitude <input id="f-lon" type="number" step="any" value="${h.lon}"></label>
      </div>
      <small style="color:var(--mut)">UTM ${u.zone}${u.hem}: E ${u.E.toFixed(2)} | N ${u.N.toFixed(2)}</small>
      <div class="grid2">
        <label>Cota (m) <input id="f-alt" type="number" step="any" value="${h.alt ?? ''}"></label>
        <label>Diâmetro (polegadas)
          <select id="f-diam">${[2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 8, 10, 12].map(d => `<option ${d == h.diameter ? 'selected' : ''}>${d}</option>`).join('')}
          ${[2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 8, 10, 12].includes(+h.diameter) ? '' : `<option selected>${h.diameter}</option>`}<option value="outro">Outro…</option></select></label>
        <label>Azimute (°) <input id="f-az" type="number" value="${h.azimuth}"></label>
        <label>Inclinação (° , 90 = vertical) <input id="f-dip" type="number" value="${h.dip}"></label>
        <label>Data <input id="f-date" type="date" value="${h.date}"></label>
        <label>Profundidade <input disabled value="${h.meters.length} m"></label>
      </div>
      <label>Observações <textarea id="f-notes" rows="2">${h.notes || ''}</textarea></label>
      <div class="row">
        <button class="btn sm ghost" id="b-here">Usar posição GPS atual</button>
        <button class="btn sm ghost" id="b-goto">Ver no mapa</button>
        <button class="btn sm ghost" id="b-3d">Ver em 3D</button>
        <button class="btn sm red" id="b-del">Excluir furo</button>
      </div>
      <h3 style="margin:16px 0 4px">Metros perfurados</h3>
      <div id="meters"></div>
      <div class="row" style="margin-top:8px">
        <button class="btn" id="b-addm">+ Adicionar metro</button>
        <button class="btn ghost" id="b-addn">+ Vários metros</button>
      </div>`;

    const mw = $('#meters');
    h.meters.forEach((m, i) => {
      const ph = photos.filter(p => p.meter === i);
      const d = document.createElement('div');
      d.className = 'meter' + (openMeter === i ? ' open hl' : '');
      d.innerHTML = `
        <div class="meter-h"><span class="sw" style="background:${m.color}"></span>
          <b>${i}–${i + 1} m</b> <span>${m.material || ''}</span><span class="cnt">📷 ${ph.length}</span></div>
        <div class="meter-b">
          <div class="grid2">
            <label>Material <input data-k="material" value="${m.material || ''}" placeholder="Ex.: Laterita, Saprolito…"></label>
            <label>Cor no 3D <input data-k="color" type="color" value="${m.color}"></label>
          </div>
          <label>Descrição <textarea data-k="desc" rows="2">${m.desc || ''}</textarea></label>
          <label>Recuperação (%) <input data-k="recovery" type="number" min="0" max="100" value="${m.recovery ?? ''}"></label>
          <div class="thumbs">${ph.map(p => `<div class="thumb"><img data-ph="${p.id}" src="${URL.createObjectURL(p.blob)}"><button data-delph="${p.id}">✕</button></div>`).join('')}</div>
          <div class="row">
            <label class="btn sm">📷 Câmera<input type="file" accept="image/*" capture="environment" data-add="${i}" hidden></label>
            <label class="btn sm ghost">🖼 Galeria<input type="file" accept="image/*" multiple data-add="${i}" hidden></label>
            ${i === h.meters.length - 1 ? `<button class="btn sm red" data-delm="${i}">Remover metro</button>` : ''}
          </div>
        </div>`;
      d.querySelector('.meter-h').onclick = () => d.classList.toggle('open');
      d.querySelectorAll('[data-k]').forEach(inp => inp.onchange = () => {
        m[inp.dataset.k] = inp.type === 'number' ? (inp.value === '' ? null : +inp.value) : inp.value;
        if (inp.dataset.k === 'color') d.querySelector('.sw').style.background = inp.value;
        if (inp.dataset.k === 'material') d.querySelector('.meter-h span:nth-of-type(2)').textContent = inp.value;
        this.save();
      });
      mw.appendChild(d);
    });

    // eventos
    const bind = (id, k, f = v => v) => $(id).onchange = e => { h[k] = f(e.target.value); this.save(); if (k === 'name') $('#side-title').textContent = h.name; };
    bind('#f-name', 'name', v => v.trim() || h.name);
    bind('#f-lat', 'lat', parseFloat); bind('#f-lon', 'lon', parseFloat);
    bind('#f-alt', 'alt', v => v === '' ? null : parseFloat(v));
    bind('#f-az', 'azimuth', parseFloat); bind('#f-dip', 'dip', parseFloat);
    bind('#f-date', 'date'); bind('#f-notes', 'notes');
    $('#f-diam').onchange = e => {
      let v = e.target.value;
      if (v === 'outro') { v = prompt('Diâmetro em polegadas:', h.diameter); if (!v || isNaN(+v.replace(',', '.'))) return this.renderSide(); v = +v.replace(',', '.'); }
      h.diameter = +v; this.save(); this.renderSide();
    };
    $('#b-here').onclick = () => {
      if (!this.gps) return toast('Aguardando sinal de GPS…');
      h.lat = this.gps.latitude; h.lon = this.gps.longitude; if (this.gps.altitude != null) h.alt = +this.gps.altitude.toFixed(1);
      this.save(); this.renderSide();
    };
    $('#b-goto').onclick = () => { this.show('map'); this.map.setView([h.lat, h.lon], 18); };
    $('#b-3d').onclick = () => { this.closeSide(); $('#sel-3d-hole').value = h.id; this.show('3d'); Viewer3D.build(); };
    $('#b-del').onclick = async () => {
      if (!confirm(`Excluir o furo ${h.name} e todas as suas fotos?`)) return;
      await DB.delHole(h.id); this.closeSide(); await this.reload(); toast('Furo excluído');
    };
    $('#b-addm').onclick = () => this.addMeters(1);
    $('#b-addn').onclick = () => { const n = parseInt(prompt('Quantos metros adicionar?', '5')); if (n > 0) this.addMeters(n); };
    b.querySelectorAll('input[data-add]').forEach(inp => inp.onchange = async () => {
      const mi = +inp.dataset.add;
      for (const f of inp.files) await DB.putPhoto({ id: uid(), holeId: h.id, holeName: h.name, meter: mi, name: f.name, date: Date.now(), blob: await this.shrink(f) });
      toast(`${inp.files.length} foto(s) adicionada(s)`); this.renderSide(mi);
    });
    b.querySelectorAll('[data-delph]').forEach(x => x.onclick = async ev => {
      ev.stopPropagation(); if (!confirm('Excluir esta foto?')) return;
      const mi = +x.closest('.meter').querySelector('input[data-add]').dataset.add;
      await DB.delPhoto(x.dataset.delph); this.renderSide(mi);
    });
    b.querySelectorAll('[data-ph]').forEach(img => img.onclick = () => this.viewPhoto(img.src));
    b.querySelectorAll('[data-delm]').forEach(x => x.onclick = async () => {
      const mi = +x.dataset.delm;
      if (!confirm(`Remover o metro ${mi}–${mi + 1} e suas fotos?`)) return;
      for (const p of photos.filter(p => p.meter === mi)) await DB.delPhoto(p.id);
      h.meters.splice(mi, 1); await this.save(); this.renderSide();
    });
    if (openMeter != null) setTimeout(() => mw.children[openMeter]?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  },
  async addMeters(n) {
    const h = this.current;
    for (let k = 0; k < n; k++) { const i = h.meters.length; h.meters.push({ material: '', desc: '', color: meterColor(i), recovery: null }); }
    await this.save(); this.renderSide(h.meters.length - 1);
  },
  // Reduz fotos para economizar memória (máx. 1920 px)
  shrink(file) {
    return new Promise(res => {
      const img = new Image(); img.onload = () => {
        const s = Math.min(1, 1920 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(b => res(b || file), 'image/jpeg', 0.85); URL.revokeObjectURL(img.src);
      }; img.onerror = () => res(file); img.src = URL.createObjectURL(file);
    });
  },
  viewPhoto(src) { $('#viewer-img').src = src; $('#viewer').hidden = false; },

  // ---------- LISTA ----------
  renderList() {
    const q = $('#list-search').value.toLowerCase();
    $('#hole-list').innerHTML = this.holes.filter(h => h.name.toLowerCase().includes(q)).map(h => `
      <div class="hole-card"><div><b>${h.name}</b><small>${h.lat.toFixed(6)}, ${h.lon.toFixed(6)} · Ø ${h.diameter}" · ${h.meters.length} m · ${h.date}</small></div>
      <button class="btn sm" data-open="${h.id}">Abrir</button></div>`).join('') || '<p style="color:var(--mut)">Nenhum furo. Crie no mapa ou importe um arquivo.</p>';
    document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => this.openHole(b.dataset.open));
  },

  // ---------- FOTOS ----------
  async renderPhotos() {
    const q = $('#photo-search').value.toLowerCase();
    const all = await DB.allPhotos();
    const byHole = {};
    all.forEach(p => { const h = this.holes.find(x => x.id === p.holeId); if (!h || !h.name.toLowerCase().includes(q)) return; (byHole[h.name] = byHole[h.name] || { h, ps: [] }).ps.push(p); });
    const g = $('#photo-grid'); g.innerHTML = '';
    Object.keys(byHole).sort((a, b) => a.localeCompare(b, 'pt', { numeric: true })).forEach(n => {
      const { h, ps } = byHole[n];
      g.insertAdjacentHTML('beforeend', `<div class="ph-group">${n} (${ps.length})</div>`);
      ps.sort((a, b) => a.meter - b.meter).forEach(p => {
        const d = document.createElement('div'); d.className = 'ph';
        d.innerHTML = `<img src="${URL.createObjectURL(p.blob)}"><div>${n} · ${p.meter}–${p.meter + 1} m</div>`;
        d.querySelector('img').onclick = () => this.viewPhoto(d.querySelector('img').src);
        d.querySelector('div').onclick = () => this.openHole(h.id, p.meter);
        g.appendChild(d);
      });
    });
    if (!g.children.length) g.innerHTML = '<p style="color:var(--mut)">Nenhuma foto encontrada.</p>';
  },

  // ---------- IMPORT / EXPORT ----------
  async importFile(f) {
    try {
      const pts = await Geo.importFile(f);
      if (!pts.length) return toast('Nenhum ponto encontrado no arquivo');
      for (const p of pts) await DB.putHole(this.makeHole(p));
      this._fitted = false; await this.reload(); this.renderList();
      toast(`${pts.length} furo(s) importado(s)`); this.show('map'); this.fitAll();
    } catch (e) { alert('Erro ao importar: ' + e.message); }
  },
  download(name, text, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  },
  async backup() {
    const photos = await DB.allPhotos();
    const ph = await Promise.all(photos.map(async p => ({ ...p, blob: await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(p.blob); }) })));
    this.download(`furos_backup_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ holes: this.holes, photos: ph }), 'application/json');
  },
  async restore(f) {
    const d = JSON.parse(await f.text());
    for (const h of d.holes || []) await DB.putHole(h);
    for (const p of d.photos || []) await DB.putPhoto({ ...p, blob: await (await fetch(p.blob)).blob() });
    await this.reload(); this.renderList(); toast('Backup restaurado');
  },

  bindUI() {
    $('#side-close').onclick = () => this.closeSide();
    $('#viewer-close').onclick = () => $('#viewer').hidden = true;
    $('#btn-gps').onclick = () => this.gps ? this.map.setView([this.gps.latitude, this.gps.longitude], 18) : toast('Aguardando GPS…');
    $('#btn-add-gps').onclick = () => this.gps ? this.newHole({ lat: this.gps.latitude, lon: this.gps.longitude, alt: this.gps.altitude != null ? +this.gps.altitude.toFixed(1) : null }) : toast('Aguardando sinal de GPS…');
    $('#btn-add-tap').onclick = e => { this.tapMode = !this.tapMode; e.target.classList.toggle('on', this.tapMode); if (this.tapMode) toast('Toque no mapa onde fica o furo'); };
    $('#btn-layer').onclick = () => {
      this.layers[this.layerOrder[this.layerIdx]].remove();
      this.layerIdx = (this.layerIdx + 1) % 3; this.layers[this.layerOrder[this.layerIdx]].addTo(this.map);
      toast({ sat: 'Satélite', topo: 'Topográfico', osm: 'Ruas' }[this.layerOrder[this.layerIdx]], 1200);
    };
    $('#btn-add-coord').onclick = () => $('#dlg-coord').showModal();
    $('#coord-sys').onchange = e => { $('#coord-geo').hidden = e.target.value !== 'geo'; $('#coord-utm').hidden = e.target.value !== 'utm'; };
    $('#form-coord').onsubmit = ev => {
      if (ev.submitter && ev.submitter.value !== 'ok') return;
      const f = Object.fromEntries(new FormData(ev.target));
      let p;
      if (f.sys === 'utm') p = Geo.utmToLatLon(+f.e, +f.n, +f.zone, f.hem === 'S');
      else p = { lat: +f.lat, lon: +f.lon };
      if (isNaN(p.lat) || isNaN(p.lon) || Math.abs(p.lat) > 90) { ev.preventDefault(); return toast('Coordenada inválida'); }
      this.newHole({ ...p, name: f.name, alt: f.alt ? +f.alt : null });
      this.map.setView([p.lat, p.lon], 17); ev.target.reset();
    };
    $('#list-search').oninput = () => this.renderList();
    $('#photo-search').oninput = () => this.renderPhotos();
    $('#file-import').onchange = e => { e.target.files[0] && this.importFile(e.target.files[0]); e.target.value = ''; };
    $('#file-import-map').onchange = e => { e.target.files[0] && this.importFile(e.target.files[0]); e.target.value = ''; };
    $('#file-restore').onchange = e => { e.target.files[0] && this.restore(e.target.files[0]); e.target.value = ''; };
    $('#btn-export-kml').onclick = () => this.download('furos.kml', Geo.toKML(this.holes), 'application/vnd.google-earth.kml+xml');
    $('#btn-export-gpx').onclick = () => this.download('furos.gpx', Geo.toGPX(this.holes), 'application/gpx+xml');
    $('#btn-backup').onclick = () => this.backup();
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());
