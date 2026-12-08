// ===== Furos de Pesquisa — app principal =====
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (m, t = 2800) => { const e = $('#toast'); e.textContent = m; e.style.display = 'block'; clearTimeout(e._t); e._t = setTimeout(() => e.style.display = 'none', t); };
const busy = (txt) => { $('#busy').hidden = !txt; if (txt) $('#busy-txt').textContent = txt; };
const PALETTE = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f0', '#f032e6', '#bcf60c', '#fabebe', '#008080', '#e6beff', '#9a6324', '#fffac8', '#800000', '#aaffc3', '#808000', '#ffd8b1', '#000075', '#808080'];
const meterColor = i => PALETTE[i % PALETTE.length];
const nowLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

// Camada de mapa que guarda os tiles no celular (funciona offline depois de visto/baixado)
L.TileLayer.Cached = L.TileLayer.extend({
  createTile(coords, done) {
    const img = document.createElement('img'); img.alt = '';
    const url = this.getTileUrl(coords);
    cachedBlob(url).then(b => { img.onload = () => { URL.revokeObjectURL(img.src); done(null, img); }; img.src = URL.createObjectURL(b); })
      .catch(e => done(e, img));
    return img;
  }
});

window.addEventListener('error', e => { try { toast('Erro: ' + (e.message || e), 6000); } catch { } });
window.addEventListener('unhandledrejection', e => { try { toast('Erro: ' + ((e.reason && e.reason.message) || e.reason), 6000); } catch { } });
const App = window.App = {
  filt: { plan: true, exec: true, canc: true }, holes: [], current: null, tab: 'dados', markers: {}, trackLayers: {}, gps: null, fixes: [], tapMode: false, urls: [],
  cfg: { avg: 15, maxAcc: 30 },

  async init() {
    document.querySelectorAll('#sidenav button[data-view]').forEach(b => b.onclick = () => this.show(b.dataset.view));
    $('#menu-btn').onclick = () => this.toggleNav(); $('#nav-shade').onclick = () => this.toggleNav(false);
    const ah = (await DB.get('navAutoHide')) !== false; $('#nav-autohide').checked = ah; this.setPinned(!ah);
    $('#nav-autohide').onchange = e => { DB.set('navAutoHide', e.target.checked); this.setPinned(!e.target.checked); };
    document.querySelectorAll('#side-tabs button').forEach(b => b.onclick = () => { this.tab = b.dataset.tab; this.renderSide(); });
    this.cfg.avg = (await DB.get('gpsAvg')) || 15; this.cfg.maxAcc = (await DB.get('gpsMaxAcc')) || 30;
    if (window.Capacitor && Capacitor.getPlatform && Capacitor.getPlatform() === 'android') document.body.classList.add('android');
    this.filt = Object.assign(this.filt, (await DB.get('filters')) || {});
    this.initMap();
    await this.reload(); await this.drawTracks(); await this.drawPdfMaps();
    this.initGPS();
    this.bindUI();
    setTimeout(() => AI.warmup && AI.warmup(), 4000);
    setTimeout(() => this.autoOffline(), 6000);
    this.initOpenWith();
    this.updateNet(); addEventListener('online', () => { this.updateNet(); this.autoOffline(); this.autoUpload(); });
    setTimeout(() => this.autoUpload(), 15000); addEventListener('offline', () => this.updateNet());
  },
  updateNet() {
    const on = navigator.onLine, n = $('#net'); n.textContent = on ? 'online' : 'offline'; n.className = 'net ' + (on ? 'on' : 'off');
    if (on) AI.processPending(p => { if (this.current && this.current.id === p.holeId) this.applyAI(p, true); });
  },
  toggleNav(open) {
    if (document.body.classList.contains('pinned')) return;
    const n = $('#sidenav'), o = open ?? !n.classList.contains('open');
    n.classList.toggle('open', o); $('#nav-shade').classList.toggle('show', o);
    clearTimeout(this._navT); if (o) this._navT = setTimeout(() => this.toggleNav(false), 6000);
  },
  setPinned(p) {
    document.body.classList.toggle('pinned', p); $('#sidenav').classList.toggle('open', p); $('#nav-shade').classList.remove('show');
    setTimeout(() => { this.map && this.map.invalidateSize(); window.Viewer3D && Viewer3D.resize && Viewer3D.inited && Viewer3D.resize(); }, 260);
  },
  show(v) {
    $('#view-title').textContent = { map: 'Mapa', list: 'Furos', photos: 'Fotos', '3d': '3D', settings: 'Ajustes' }[v];
    this.toggleNav(false); this.hideInfo();
    if (innerWidth < 700 && $('#side').classList.contains('open')) this.closeSide();
    document.querySelectorAll('#sidenav button[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    document.querySelectorAll('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
    if (v === 'map') setTimeout(() => this.map.invalidateSize(), 50);
    if (v === 'list') this.renderList();
    if (v === 'photos') this.renderPhotos();
    if (v === 'settings') this.renderSettings();
    window.Viewer3D && Viewer3D.setActive(v === '3d');
  },
  freeUrls() { this.urls.forEach(u => URL.revokeObjectURL(u)); this.urls = []; },
  url(blob) { const u = URL.createObjectURL(blob); this.urls.push(u); return u; },

  // ---------- MAPA ----------
  initMap() {
    this.map = L.map('map', { zoomControl: true, preferCanvas: true }).setView([-15.8, -47.9], 4);
    this.layers = {
      sat: new L.TileLayer.Cached('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 18, attribution: 'Esri' }),
      topo: new L.TileLayer.Cached('https://a.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 17, attribution: 'OpenTopoMap' }),
      osm: new L.TileLayer.Cached('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '© OpenStreetMap' })
    };
    this.layerOrder = ['sat', 'topo', 'osm']; this.layerIdx = 0; this.layers.sat.addTo(this.map);
    this.map.on('click', e => {
      if (!this.tapMode) return;
      this.tapMode = false; $('#btn-add-tap').classList.remove('on');
      this.createHole({ lat: e.latlng.lat, lon: e.latlng.lng }, 'Local planejado escolhido no mapa');
    });
  },
  state(h) { return h.status === 'Cancelado' ? 'canc' : h.execLat != null ? 'exec' : 'plan'; },
  stateColor: { plan: '#e53935', exec: '#2e7d32', canc: '#9e9e9e' },
  stateName: { plan: 'A executar (projetado)', exec: 'Executado', canc: 'Cancelado' },
  holeIcon(h) {
    const c = this.stateColor[this.state(h)];
    return L.divIcon({ className: '', iconSize: [28, 40], iconAnchor: [14, 40], tooltipAnchor: [12, -26],
      html: `<svg width="28" height="40" viewBox="0 0 28 40"><path d="M14 1C6.8 1 1 6.8 1 14c0 9.8 13 25 13 25s13-15.2 13-25C27 6.8 21.2 1 14 1z" fill="${c}" stroke="#fff" stroke-width="2"/><circle cx="14" cy="14" r="5" fill="#fff"/></svg>` });
  },
  holeIconOld(h) {
    const c = h.status === 'Concluído' ? '#3cb371' : h.status === 'Paralisado' ? '#e74c3c' : '#f0a830';
    return L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11],
      html: `<div style="width:22px;height:22px;border-radius:50%;background:${c};border:3px solid #111;box-shadow:0 0 0 2px #fff"></div>` });
  },
  drawMarkers() {
    Object.values(this.markers).forEach(m => m.remove()); this.markers = {};
    this.holes.forEach(h => {
      if (!this.filt[this.state(h)]) return;
      const m = L.marker([h.lat, h.lon], { icon: this.holeIcon(h) }).addTo(this.map)
        .bindTooltip(esc(h.name), { permanent: true, direction: 'right', className: 'hole-label' });
      // 1 clique: resumo à direita · 2 cliques: abre o furo completo
      m.on('click', e => { if (this.moving) return; clearTimeout(this._clickT); this._clickT = setTimeout(() => this.showInfo(h), 260); });
      m.on('dblclick', e => { if (this.moving) return; L.DomEvent.stop(e); clearTimeout(this._clickT); this.hideInfo(); this.openHole(h.id); });
      this.markers[h.id] = m;
      if (this.deviation(h) > 0.5) {
        const g = L.layerGroup([L.polyline([[h.planLat, h.planLon], [h.execLat, h.execLon]], { color: '#fff', weight: 2, dashArray: '5 5', interactive: false }),
          L.circleMarker([h.planLat, h.planLon], { radius: 7, color: '#f0a830', weight: 2, fill: false, interactive: false })]).addTo(this.map);
        this.markers[h.id + '_p'] = g;
      }
    });
  },
  async drawTracks() {
    Object.values(this.trackLayers).forEach(l => l.remove()); this.trackLayers = {};
    for (const t of await DB.allTracks())
      this.trackLayers[t.id] = L.polyline(t.coords, { color: '#00e5ff', weight: 3, opacity: .85 }).bindTooltip(esc(t.name)).addTo(this.map);
  },

  // ---------- MAPAS PDF (GeoPDF) ----------
  async drawPdfMaps() {
    (this.pdfLayers || []).forEach(l => l.remove()); this.pdfLayers = [];
    for (const m of (await DB.get('pdfMaps')) || []) {
      if (m.visible === false) continue;
      const l = L.imageOverlay(URL.createObjectURL(m.blob), m.bounds, { opacity: m.opacity ?? 0.9, interactive: false }).addTo(this.map);
      l.bringToFront(); this.pdfLayers.push(l);
    }
  },
  async importPdf(f) {
    try {
      busy('Abrindo PDF…');
      const r = await GeoPDF.build(f, t => busy(t));
      busy(false);
      let blob = r.blob, bounds = r.bounds;
      if (!r.georef) {
        if (!confirm('Este PDF não tem georreferência gravada.\nQuer posicionar manualmente informando as coordenadas dos cantos?')) return;
        const tl = prompt('Lat, Long do canto SUPERIOR ESQUERDO (ex.: -19.88, -43.97):'); if (!tl) return;
        const br = prompt('Lat, Long do canto INFERIOR DIREITO:'); if (!br) return;
        const [a, b] = tl.split(/[;,\s]+/).map(Number), [c, d] = br.split(/[;,\s]+/).map(Number);
        if ([a, b, c, d].some(isNaN)) return toast('Coordenadas inválidas');
        bounds = [[Math.min(a, c), Math.min(b, d)], [Math.max(a, c), Math.max(b, d)]];
        blob = await new Promise(res => r.canvas.toBlob(res, 'image/png'));
      }
      const list = (await DB.get('pdfMaps')) || [];
      list.push({ id: uid(), name: f.name.replace(/\.pdf$/i, ''), bounds, blob, opacity: 0.9, visible: true, georef: r.georef });
      await DB.set('pdfMaps', list); await this.drawPdfMaps();
      this.show('map'); this.map.fitBounds(bounds);
      toast(r.georef ? 'Mapa PDF georreferenciado adicionado' : 'Mapa PDF posicionado manualmente', 3500);
    } catch (e) { busy(false); alert('Erro ao abrir PDF: ' + e.message); }
  },
  async renderPdfList() {
    const list = (await DB.get('pdfMaps')) || [];
    $('#pdf-list').innerHTML = list.length ? '<h3 style="padding:0 10px">Mapas PDF</h3>' + list.map(m => `<div class="hole-card" style="margin:0 10px 8px">
      <div style="flex:1"><b>${esc(m.name)}</b><small>${m.georef ? 'Georreferenciado' : 'Posicionado manualmente'}</small>
      <label class="mut">Transparência <input type="range" min="0.2" max="1" step="0.05" value="${m.opacity ?? 0.9}" data-pop="${m.id}"></label></div>
      <div class="row"><button class="btn sm ghost" data-pvis="${m.id}">${m.visible === false ? 'Mostrar' : 'Ocultar'}</button><button class="btn sm ghost" data-pgo="${m.id}">Ver</button><button class="btn sm red" data-pdel="${m.id}">Apagar</button></div></div>`).join('') : '';
    const upd = async (id, fn) => { const l = (await DB.get('pdfMaps')) || []; const m = l.find(x => x.id === id); fn(m, l); await DB.set('pdfMaps', l.filter(x => !x._del)); await this.drawPdfMaps(); this.renderPdfList(); };
    document.querySelectorAll('[data-pop]').forEach(i => i.onchange = () => upd(i.dataset.pop, m => m.opacity = +i.value));
    document.querySelectorAll('[data-pvis]').forEach(b => b.onclick = () => upd(b.dataset.pvis, m => m.visible = m.visible === false));
    document.querySelectorAll('[data-pdel]').forEach(b => b.onclick = () => confirm('Apagar este mapa PDF?') && upd(b.dataset.pdel, m => m._del = true));
    document.querySelectorAll('[data-pgo]').forEach(b => b.onclick = () => { const m = list.find(x => x.id === b.dataset.pgo); this.show('map'); this.map.fitBounds(m.bounds); });
  },

  // ---------- GPS (com filtro para não oscilar) ----------
  initGPS() {
    if (!navigator.geolocation) return $('#gps-info').textContent = 'GPS indisponível';
    navigator.geolocation.watchPosition(p => this.onFix(p.coords), e => $('#gps-info').textContent = 'GPS: ' + e.message,
      { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
  },
  onFix(c) {
    const f = { lat: c.latitude, lon: c.longitude, alt: c.altitude, acc: c.accuracy || 99, t: Date.now() };
    this.rawFix = f;
    if (this.collecting) this.collecting.push(f);
    // descarta leituras ruins (a menos que não haja nada melhor)
    if (f.acc > this.cfg.maxAcc && this.gps && this.gps.acc <= this.cfg.maxAcc && Date.now() - this.gps.t < 30000) return;
    this.fixes = this.fixes.filter(x => Date.now() - x.t < 10000).concat(f).slice(-8);
    // média ponderada pela precisão das últimas leituras (suaviza a oscilação)
    let sw = 0, la = 0, lo = 0, al = 0, aw = 0;
    for (const x of this.fixes) { const w = 1 / (x.acc * x.acc); sw += w; la += x.lat * w; lo += x.lon * w; if (x.alt != null) { al += x.alt * w; aw += w; } }
    const s = { lat: la / sw, lon: lo / sw, alt: aw ? al / aw : null, acc: Math.min(...this.fixes.map(x => x.acc)), t: f.t };
    const prev = this.gps; this.gps = s;
    const u = Geo.latLonToUtm(s.lat, s.lon);
    $('#gps-info').innerHTML = `${s.lat.toFixed(6)}, ${s.lon.toFixed(6)} ±${Math.round(f.acc)}m${s.alt != null ? ' | Alt ' + s.alt.toFixed(0) + 'm' : ''}<br>UTM ${u.zone}${u.hem} E ${u.E.toFixed(0)} N ${u.N.toFixed(0)}`;
    const ll = [s.lat, s.lon];
    if (!this.gpsMarker) {
      this.gpsCircle = L.circle(ll, { radius: s.acc, color: '#1e90ff', weight: 1, fillOpacity: .08, interactive: false }).addTo(this.map);
      this.gpsMarker = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#1e90ff', fillOpacity: 1, interactive: false }).addTo(this.map);
    } else if (!prev || this.map.distance(ll, [prev.lat, prev.lon]) > 1 || Math.abs(prev.acc - s.acc) > 2) {
      this.gpsMarker.setLatLng(ll); this.gpsCircle.setLatLng(ll).setRadius(s.acc);
    }
  },
  // Coleta leituras por N segundos e faz a média (posição mais estável para o furo)
  async gpsAverage() {
    const N = this.cfg.avg; this.collecting = [];
    for (let i = N; i > 0; i--) { busy(`Fixando posição do furo… ${i}s (${this.collecting.length} leituras)`); await new Promise(r => setTimeout(r, 1000)); }
    let pts = this.collecting; this.collecting = null; busy(false);
    if (!pts.length && this.gps) pts = [this.gps];
    if (!pts.length) throw new Error('Sem sinal de GPS');
    const best = Math.min(...pts.map(p => p.acc)); pts = pts.filter(p => p.acc <= Math.max(best * 2, this.cfg.maxAcc));
    let sw = 0, la = 0, lo = 0, al = 0, aw = 0;
    for (const x of pts) { const w = 1 / (x.acc * x.acc); sw += w; la += x.lat * w; lo += x.lon * w; if (x.alt != null) { al += x.alt * w; aw += w; } }
    return { lat: la / sw, lon: lo / sw, alt: aw ? +(al / aw).toFixed(1) : null, acc: best, n: pts.length };
  },

  // ---------- DADOS ----------
  async reload() {
    this.holes = (await DB.allHoles()).sort((a, b) => a.name.localeCompare(b.name, 'pt', { numeric: true }));
    this.holes.forEach(h => this.migrate(h));
    this.drawMarkers(); this.fill3DSelect();
    if (this.holes.length && !this._fitted) { this._fitted = true; this.fitAll(); }
  },
  migrate(h) {
    h.team = h.team || { supervisor: { name: '', phone: '', doc: '' }, members: [] };
    h.log = h.log || []; h.status = h.status || 'Em andamento';
    if (h.start === undefined) h.start = h.date ? h.date + 'T07:00' : '';
    if (h.end === undefined) h.end = '';
    if (h.planLat === undefined) { h.planLat = h.lat; h.planLon = h.lon; h.execLat = h.execLat ?? null; h.execLon = h.execLon ?? null; }
    return h;
  },
  fitAll() { if (this.holes.length) this.map.fitBounds(L.latLngBounds(this.holes.map(h => [h.lat, h.lon])).pad(0.3), { maxZoom: 17 }); },
  fill3DSelect() {
    const s = $('#sel-3d-hole'), v = s.value;
    s.innerHTML = '<option value="">Todos os furos</option>' + this.holes.map(h => `<option value="${h.id}">${esc(h.name)}</option>`).join(''); s.value = v;
  },
  nextName() { return `FURO-${String(this.holes.length + 1).padStart(3, '0')}`; },
  // kind: 'plan' (planejada: importada, digitada, toque) ou 'exec' (executada: GPS, foto da tela do GPS)
  setLoc(h, kind, lat, lon) {
    if (kind === 'plan') { h.planLat = lat; h.planLon = lon; } else { h.execLat = lat; h.execLon = lon; }
    h.lat = h.execLat ?? h.planLat ?? lat; h.lon = h.execLon ?? h.planLon ?? lon;
  },
  deviation(h) { return h.planLat != null && h.execLat != null ? L.latLng(h.planLat, h.planLon).distanceTo([h.execLat, h.execLon]) : null; },
  makeHole(o, kind = 'plan') {
    const h = this.migrate({ id: uid(), name: o.name || this.nextName(), lat: o.lat, lon: o.lon, planLat: kind === 'plan' ? o.lat : null, planLon: kind === 'plan' ? o.lon : null,
      execLat: kind === 'exec' ? o.lat : null, execLon: kind === 'exec' ? o.lon : null, alt: o.alt ?? null, diameter: 3, azimuth: 0, dip: 90,
      method: 'Trado manual', start: kind === 'exec' ? nowLocal() : '', end: '', pauseHours: 0, notes: o.notes || '', meters: [], created: Date.now() });
    return h;
  },

  // Diálogo único para salvar furo (GPS, digitado, toque, foto da tela do GPS)
  holeDialog(pre = {}, info = '', imgBlob = null) {
    const d = $('#dlg-coord'), f = $('#form-coord');
    f.reset(); $('#coord-geo').hidden = false; $('#coord-utm').hidden = true;
    f.name.value = pre.name || this.nextName(); f.lat.value = pre.lat != null ? (+pre.lat).toFixed(7) : ''; f.lon.value = pre.lon != null ? (+pre.lon).toFixed(7) : '';
    f.alt.value = pre.alt ?? ''; $('#dlg-info').textContent = info;
    const im = $('#dlg-img'); im.hidden = !imgBlob; if (imgBlob) im.src = this.url(imgBlob);
    d.showModal();
    return new Promise(res => {
      f.onsubmit = ev => {
        if (!ev.submitter || ev.submitter.value !== 'ok') return res(null);
        const v = Object.fromEntries(new FormData(f));
        const p = v.sys === 'utm' ? Geo.utmToLatLon(+v.e, +v.n, +v.zone, v.hem === 'S') : { lat: +v.lat, lon: +v.lon };
        if (!v.lat && v.sys !== 'utm' || isNaN(p.lat) || isNaN(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) { ev.preventDefault(); return toast('Coordenada inválida'); }
        res({ ...p, name: v.name.trim(), alt: v.alt !== '' ? +v.alt : null });
      };
    });
  },
  async createHole(pre, info, imgBlob, notes, kind = 'plan') {
    const v = await this.holeDialog(pre, info, imgBlob); if (!v) return null;
    // se já existe furo planejado com esse nome, registra como executado nele
    const same = kind === 'exec' && this.holes.find(x => x.name.toLowerCase() === v.name.toLowerCase());
    if (same && confirm(`Já existe o furo ${same.name} (planejado). Registrar esta posição como coordenada EXECUTADA dele?`)) {
      const h = this.migrate(await DB.getHole(same.id)); this.setLoc(h, 'exec', v.lat, v.lon); if (v.alt != null) h.alt = v.alt; if (!h.start) h.start = nowLocal();
      await DB.putHole(h); if (imgBlob) await DB.putPhoto({ id: uid(), holeId: h.id, meter: -1, name: 'tela-gps.jpg', date: Date.now(), blob: imgBlob });
      await this.reload(); toast(`Executada registrada · desvio ${this.deviation(h).toFixed(1)} m`); this.openHole(h.id); return h;
    }
    const h = this.makeHole({ ...v, notes }, kind);
    await DB.putHole(h);
    if (imgBlob) await DB.putPhoto({ id: uid(), holeId: h.id, meter: -1, name: 'tela-gps.jpg', date: Date.now(), blob: imgBlob });
    await this.reload(); this.map.setView([h.lat, h.lon], Math.max(this.map.getZoom(), 17));
    toast('Furo salvo: ' + h.name); this.openHole(h.id); this.autoOfflineSoon();
    return h;
  },
  async save() {
    const h = this.current; if (!h) return; h.updated = Date.now();
    await DB.putHole(h);
    const i = this.holes.findIndex(x => x.id === h.id); if (i >= 0) this.holes[i] = h;
    const m = this.markers[h.id]; if (m) { m.setLatLng([h.lat, h.lon]).setTooltipContent(esc(h.name)); m.setIcon(this.holeIcon(h)); }
    if (!this.moving) this.drawMarkers();
    this.fill3DSelect(); window.Viewer3D && Viewer3D.refreshHole(h);
  },

  // Mover furo arrastando no mapa
  startMove(h) {
    this.closeSide(); this.show('map'); this.moving = h;
    const m = this.markers[h.id]; this.map.setView([h.lat, h.lon], Math.max(this.map.getZoom(), 18));
    m.dragging.enable(); $('#move-name').textContent = h.name; $('#move-bar').hidden = false;
  },
  async endMove(ok) {
    const h = this.moving; if (!h) return; const m = this.markers[h.id];
    m.dragging.disable(); $('#move-bar').hidden = true; this.moving = null;
    if (ok) { const ll = m.getLatLng(); this.current = await DB.getHole(h.id); this.migrate(this.current); this.setLoc(this.current, this.current.execLat != null ? 'exec' : 'plan', ll.lat, ll.lng); await this.save(); toast('Novo local salvo'); this.openHole(h.id); }
    else m.setLatLng([h.lat, h.lon]);
  },

  // ---------- RESUMO DO FURO (1 clique) ----------
  showInfo(h, meter = null) {
    const st = this.state(h), loc = h.execLat != null ? [h.execLat, h.execLon] : [h.planLat ?? h.lat, h.planLon ?? h.lon], u = Geo.latLonToUtm(loc[0], loc[1]);
    const m = meter != null ? h.meters[meter] : null, c = $('#info-card');
    c.style.borderLeftColor = this.stateColor[st];
    c.innerHTML = `<h3>${esc(h.name)} <button class="x" id="ic-x">✕</button></h3>
      <span class="badge" style="background:${this.stateColor[st]}">${this.stateName[st]}</span>
      <table style="margin-top:8px">
        <tr><td>Local (${h.execLat != null ? 'executado' : 'planejado'})</td><td>${loc[0].toFixed(6)}, ${loc[1].toFixed(6)}<br><small>UTM ${u.zone}${u.hem} E ${u.E.toFixed(0)} N ${u.N.toFixed(0)}</small></td></tr>
        ${this.deviation(h) != null ? `<tr><td>Desvio do projeto</td><td>${this.deviation(h).toFixed(1)} m</td></tr>` : ''}
        <tr><td>Data de início</td><td>${Export.fmtDT(h.start)}</td></tr>
        <tr><td>Data final</td><td>${Export.fmtDT(h.end)}</td></tr>
        <tr><td>Profundidade</td><td>${fmtM(depthOf(h))} m · Ø ${h.diameter}"</td></tr>
        <tr><td>Supervisor</td><td>${esc(h.team.supervisor.name) || '—'}</td></tr>
        <tr><td>Amostras</td><td>${h.meters.filter(x => x.sample).map(x => esc(x.sample.id)).join(', ') || '—'}</td></tr>
        ${m ? `<tr><td>Intervalo selecionado</td><td><b style="color:${m.color}">■</b> ${ivTxt(h, meter)} · ${esc(m.material) || 'sem material'}${m.sample ? ' · 🧪 ' + esc(m.sample.id) : ''}</td></tr>` : ''}
        ${h.status === 'Cancelado' && h.cancelReason ? `<tr><td>Motivo</td><td>${esc(h.cancelReason)}</td></tr>` : ''}
      </table>
      <button class="btn" id="ic-open" style="width:100%;margin-top:10px">Abrir furo completo</button>
      <p class="mut" style="margin:6px 0 0;text-align:center">Dica: dois toques no furo também abrem</p>`;
    c.hidden = false;
    $('#ic-x').onclick = () => this.hideInfo();
    $('#ic-open').onclick = () => { this.hideInfo(); this.openHole(h.id, meter); };
  },
  hideInfo() { const c = $('#info-card'); c.hidden = true; c.classList.remove('in3d'); },

  // ---------- CURVAS DE NÍVEL NO MAPA ----------
  async drawContours() {
    if (this.contourLayer) { this.contourLayer.remove(); this.contourLayer = null; }
    if (!this.showContours) return;
    const z = this.map.getZoom();
    if (z < 12) return toast('Aproxime o mapa para ver as curvas de nível', 1800);
    const b = this.map.getBounds(), dz = Math.min(15, Math.max(11, z - 1));
    const token = (this._ctok = (this._ctok || 0) + 1);
    try {
      const sz = this.map.getSize(), cols = Math.min(260, Math.round(sz.x / 4)), rows = Math.min(260, Math.round(sz.y / 4));
      const G = await Contour.grid(b.getNorth(), b.getSouth(), b.getEast(), b.getWest(), dz, cols, rows);
      if (token !== this._ctok || !this.showContours) return;
      const step = Contour.interval(G.min, G.max), lines = Contour.lines(G, step);
      const toLL = (x, y) => [b.getNorth() - (b.getNorth() - b.getSouth()) * y / (rows - 1), b.getWest() + (b.getEast() - b.getWest()) * x / (cols - 1)];
      const grp = L.layerGroup();
      for (const ln of lines) {
        grp.addLayer(L.polyline(ln.segs.map(s => [toLL(s[0], s[1]), toLL(s[2], s[3])]), { color: ln.index ? '#ffcc66' : '#ffe9b0', weight: ln.index ? 1.8 : 0.8, opacity: .85, interactive: false }));
        if (ln.index) for (let i = 0; i < ln.segs.length; i += 120) {
          const s = ln.segs[i]; grp.addLayer(L.tooltip({ permanent: true, direction: 'center', className: 'contour-lbl' }).setLatLng(toLL(s[0], s[1])).setContent(ln.level + ' m'));
        }
      }
      grp.addTo(this.map); this.contourLayer = grp;
      toast(`Curvas de nível a cada ${step} m (${Math.round(G.min)}–${Math.round(G.max)} m)`, 1800);
    } catch (e) { if (token === this._ctok) toast(navigator.onLine ? 'Área grande demais para curvas: aproxime o mapa' : 'Sem relevo guardado desta área (use ⬇ Offline com internet)', 3000); }
  },

  // ---------- PAINEL DO FURO ----------
  async openHole(id, meterIdx = null) {
    const h = await DB.getHole(id); if (!h) return;
    this.current = this.migrate(h); $('#side-title').textContent = h.name; $('#side').classList.add('open');
    if (meterIdx != null) this.tab = 'metros';
    await this.renderSide(meterIdx);
  },
  closeSide() { $('#side').classList.remove('open'); this.current = null; this.freeUrls(); },
  async renderSide(openMeter = null) {
    document.querySelectorAll('#side-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === this.tab));
    this.freeUrls();
    const fn = { dados: 'tabDados', metros: 'tabMetros', amostras: 'tabAmostras', equipe: 'tabEquipe', diario: 'tabDiario', relatorio: 'tabRelatorio' }[this.tab];
    await this[fn](openMeter);
  },

  tabDados() {
    const h = this.current, b = $('#side-body'), u = Geo.latLonToUtm(h.lat, h.lon);
    const diams = [2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 8, 10, 12];
    b.innerHTML = `
      <label>Nome do furo <input id="f-name" value="${esc(h.name)}"></label>
      <label>Local (fazenda / área / alvo) <input id="f-local" value="${esc(h.local)}" placeholder="Ex.: Fazenda Boa Vista - Alvo 2"></label>
      ${['plan', 'exec'].map(k => { const la = h[k + 'Lat'], lo = h[k + 'Lon'], uu = la != null ? Geo.latLonToUtm(la, lo) : null;
        return `<div class="card"><b>${k === 'plan' ? '📐 Coordenada planejada' : '✅ Coordenada executada'}</b>
        <div class="grid2"><label>Latitude <input data-c="${k}Lat" type="number" step="any" value="${la ?? ''}"></label>
        <label>Longitude <input data-c="${k}Lon" type="number" step="any" value="${lo ?? ''}"></label></div>
        <small class="mut">${uu ? `UTM ${uu.zone}${uu.hem}: E ${uu.E.toFixed(2)} | N ${uu.N.toFixed(2)}` : 'não registrada'}</small></div>`; }).join('')}
      ${this.deviation(h) != null ? `<p class="mut">Desvio planejada → executada: <b style="color:var(--acc)">${this.deviation(h).toFixed(2)} m</b></p>` : ''}
      <div class="row" style="margin:8px 0">
        <button class="btn sm ghost" id="b-move">✋ Mover no mapa</button>
        <button class="btn sm ghost" id="b-here">📍 Registrar executada (GPS)</button>
        <button class="btn sm ghost" id="b-goto">Ver no mapa</button>
        <button class="btn sm ghost" id="b-3d">Ver em 3D</button>
      </div>
      <div class="grid2">
        <label>Cota (m) <input id="f-alt" type="number" step="any" value="${h.alt ?? ''}"></label>
        <label>Diâmetro (polegadas)
          <select id="f-diam">${diams.map(d => `<option ${d == h.diameter ? 'selected' : ''}>${d}</option>`).join('')}
          ${diams.includes(+h.diameter) ? '' : `<option selected>${h.diameter}</option>`}<option value="outro">Outro…</option></select></label>
        <label>Método / equipamento <input id="f-method" list="methods" value="${esc(h.method)}"></label>
        <label>Status <select id="f-status">${['Em andamento', 'Paralisado', 'Concluído', 'Cancelado'].map(s => `<option ${s === h.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label>Início <input id="f-start" type="datetime-local" value="${h.start || ''}"></label>
        <label>Término <input id="f-end" type="datetime-local" value="${h.end || ''}"></label>
        <label>Azimute (°) <input id="f-az" type="number" value="${h.azimuth}"></label>
        <label>Inclinação (90 = vertical) <input id="f-dip" type="number" value="${h.dip}"></label>
      </div>
      <datalist id="methods"><option>Trado manual</option><option>Trado mecanizado</option><option>Sondagem rotativa</option><option>Sondagem a percussão (SPT)</option><option>Poço / trincheira</option><option>Circulação reversa (RC)</option></datalist>
      <label>Observações <textarea id="f-notes" rows="3">${esc(h.notes)}</textarea></label>
      ${h.status === 'Cancelado' ? `<p class="mut">🚫 Cancelado${h.cancelReason ? ': ' + esc(h.cancelReason) : ''}</p>` : ''}
      <div class="row" style="margin-top:14px">${h.status === 'Cancelado' ? '<button class="btn ghost" id="b-cancel">↩ Reativar furo</button>' : '<button class="btn ghost" id="b-cancel">🚫 Cancelar furo</button>'}<button class="btn red" id="b-del">🗑 Apagar furo</button></div>`;
    const bind = (id, k, f = v => v) => $(id).onchange = e => { h[k] = f(e.target.value); this.save(); if (k === 'name') $('#side-title').textContent = h.name; if (k === 'lat' || k === 'lon') this.renderSide(); };
    bind('#f-name', 'name', v => v.trim() || h.name); bind('#f-local', 'local', v => v.trim());
    b.querySelectorAll('[data-c]').forEach(inp => inp.onchange = async () => {
      const k = inp.dataset.c, kind = k.slice(0, 4), la = b.querySelector(`[data-c=${kind}Lat]`).value, lo = b.querySelector(`[data-c=${kind}Lon]`).value;
      if (la === '' && lo === '') { h[kind + 'Lat'] = h[kind + 'Lon'] = null; if (h.execLat == null && h.planLat == null) return toast('O furo precisa de ao menos uma coordenada'); this.setLoc(h, kind === 'plan' ? 'exec' : 'plan', h.lat, h.lon); }
      else if (la !== '' && lo !== '') this.setLoc(h, kind, +la, +lo); else return;
      await this.save(); this.drawMarkers(); this.renderSide();
    });
    bind('#f-alt', 'alt', v => v === '' ? null : parseFloat(v)); bind('#f-az', 'azimuth', parseFloat); bind('#f-dip', 'dip', parseFloat);
    bind('#f-method', 'method'); bind('#f-status', 'status'); bind('#f-start', 'start'); bind('#f-end', 'end'); bind('#f-notes', 'notes');
    $('#f-diam').onchange = e => {
      let v = e.target.value;
      if (v === 'outro') { v = prompt('Diâmetro em polegadas:', h.diameter); if (!v || isNaN(+v.replace(',', '.'))) return this.renderSide(); v = +v.replace(',', '.'); }
      h.diameter = +v; this.save(); this.renderSide();
    };
    $('#b-move').onclick = () => this.startMove(h);
    $('#b-here').onclick = async () => {
      if (!this.gps) return toast('Aguardando sinal de GPS…');
      if (!confirm('Registrar a posição GPS atual como coordenada EXECUTADA (média de ' + this.cfg.avg + ' s)?')) return;
      try { const p = await this.gpsAverage(); this.setLoc(h, 'exec', p.lat, p.lon); if (p.alt != null) h.alt = p.alt; if (!h.start) h.start = nowLocal(); await this.save(); this.renderSide(); toast(`Local atualizado (±${Math.round(p.acc)} m)`); } catch (e) { toast(e.message); }
    };
    $('#b-goto').onclick = () => { this.show('map'); this.map.setView([h.lat, h.lon], 18); };
    $('#b-3d').onclick = () => { this.closeSide(); $('#sel-3d-hole').value = h.id; Viewer3D.built = false; this.show('3d'); };
    $('#b-cancel').onclick = async () => {
      if (h.status === 'Cancelado') { h.status = h.prevStatus || 'Em andamento'; h.cancelReason = ''; }
      else { const r = prompt(`Cancelar o furo ${h.name}? Informe o motivo (opcional):`, ''); if (r === null) return; h.prevStatus = h.status; h.status = 'Cancelado'; h.cancelReason = r; }
      await this.save(); this.renderSide(); toast(h.status === 'Cancelado' ? 'Furo cancelado (alfinete cinza)' : 'Furo reativado');
    };
    $('#b-del').onclick = async () => {
      if (!confirm(`Apagar o furo ${h.name} com todas as fotos? Isso não pode ser desfeito.`)) return;
      await DB.delHole(h.id); this.closeSide(); await this.reload(); toast('Furo apagado');
    };
  },

  async tabMetros(openMeter) {
    const h = this.current, b = $('#side-body');
    const photos = await DB.photosOf(h.id);
    b.innerHTML = `<p class="mut">Profundidade: <b>${fmtM(depthOf(h))} m</b> · Toque no intervalo para abrir. Fotos de material são descritas pela IA quando houver internet.</p><div id="meters"></div>
      <div class="row" style="margin-top:8px"><button class="btn" id="b-addm">+ 1 metro</button><button class="btn ghost" id="b-addn">+ Vários metros</button><button class="btn" id="b-addcm">+ Por centímetro</button></div>
      <div class="row" style="margin-top:8px"><label class="btn ghost">📥 Importar intervalos do Excel<input id="b-xls" type="file" accept=".xlsx,.xls,.csv,*/*" hidden></label></div>`;
    const mw = $('#meters');
    h.meters.forEach((m, i) => {
      const ph = photos.filter(p => p.meter === i);
      const d = document.createElement('div');
      d.className = 'meter' + (openMeter === i ? ' open hl' : '');
      const aiBoxes = ph.filter(p => p.ai || p.aiStatus === 'pending').map(p => p.ai
        ? `<div class="ai-box">🤖 <b>${esc(p.ai.material)}</b> · ${esc(p.ai.cor || '')} · ${esc(p.ai.textura || '')} <small>(confiança ${esc(p.ai.confianca || '?')})</small><br>${esc(p.ai.descricao)}
            <br><button class="btn sm" data-useai="${p.id}" style="margin-top:6px">Usar no metro</button></div>`
        : `<div class="ai-box pend">⏳ Descrição da IA pendente — será feita quando houver internet.</div>`).join('');
      d.innerHTML = `
        <div class="meter-h"><span class="sw" style="background:${m.color}"></span><b>${ivTxt(h, i)}</b> <span class="mt">${esc(m.material)}</span>${m.sample ? `<span class="tag-am">🧪 ${esc(m.sample.id)}</span>` : ''}<span class="cnt">📷 ${ph.length}</span></div>
        <div class="meter-b">
          <div class="grid2">
            <label>Material <input data-k="material" list="mats" value="${esc(m.material)}" placeholder="Ex.: Saprolito"></label>
            <label>Cor no 3D <input data-k="color" type="color" value="${m.color}"></label>
          </div>
          <label>Comprimento do intervalo (cm) <input data-k="lenCm" type="number" min="1" max="500" step="1" value="${Math.round((m.len ?? 1) * 100)}"></label>
          <label>Descrição <textarea data-k="desc" rows="2">${esc(m.desc)}</textarea></label>
          ${m.aiDesc ? `<p class="mut">🤖 ${esc(m.aiDesc)}</p>` : ''}
          <label>Recuperação (%) <input data-k="recovery" type="number" min="0" max="100" value="${m.recovery ?? ''}"></label>
          <div class="thumbs">${ph.map(p => `<div class="thumb"><img data-ph="${p.id}" src="${this.url(p.blob)}"><button data-delph="${p.id}">✕</button></div>`).join('')}</div>
          ${aiBoxes}
          <div class="row">
            <label class="btn sm">📷 Câmera<input type="file" accept="image/*" capture="environment" data-add="${i}" hidden></label>
            <label class="btn sm ghost">🖼 Galeria<input type="file" accept="image/*" multiple data-add="${i}" hidden></label>
            ${ph.length ? `<button class="btn sm ghost" data-redo="${i}">🤖 Descrever com IA</button>` : ''}
            ${i === h.meters.length - 1 ? `<button class="btn sm red" data-delm="${i}">Remover intervalo</button>` : ''}
          </div>
        </div>`;
      d.querySelector('.meter-h').onclick = () => d.classList.toggle('open');
      d.querySelectorAll('[data-k]').forEach(inp => inp.onchange = async () => {
        if (inp.dataset.k === 'lenCm') { const cm = Math.round(+inp.value); if (!(cm > 0)) return; m.len = cm / 100; await this.save(); return this.renderSide(i); }
        m[inp.dataset.k] = inp.type === 'number' ? (inp.value === '' ? null : +inp.value) : inp.value;
        if (inp.dataset.k === 'color') d.querySelector('.sw').style.background = inp.value;
        if (inp.dataset.k === 'material') d.querySelector('.mt').textContent = inp.value;
        this.save();
      });
      mw.appendChild(d);
    });
    mw.insertAdjacentHTML('beforeend', `<datalist id="mats">${['Solo orgânico', 'Laterita / canga', 'Saprolito granítico/gnáissico (saibro)', 'Saprolito de máfica/ultramáfica', 'Saprolito de xisto/filito', 'Saprolito de rocha sedimentar', 'Saprolito fragmentário (saprock)', 'Saprolito argiloso', 'Saprolito arenoso', 'Saprolito mineralizado / laterítico', 'Rocha alterada', 'Rocha sã'].map(x => `<option>${x}</option>`).join('')}</datalist>`);
    $('#b-addm').onclick = () => this.addMeters(1);
    $('#b-xls').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) this.importDescriptions(f, h.name); };
    $('#b-addcm').onclick = () => {
      const v = prompt('Quantos centímetros tem este intervalo? (ex.: 35 para o final do furo que não completou 1 metro)', '50');
      const cm = Math.round(+String(v || '').replace(',', '.')); if (!(cm > 0 && cm <= 500)) return;
      this.addMeters(1, cm / 100);
    };
    $('#b-addn').onclick = () => { const n = parseInt(prompt('Quantos metros adicionar?', '5')); if (n > 0) this.addMeters(n); };
    b.querySelectorAll('input[data-add]').forEach(inp => inp.onchange = () => this.addPhotos(+inp.dataset.add, inp.files));
    b.querySelectorAll('[data-delph]').forEach(x => x.onclick = async ev => {
      ev.stopPropagation(); if (!confirm('Apagar esta foto?')) return;
      const p = await DB.getPhoto(x.dataset.delph); await DB.delPhoto(p.id); this.renderSide(p.meter);
    });
    b.querySelectorAll('[data-ph]').forEach(img => img.onclick = () => this.viewPhoto(img.src));
    b.querySelectorAll('[data-useai]').forEach(x => x.onclick = async () => { const p = await DB.getPhoto(x.dataset.useai); this.applyAI(p, false, true); });
    b.querySelectorAll('[data-redo]').forEach(x => x.onclick = async () => {
      const mi = +x.dataset.redo, ps = photos.filter(p => p.meter === mi);
      busy('IA analisando a foto…');
      try { const p = ps[ps.length - 1]; await AI.describeMaterial(p); busy(false); this.applyAI(p, false); }
      catch (e) { busy(false); alert('IA: ' + e.message); }
    });
    b.querySelectorAll('[data-delm]').forEach(x => x.onclick = async () => {
      const mi = +x.dataset.delm; if (!confirm(`Remover o intervalo ${ivTxt(h, mi)} e suas fotos?`)) return;
      for (const p of photos.filter(p => p.meter === mi)) await DB.delPhoto(p.id);
      h.meters.splice(mi, 1); await this.save(); this.renderSide();
    });
    if (openMeter != null) setTimeout(() => mw.children[openMeter] && mw.children[openMeter].scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  },
  async addMeters(n, len = 1) {
    const h = this.current;
    for (let k = 0; k < n; k++) { const i = h.meters.length; h.meters.push({ material: '', desc: '', color: meterColor(i), recovery: null, len, created: Date.now() }); }
    await this.save(); this.renderSide(h.meters.length - 1);
  },
  async addPhotos(mi, files) {
    const h = this.current, auto = (await DB.get('aiAuto')) !== false, hasKey = !!(await AI.key());
    const added = [];
    for (const f of files) {
      const p = { id: uid(), holeId: h.id, meter: mi, name: f.name, date: Date.now(), blob: await this.shrink(f), aiStatus: auto && hasKey ? 'pending' : null };
      await DB.putPhoto(p); added.push(p);
    }
    toast(`${files.length} foto(s) salva(s)`); await this.renderSide(mi);
    if (auto && hasKey && navigator.onLine) {
      for (const p of added) AI.describeMaterial(p).then(() => this.applyAI(p, true)).catch(e => toast('IA: ' + e.message));
    }
  },
  // Aplica a descrição da IA ao metro (auto = só preenche se estiver vazio)
  async applyAI(p, auto, force) {
    const h = this.current && this.current.id === p.holeId ? this.current : this.migrate(await DB.getHole(p.holeId));
    const m = h.meters[p.meter]; if (!m || !p.ai) return;
    if (force || !m.material) m.material = p.ai.material;
    m.aiDesc = [p.ai.cor, p.ai.textura, p.ai.descricao].filter(Boolean).join('. ');
    if (this.current && this.current.id === h.id) { await this.save(); if (this.tab === 'metros') this.renderSide(p.meter); }
    else await DB.putHole(h);
    if (auto) toast(`🤖 IA: ${p.ai.material} (${ivTxt(h, p.meter)})`);
  },
  shrink(file, max = 1920) {
    return new Promise(res => {
      const img = new Image(); img.onload = () => {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(b => res(b || file), 'image/jpeg', 0.85); URL.revokeObjectURL(img.src);
      }; img.onerror = () => res(file); img.src = URL.createObjectURL(file);
    });
  },
  viewPhoto(src) { $('#viewer-img').src = src; $('#viewer').hidden = false; },

  // ---- Amostras: o geólogo escolhe quais intervalos serão amostrados ----
  async nextSampleId() {
    const pre = (await DB.get('samplePrefix')) ?? 'AM-'; let max = 0;
    for (const h of await DB.allHoles()) for (const m of h.meters || []) if (m.sample && m.sample.id && m.sample.id.startsWith(pre)) { const n = parseInt(m.sample.id.slice(pre.length)); if (n > max) max = n; }
    for (const m of this.current.meters) if (m.sample && m.sample.id && m.sample.id.startsWith(pre)) { const n = parseInt(m.sample.id.slice(pre.length)); if (n > max) max = n; }
    return pre + String(max + 1).padStart(4, '0');
  },
  async tabAmostras() {
    const h = this.current, b = $('#side-body'), n = h.meters.filter(m => m.sample).length;
    if (!h.meters.length) { b.innerHTML = '<p class="mut">Cadastre os intervalos na aba Metros primeiro.</p>'; return; }
    b.innerHTML = `<div class="stat"><div>Amostras neste furo<b>${n}</b></div><div>Intervalos<b>${h.meters.length}</b></div></div>
      <p class="mut">Marque os intervalos que serão amostrados. O número da amostra é preenchido automaticamente e pode ser alterado.</p><div id="samps"></div>`;
    const w = $('#samps');
    h.meters.forEach((m, i) => {
      const s = m.sample, r = document.createElement('div'); r.className = 'samp-row' + (s ? ' on' : '');
      r.innerHTML = `<input type="checkbox" ${s ? 'checked' : ''}><div><b>${ivTxt(h, i)}</b> <span class="mut">${esc(m.material) || 'sem material'}</span></div>
        ${s ? `<div class="f"><label>Nº da amostra <input data-s="id" value="${esc(s.id)}"></label>
        <label>Tipo <input data-s="tipo" list="stypes" value="${esc(s.tipo)}"></label>
        <label>Data <input data-s="data" type="date" value="${s.data || ''}"></label>
        <label>Peso (kg) <input data-s="peso" type="number" step="0.1" value="${s.peso ?? ''}"></label>
        <label style="grid-column:1/3">Observação <input data-s="obs" value="${esc(s.obs)}"></label></div>` : ''}`;
      r.querySelector('input[type=checkbox]').onchange = async e => {
        if (e.target.checked) m.sample = { id: await this.nextSampleId(), tipo: 'Amostra de trado', data: new Date().toISOString().slice(0, 10), peso: null, obs: '' };
        else { if (!confirm(`Desmarcar a amostra ${m.sample.id} do intervalo ${ivTxt(h, i)}?`)) { e.target.checked = true; return; } m.sample = null; }
        await this.save(); this.renderSide();
      };
      r.querySelectorAll('[data-s]').forEach(inp => inp.onchange = async () => { m.sample[inp.dataset.s] = inp.type === 'number' ? (inp.value === '' ? null : +inp.value) : inp.value; await this.save(); });
      w.appendChild(r);
    });
    w.insertAdjacentHTML('beforeend', '<datalist id="stypes"><option>Amostra de trado</option><option>Amostra composta</option><option>Amostra de canal</option><option>Duplicata</option><option>Branco</option><option>Padrão</option></datalist>');
  },

  // ---- Equipe ----
  teamForm(t, prefix) {
    const s = t.supervisor || {};
    return `<div class="card"><b>Supervisor</b>
        <label>Nome <input data-${prefix}="sup.name" value="${esc(s.name)}"></label></div>
      ${(t.members || []).map((m, i) => `<div class="card"><div class="row" style="justify-content:space-between"><b>Membro ${i + 1}</b><button class="btn sm red" data-${prefix}-del="${i}">Remover</button></div>
        <div class="grid2"><label>Nome <input data-${prefix}="m.${i}.name" value="${esc(m.name)}"></label>
        <label>Função <input data-${prefix}="m.${i}.role" list="roles" value="${esc(m.role)}"></label></div></div>`).join('')}
      <datalist id="roles"><option>Sondador</option><option>Auxiliar de sondagem</option><option>Geólogo</option><option>Técnico de mineração</option><option>Motorista</option><option>Ajudante</option></datalist>
      <button class="btn" data-${prefix}-add="1">+ Adicionar membro</button>`;
  },
  bindTeam(root, t, prefix, saveFn, rerender) {
    root.querySelectorAll(`[data-${prefix}]`).forEach(inp => inp.onchange = () => {
      const k = inp.getAttribute('data-' + prefix).split('.');
      if (k[0] === 'sup') { t.supervisor = t.supervisor || {}; t.supervisor[k[1]] = inp.value; } else t.members[+k[1]][k[2]] = inp.value;
      saveFn();
    });
    root.querySelectorAll(`[data-${prefix}-del]`).forEach(x => x.onclick = () => { t.members.splice(+x.getAttribute(`data-${prefix}-del`), 1); saveFn(); rerender(); });
    root.querySelector(`[data-${prefix}-add]`).onclick = () => { t.members.push({ name: '', role: '' }); saveFn(); rerender(); };
  },
  async tabEquipe() {
    const h = this.current, b = $('#side-body');
    b.innerHTML = `<label>Nome da equipe <input id="t-name" value="${esc(h.team.name)}" placeholder="Ex.: Equipe 1"></label><div class="row" style="margin-bottom:6px"><button class="btn sm ghost" id="t-load">Carregar equipe padrão</button><button class="btn sm ghost" id="t-copy">Copiar de outro furo</button><button class="btn sm ghost" id="t-savedef">Salvar como padrão</button></div>` + this.teamForm(h.team, 'tm');
    this.bindTeam(b, h.team, 'tm', () => this.save(), () => this.renderSide());
    $('#t-name').onchange = e => { h.team.name = e.target.value.trim(); this.save(); };
    $('#t-load').onclick = async () => { const d = await DB.get('defaultTeam'); if (!d) return toast('Nenhuma equipe padrão salva (Ajustes)'); h.team = JSON.parse(JSON.stringify(d)); await this.save(); this.renderSide(); };
    $('#t-savedef').onclick = async () => { await DB.set('defaultTeam', JSON.parse(JSON.stringify(h.team))); toast('Equipe padrão salva'); };
    $('#t-copy').onclick = async () => {
      const others = this.holes.filter(x => x.id !== h.id && x.team && (x.team.supervisor.name || x.team.members.length));
      if (!others.length) return toast('Nenhum outro furo com equipe');
      const n = prompt('Copiar equipe de qual furo?\n' + others.map(x => x.name).join(', '));
      const o = others.find(x => x.name.toLowerCase() === (n || '').trim().toLowerCase()); if (!o) return;
      h.team = JSON.parse(JSON.stringify(o.team)); await this.save(); this.renderSide();
    };
  },

  // ---- Diário de serviço ----
  async tabDiario() {
    const h = this.current, b = $('#side-body'), sh = Export.serviceHours(h);
    b.innerHTML = `<div class="stat"><div>Tempo de serviço<b>${Export.hours(sh)}</b></div><div>Profundidade<b>${fmtM(depthOf(h))} m</b></div></div>
      <p class="mut">Registre cada dia de trabalho. O tempo de serviço é a soma dos dias (fim − início − paradas). Sem diário, usa Início/Término da aba Dados.</p>
      <div id="log"></div><button class="btn" id="l-add">+ Adicionar dia</button>`;
    const lw = $('#log');
    h.log.forEach((d, i) => {
      const c = document.createElement('div'); c.className = 'card';
      c.innerHTML = `<div class="row" style="justify-content:space-between"><b>Dia ${i + 1}</b><button class="btn sm red" data-ldel>Remover</button></div>
        <div class="grid2"><label>Data <input data-l="date" type="date" value="${d.date || ''}"></label><label>Paradas (h) <input data-l="pausa" type="number" step="0.25" min="0" value="${d.pausa || 0}"></label>
        <label>Hora início <input data-l="hIni" type="time" value="${d.hIni || ''}"></label><label>Hora fim <input data-l="hFim" type="time" value="${d.hFim || ''}"></label>
        <label>Profundidade de (m) <input data-l="de" type="number" step="0.1" value="${d.de ?? ''}"></label><label>até (m) <input data-l="ate" type="number" step="0.1" value="${d.ate ?? ''}"></label></div>
        <label>Observação (chuva, quebra, troca de broca…) <input data-l="obs" value="${esc(d.obs)}"></label>`;
      c.querySelectorAll('[data-l]').forEach(inp => inp.onchange = async () => { d[inp.dataset.l] = inp.value; await this.save(); this.renderSide(); });
      c.querySelector('[data-ldel]').onclick = async () => { if (!confirm('Remover este dia?')) return; h.log.splice(i, 1); await this.save(); this.renderSide(); };
      lw.appendChild(c);
    });
    $('#l-add').onclick = async () => {
      const last = h.log[h.log.length - 1];
      h.log.push({ date: new Date().toISOString().slice(0, 10), hIni: '07:00', hFim: '17:00', pausa: 1, de: last ? last.ate : 0, ate: depthOf(h), obs: '' });
      await this.save(); this.renderSide();
    };
  },

  // ---- Relatório ----
  async tabRelatorio() {
    const h = this.current, b = $('#side-body'), sh = Export.serviceHours(h), ph = await DB.photosOf(h.id), t = h.team;
    b.innerHTML = `<div class="stat">
        <div>Início<b>${Export.fmtDT(h.start)}</b></div><div>Término<b>${Export.fmtDT(h.end)}</b></div>
        <div>Profundidade<b>${fmtM(depthOf(h))} m</b></div><div>Tempo de serviço<b>${Export.hours(sh)}</b></div>
        <div>Diâmetro<b>${h.diameter}"</b></div><div>Fotos<b>${ph.length}</b></div></div>
      <p class="mut">Supervisor: ${esc(t.supervisor.name) || '—'} · Equipe: ${t.members.length} pessoa(s) · Status: ${esc(h.status)}</p>
      <div class="row"><button class="btn" id="r-pdf">📄 Relatório PDF (com fotos)</button><button class="btn ghost" id="r-pdf2">PDF sem fotos</button></div>
      <div class="row" style="margin-top:8px"><button class="btn" id="r-iso">📐 Isométrico 3D</button><button class="btn" id="r-send">📤 Enviar p/ outro celular</button><button class="btn ghost" id="r-txt">💬 Relatório WhatsApp</button></div>
      <div class="row" style="margin-top:8px"><button class="btn ghost" id="r-kml">KML deste furo</button><button class="btn" id="r-xlsx">📊 Planilha Excel</button><button class="btn ghost" id="r-csv">CSV</button></div>
      <p class="mut">No celular abre o menu Compartilhar: salve em Arquivos/Drive ou envie por WhatsApp/e-mail.</p>`;
    const pdf = async ph => { busy('Gerando relatório…'); try { const blob = await Export.reportPDF(h, ph); busy(false); await Export.share(`Relatorio_${h.name}.pdf`, blob); } catch (e) { busy(false); alert('Erro: ' + e.message); } };
    $('#r-pdf').onclick = () => pdf(true); $('#r-pdf2').onclick = () => pdf(false);
    $('#r-kml').onclick = () => Export.text(`${h.name}.kml`, Geo.toKML([h]), 'application/vnd.google-earth.kml+xml');
    $('#r-iso').onclick = async () => { this.closeSide(); $('#sel-3d-hole').value = h.id; Viewer3D.built = false; this.show('3d'); await Viewer3D.build(); Viewer3D.isometric(); };
    $('#r-send').onclick = () => this.shareHoles([h], 'Furo_' + h.name);
    $('#r-txt').onclick = () => Export.shareText(Export.summaryText([h]));
    $('#r-xlsx').onclick = () => this.excel([h], 'Furo_' + h.name);
    $('#r-csv').onclick = () => Export.text(`${h.name}.csv`, Export.csvAll([h]), 'text/csv');
  },

  async excel(holes, name) {
    busy('Gerando planilha…');
    try { const blob = await Export.xlsx(holes); busy(false); await Export.share(name.replace(/[^\w.-]+/g, '_') + '.xlsx', blob); }
    catch (e) { busy(false); alert('Erro: ' + e.message); }
  },

  // ---------- LISTA ----------
  async renderList() {
    const q = $('#list-search').value.toLowerCase();
    $('#hole-list').innerHTML = this.holes.filter(h => h.name.toLowerCase().includes(q)).map(h => `
      <div class="hole-card"><div><b>${esc(h.name)}</b> <small>${esc(h.status)} · Ø ${h.diameter}" · ${fmtM(depthOf(h))} m · ${Export.fmtDT(h.start)}</small><small>${h.lat.toFixed(6)}, ${h.lon.toFixed(6)}</small></div>
      <div class="row"><button class="btn sm ghost" data-map="${h.id}">Mapa</button><button class="btn sm" data-open="${h.id}">Abrir</button></div></div>`).join('')
      || '<p class="mut">Nenhum furo. Salve no mapa ou abra um arquivo GTM/KML/KMZ/GPX/FIT.</p>';
    document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => this.openHole(b.dataset.open));
    document.querySelectorAll('[data-map]').forEach(b => b.onclick = () => { const h = this.holes.find(x => x.id === b.dataset.map); this.show('map'); this.map.setView([h.lat, h.lon], 18); });
    this.renderPdfList();
    const tr = await DB.allTracks();
    $('#track-list').innerHTML = tr.length ? '<h3 style="padding:0 10px">Trilhas importadas</h3>' + tr.map(t => `<div class="hole-card" style="margin:0 10px 8px"><div><b>${esc(t.name)}</b><small>${t.coords.length} pontos</small></div><button class="btn sm red" data-deltr="${t.id}">Apagar</button></div>`).join('') : '';
    document.querySelectorAll('[data-deltr]').forEach(b => b.onclick = async () => { await DB.delTrack(b.dataset.deltr); await this.drawTracks(); this.renderList(); });
  },

  // ---------- FOTOS ----------
  async renderPhotos() {
    this.freeUrls();
    const q = $('#photo-search').value.toLowerCase(), all = await DB.allPhotos(), by = {};
    all.forEach(p => { const h = this.holes.find(x => x.id === p.holeId); if (!h || !h.name.toLowerCase().includes(q)) return; (by[h.name] = by[h.name] || { h, ps: [] }).ps.push(p); });
    const g = $('#photo-grid'); g.innerHTML = '';
    Object.keys(by).sort((a, b) => a.localeCompare(b, 'pt', { numeric: true })).forEach(n => {
      const { h, ps } = by[n];
      g.insertAdjacentHTML('beforeend', `<div class="ph-group">${esc(n)} (${ps.length})</div>`);
      ps.sort((a, b) => a.meter - b.meter).forEach(p => {
        const d = document.createElement('div'); d.className = 'ph';
        const lab = p.meter < 0 ? 'Tela do GPS' : `${ivTxt(h, p.meter)}${p.ai ? ' · ' + p.ai.material : ''}`;
        d.innerHTML = `<img src="${this.url(p.blob)}"><div>${esc(n)} · ${esc(lab)}</div>`;
        d.querySelector('img').onclick = () => this.viewPhoto(d.querySelector('img').src);
        d.querySelector('div').onclick = () => this.openHole(h.id, p.meter >= 0 ? p.meter : null);
        g.appendChild(d);
      });
    });
    if (!g.children.length) g.innerHTML = '<p class="mut">Nenhuma foto encontrada.</p>';
  },

  // ---------- IMPORTAR ----------
  // ---------- IMPORTAR DESCRIÇÕES DO EXCEL ----------
  async importDescriptions(file, defaultHole) {
    busy('Lendo planilha…');
    try {
      const data = XlsImport.parse(await XlsImport.read(file), defaultHole);
      const names = Object.keys(data); busy(false);
      if (!names.length) return alert('Nenhum intervalo encontrado na planilha.');
      const plan = names.map(n => {
        const ex = this.holes.find(h => h.name.toLowerCase() === n.toLowerCase()), H = data[n];
        const d = H.intervals.length ? Math.max(...H.intervals.map(i => i.ate)) : 0;
        return { n, ex, H, d, coords: ex ? null : XlsImport.coordsOf(H.meta) };
      });
      const skip = plan.filter(p => !p.ex && !p.coords), ok = plan.filter(p => p.ex || p.coords);
      if (!ok.length) return alert('Nenhum furo da planilha existe no app e não há coordenadas para criá-los:\n' + skip.map(p => p.n).join(', '));
      const hasData = ok.filter(p => p.ex && p.ex.meters.length);
      const msg = `Planilha: ${ok.length} furo(s) com descrição\n\n` + ok.map(p => `• ${p.n}: ${p.H.intervals.length} intervalo(s), ${fmtM(p.d)} m${p.ex ? '' : ' (furo NOVO)'}`).join('\n') +
        (hasData.length ? `\n\n⚠ ${hasData.length} furo(s) já têm intervalos — serão SUBSTITUÍDOS pelos da planilha (fotos ficam guardadas).` : '') +
        (skip.length ? `\n\nIgnorados (não existem e sem coordenadas): ${skip.map(p => p.n).join(', ')}` : '') + '\n\nImportar?';
      if (!confirm(msg)) return;
      busy('Importando…');
      const ids = [];
      for (const p of ok) {
        let h;
        if (p.ex) h = this.migrate(await DB.getHole(p.ex.id));
        else { h = this.makeHole({ name: p.n, lat: p.coords.lat, lon: p.coords.lon, alt: p.H.meta.cota ?? null }, 'exec'); h.start = ''; }
        h.meters = XlsImport.toMeters(p.H.intervals);
        if (p.H.meta.diam) h.diameter = p.H.meta.diam; if (p.H.meta.cota != null && h.alt == null) h.alt = p.H.meta.cota;
        if (p.H.meta.ini) h.start = XlsImport.toDT(p.H.meta.ini) || h.start; if (p.H.meta.fimd) h.end = XlsImport.toDT(p.H.meta.fimd) || h.end;
        h.updated = Date.now(); await DB.putHole(h); ids.push(h.id);
      }
      this._fitted = false; await this.reload(); busy(false);
      if (this.current && ids.includes(this.current.id)) { this.current = this.migrate(await DB.getHole(this.current.id)); this.renderSide(); }
      if (confirm(`✅ Descrições importadas em ${ids.length} furo(s).\n\nAbrir agora o 3D em perspectiva?`)) {
        // área do 3D ajustada aos furos importados (perspectiva próxima, terreno semitransparente)
        const hs = this.holes.filter(h => ids.includes(h.id)), la0 = hs.reduce((s, h) => s + h.lat, 0) / hs.length, lo0 = hs.reduce((s, h) => s + h.lon, 0) / hs.length;
        const spread = Math.max(...hs.map(h => L.latLng(la0, lo0).distanceTo([h.lat, h.lon])));
        $('#in-3d-radius').value = Math.round(Math.max(40, spread * 1.4 + 25)); App._op3d = 0.55; if ($('#in-3d-op')) $('#in-3d-op').value = 0.55;
        this.closeSide(); $('#sel-3d-hole').value = ids.length === 1 ? ids[0] : ''; Viewer3D.built = false; this.show('3d');
      }
    } catch (e) { busy(false); alert('Erro ao importar planilha: ' + e.message); }
  },

  // ---------- ABRIR COM BBX (arquivo tocado no WhatsApp / gerenciador) ----------
  initOpenWith() {
    const Cap = window.Capacitor, P = Cap && Cap.Plugins;
    if (!P || !P.App || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
    P.App.getLaunchUrl().then(r => r && r.url && this.openUri(r.url)).catch(() => {});
    P.App.addListener('appUrlOpen', e => e && e.url && this.openUri(e.url));
  },
  async openUri(url) {
    if (!/^(content|file):/i.test(url) || this._lastUri === url) return;
    this._lastUri = url;
    busy('Abrindo arquivo recebido…');
    try {
      let bytes;
      try { const r = await fetch(Capacitor.convertFileSrc(url)); if (!r.ok) throw 0; bytes = new Uint8Array(await r.arrayBuffer()); }
      catch { const r = await Capacitor.Plugins.Filesystem.readFile({ path: url }); bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0)); }
      const ext = await this.sniff(bytes), raw = decodeURIComponent(url.split('/').pop().split('?')[0]);
      const name = /\.\w{2,5}$/.test(raw) ? raw : `recebido.${ext}`;
      const file = new File([bytes], name.toLowerCase().endsWith('.' + ext) ? name : `${name}.${ext}`);
      busy(false); this.show('map');
      if (ext === 'pdf') return this.importPdf(file);
      return this.importFile(file);
    } catch (e) { busy(false); alert('Não consegui abrir o arquivo recebido: ' + (e.message || e)); }
  },
  // descobre o formato pelo conteúdo (o WhatsApp não envia o nome do arquivo)
  async sniff(b) {
    const txt = n => new TextDecoder('latin1').decode(b.subarray(0, n));
    if (b[0] === 0x50 && b[1] === 0x4B) { try { const z = await JSZip.loadAsync(b); if (z.file('furos.json')) return 'furos'; if (z.file('xl/workbook.xml')) return 'xlsx'; } catch { } return 'kmz'; }
    if (b[0] === 0xD0 && b[1] === 0xCF) return 'xls';
    if (txt(4) === '%PDF') return 'pdf';
    if (txt(12).slice(2) === 'TrackMaker') return 'gtm';
    if (txt(12).slice(8) === '.FIT') return 'fit';
    const head = new TextDecoder().decode(b.subarray(0, 4000)).toLowerCase();
    if (head.includes('<gpx')) return 'gpx';
    if (head.includes('<kml')) return 'kml';
    return 'txt';
  },

  // ---------- COMPARTILHAR ENTRE CELULARES ----------
  async shareHoles(holes, label) {
    if (!holes.length) return toast('Nenhum furo para enviar');
    const withPh = confirm(`Enviar ${holes.length} furo(s) para outro celular.\n\nIncluir as fotos?\nOK = com fotos (arquivo maior)\nCancelar = sem fotos`);
    busy('Preparando arquivo…');
    try { const blob = await Export.packHoles(holes, withPh); busy(false); await Export.share(`${label.replace(/[^\w.-]+/g, '_')}.furos`, blob); }
    catch (e) { busy(false); alert('Erro: ' + e.message); }
  },
  async importPackage(f) {
    busy('Recebendo furos…');
    try {
      const zip = await JSZip.loadAsync(f), d = JSON.parse(await zip.file('furos.json').async('string'));
      if (d.tipo !== 'furos-pacote') throw new Error('arquivo não é um pacote de furos');
      busy(false);
      if (!confirm(`Receber ${d.holes.length} furo(s) e ${d.photos.length} foto(s)?\nFuros que já existem só serão atualizados se a versão recebida for mais nova.`)) return;
      busy('Salvando…'); let novos = 0, atual = 0, ign = 0;
      for (const h of d.holes) {
        const ex = await DB.getHole(h.id);
        if (!ex) { await DB.putHole(h); novos++; } else if ((h.updated || 0) >= (ex.updated || 0)) { await DB.putHole(h); atual++; } else ign++;
      }
      for (const p of d.photos) { const zf = zip.file(p.file); if (!zf) continue; const { file, ...meta } = p; await DB.putPhoto({ ...meta, blob: new Blob([await zf.async('arraybuffer')], { type: 'image/jpeg' }) }); }
      this._fitted = false; await this.reload(); busy(false);
      alert(`Recebido: ${novos} novo(s), ${atual} atualizado(s)${ign ? ', ' + ign + ' ignorado(s) (versão do celular é mais nova)' : ''}.`);
      this.show('map'); this.fitAll();
    } catch (e) { busy(false); alert('Erro ao receber: ' + e.message); }
  },

  async importFile(f) {
    if (/\.(furos|zip)$/i.test(f.name)) return this.importPackage(f);
    if (/\.(xlsx|xls|xlsm|ods)$/i.test(f.name)) return this.importDescriptions(f);
    if (/\.csv$/i.test(f.name)) { try { await XlsImport.read(f); return this.importDescriptions(f); } catch { } }
    busy('Lendo ' + f.name + '…');
    try {
      const { points, tracks } = await Geo.importFile(f); busy(false);
      if (!points.length && !tracks.length) return toast('Nenhum ponto encontrado no arquivo');
      if (!confirm(`${f.name}\n\n${points.length} ponto(s) serão salvos como furos` + (tracks.length ? ` e ${tracks.length} trilha(s) aparecerão no mapa` : '') + '.\n\nContinuar?')) return;
      for (const p of points) {
        const ex = this.holes.find(x => x.name.toLowerCase() === String(p.name).toLowerCase());
        if (ex) { const h = this.migrate(await DB.getHole(ex.id)); this.setLoc(h, 'plan', p.lat, p.lon); await DB.putHole(h); }  // atualiza planejada
        else await DB.putHole(this.makeHole(p, 'plan'));
      }
      for (const t of tracks) await DB.putTrack({ id: uid(), name: t.name, coords: t.coords });
      this._fitted = false; await this.reload(); await this.drawTracks();
      toast(`${points.length} furo(s) e ${tracks.length} trilha(s) importados`); this.show('map'); this.autoOfflineSoon();
      const all = [...points.map(p => [p.lat, p.lon]), ...tracks.flatMap(t => t.coords)];
      if (all.length) this.map.fitBounds(L.latLngBounds(all).pad(0.2), { maxZoom: 17 });
    } catch (e) { busy(false); alert('Erro ao abrir: ' + e.message); }
  },

  // ---------- FOTO DA TELA DO GPS ----------
  async gpsPhoto(file) {
    const blob = await this.shrink(file, 1600);
    busy(navigator.onLine && await AI.key() ? 'IA lendo a tela do GPS…' : 'Lendo a tela do GPS…');
    let r;
    try { r = await Promise.race([AI.readGpsScreen(blob), new Promise((_, rej) => setTimeout(() => rej(new Error('tempo')), 35000))]); }
    catch (e) { r = { source: 'leitura', extra: e.message === 'tempo' ? 'a leitura demorou demais' : e.message }; }
    busy(false);
    const ok = r.lat != null && r.lon != null && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180;
    if (!ok) return this.createHole({ name: r.name, alt: r.alt }, `Não consegui achar a coordenada na foto (${r.source}). Digite manualmente.` + (r.extra ? ' Lido: ' + r.extra : ''), blob, '', 'exec');
    // cadastro direto, sem perguntas (pode editar depois)
    const name = (r.name || '').trim() || this.nextName();
    const same = this.holes.find(x => x.name.toLowerCase() === name.toLowerCase());
    let h;
    if (same) { h = this.migrate(await DB.getHole(same.id)); this.setLoc(h, 'exec', r.lat, r.lon); if (r.alt != null) h.alt = r.alt; if (!h.start) h.start = nowLocal(); h.updated = Date.now(); await DB.putHole(h); }
    else { h = this.makeHole({ name, lat: r.lat, lon: r.lon, alt: r.alt ?? null, notes: r.date ? 'Data no GPS: ' + r.date : '' }, 'exec'); await DB.putHole(h); }
    await DB.putPhoto({ id: uid(), holeId: h.id, meter: -1, name: 'tela-gps.jpg', date: Date.now(), blob });
    await this.reload(); this.show('map'); this.map.setView([h.lat, h.lon], Math.max(this.map.getZoom(), 17));
    this.showInfo(h); toast(`✅ ${h.name} cadastrado (${r.source})${same ? ' · executada registrada' : ''}`, 4000);
    this.autoOffline();
  },

  // ---------- MAPA OFFLINE AUTOMÁTICO ----------
  async autoOffline() {
    if (this._offBusy || !navigator.onLine || (await DB.get('autoOffline')) === false) return;
    clearTimeout(this._offT);
    this._offBusy = true;
    try {
      const km = (await DB.get('offlineKm')) || 2, pts = this.holes.map(h => [h.lat, h.lon]);
      if (this.gps) pts.push([this.gps.lat, this.gps.lon]);
      if (!pts.length) return;
      const sat = this.layers.sat, set = new Set();
      const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
      const lat2y = (lat, z) => Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
      const area = (la, lo, rkm, z, tpl) => {
        const dla = rkm / 111.32, dlo = rkm / (111.32 * Math.cos(la * Math.PI / 180));
        for (let x = lon2x(lo - dlo, z); x <= lon2x(lo + dlo, z); x++) for (let y = lat2y(la + dla, z); y <= lat2y(la - dla, z); y++) set.add(tpl(z, x, y));
      };
      for (const [la, lo] of pts) {
        for (let z = 12; z <= 16; z++) area(la, lo, km, z, (z, x, y) => sat.getTileUrl({ x, y, z }));
        area(la, lo, Math.min(km, 0.8), 17, (z, x, y) => sat.getTileUrl({ x, y, z }));
        area(la, lo, Math.min(km, 0.4), 18, (z, x, y) => sat.getTileUrl({ x, y, z }));
        for (let z = 12; z <= 15; z++) area(la, lo, km, z, (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
        if (set.size > 12000) break;
      }
      const urls = [...set], badge = $('#dl-badge'); let done = 0, got = 0;
      const todo = [];
      for (const u of urls) if (!(await DB.getTile(u))) todo.push(u);
      if (!todo.length) return;
      badge.hidden = false;
      const worker = async () => { while (todo.length && navigator.onLine) { const u = todo.pop(); try { await cachedBlob(u); got++; } catch { } done++; if (done % 5 === 0) badge.textContent = `⬇ mapa ${Math.round(done / (done + todo.length) * 100)}%`; } };
      await Promise.all([1, 2, 3, 4].map(worker));
      badge.hidden = true; if (got) toast(`Mapa offline atualizado (${got} partes novas)`, 2500);
    } finally { this._offBusy = false; }
  },
  autoOfflineSoon() { clearTimeout(this._offT); this._offT = setTimeout(() => this.autoOffline(), 8000); },

  // ---------- MAPA OFFLINE ----------
  async downloadArea() {
    const b = this.map.getBounds(), z0 = this.map.getZoom();
    if (z0 < 12) return toast('Aproxime mais o mapa (zoom maior) antes de baixar');
    const layer = this.layers[this.layerOrder[this.layerIdx]], urls = [];
    const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
    const lat2y = (lat, z) => Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
    const add = (z, tpl) => { for (let x = lon2x(b.getWest(), z); x <= lon2x(b.getEast(), z); x++) for (let y = lat2y(b.getNorth(), z); y <= lat2y(b.getSouth(), z); y++) urls.push(tpl(z, x, y)); };
    const maxZ = Math.min(z0 + 3, layer.options.maxNativeZoom);
    for (let z = Math.max(10, z0 - 2); z <= maxZ; z++) add(z, (z, x, y) => layer.getTileUrl({ x, y, z }));
    for (let z = 12; z <= 15; z++) add(z, (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`); // relevo p/ 3D
    if (urls.length > 4000) return toast(`Área grande demais (${urls.length} partes). Aproxime o mapa.`);
    if (!confirm(`Baixar ${urls.length} partes de mapa e relevo desta área para usar sem internet?`)) return;
    let done = 0, fail = 0;
    const worker = async () => { while (urls.length) { const u = urls.pop(); try { await cachedBlob(u); } catch { fail++; } done++; if (done % 10 === 0) busy(`Baixando mapa offline… ${done}`); } };
    busy('Baixando mapa offline…'); await Promise.all([1, 2, 3, 4, 5, 6].map(worker)); busy(false);
    toast(`Mapa offline salvo (${done - fail} partes${fail ? ', ' + fail + ' falharam' : ''})`, 4000);
  },

  // ---------- AJUSTES ----------
  async renderSettings() {
    $('#set-prov').value = await AI.prov(); this.provUI($('#set-prov').value);
    $('#set-gkey').value = (await DB.get('geminiKey')) || ''; $('#set-gmodel').value = (await DB.get('geminiModel')) || 'gemini-3.8-flash';
    $('#set-okey').value = (await DB.get('openaiKey')) || ''; $('#set-omodel').value = (await DB.get('openaiModel')) || 'gpt-4o-mini';
    $('#set-sprefix').value = (await DB.get('samplePrefix')) ?? 'AM-';
    $('#set-dev').value = (await DB.get('devName')) || ''; $('#set-url').value = (await DB.get('supUrl')) || ''; $('#set-autoup').checked = !!(await DB.get('autoUp'));
    $('#set-key').value = (await DB.get('apiKey')) || ''; $('#set-model').value = (await DB.get('aiModel')) || 'claude-sonnet-5-5';
    $('#set-auto').checked = (await DB.get('aiAuto')) !== false; $('#set-avg').value = this.cfg.avg; $('#set-maxacc').value = this.cfg.maxAcc;
    $('#set-autooff').checked = (await DB.get('autoOffline')) !== false; $('#set-offkm').value = (await DB.get('offlineKm')) || 2;
    $('#tile-count').textContent = `(${await DB.countTiles()} partes guardadas)`;
    const t = (await DB.get('defaultTeam')) || { supervisor: { name: '', phone: '', doc: '' }, members: [] };
    const box = $('#default-team'); box.innerHTML = this.teamForm(t, 'dt');
    this.bindTeam(box, t, 'dt', () => DB.set('defaultTeam', t), () => this.renderSettings());
  },

  bindUI() {
    $('#side-close').onclick = () => this.closeSide();
    $('#viewer-close').onclick = () => $('#viewer').hidden = true;
    $('#btn-gps').onclick = () => this.gps ? this.map.setView([this.gps.lat, this.gps.lon], 18) : toast('Aguardando GPS…');
    $('#btn-add-gps').onclick = async () => {
      if (!this.gps) return toast('Aguardando sinal de GPS…');
      try { const p = await this.gpsAverage(); this.createHole(p, `Posição GPS (coordenada EXECUTADA): média de ${p.n} leituras, precisão ±${Math.round(p.acc)} m`, null, '', 'exec'); } catch (e) { toast(e.message); }
    };
    $('#btn-add-tap').onclick = e => { this.tapMode = !this.tapMode; e.target.classList.toggle('on', this.tapMode); if (this.tapMode) toast('Toque no mapa onde fica o furo'); };
    $('#btn-layer').onclick = () => {
      this.layers[this.layerOrder[this.layerIdx]].remove(); this.layerIdx = (this.layerIdx + 1) % 3;
      this.layers[this.layerOrder[this.layerIdx]].addTo(this.map); toast({ sat: 'Satélite', topo: 'Topográfico', osm: 'Ruas' }[this.layerOrder[this.layerIdx]], 1200);
    };
    $('#btn-offline').onclick = () => this.downloadArea();
    $('#btn-map3d').onclick = () => { this.show('3d'); };
    $('#btn-filter').onclick = () => { $('#filter-pop').hidden = !$('#filter-pop').hidden; };
    $('#btn-contour').onclick = e => { this.showContours = !this.showContours; e.currentTarget.classList.toggle('on', this.showContours); this.drawContours(); };
    this.map.on('moveend', () => { if (this.showContours) { clearTimeout(this._cT); this._cT = setTimeout(() => this.drawContours(), 400); } });
    this.map.on('click', () => this.hideInfo());
    [['plan', '#btn-f-plan'], ['exec', '#btn-f-exec'], ['canc', '#btn-f-canc']].forEach(([k, id]) => {
      $(id).classList.toggle('on', this.filt[k]);
      $(id).onclick = e => { this.filt[k] = !this.filt[k]; e.currentTarget.classList.toggle('on', this.filt[k]); DB.set('filters', this.filt); this.drawMarkers(); window.Viewer3D && Viewer3D.refreshHole(); };
    });
    $('#move-ok').onclick = () => this.endMove(true); $('#move-cancel').onclick = () => this.endMove(false);
    $('#coord-sys').onchange = e => { $('#coord-geo').hidden = e.target.value !== 'geo'; $('#coord-utm').hidden = e.target.value !== 'utm'; };
    $('#list-search').oninput = () => this.renderList();
    $('#photo-search').oninput = () => this.renderPhotos();
    const onFile = (id, fn) => $(id).onchange = e => { const f = e.target.files[0]; e.target.value = ''; f && fn(f); };
    onFile('#file-import', f => this.importFile(f)); onFile('#file-xls', f => this.importDescriptions(f));
    $('#btn-xls-model').onclick = () => Export.share('BBX_modelo_descricoes.xlsx', XlsImport.template()); onFile('#file-import-map', f => this.importFile(f));
    onFile('#file-gpsphoto', f => this.gpsPhoto(f)); onFile('#file-gpsphoto-cam', f => this.gpsPhoto(f)); onFile('#file-geopdf', f => this.importPdf(f)); onFile('#file-restore', f => this.restore(f));
    $('#btn-export-kml').onclick = () => Export.text('furos.kml', Geo.toKML(this.holes), 'application/vnd.google-earth.kml+xml');
    $('#btn-export-gpx').onclick = () => Export.text('furos.gpx', Geo.toGPX(this.holes), 'application/gpx+xml');
    $('#btn-send-all').onclick = () => { const q = $('#list-search').value.toLowerCase(); this.shareHoles(this.holes.filter(h => h.name.toLowerCase().includes(q)), q ? 'Furos_' + q : 'Furos'); };
    $('#btn-send-txt').onclick = () => { const q = $('#list-search').value.toLowerCase(); Export.shareText(Export.summaryText(this.holes.filter(h => h.name.toLowerCase().includes(q)))); };
    $('#btn-export-fin').onclick = async () => {
      const fin = this.holes.filter(h => h.status === 'Concluído');
      if (!fin.length) return alert('Nenhum furo com status "Concluído". Marque o status na aba Dados de cada furo finalizado.');
      const pdf = confirm(`${fin.length} furo(s) finalizado(s).\n\nIncluir os relatórios PDF de cada furo no ZIP?\nOK = sim (mais demorado) · Cancelar = só planilha, fotos e KML`);
      busy('Preparando ZIP…');
      try { const blob = await Export.finishedZip(fin, pdf, t => busy('Gerando ZIP: ' + t)); busy(false); await Export.share(`BBX_furos_finalizados_${new Date().toISOString().slice(0, 10)}.zip`, blob); }
      catch (e) { busy(false); alert('Erro: ' + e.message); }
    };
    $('#btn-export-xlsx').onclick = () => this.excel(this.holes, 'Furos_de_Pesquisa');
    $('#btn-export-csv').onclick = () => Export.text('furos.csv', Export.csvAll(this.holes), 'text/csv');
    $('#btn-backup').onclick = () => this.backup();
    $('#set-key').onchange = e => DB.set('apiKey', e.target.value.trim());
    $('#set-prov').onchange = e => { DB.set('aiProv', e.target.value); this.provUI(e.target.value); };
    $('#set-gkey').onchange = e => DB.set('geminiKey', e.target.value.trim());
    $('#set-gmodel').onchange = e => DB.set('geminiModel', e.target.value.trim() || 'gemini-3.8-flash');
    $('#set-okey').onchange = e => DB.set('openaiKey', e.target.value.trim());
    $('#set-omodel').onchange = e => DB.set('openaiModel', e.target.value.trim() || 'gpt-4o-mini');
    $('#set-sprefix').onchange = e => DB.set('samplePrefix', e.target.value.trim());
    $('#set-dev').onchange = e => DB.set('devName', e.target.value.trim());
    $('#set-url').onchange = e => DB.set('supUrl', e.target.value.trim());
    $('#set-autoup').onchange = e => { DB.set('autoUp', e.target.checked); if (e.target.checked) this.autoUpload(); };
    $('#btn-upload').onclick = () => this.uploadBackup(false);
    $('#btn-copy-gas').onclick = async () => { try { await navigator.clipboard.writeText($('#gas-code').value); toast('Código copiado'); } catch { $('#gas-code').select(); toast('Selecione e copie'); } };
    $('#set-model').onchange = e => DB.set('aiModel', e.target.value);
    $('#set-auto').onchange = e => DB.set('aiAuto', e.target.checked);
    $('#set-avg').onchange = e => { this.cfg.avg = Math.max(3, +e.target.value || 15); DB.set('gpsAvg', this.cfg.avg); };
    $('#set-maxacc').onchange = e => { this.cfg.maxAcc = Math.max(5, +e.target.value || 30); DB.set('gpsMaxAcc', this.cfg.maxAcc); };
    $('#set-autooff').onchange = e => { DB.set('autoOffline', e.target.checked); if (e.target.checked) this.autoOffline(); };
    $('#set-offkm').onchange = e => DB.set('offlineKm', Math.max(0.5, Math.min(10, +e.target.value || 2)));
    $('#btn-clear-tiles').onclick = async () => { if (confirm('Apagar todos os mapas guardados?')) { await DB.clearTiles(); this.renderSettings(); } };
    $('#btn-test-ai').onclick = async () => {
      $('#ai-test').textContent = 'testando…';
      try {
        const key = await AI.key(); if (!key) throw new Error('sem chave');
        if ((await AI.prov()) === 'gemini') {
          const t = await AI.askGemini(null, 'Responda apenas OK', key, await AI.model()); if (!t) throw new Error('sem resposta');
        } else if ((await AI.prov()) === 'openai') {
          const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: await AI.model(), max_completion_tokens: 20, messages: [{ role: 'user', content: 'Responda OK' }] }) });
          const j = await r.json(); if (!r.ok) throw new Error(j.error ? j.error.message : r.status);
        } else {
          const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'anthropic-dangerous-direct-browser-access': 'true' },
            body: JSON.stringify({ model: await AI.model(), max_tokens: 10, messages: [{ role: 'user', content: 'Responda OK' }] }) });
          const j = await r.json(); if (!r.ok) throw new Error(j.error ? j.error.message : r.status);
        }
        $('#ai-test').textContent = '✅ IA funcionando';
      } catch (e) { $('#ai-test').textContent = '❌ ' + e.message; }
    };
  },
  provUI(p) { ['gemini', 'openai', 'claude'].forEach(k => $('#prov-' + k).hidden = k !== p); },
  async backupBlob() {
    const blob = await Export.packHoles(this.holes, true);
    return blob;
  },
  async backupName() { const dev = ((await DB.get('devName')) || '').replace(/[^\w-]+/g, '_'); return `BBX_backup_${dev ? dev + '_' : ''}${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.furos`; },
  async backup() {
    busy('Preparando backup…');
    try { const b = await this.backupBlob(); busy(false); await Export.share(await this.backupName(), b); } catch (e) { busy(false); alert('Erro: ' + e.message); }
  },
  // envia o backup para o link do supervisor (Google Apps Script → Google Drive)
  async uploadBackup(silent) {
    const url = (await DB.get('supUrl')) || '';
    if (!url) { if (!silent) alert('Informe o link do supervisor em Ajustes'); return false; }
    if (!navigator.onLine) { if (!silent) toast('Sem internet'); return false; }
    const st = $('#up-status'); st.textContent = 'enviando…';
    try {
      const blob = await this.backupBlob();
      const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
      const body = JSON.stringify({ filename: await this.backupName(), mimeType: 'application/zip', data });
      const Cap = window.Capacitor, H = Cap && Cap.Plugins && Cap.Plugins.CapacitorHttp;
      if (H && Cap.isNativePlatform()) {
        const r = await H.post({ url, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: body });
        if (r.status >= 400) throw new Error('HTTP ' + r.status);
      } else await fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
      await DB.set('lastUpload', new Date().toISOString().slice(0, 10));
      st.textContent = '✅ enviado ' + new Date().toLocaleString('pt-BR'); if (!silent) toast('Backup enviado ao supervisor');
      return true;
    } catch (e) { st.textContent = '❌ ' + e.message; if (!silent) alert('Falha ao enviar: ' + e.message); return false; }
  },
  async autoUpload() {
    if (!(await DB.get('autoUp')) || !navigator.onLine) return;
    if ((await DB.get('lastUpload')) === new Date().toISOString().slice(0, 10)) return;
    this.uploadBackup(true);
  },
  async restore(f) {
    busy('Restaurando…');
    if (/\.(furos|zip)$/i.test(f.name)) { busy(false); return this.importPackage(f); }
    try {
      const d = JSON.parse(await f.text());
      for (const h of d.holes || []) await DB.putHole(h);
      for (const p of d.photos || []) await DB.putPhoto({ ...p, blob: await (await fetch(p.blob)).blob() });
      for (const t of d.tracks || []) await DB.putTrack(t);
      if (d.defaultTeam) await DB.set('defaultTeam', d.defaultTeam);
      this._fitted = false; await this.reload(); await this.drawTracks(); busy(false); toast('Backup restaurado');
    } catch (e) { busy(false); alert('Backup inválido: ' + e.message); }
  }
};
window.addEventListener('DOMContentLoaded', () => App.init());
