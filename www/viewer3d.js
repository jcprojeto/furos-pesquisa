// ===== Visualizador 3D: relevo (modelo digital de elevação) + furos coloridos por metro =====
import * as THREE from './lib/three.module.js';
import { OrbitControls } from './lib/OrbitControls.js';

const $ = s => document.querySelector(s);
// Modelo de elevação global gratuito (AWS Terrain Tiles / Terrarium, ~30 m SRTM no Brasil)
const DEM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const SAT_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

const lon2x = (lon, z) => (lon + 180) / 360 * 2 ** z;
const lat2y = (lat, z) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;

function loadImg(url) {
  return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => rej(new Error('falha ' + url)); i.src = url; });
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
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    wrap.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color(0x9cc3e6);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 50000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x555544, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(1, 2, 1); this.scene.add(sun);
    this.group = new THREE.Group(); this.scene.add(this.group);
    this.holeGroup = new THREE.Group(); this.scene.add(this.holeGroup);

    // controle de transparência do terreno
    const tools = $('.three-tools');
    tools.insertAdjacentHTML('beforeend', `<label>Transparência <input id="in-3d-op" type="range" min="0.1" max="1" step="0.05" value="0.65" style="width:90px"></label>`);
    $('#in-3d-op').oninput = e => { if (this.terrain) { this.terrain.material.opacity = +e.target.value; this.terrain.material.transparent = +e.target.value < 1; } };
    $('#btn-3d-load').onclick = () => this.build();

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
      if (hit) this.select(hit.object);
    });
    new ResizeObserver(() => this.resize()).observe(wrap);
    const loop = () => { requestAnimationFrame(loop); this.controls.update(); this.renderer.render(this.scene, this.camera); };
    loop();
  },
  resize() {
    const w = $('#three-wrap'); if (!w.clientWidth) return;
    this.renderer.setSize(w.clientWidth, w.clientHeight); this.camera.aspect = w.clientWidth / w.clientHeight; this.camera.updateProjectionMatrix();
  },
  onShow() { this.init(); setTimeout(() => this.resize(), 30); if (!this.built && App.holes.length) this.build(); },

  status(t) { $('#status-3d').textContent = t; },

  async build() {
    this.init();
    const holes = App.holes; if (!holes.length) return this.status('Cadastre um furo primeiro');
    const sel = $('#sel-3d-hole').value;
    const focus = sel ? holes.filter(h => h.id === sel) : holes;
    const lat0 = focus.reduce((s, h) => s + h.lat, 0) / focus.length, lon0 = focus.reduce((s, h) => s + h.lon, 0) / focus.length;
    const mLat = 111320, mLon = 111320 * Math.cos(lat0 * Math.PI / 180);
    let R = +$('#in-3d-radius').value || 300;
    focus.forEach(h => R = Math.max(R, Math.abs(h.lat - lat0) * mLat + 100, Math.abs(h.lon - lon0) * mLon + 100));
    const exag = +$('#in-3d-exag').value || 1;
    const bbox = { n: lat0 + R / mLat, s: lat0 - R / mLat, e: lon0 + R / mLon, w: lon0 - R / mLon };
    this.ctx = { lat0, lon0, mLat, mLon, R, exag };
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
    const N = 160;
    const geo = new THREE.PlaneGeometry(2 * R, 2 * R, N, N); geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position; let min = Infinity, max = -Infinity; const hs = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), zz = pos.getZ(i);
      const h = sampler(lat0 - zz / mLat, lon0 + x / mLon); hs.push(h); min = Math.min(min, h); max = Math.max(max, h);
    }
    this.base = min;
    const colors = [];
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, (hs[i] - min) * exag);
      const t = (hs[i] - min) / Math.max(1, max - min), c = new THREE.Color().setHSL(0.33 - 0.3 * t, 0.45, 0.35 + 0.3 * t);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const op = +$('#in-3d-op').value;
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: op < 1, opacity: op, depthWrite: false });

    if ($('#chk-3d-sat').checked) {
      try {
        this.status('Baixando imagem de satélite…');
        const zs = Math.max(12, Math.min(18, Math.floor(Math.log2(40075016 * Math.cos(lat0 * Math.PI / 180) / (R * 0.25)))));
        const s = await mosaic(SAT_URL, zs, bbox);
        const sx = (lon2x(bbox.w, zs) - s.x0) * 256, sy = (lat2y(bbox.n, zs) - s.y0) * 256;
        const sw = (lon2x(bbox.e, zs) - s.x0) * 256 - sx, sh = (lat2y(bbox.s, zs) - s.y0) * 256 - sy;
        const cv = document.createElement('canvas'); cv.width = cv.height = 2048;
        cv.getContext('2d').drawImage(s.c, sx, sy, sw, sh, 0, 0, 2048, 2048);
        const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
        mat.map = tex; mat.vertexColors = false; mat.needsUpdate = true;
      } catch (e) { console.warn(e); }
    }

    this.group.clear();
    this.terrain = new THREE.Mesh(geo, mat); this.terrain.renderOrder = 2; this.group.add(this.terrain);
    // contorno da base
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2 * R, 1, 2 * R)), new THREE.LineBasicMaterial({ color: 0x333333 }));
    edge.position.y = -0.5; this.group.add(edge);

    this.drawHoles();
    // câmera
    const top = (max - min) * exag;
    let target;
    if (focus.length === 1) {
      const c = this.collar(focus[0]), dd = Math.max(30, (focus[0].meters.length || 5) * exag * 1.6);
      target = c.clone().add(new THREE.Vector3(0, -(focus[0].meters.length * exag) / 2, 0));
      this.camera.position.set(c.x + dd, c.y + dd * 0.7, c.z + dd);
    } else {
      target = new THREE.Vector3(0, top / 2, 0);
      this.camera.position.set(R * 0.9, top + R * 0.8, R * 1.1);
    }
    this.controls.target.copy(target); this.camera.lookAt(target);
    this.built = true;
    this.status(`Área ${Math.round(2 * R)} × ${Math.round(2 * R)} m · cotas ${min.toFixed(0)}–${max.toFixed(0)} m`);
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
      const c = this.collar(h);
      // raio visual proporcional às polegadas (ampliado para ficar visível na escala do terreno)
      const rVis = (h.diameter / 3) * Math.max(0.5, R / 250);
      const az = (h.azimuth || 0) * Math.PI / 180, dip = (h.dip ?? 90) * Math.PI / 180;
      const dir = new THREE.Vector3(Math.sin(az) * Math.cos(dip), -Math.sin(dip), -Math.cos(az) * Math.cos(dip)).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const L = exag; // 1 metro do furo com o mesmo exagero vertical do terreno
      // boca do furo
      const ring = new THREE.Mesh(new THREE.TorusGeometry(rVis * 1.25, rVis * 0.25, 8, 32), new THREE.MeshLambertMaterial({ color: 0xf0a830 }));
      ring.rotation.x = Math.PI / 2; ring.position.copy(c); this.holeGroup.add(ring);
      h.meters.forEach((m, i) => {
        const g = new THREE.CylinderGeometry(rVis, rVis, L * 0.97, 24);
        const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: m.color, emissive: 0x000000 }));
        mesh.position.copy(c).addScaledVector(dir, L * (i + 0.5)); mesh.quaternion.copy(q);
        mesh.userData = { holeId: h.id, meter: i }; mesh.renderOrder = 1;
        this.holeGroup.add(mesh); this.holeMeshes.push(mesh);
        if (m.material && !leg.find(x => x[0] === m.material)) leg.push([m.material, m.color]);
      });
      if (!h.meters.length) { // furo sem metros: haste cinza indicativa
        const s = new THREE.Mesh(new THREE.CylinderGeometry(rVis * 0.5, rVis * 0.5, L * 2, 12), new THREE.MeshLambertMaterial({ color: 0x888888 }));
        s.position.copy(c).addScaledVector(dir, L); s.quaternion.copy(q); this.holeGroup.add(s);
      }
      this.holeGroup.add(this.label(h.name, c.clone().add(new THREE.Vector3(0, rVis * 5, 0)), Math.min(R, rVis * 90)));
    });
    $('#legend3d').innerHTML = leg.length ? '<b>Materiais</b>' + leg.map(([n, c]) => `<div><i style="background:${c}"></i>${n}</div>`).join('') : '<small>Toque em um metro do furo para ver/editar</small>';
  },
  label(text, pos, R) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d');
    x.fillStyle = 'rgba(0,0,0,.7)'; x.fillRect(0, 0, 256, 64); x.fillStyle = '#f0a830'; x.font = 'bold 34px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 128, 34);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    s.scale.set(R * 0.16, R * 0.04, 1); s.position.copy(pos); s.renderOrder = 5; return s;
  },
  select(mesh) {
    if (this.selected) this.selected.material.emissive.setHex(0);
    this.selected = mesh; mesh.material.emissive.setHex(0x444444);
    App.openHole(mesh.userData.holeId, mesh.userData.meter);
  },
  refreshHole() { if (this.built) this.drawHoles(); }
};
