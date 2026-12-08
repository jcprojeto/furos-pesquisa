// ===== Mapas em PDF georreferenciado (GeoPDF, como no Avenza Maps) =====
// Lê a georreferência do PDF (padrão ISO 32000 /VP /Measure /GEO, usado por ArcGIS, QGIS, Avenza, IBGE…),
// desenha a página e encaixa no mapa. Funciona offline; sua posição GPS aparece por cima.
pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

const GeoPDF = {
  // Extrai pontos de controle: [{x,y (coordenadas da página PDF), lat, lon}]
  async readGeoref(bytes) {
    const { PDFDocument, PDFName } = PDFLib;
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const page = doc.getPage(0), node = page.node;
    const nums = arr => arr ? arr.asArray().map((_, i) => arr.lookup(i).asNumber()) : null;
    const vps = node.lookup(PDFName.of('VP'));
    let best = null;
    if (vps) {
      const list = vps.asArray ? vps.asArray().map((_, i) => vps.lookup(i)) : [vps];
      for (const vp of list) {
        const meas = vp.lookup(PDFName.of('Measure')); if (!meas) continue;
        const bbox = nums(vp.lookup(PDFName.of('BBox')));
        const gpts = nums(meas.lookup(PDFName.of('GPTS'))), lpts = nums(meas.lookup(PDFName.of('LPTS')));
        if (!bbox || !gpts || gpts.length < 6) continue;
        const area = Math.abs((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]));
        if (!best || area > best.area) best = { bbox, gpts, lpts, area };
      }
    }
    if (!best) return null;
    const { bbox, gpts } = best, n = gpts.length / 2;
    let lpts = best.lpts;
    // LPTS normalmente no quadrado unitário do BBox; se ausente, assume cantos do BBox
    if (!lpts || lpts.length !== gpts.length) lpts = n === 4 ? [0, 0, 0, 1, 1, 1, 1, 0] : null;
    if (!lpts) return null;
    const unit = lpts.every(v => v >= -0.01 && v <= 1.01);
    const [x1, y1, x2, y2] = [Math.min(bbox[0], bbox[2]), Math.min(bbox[1], bbox[3]), Math.max(bbox[0], bbox[2]), Math.max(bbox[1], bbox[3])];
    const pts = [];
    for (let i = 0; i < n; i++) {
      const u = lpts[2 * i], v = lpts[2 * i + 1];
      pts.push({ x: unit ? x1 + u * (x2 - x1) : u, y: unit ? y1 + v * (y2 - y1) : v, lat: gpts[2 * i], lon: gpts[2 * i + 1] });
    }
    return pts;
  },

  // Ajuste afim por mínimos quadrados: (lon,lat) -> (x,y) da página
  fitAffine(pts) {
    const solve = key => {
      // resolve [a b c] para key = a*lon + b*lat + c
      let S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], R = [0, 0, 0];
      for (const p of pts) { const v = [p.lon, p.lat, 1]; for (let i = 0; i < 3; i++) { R[i] += v[i] * p[key]; for (let j = 0; j < 3; j++) S[i][j] += v[i] * v[j]; } }
      const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const D = det(S); return [0, 1, 2].map(k => det(S.map((row, i) => row.map((v, j) => j === k ? R[i] : v))) / D);
    };
    return { x: solve('x'), y: solve('y') };
  },

  // Gera imagem já alinhada ao mapa (norte para cima) + limites
  async build(file, onStatus = () => {}) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    onStatus('Lendo georreferência…');
    let pts = null;
    try { pts = await this.readGeoref(bytes.slice()); } catch (e) { console.warn(e); }
    onStatus('Desenhando o PDF…');
    const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(4, 4096 / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const src = document.createElement('canvas'); src.width = Math.round(vp.width); src.height = Math.round(vp.height);
    await page.render({ canvasContext: src.getContext('2d'), viewport: vp }).promise;
    if (!pts) return { georef: false, canvas: src, vp };

    // limites geográficos dos pontos de controle
    const lats = pts.map(p => p.lat), lons = pts.map(p => p.lon);
    const bounds = [[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]];
    const A = this.fitAffine(pts);
    onStatus('Encaixando no mapa…');
    // reprojeta para uma imagem alinhada a Web Mercator (como os mapas de fundo)
    const merc = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
    const imerc = y => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI;
    const my0 = merc(bounds[1][0]), my1 = merc(bounds[0][0]);
    const W = Math.min(4096, src.width), H = Math.max(1, Math.round(W * (my0 - my1) / ((bounds[1][1] - bounds[0][1]) * Math.PI / 180)));
    const Hc = Math.min(4096, H);
    const sd = src.getContext('2d').getImageData(0, 0, src.width, src.height).data;
    const out = document.createElement('canvas'); out.width = W; out.height = Hc;
    const oc = out.getContext('2d'), od = oc.createImageData(W, Hc), o = od.data;
    for (let r = 0; r < Hc; r++) {
      const lat = imerc(my0 - (r + 0.5) / Hc * (my0 - my1));
      for (let c = 0; c < W; c++) {
        const lon = bounds[0][1] + (c + 0.5) / W * (bounds[1][1] - bounds[0][1]);
        const px = A.x[0] * lon + A.x[1] * lat + A.x[2], py = A.y[0] * lon + A.y[1] * lat + A.y[2];
        const [cx, cy] = vp.convertToViewportPoint(px, py);
        const ix = cx | 0, iy = cy | 0;
        if (ix < 0 || iy < 0 || ix >= src.width || iy >= src.height) continue;
        const si = (iy * src.width + ix) * 4, oi = (r * W + c) * 4;
        o[oi] = sd[si]; o[oi + 1] = sd[si + 1]; o[oi + 2] = sd[si + 2]; o[oi + 3] = 255;
      }
    }
    oc.putImageData(od, 0, 0);
    const blob = await new Promise(r => out.toBlob(r, 'image/png'));
    return { georef: true, blob, bounds };
  }
};
