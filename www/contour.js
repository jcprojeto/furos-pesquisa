// ===== Curvas de nível a partir do modelo de elevação (funciona offline com relevo guardado) =====
const Contour = {
  DEM: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
  lon2x: (lon, z) => (lon + 180) / 360 * 2 ** z,
  lat2y: (lat, z) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z,

  // Grade de altitudes (cols x rows) cobrindo o retângulo; linha 0 = norte
  async grid(n, s, e, w, z, cols, rows) {
    const x0 = Math.floor(this.lon2x(w, z)), x1 = Math.floor(this.lon2x(e, z)), y0 = Math.floor(this.lat2y(n, z)), y1 = Math.floor(this.lat2y(s, z));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) throw new Error('área grande');
    const c = document.createElement('canvas'); c.width = (x1 - x0 + 1) * 256; c.height = (y1 - y0 + 1) * 256;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const jobs = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++)
      jobs.push(cachedBlob(this.DEM(z, x, y)).then(createImageBitmap).then(img => ctx.drawImage(img, (x - x0) * 256, (y - y0) * 256)));
    await Promise.all(jobs);
    const d = ctx.getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
    const px = (x, y) => { x = Math.max(0, Math.min(W - 1, x)); y = Math.max(0, Math.min(H - 1, y)); const i = (y * W + x) * 4; return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768; };
    const g = new Float32Array(cols * rows); let min = Infinity, max = -Infinity;
    for (let r = 0; r < rows; r++) {
      const lat = n - (n - s) * r / (rows - 1), fy = (this.lat2y(lat, z) - y0) * 256 - 0.5;
      for (let k = 0; k < cols; k++) {
        const lon = w + (e - w) * k / (cols - 1), fx = (this.lon2x(lon, z) - x0) * 256 - 0.5;
        const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx - ix, dy = fy - iy;
        const v = px(ix, iy) * (1 - dx) * (1 - dy) + px(ix + 1, iy) * dx * (1 - dy) + px(ix, iy + 1) * (1 - dx) * dy + px(ix + 1, iy + 1) * dx * dy;
        g[r * cols + k] = v; if (v < min) min = v; if (v > max) max = v;
      }
    }
    return { g, cols, rows, min, max };
  },

  // Equidistância automática (~10 a 25 curvas na área)
  interval(min, max) {
    const r = Math.max(1, max - min);
    return [1, 2, 5, 10, 20, 25, 50, 100, 200].find(i => r / i <= 25) || 500;
  },

  // Marching squares: devolve [{level, index, segs:[[x1,y1,x2,y2],...]}] em coordenadas da grade
  lines({ g, cols, rows, min, max }, step) {
    const out = [];
    for (let lv = Math.ceil(min / step) * step; lv <= max; lv += step) {
      const segs = [];
      for (let r = 0; r < rows - 1; r++) for (let k = 0; k < cols - 1; k++) {
        const a = g[r * cols + k], b = g[r * cols + k + 1], c = g[(r + 1) * cols + k + 1], d = g[(r + 1) * cols + k];
        const idx = (a >= lv ? 8 : 0) | (b >= lv ? 4 : 0) | (c >= lv ? 2 : 0) | (d >= lv ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        const t = (p, q) => (lv - p) / ((q - p) || 1e-9);
        const T = [k + t(a, b), r], R = [k + 1, r + t(b, c)], B = [k + t(d, c), r + 1], Lf = [k, r + t(a, d)];
        const add = (p, q) => segs.push([p[0], p[1], q[0], q[1]]);
        switch (idx) {
          case 1: case 14: add(Lf, B); break;   case 2: case 13: add(B, R); break;
          case 3: case 12: add(Lf, R); break;   case 4: case 11: add(T, R); break;
          case 5: add(Lf, T); add(B, R); break; case 6: case 9: add(T, B); break;
          case 7: case 8: add(Lf, T); break;    case 10: add(T, R); add(Lf, B); break;
        }
      }
      if (segs.length) out.push({ level: Math.round(lv * 100) / 100, index: Math.round(lv / step) % 5 === 0, segs });
    }
    return out;
  }
};
