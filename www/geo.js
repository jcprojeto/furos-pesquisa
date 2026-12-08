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

  // Importa arquivo -> lista de pontos {name, lat, lon, alt}
  async importFile(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'kmz') {
      const zip = await JSZip.loadAsync(file);
      const kmlName = Object.keys(zip.files).find(n => n.toLowerCase().endsWith('.kml'));
      if (!kmlName) throw new Error('KMZ sem arquivo KML interno');
      return this.fromXml(await zip.file(kmlName).async('string'), 'kml');
    }
    if (ext === 'kml' || ext === 'gpx') return this.fromXml(await file.text(), ext);
    if (ext === 'gtm') return this.fromGTM(await file.arrayBuffer());
    if (ext === 'txt' || ext === 'csv') return this.fromText(await file.text());
    throw new Error('Formato não suportado: ' + ext);
  },
  fromXml(text, kind) {
    const dom = new DOMParser().parseFromString(text, 'text/xml');
    const gj = kind === 'kml' ? toGeoJSON.kml(dom) : toGeoJSON.gpx(dom);
    const pts = [];
    gj.features.forEach((f, i) => {
      const g = f.geometry; if (!g) return;
      const nm = (f.properties && (f.properties.name || f.properties.Name)) || `Ponto ${i + 1}`;
      if (g.type === 'Point') pts.push({ name: nm, lon: g.coordinates[0], lat: g.coordinates[1], alt: g.coordinates[2] });
      else if (g.type === 'MultiPoint') g.coordinates.forEach((c, j) => pts.push({ name: `${nm}-${j + 1}`, lon: c[0], lat: c[1], alt: c[2] }));
    });
    return pts;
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
