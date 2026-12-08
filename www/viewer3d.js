// ===== Visualizador 3D: relevo (modelo digital de elevação) + furos coloridos por metro =====
import * as THREE from './lib/three.module.js';
import { OrbitControls } from './lib/OrbitControls.js';

const $ = s => document.querySelector(s);
// Modelo de elevação global gratuito (AWS Terrain Tiles / Terrarium, ~30 m SRTM no Brasil)
const DEM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const SAT_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

const lon2x = (lon, z) => (lon + 180) / 360 * 2 ** z;
const lat2y = (lat, z) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;

async function loadImg(url) {
  const b = await cachedBlob(url);   // usa o cache do celular (offline) ou baixa e guarda
  return await createImageBitmap(b);
}
// Monta mosaico de tiles cobrindo o bbox e devolve canvas + função de amostragem
async function mosaic(urlFn, z, bbox) {
  const x0 = Math.floor(lon2x(bbox.w, z)), x1 = Math.floor(lon2x(bbox.e, z));
  const y0 = Math.floor(lat2y(bbox.n, z)), y1 = Math.floor(lat2y(bbox.s, z));
  const c = document.createElement('canvas'); c.width = (x1 - x0 + 1) * 256; c.height = (y1 - y0 + 1) * 256;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++)
    jobs.push(loadImg(urlFn(z, x, y)).then(img => ctx.drawImage(img, (x - x0) * 256, (y - y0) * 256)));
  await Promise.all(jobs);
  return { c, ctx, x0, y0, z };
}

const V = window.Viewer3D = {
  inited: false, holeMeshes: [], selected: null,

  init() {
    if (this.inited) return; this.inited = true;
    const wrap = $('#three-wrap');
    try { this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); }
    catch (e) { this.inited = false; this.msg('Este celular não conseguiu iniciar o 3D (WebGL): ' + e.message); throw e; }
    this.renderer.domElement.addEventListener('webglcontextlost', ev => { ev.preventDefault(); this.msg('O 3D foi interrompido por falta de memória. Toque em Gerar 3D de novo (use uma área menor).'); this.built = false; });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    wrap.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color(0xd9dde0);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 50000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', () => this.render());
    this.scene.add(new THREE.HemisphereLight(0xdfe9f5, 0x4a3b2a, 0.9));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.6); sun.position.set(-1, 1.1, -0.6); this.scene.add(sun); // sol baixo a noroeste realça o relevo
    this.group = new THREE.Group(); this.scene.add(this.group);
    this.holeGroup = new THREE.Group(); this.scene.add(this.holeGroup);

    // controle de transparência do terreno
    const tools = $('.three-tools');
    tools.insertAdjacentHTML('beforeend', `<label>Transparência <input id="in-3d-op" type="range" min="0.1" max="1" step="0.05" value="0.65" style="width:90px"></label>`);
    $('#in-3d-op').oninput = e => this.setOpacity(+e.target.value);
    $('#btn-3d-load').onclick = () => this.build();
    $('#btn-3d-zoom').onclick = () => this.zoomHole();
    $('#btn-3d-opts').onclick = () => { $('#tools3d').classList.toggle('min'); setTimeout(() => this.resize(), 50); };
    $('#btn-3d-shot').onclick = () => this.snapshot();
    $('#btn-3d-iso').onclick = () => this.isometric();
    document.querySelectorAll('#orbit-pad button').forEach(b => {
      let t = null; const act = () => this.orbit(b.dataset.o);
      const stop = () => { clearInterval(t); t = null; };
      b.addEventListener('pointerdown', e => { e.preventDefault(); act(); if (b.dataset.o !== 'home') { stop(); t = setInterval(act, 60); } });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, stop));
    });
    $('#btn-3d-all').onclick = () => this.overview();
    $('#in-3d-op').value = App._op3d ?? 1;

    // clique para selecionar um metro
    const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
    let down = null;
    this.renderer.domElement.addEventListener('pointerdown', e => down = [e.clientX, e.clientY]);
    this.renderer.domElement.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const r = this.renderer.domElement.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, this.camera);
      const hit = ray.intersectObjects(this.holeMeshes)[0];
      if (!hit) return App.hideInfo();
      const now = Date.now(), same = this._last && this._last.obj === hit.object && now - this._last.t < 400;
      this._last = { obj: hit.object, t: now };
      if (same) { App.hideInfo(); App.openHole(hit.object.userData.holeId, hit.object.userData.meter); } // 2 cliques: furo completo
      else this.select(hit.object);                                                                      // 1 clique: resumo à direita
    });
    new ResizeObserver(() => this.resize()).observe(wrap);
    // renderiza só quando algo muda (evita tremedeira e economiza bateria)
  },
  render() { if (this.active && this.renderer) this.renderer.render(this.scene, this.camera); },
  setActive(on) { this.active = on; if (on) this.onShow(); },
  resize() {
    const w = $('#three-wrap'); if (!w.clientWidth) return;
    this.renderer.setSize(w.clientWidth, w.clientHeight); this.camera.aspect = w.clientWidth / w.clientHeight; this.camera.updateProjectionMatrix(); this.render();
  },
  onShow() {
    try { this.init(); } catch (e) { return; }
    setTimeout(() => this.resize(), 30);
    if (!App.holes.length) return this.msg('Cadastre ou importe um furo para ver o 3D.');
    if (!this.built) this.build();
  },

  status(t) { $('#status-3d').textContent = t; },

  msg(t) { const m = $('#msg3d'); if (!m) return; m.hidden = !t; m.textContent = t || ''; },
  // evita duas montagens ao mesmo tempo e mostra qualquer erro na tela
  build() {
    if (this._building) return this._building;
    this._building = this._build().catch(e => { console.error(e); this.msg('Erro ao montar o 3D: ' + (e.message || e)); this.status('erro'); })
      .finally(() => { this._building = null; });
    return this._building;
  },
  async _build() {
    this.init(); this.msg(''); this.resize();
    const holes = App.holes; if (!holes.length) return this.status('Cadastre um furo primeiro');
    const sel = $('#sel-3d-hole').value;
    const focus = sel ? holes.filter(h => h.id === sel) : holes;
    const lat0 = focus.reduce((s, h) => s + h.lat, 0) / focus.length, lon0 = focus.reduce((s, h) => s + h.lon, 0) / focus.length;
    const mLat = 111320, mLon = 111320 * Math.cos(lat0 * Math.PI / 180);
    let R = +$('#in-3d-radius').value || 500;
    focus.forEach(h => R = Math.max(R, Math.abs(h.lat - lat0) * mLat + 30, Math.abs(h.lon - lon0) * mLon + 30));
    const exSel = $('#in-3d-exag').value;
    const bbox = { n: lat0 + R / mLat, s: lat0 - R / mLat, e: lon0 + R / mLon, w: lon0 - R / mLon };
    this.ctx = { lat0, lon0, mLat, mLon, R, exag: 1 };
    this.status('Baixando modelo de elevação…');

    let sampler;
    try {
      const z = Math.max(8, Math.min(15, Math.floor(Math.log2(40075016 * Math.cos(lat0 * Math.PI / 180) / (R * 0.6)))));
      const m = await mosaic(DEM_URL, z, bbox);
      const data = m.ctx.getImageData(0, 0, m.c.width, m.c.height).data, W = m.c.width, H = m.c.height;
      const px = (x, y) => { x = Math.max(0, Math.min(W - 1, x)); y = Math.max(0, Math.min(H - 1, y)); const i = (y * W + x) * 4; return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768; };
      sampler = (lat, lon) => {
        const fx = (lon2x(lon, z) - m.x0) * 256 - 0.5, fy = (lat2y(lat, z) - m.y0) * 256 - 0.5;
        const x = Math.floor(fx), y = Math.floor(fy), dx = fx - x, dy = fy - y;
        return px(x, y) * (1 - dx) * (1 - dy) + px(x + 1, y) * dx * (1 - dy) + px(x, y + 1) * (1 - dx) * dy + px(x + 1, y + 1) * dx * dy;
      };
    } catch (e) {
      this.status('Sem internet: usando terreno plano'); sampler = (lat, lon) => { const h = holes.find(h => h.alt != null); return h ? h.alt : 0; };
    }
    this.sampler = sampler;

    // malha do terreno
    const N = /Android|iPhone|iPad/i.test(navigator.userAgent) ? 150 : 200;
    const geo = new THREE.PlaneGeometry(2 * R, 2 * R, N, N); geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position; let min = Infinity, max = -Infinity; const hs = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), zz = pos.getZ(i);
      const h = sampler(lat0 - zz / mLat, lon0 + x / mLon); hs.push(h); min = Math.min(min, h); max = Math.max(max, h);
    }
    this.base = min;
    // exagero automático: deixa o relevo visível (como uma maquete), sem distorcer demais
    const exag = exSel === 'auto' ? Math.max(1, Math.min(5, (R * 0.25) / Math.max(1, max - min))) : +exSel;
    this.ctx.exag = exag;
    // escala vertical dos furos: o furo mais fundo ocupa ~35% da largura da área (intervalos continuam proporcionais)
    const deep = Math.max(3, ...App.holes.map(h => depthOf(h)));
    const hx = Math.max(exag, Math.min(40, (R * 0.35) / deep)); this.ctx.hx = hx;
    const colors = [];
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, (hs[i] - min) * exag);
      const t = (hs[i] - min) / Math.max(1, max - min), c = new THREE.Color().setHSL(0.33 - 0.3 * t, 0.45, 0.35 + 0.3 * t);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const op = +$('#in-3d-op').value;
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: op < 1, opacity: op, depthWrite: op >= 1 });

    const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent) || innerWidth < 900;
    const TS = Math.min(mobile ? 2048 : 4096, this.renderer.capabilities.maxTextureSize || 2048); const cv = document.createElement('canvas'); cv.width = cv.height = TS; const cx = cv.getContext('2d');
    let painted = false;
    if ($('#chk-3d-sat').checked) {
      try {
        this.status('Baixando imagem de satélite…');
        const zs = Math.max(12, Math.min(18, Math.floor(Math.log2(40075016 * Math.cos(lat0 * Math.PI / 180) / (R * 0.25))) + 1));
        const s = await mosaic(SAT_URL, zs, bbox);
        const sx = (lon2x(bbox.w, zs) - s.x0) * 256, sy = (lat2y(bbox.n, zs) - s.y0) * 256;
        const sw = (lon2x(bbox.e, zs) - s.x0) * 256 - sx, sh = (lat2y(bbox.s, zs) - s.y0) * 256 - sy;
        cx.drawImage(s.c, sx, sy, sw, sh, 0, 0, TS, TS); painted = true;
      } catch (e) { console.warn(e); }
    }
    const G = { g: Float32Array.from(hs), cols: N + 1, rows: N + 1, min, max }, cell = TS / N;
    if (!painted) { // cores por altitude (hipsometria)
      for (let r = 0; r <= N; r++) for (let k = 0; k <= N; k++) {
        const t = (hs[r * (N + 1) + k] - min) / Math.max(1, max - min);
        cx.fillStyle = `hsl(${(0.33 - 0.3 * t) * 360},45%,${(0.35 + 0.3 * t) * 100}%)`; cx.fillRect(k * cell - cell / 2, r * cell - cell / 2, cell + 1, cell + 1);
      }
    }
    if (false) { // curvas de nível desligadas no 3D (visual realista)
      const step = Contour.interval(min, max);
      for (const ln of Contour.lines(G, step)) {
        cx.strokeStyle = ln.index ? 'rgba(255,215,120,.95)' : 'rgba(255,240,200,.7)'; cx.lineWidth = ln.index ? 4 : 2;
        cx.beginPath(); for (const g of ln.segs) { cx.moveTo(g[0] * cell, g[1] * cell); cx.lineTo(g[2] * cell, g[3] * cell); } cx.stroke();
        if (ln.index) { cx.font = 'bold 30px sans-serif'; cx.fillStyle = '#fff'; cx.strokeStyle = '#000'; cx.lineWidth = 5;
          for (let i = 0; i < ln.segs.length; i += 150) { const g = ln.segs[i]; cx.strokeText(ln.level + ' m', g[0] * cell, g[1] * cell); cx.fillText(ln.level + ' m', g[0] * cell, g[1] * cell); } }
      }
      this.contourStep = step;
    } else this.contourStep = null;
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    mat.map = tex; mat.vertexColors = false; mat.needsUpdate = true;

    this.group.clear();
    this.terrain = new THREE.Mesh(geo, mat); this.terrain.renderOrder = 2; this.group.add(this.terrain);
    // bloco de terreno: laterais em perfil até a base (abaixo do furo mais profundo)
    const maxDepth = Math.max(15, ...App.holes.map(h => depthOf(h) + 5));
    const baseY = -Math.max(maxDepth * exag, (deep + 2) * hx + (max - min) * exag * 0.2);
    this.baseY = baseY;
    const wallPos = [], wallCol = [], top = new THREE.Color(0x7a5a3a), bot = new THREE.Color(0x3b2a1c);
    const edgeIdx = [];
    for (let k = 0; k <= N; k++) edgeIdx.push(k);                        // norte
    for (let r = 1; r <= N; r++) edgeIdx.push(r * (N + 1) + N);          // leste
    for (let k = N - 1; k >= 0; k--) edgeIdx.push(N * (N + 1) + k);      // sul
    for (let r = N - 1; r >= 0; r--) edgeIdx.push(r * (N + 1));          // oeste
    for (let i = 0; i < edgeIdx.length - 1; i++) {
      const a = edgeIdx[i], b = edgeIdx[i + 1];
      const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a), bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
      wallPos.push(ax, ay, az, bx, by, bz, bx, baseY, bz, ax, ay, az, bx, baseY, bz, ax, baseY, az);
      for (const y of [ay, by, baseY, ay, baseY, baseY]) { const c = top.clone().lerp(bot, Math.min(1, (ay - y) / Math.max(1, ay - baseY))); wallCol.push(c.r, c.g, c.b); }
    }
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3)); wg.setAttribute('color', new THREE.Float32BufferAttribute(wallCol, 3)); wg.computeVertexNormals();
    this.walls = new THREE.Mesh(wg, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: op }));
    this.group.add(this.walls);
    const bottom = new THREE.Mesh(new THREE.PlaneGeometry(2 * R, 2 * R), new THREE.MeshLambertMaterial({ color: 0x2e2116, side: THREE.DoubleSide }));
    bottom.rotation.x = -Math.PI / 2; bottom.position.y = baseY; this.group.add(bottom);

    this.drawHoles();
    this.top = (max - min) * exag; this.focus = focus.length === 1 ? focus[0] : null;
    this.overview(true);
    if (innerWidth < 700) $('#tools3d').classList.add('min');  // no celular recolhe as opções e mostra o terreno inteiro
    this.built = true;
    this.controls.update(); this.render();
    this.status(`Área ${Math.round(2 * R)} × ${Math.round(2 * R)} m · cotas ${min.toFixed(0)}–${max.toFixed(0)} m · relevo ${exag.toFixed(1)}x · furos ${hx.toFixed(1)}x${this.contourStep ? ' · curvas a cada ' + this.contourStep + ' m' : ''}`);
  },

  // botões de órbita: girar, inclinar, aproximar
  orbit(cmd) {
    if (!this.ctx) return;
    if (cmd === 'home') return this.overview();
    const off = this.camera.position.clone().sub(this.controls.target), sp = new THREE.Spherical().setFromVector3(off);
    if (cmd === 'left') sp.theta += 0.05; if (cmd === 'right') sp.theta -= 0.05;
    if (cmd === 'up') sp.phi = Math.max(0.08, sp.phi - 0.04); if (cmd === 'down') sp.phi = Math.min(Math.PI / 2 - 0.02, sp.phi + 0.04);
    if (cmd === 'in') sp.radius = Math.max(5, sp.radius * 0.93); if (cmd === 'out') sp.radius = Math.min(this.ctx.R * 8, sp.radius * 1.07);
    this.camera.position.copy(this.controls.target).add(new THREE.Vector3().setFromSpherical(sp));
    this.camera.lookAt(this.controls.target); this.controls.update(); this.render();
  },
  // salva/compartilha a imagem do 3D com legenda
  async snapshot() {
    if (!this.built) return;
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement, c = document.createElement('canvas'); c.width = src.width; c.height = src.height + 70;
    const x = c.getContext('2d'); x.fillStyle = '#1f2a31'; x.fillRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0);
    try { const lg = await createImageBitmap(await (await fetch('img/logo.png')).blob()); x.drawImage(lg, 10, src.height + 8, 54, 54); } catch { }
    const sel = $('#sel-3d-hole'), nm = sel.value ? sel.options[sel.selectedIndex].text : 'Todos os furos';
    x.fillStyle = '#5bb57a'; x.font = 'bold 24px sans-serif'; x.fillText('BBX · ' + nm, 74, src.height + 32);
    x.fillStyle = '#ddd'; x.font = '16px sans-serif'; x.fillText(`${$('#status-3d').textContent} · ${new Date().toLocaleString('pt-BR')}`, 74, src.height + 56);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    await Export.share(`BBX_3D_${nm.replace(/[^\w-]+/g, '_')}.jpg`, blob);
  },
  // ===== Exportar isométrico: vista técnica mostrando a profundidade de cada intervalo =====
  async isometric() {
    if (!this.built) await this.build();
    if (!this.built) return;
    const sel = $('#sel-3d-hole').value, one = App.holes.find(x => x.id === sel) || this.focus;
    const { R } = this.ctx, exag = this.ctx.hx || this.ctx.exag, W = 1600, H = 1200;
    let target, size;
    if (one) { const c = this.collar(one), d = Math.max(3, depthOf(one)) * exag; target = c.clone().add(new THREE.Vector3(0, -d / 2, 0)); size = Math.max(d * 1.5, 12); }
    else { target = new THREE.Vector3(0, this.baseY / 2, 0); size = R * 2.3; }
    const asp = W / H, cam = new THREE.OrthographicCamera(-size * asp / 2, size * asp / 2, size / 2, -size / 2, -R * 20, R * 20);
    cam.position.copy(target).add(new THREE.Vector3(1, 1, 1).normalize().multiplyScalar(R * 3)); cam.lookAt(target); cam.updateProjectionMatrix();
    const op = +$('#in-3d-op').value; this.setOpacity(one ? 0.3 : 0.55);
    // modo técnico: esconde rótulos 3D; com 1 furo mostra só o furo e uma fatia de terreno na boca
    const hidden = [], oldBg = this.scene.background;
    this.holeGroup.children.forEach(o => { if (o.isSprite && o.visible) { o.visible = false; hidden.push(o); } });
    let disc = null;
    if (one) {
      for (const o of [this.terrain, this.walls, ...this.group.children]) if (o && o.visible) { o.visible = false; hidden.push(o); }
      this.scene.background = new THREE.Color(0xffffff);
      const c0 = this.collar(one), rr = Math.max(2.5, depthOf(one) * exag * 0.3);
      disc = new THREE.Mesh(new THREE.CylinderGeometry(rr, rr, Math.max(0.15, rr * 0.06), 48), new THREE.MeshLambertMaterial({ color: 0x8d7b5a, transparent: true, opacity: 0.35, depthWrite: false }));
      disc.position.copy(c0).add(new THREE.Vector3(0, -Math.max(0.15, rr * 0.06) / 2, 0)); this.scene.add(disc);
    }
    const old = new THREE.Vector2(); this.renderer.getSize(old); const pr = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(1); this.renderer.setSize(W, H, false); this.renderer.render(this.scene, cam);
    const out = document.createElement('canvas'); out.width = W; out.height = H + 150; const x = out.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, out.height); x.drawImage(this.renderer.domElement, 0, 90);
    hidden.forEach(o => o.visible = true); if (disc) { this.scene.remove(disc); disc.geometry.dispose(); } this.scene.background = oldBg;
    this.renderer.setPixelRatio(pr); this.renderer.setSize(old.x, old.y); this.setOpacity(op); this.render();
    const P = v => { const p = v.clone().project(cam); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H + 90]; };
    // cabeçalho
    x.fillStyle = '#2b3a46'; x.fillRect(0, 0, W, 80);
    try { const lg = await createImageBitmap(await (await fetch('img/logo.png')).blob()); x.drawImage(lg, 14, 10, 60, 60); } catch { }
    x.fillStyle = '#5bb57a'; x.font = 'bold 34px sans-serif'; x.fillText('BBX · Vista isométrica' + (one ? ' · ' + one.name : ' · todos os furos'), 90, 44);
    x.fillStyle = '#fff'; x.font = '18px sans-serif'; x.fillText(`Escala vertical dos furos ${exag.toFixed(1)}x · ${new Date().toLocaleString('pt-BR')}`, 90, 68);
    // cotas de profundidade nos furos
    const holes = one ? [one] : App.holes.filter(h => App.filt[App.state(h)] && Math.abs((h.lat - this.ctx.lat0) * this.ctx.mLat) <= R && Math.abs((h.lon - this.ctx.lon0) * this.ctx.mLon) <= R);
    const leg = [];
    for (const h of holes) {
      const c = this.collar(h), az = (h.azimuth || 0) * Math.PI / 180, dip = (h.dip ?? 90) * Math.PI / 180;
      const dir = new THREE.Vector3(Math.sin(az) * Math.cos(dip), -Math.sin(dip), -Math.cos(az) * Math.cos(dip)).normalize();
      const at = d => P(c.clone().addScaledVector(dir, d * exag));
      const [cx, cy] = P(c);
      const rVis = (h.diameter / 3) * Math.max(0.5, R / 60), side = new THREE.Vector3(1, 0, -1).normalize();
      const ps = P(c.clone().addScaledVector(side, rVis * 1.3)), off = Math.hypot(ps[0] - cx, ps[1] - cy) + 12;
      x.font = 'bold 22px sans-serif'; x.fillStyle = '#111'; x.strokeStyle = '#fff'; x.lineWidth = 5;
      const nm = `${h.name}  (${fmtM(depthOf(h))} m)`; x.strokeText(nm, cx + off, cy - off * 0.6); x.fillText(nm, cx + off, cy - off * 0.6);
      if (one) {
        x.font = '17px sans-serif'; x.lineWidth = 2; x.strokeStyle = '#333';
        const marks = [0]; h.meters.forEach((m, i) => marks.push(ivOf(h, i).ate));
        marks.forEach((d, k) => {
          const [px, py] = at(d); x.beginPath(); x.moveTo(px + off - 6, py); x.lineTo(px + off + 24, py); x.stroke();
          x.fillStyle = k === marks.length - 1 ? '#c62828' : '#111'; x.font = k === marks.length - 1 ? 'bold 19px sans-serif' : '17px sans-serif';
          x.fillText(`${fmtM(d)} m`, px + off + 30, py + 6);
        });
        h.meters.forEach((m, i) => { const iv = ivOf(h, i), [px, py] = at((iv.de + iv.ate) / 2);
          if (m.material || m.sample) { x.textAlign = 'right'; x.fillStyle = '#222'; x.font = 'bold 16px sans-serif'; x.fillText(m.material || '', px - off, py + (m.sample ? -4 : 5));
            if (m.sample) { x.fillStyle = '#c62828'; x.fillText('🧪 ' + m.sample.id, px - off, py + 16); } x.textAlign = 'left'; } });
      } else { const [bx, by] = at(depthOf(h)); x.fillStyle = '#c62828'; x.font = 'bold 16px sans-serif'; x.fillText(`${fmtM(depthOf(h))} m`, bx + 8, by + 5); }
      h.meters.forEach(m => { if (m.material && !leg.find(l => l[0] === m.material)) leg.push([m.material, m.color]); });
    }
    // legenda de materiais
    let ly = H + 110; x.font = 'bold 18px sans-serif'; x.fillStyle = '#111'; x.fillText('Materiais:', 20, ly);
    let lx = 130; x.font = '17px sans-serif';
    for (const [n, col] of leg) { const w = x.measureText(n).width + 50; if (lx + w > W - 20) { lx = 130; ly += 26; } x.fillStyle = col; x.fillRect(lx, ly - 15, 20, 20); x.strokeStyle = '#333'; x.lineWidth = 1; x.strokeRect(lx, ly - 15, 20, 20); x.fillStyle = '#111'; x.fillText(n, lx + 26, ly); lx += w; }
    if (!leg.length) { x.fillStyle = '#666'; x.fillText('(sem material descrito)', 130, ly); }
    const blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.92));
    await Export.share(`BBX_isometrico_${(one ? one.name : 'furos').replace(/[^\w-]+/g, '_')}.jpg`, blob);
  },
  // visão geral em perspectiva (bloco de terreno inteiro, como maquete)
  overview(silent) {
    if (!this.ctx) return;
    const { R } = this.ctx, top = this.top || 0;
    const fit = 1 / Math.tan(this.camera.fov * Math.PI / 360) * Math.max(1, 1.25 / this.camera.aspect);
    this.camera.position.set(-R * 0.75 * fit * 0.62, top + R * 0.95 * fit * 0.7, R * 1.35 * fit * 0.7);
    this.controls.target.set(0, this.baseY * 0.25, 0); this.camera.lookAt(this.controls.target);
    if (this.terrain) { const op = +$('#in-3d-op').value; this.setOpacity(op); }
    this.controls.update(); this.render();
  },
  // aproxima do furo selecionado e deixa o terreno transparente para ver o furo descendo
  zoomHole() {
    if (!this.ctx) return;
    const sel = $('#sel-3d-hole').value, h = App.holes.find(x => x.id === sel) || this.focus || App.holes.find(x => x.meters.length) || App.holes[0];
    if (!h) return;
    const c = this.collar(h), exag = this.ctx.hx || this.ctx.exag, d = Math.max(30, (depthOf(h) || 5) * exag * 1.8);
    this.controls.target.copy(c.clone().add(new THREE.Vector3(0, -(depthOf(h) * exag) / 2, 0)));
    this.camera.position.set(c.x + d, c.y + d * 0.6, c.z + d); this.camera.lookAt(this.controls.target);
    this.setOpacity(0.45); $('#in-3d-op').value = 0.45;
    this.controls.update(); this.render();
  },
  setOpacity(v) {
    for (const m of [this.terrain, this.walls]) if (m) { m.material.opacity = v; m.material.transparent = v < 1; m.material.depthWrite = v >= 1; m.material.needsUpdate = true; }
    this.render();
  },
  collar(h) {
    const { lat0, lon0, mLat, mLon, exag } = this.ctx;
    const ground = this.sampler(h.lat, h.lon);
    return new THREE.Vector3((h.lon - lon0) * mLon, (ground - this.base) * exag, -(h.lat - lat0) * mLat);
  },

  drawHoles() {
    this.holeGroup.clear(); this.holeMeshes = [];
    const { R, exag } = this.ctx;
    const leg = [];
    App.holes.forEach(h => {
      const { lat0, lon0, mLat, mLon } = this.ctx;
      if (Math.abs((h.lat - lat0) * mLat) > R || Math.abs((h.lon - lon0) * mLon) > R) return;
      const st = App.state(h); if (!App.filt[st]) return;
      const stc = new THREE.Color(App.stateColor[st]);
      const c = this.collar(h);
      // raio visual proporcional às polegadas (ampliado para ficar visível na escala do terreno)
      const rVis = (h.diameter / 3) * Math.max(0.5, R / 60);
      const az = (h.azimuth || 0) * Math.PI / 180, dip = (h.dip ?? 90) * Math.PI / 180;
      const dir = new THREE.Vector3(Math.sin(az) * Math.cos(dip), -Math.sin(dip), -Math.cos(az) * Math.cos(dip)).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const L = this.ctx.hx || exag; // 1 metro do furo na escala vertical dos furos
      // boca do furo
      const ring = new THREE.Mesh(new THREE.TorusGeometry(rVis * 1.25, rVis * 0.25, 8, 32), new THREE.MeshLambertMaterial({ color: stc, emissive: 0x000000 }));
      ring.rotation.x = Math.PI / 2; ring.position.copy(c); ring.userData = { holeId: h.id, meter: null }; this.holeGroup.add(ring); this.holeMeshes.push(ring);
      h.meters.forEach((m, i) => {
        const iv = ivOf(h, i), len = iv.ate - iv.de;
        const g = new THREE.CylinderGeometry(rVis, rVis, L * len * 0.97, 24);
        const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: m.color, emissive: 0x000000 }));
        mesh.position.copy(c).addScaledVector(dir, L * (iv.de + len / 2)); mesh.quaternion.copy(q);
        mesh.userData = { holeId: h.id, meter: i }; mesh.renderOrder = 1;
        this.holeGroup.add(mesh); this.holeMeshes.push(mesh);
        if (m.sample) { const ring = new THREE.Mesh(new THREE.TorusGeometry(rVis * 1.12, rVis * 0.12, 6, 28), new THREE.MeshLambertMaterial({ color: 0xe53935 }));
          ring.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
          ring.position.copy(mesh.position); this.holeGroup.add(ring); }
        if (m.material && !leg.find(x => x[0] === m.material)) leg.push([m.material, m.color]);
      });
      if (!h.meters.length) { // furo sem metros (projetado): estaca na cor da situação, acima do solo
        const s = new THREE.Mesh(new THREE.CylinderGeometry(rVis * 0.4, rVis * 0.4, rVis * 6, 12), new THREE.MeshLambertMaterial({ color: stc, emissive: 0x000000 }));
        s.position.copy(c).add(new THREE.Vector3(0, rVis * 3, 0)); s.userData = { holeId: h.id, meter: null }; this.holeGroup.add(s); this.holeMeshes.push(s);
      }
      this.holeGroup.add(this.label(h.name, c.clone().add(new THREE.Vector3(0, rVis * (h.meters.length ? 5 : 8), 0)), Math.min(R * 0.6, rVis * 45), App.stateColor[st]));
    });
    $('#legend3d').innerHTML = leg.length ? '<b>Materiais</b>' + leg.map(([n, c]) => `<div><i style="background:${c}"></i>${n}</div>`).join('') : '<small>1 toque: resumo · 2 toques: abre o furo</small>';
  },
  label(text, pos, R, color = '#f0a830') {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d');
    x.fillStyle = 'rgba(0,0,0,.7)'; x.fillRect(0, 0, 256, 64); x.fillStyle = color; x.fillRect(0, 0, 10, 64); x.fillStyle = '#fff'; x.font = 'bold 34px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 128, 34);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    s.scale.set(R * 0.16, R * 0.04, 1); s.position.copy(pos); s.renderOrder = 5; return s;
  },
  select(mesh) {
    if (this.selected) this.selected.material.emissive.setHex(0);
    this.selected = mesh; mesh.material.emissive.setHex(0x444444);
    this.render(); const h = App.holes.find(x => x.id === mesh.userData.holeId); if (h) { App.showInfo(h, mesh.userData.meter); $('#info-card').classList.add('in3d'); }
  },
  refreshHole() { if (this.built) { this.drawHoles(); this.render(); } }
};
