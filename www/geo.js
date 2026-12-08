// Conversões e importação/exportação geográfica
const Geo = {
  // UTM -> Lat/Lon (WGS84; SIRGAS2000 é praticamente idêntico)
  utmToLatLon(E, N, zone, south) {
    const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996;
    const e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    const x = E - 500000, y = south ? N - 10000000 : N;
    const M = y / k0;
    const mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
      + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
      + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
    const C1 = ep2 * Math.cos(p1) ** 2, T1 = Math.tan(p1) ** 2;
    const N1 = a / Math.sqrt(1 - e2 * Math.sin(p1) ** 2);
    const R1 = a * (1 - e2) / Math.pow(1 - e2 * Math.sin(p1) ** 2, 1.5);
    const D = x / (N1 * k0);
    const lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24
      + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
    const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / Math.cos(p1);
    return { lat: lat * 180 / Math.PI, lon: (zone - 1) * 6 - 180 + 3 + lon * 180 / Math.PI };
  },
  latLonToUtm(lat, lon) {
    const zone = Math.floor((lon + 180) / 6) + 1;
    const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    const φ = lat * Math.PI / 180, λ = lon * Math.PI / 180, λ0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
    const N = a / Math.sqrt(1 - e2 * Math.sin(φ) ** 2), T = Math.tan(φ) ** 2, C = ep2 * Math.cos(φ) ** 2, A = Math.cos(φ) * (λ - λ0);
    const M = a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256) * φ - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * φ)
      + (15 * e2 * e2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * φ) - (35 * e2 ** 3 / 3072) * Math.sin(6 * φ));
    const E = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
    let Nn = k0 * (M + N * Math.tan(φ) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
    if (lat < 0) Nn += 10000000;
    return { E, N: Nn, zone, hem: lat < 0 ? 'S' : 'N' };
  },

  // Importa arquivo -> { points:[{name,lat,lon,alt}], tracks:[{name, coords:[[lat,lon],...]}] }
  async importFile(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    const P = pts => ({ points: pts, tracks: [] });
    if (ext === 'kmz') {
      const zip = await JSZip.loadAsync(file);
      const kmlName = Object.keys(zip.files).find(n => n.toLowerCase().endsWith('.kml'));
      if (!kmlName) throw new Error('KMZ sem arquivo KML interno');
      return this.fromXml(await zip.file(kmlName).async('string'), 'kml');
    }
    if (ext === 'kml' || ext === 'gpx') return this.fromXml(await file.text(), ext);
    if (ext === 'gtm') return P(this.fromGTM(await file.arrayBuffer()));
    if (ext === 'fit') return this.fromFIT(await file.arrayBuffer());
    if (ext === 'txt' || ext === 'csv') return P(this.fromText(await file.text()));
    throw new Error('Formato não suportado: .' + ext + ' (use GTM, KML, KMZ, GPX, FIT, TXT ou CSV)');
  },
  fromXml(text, kind) {
    const dom = new DOMParser().parseFromString(text, 'text/xml');
    const gj = kind === 'kml' ? toGeoJSON.kml(dom) : toGeoJSON.gpx(dom);
    const points = [], tracks = [];
    gj.features.forEach((f, i) => {
      const g = f.geometry; if (!g) return;
      const nm = (f.properties && (f.properties.name || f.properties.Name)) || `Ponto ${i + 1}`;
      const line = cs => tracks.push({ name: nm, coords: cs.map(c => [c[1], c[0]]) });
      if (g.type === 'Point') points.push({ name: nm, lon: g.coordinates[0], lat: g.coordinates[1], alt: g.coordinates[2] });
      else if (g.type === 'MultiPoint') g.coordinates.forEach((c, j) => points.push({ name: `${nm}-${j + 1}`, lon: c[0], lat: c[1], alt: c[2] }));
      else if (g.type === 'LineString') line(g.coordinates);
      else if (g.type === 'MultiLineString') g.coordinates.forEach(line);
      else if (g.type === 'Polygon') line(g.coordinates[0]);
    });
    return { points, tracks };
  },
  // FIT (Garmin): lê waypoints (location), pontos de curso e a trilha (record)
  fromFIT(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    const hs = u8[0];
    if (new TextDecoder().decode(u8.subarray(8, 12)) !== '.FIT') throw new Error('Arquivo FIT inválido');
    const end = Math.min(buf.byteLength, hs + dv.getUint32(4, true));
    const defs = {}, points = [], trk = [];
    const SC = 180 / 2 ** 31;
    let o = hs;
    const readVal = (bt, size, le) => {
      const t = bt & 0x1F;
      if (t === 7) { const s = new TextDecoder().decode(u8.subarray(o, o + size)); return s.split('\0')[0]; }
      let v = null;
      const sz = { 0: 1, 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 8: 4, 9: 8, 10: 1, 11: 2, 12: 4, 13: 1 }[t];
      if (sz === size) {
        switch (t) {
          case 1: v = dv.getInt8(o); if (v === 0x7F) v = null; break;
          case 0: case 2: case 10: case 13: v = dv.getUint8(o); if (v === 0xFF) v = null; break;
          case 3: v = dv.getInt16(o, le); if (v === 0x7FFF) v = null; break;
          case 4: case 11: v = dv.getUint16(o, le); if (v === 0xFFFF) v = null; break;
          case 5: v = dv.getInt32(o, le); if (v === 0x7FFFFFFF) v = null; break;
          case 6: case 12: v = dv.getUint32(o, le); if (v === 0xFFFFFFFF) v = null; break;
          case 8: v = dv.getFloat32(o, le); break;
          case 9: v = dv.getFloat64(o, le); break;
        }
      }
      return v;
    };
    while (o < end) {
      const h = u8[o++];
      if (h & 0x80) { // timestamp comprimido -> mensagem de dados
        var local = (h >> 5) & 3, isDef = false;
      } else { var local = h & 0x0F, isDef = !!(h & 0x40); }
      if (isDef) {
        const dev = h & 0x20; o++; const le = u8[o++] === 0;
        const gnum = dv.getUint16(o, le); o += 2;
        const n = u8[o++], fields = [];
        for (let i = 0; i < n; i++) { fields.push([u8[o], u8[o + 1], u8[o + 2]]); o += 3; }
        let devSize = 0;
        if (dev) { const nd = u8[o++]; for (let i = 0; i < nd; i++) { devSize += u8[o + 1]; o += 3; } }
        defs[local] = { gnum, le, fields, devSize };
      } else {
        const d = defs[local]; if (!d) break;
        const m = {};
        for (const [num, size, bt] of d.fields) { m[num] = readVal(bt, size, d.le); o += size; }
        o += d.devSize;
        if (d.gnum === 29 && m[1] != null && m[2] != null) // location (waypoint)
          points.push({ name: m[0] || `WP${points.length + 1}`, lat: m[1] * SC, lon: m[2] * SC, alt: m[4] != null ? m[4] / 5 - 500 : undefined });
        else if (d.gnum === 32 && m[2] != null && m[3] != null) // course point
          points.push({ name: m[6] || `CP${points.length + 1}`, lat: m[2] * SC, lon: m[3] * SC });
        else if (d.gnum === 20 && m[0] != null && m[1] != null) trk.push([m[0] * SC, m[1] * SC]);
      }
    }
    const tracks = trk.length > 1 ? [{ name: 'Trilha FIT', coords: trk }] : [];
    if (!points.length && !tracks.length) throw new Error('Nenhum ponto ou trilha encontrado no FIT');
    return { points, tracks };
  },

  // Extrai coordenadas de um texto (ex.: lido da foto da tela do GPS)
  parseCoordsText(txt) {
    const t = txt.replace(/[º˚]/g, '°').replace(/[’`´]/g, "'").replace(/[”“]/g, '"').replace(/,(?=\d)/g, '.');
    const out = {};
    // Grau/min/seg ou grau/min decimal com hemisfério: S 19°53.123' W 043°57.456'
    const re = /([NSEWLO])\s*(\d{1,3})\s*°\s*(\d{1,2}(?:\.\d+)?)\s*'?\s*(?:(\d{1,2}(?:\.\d+)?)\s*"?)?|(\d{1,3})\s*°\s*(\d{1,2}(?:\.\d+)?)\s*'\s*(?:(\d{1,2}(?:\.\d+)?)\s*")?\s*([NSEWLO])/gi;
    let m; const vals = [];
    while ((m = re.exec(t))) {
      const hem = (m[1] || m[8]).toUpperCase(), d = +(m[2] || m[5]), mi = +(m[3] || m[6]), se = +(m[4] || m[7] || 0);
      let v = d + mi / 60 + se / 3600; if ('SWO'.includes(hem)) v = -v;
      vals.push({ hem, v });
    }
    const la = vals.find(x => 'NS'.includes(x.hem)), lo = vals.find(x => 'EWLO'.includes(x.hem));
    if (la && lo) { out.lat = la.v; out.lon = lo.v; }
    // Graus decimais: -19.884512, -43.958321
    if (out.lat == null) {
      const dm = t.match(/(-?\d{1,2}\.\d{4,})[\s;,]+(-?\d{1,3}\.\d{4,})/);
      if (dm) { out.lat = +dm[1]; out.lon = +dm[2]; }
    }
    // UTM: 23K 0610000 7800000  ou  23S E 610000 N 7800000
    if (out.lat == null) {
      const um = t.match(/(\d{1,2})\s?([C-X])?\s*(?:E\s*)?(\d{6,7}(?:\.\d+)?)\s*(?:m?E)?\s*(?:N\s*)?(\d{7}(?:\.\d+)?)/i);
      if (um) {
        const zone = +um[1], band = (um[2] || 'K').toUpperCase();
        const r = this.utmToLatLon(+um[3], +um[4], zone, band < 'N');
        out.lat = r.lat; out.lon = r.lon; out.utm = `${zone}${band} ${um[3]} ${um[4]}`;
      }
    }
    const alt = t.match(/(?:alt|altitude|elev|eleva\S*|cota)\D{0,6}(-?\d{1,4}(?:\.\d+)?)\s*m/i) || t.match(/(-?\d{2,4}(?:\.\d+)?)\s*m\b/);
    if (alt) out.alt = +alt[1];
    const nm = t.match(/\b([A-Z]{1,5}[-_ ]?\d{1,5}[A-Z]?)\b/);
    if (nm && !/^\d+[C-X]$/.test(nm[1])) out.name = nm[1].replace(' ', '-');
    const dt = t.match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/) || t.match(/(\d{1,2})[\/.-]([A-Za-z]{3})[\/.-](\d{2,4})/);
    if (dt) out.date = dt[0];
    return out;
  },

  // Texto: nome;lat;lon[;alt]  ou  nome;E;N;fuso;hem
  fromText(text) {
    const pts = [];
    text.split(/\r?\n/).forEach(l => {
      const c = l.split(/[;,\t]/).map(s => s.trim());
      if (c.length < 3) return;
      const a = parseFloat(c[1]), b = parseFloat(c[2]);
      if (isNaN(a) || isNaN(b)) return;
      if (Math.abs(a) <= 90 && Math.abs(b) <= 180) pts.push({ name: c[0], lat: a, lon: b, alt: parseFloat(c[3]) || undefined });
      else if (c[3]) { const r = this.utmToLatLon(a, b, parseInt(c[3]), (c[4] || 'S').toUpperCase() === 'S'); pts.push({ name: c[0], ...r }); }
    });
    return pts;
  },
  // GTM (GPS TrackMaker binário): waypoints são gravados como lat(double) lon(double) nome(10 bytes).
  // Fazemos uma varredura do arquivo procurando esse padrão (independe da versão do cabeçalho).
  fromGTM(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder('latin1');
    const head = dec.decode(u8.subarray(2, 12));
    if (!head.startsWith('TrackMaker')) throw new Error('Arquivo GTM inválido. Exporte como GPX/KML no TrackMaker.');
    const pts = [], seen = new Set();
    for (let o = 12; o + 26 <= buf.byteLength; o++) {
      const lat = dv.getFloat64(o, true), lon = dv.getFloat64(o + 8, true);
      if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || (lat === 0 && lon === 0)) continue;
      if (Math.abs(lat) < 1e-6 || Math.abs(lon) < 1e-6) continue;
      const nb = u8.subarray(o + 16, o + 26);
      let ok = true, chars = 0, ended = false;
      for (const c of nb) {
        if (c === 0 || c === 32) { if (c === 0) ended = true; continue; }
        if (ended || c < 33 || (c > 126 && c < 160)) { ok = false; break; }
        chars++;
      }
      if (!ok || !chars) continue;
      const name = dec.decode(nb).replace(/\0/g, '').trim();
      const k = lat.toFixed(7) + lon.toFixed(7);
      if (seen.has(k)) continue; seen.add(k);
      pts.push({ name, lat, lon });
      o += 25;
    }
    if (!pts.length) throw new Error('Nenhum ponto encontrado no GTM. Exporte como GPX/KML no TrackMaker.');
    return pts;
  },

  toKML(holes) {
    const esc = s => String(s).replace(/[<&>]/g, c => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
    return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Furos de Pesquisa</name>\n` +
      holes.map(h => `<Placemark><name>${esc(h.name)}</name><description>Diâmetro: ${h.diameter}" | Profundidade: ${h.depth} m</description><Point><coordinates>${h.lon},${h.lat},${h.alt || 0}</coordinates></Point></Placemark>`).join('\n') +
      `\n</Document></kml>`;
  },
  toGPX(holes) {
    const esc = s => String(s).replace(/[<&>]/g, c => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Furos de Pesquisa" xmlns="http://www.topografix.com/GPX/1/1">\n` +
      holes.map(h => `<wpt lat="${h.lat}" lon="${h.lon}">${h.alt != null ? `<ele>${h.alt}</ele>` : ''}<name>${esc(h.name)}</name><desc>Diâmetro ${h.diameter}" - Prof. ${h.depth} m</desc></wpt>`).join('\n') + `\n</gpx>`;
  }
};
