// ===== Importar descrições de furos a partir de planilha Excel (.xlsx / .xls / .csv) =====
// Colunas reconhecidas (nomes flexíveis, com ou sem acento):
//   Furo | De | Até | Material | Descrição | Recuperação | Amostra | Cor | Metro
//   (opcionais p/ criar furo novo) Latitude | Longitude | E | N | Fuso | Cota | Diâmetro | Data início | Data fim
const XlsImport = {
  norm: s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''),
  COLS: {
    furo: ['furo', 'hole', 'holeid', 'idfuro', 'nomefuro', 'ponto', 'bhid', 'sondagem'],
    de: ['de', 'from', 'inicio', 'prof de', 'profde', 'topo', 'de m', 'dem'],
    ate: ['ate', 'to', 'fim', 'a', 'profate', 'base', 'ate m', 'atem'],
    metro: ['metro', 'm', 'intervalo'],
    material: ['material', 'litologia', 'lithology', 'lito', 'tipo', 'classificacao', 'horizonte'],
    desc: ['descricao', 'description', 'desc', 'obs', 'observacao', 'descricaogeologica'],
    rec: ['recuperacao', 'rec', 'recovery', 'recuperacao%'],
    amostra: ['amostra', 'sample', 'nºamostra', 'namostra', 'sampleid', 'codamostra'],
    cor: ['cor', 'color', 'cor3d'],
    lat: ['latitude', 'lat'], lon: ['longitude', 'long', 'lon', 'lng'],
    e: ['e', 'este', 'x', 'east', 'easting', 'utme', 'coordenadae'], n: ['n', 'norte', 'y', 'north', 'northing', 'utmn', 'coordenadan'],
    fuso: ['fuso', 'zona', 'zone', 'utmzone'], cota: ['cota', 'alt', 'altitude', 'z', 'elevacao', 'elev'],
    diam: ['diametro', 'diam', 'polegadas'], ini: ['datainicio', 'inicio data', 'start', 'datainicial'], fimd: ['datafim', 'datafinal', 'end', 'termino']
  },
  // cores fixas para materiais comuns (mesmo material = mesma cor em todos os furos)
  MAT_COLORS: [[/organ|solo/, '#5d4037'], [/canga|crosta|later/, '#8b3a1a'], [/argil/, '#b5651d'], [/saprock|fragment|pouco/, '#9e9e9e'],
    [/saprol/, '#e0b26b'], [/areia|arenos/, '#f2d28b'], [/quartz|veio/, '#f5f5f5'], [/rocha s|fresca|sa$/, '#607d8b'], [/rocha/, '#78909c'], [/minerali|ouro|niquel|bauxit/, '#d4a017']],
  colorFor(mat, cache) {
    const k = this.norm(mat); if (!k) return '#9e9e9e';
    if (cache[k]) return cache[k];
    const t = String(mat).toLowerCase(), hit = this.MAT_COLORS.find(([re]) => re.test(t));
    return cache[k] = hit ? hit[1] : PALETTE[Object.keys(cache).length % PALETTE.length];
  },
  num(v) { if (v == null || v === '') return null; if (typeof v === 'number') return v; const n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.')); return isNaN(n) ? null : n; },

  async read(file) {
    const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array', cellDates: true });
    // usa a aba que tiver as colunas de intervalo
    for (const name of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
      for (let hr = 0; hr < Math.min(10, rows.length); hr++) {
        const map = this.mapHeader(rows[hr]);
        if ((map.de != null && map.ate != null) || map.metro != null) return { sheet: name, map, rows: rows.slice(hr + 1) };
      }
    }
    throw new Error('Não encontrei as colunas de intervalo. A planilha precisa ter "De" e "Até" (ou "Metro"). Use o modelo do app.');
  },
  mapHeader(row) {
    const map = {};
    row.forEach((c, i) => { const k = this.norm(c); if (!k) return;
      for (const [f, al] of Object.entries(this.COLS)) if (map[f] == null && al.some(a => this.norm(a) === k)) { map[f] = i; break; } });
    return map;
  },

  // Converte as linhas em { nomeDoFuro: { intervals:[...], meta } }
  parse({ map, rows }, defaultHole) {
    const out = {}, cache = {};
    for (const r of rows) {
      const g = f => map[f] != null ? r[map[f]] : null;
      let de = this.num(g('de')), ate = this.num(g('ate'));
      if ((de == null || ate == null) && g('metro') !== null && this.num(g('metro')) != null) { ate = this.num(g('metro')); de = ate - 1; }
      if (de == null || ate == null || ate <= de) continue;
      const name = String(g('furo') ?? '').trim() || defaultHole;
      if (!name) continue;
      const H = out[name] = out[name] || { intervals: [], meta: {} };
      const mat = String(g('material') ?? '').trim();
      H.intervals.push({ de, ate, material: mat, desc: String(g('desc') ?? '').trim(), recovery: this.num(g('rec')),
        sample: String(g('amostra') ?? '').trim(), color: String(g('cor') ?? '').trim() || this.colorFor(mat, cache) });
      const m = H.meta;
      for (const f of ['lat', 'lon', 'e', 'n', 'cota', 'diam']) if (m[f] == null && this.num(g(f)) != null) m[f] = this.num(g(f));
      if (!m.fuso && g('fuso')) m.fuso = String(g('fuso')).trim();
      for (const f of ['ini', 'fimd']) if (!m[f] && g(f)) m[f] = g(f);
    }
    for (const H of Object.values(out)) H.intervals.sort((a, b) => a.de - b.de);
    return out;
  },

  // Monta os intervalos do furo (preenche lacunas para manter a profundidade correta)
  toMeters(intervals) {
    const meters = []; let pos = 0;
    for (const iv of intervals) {
      if (iv.de > pos + 0.001) meters.push({ material: 'Sem informação', desc: 'Intervalo sem descrição na planilha', color: '#bdbdbd', recovery: null, len: +(iv.de - pos).toFixed(2), created: Date.now() });
      const len = +(iv.ate - Math.max(iv.de, pos)).toFixed(2); if (len <= 0) continue;
      meters.push({ material: iv.material, desc: iv.desc, color: /^#[0-9a-f]{6}$/i.test(iv.color) ? iv.color : '#9e9e9e', recovery: iv.recovery, len, created: Date.now(),
        sample: iv.sample ? { id: iv.sample, tipo: 'Amostra de trado', data: '', peso: null, obs: '' } : null });
      pos = iv.ate;
    }
    return meters;
  },
  coordsOf(m) {
    if (m.lat != null && m.lon != null && Math.abs(m.lat) <= 90) return { lat: m.lat, lon: m.lon };
    if (m.e != null && m.n != null) {
      const z = parseInt(m.fuso || '23') || 23, L = ((String(m.fuso || 'S').match(/[A-Za-z]/) || ['S'])[0]).toUpperCase(), south = L === 'S' || (L >= 'C' && L < 'N');
      return Geo.utmToLatLon(m.e, m.n, z, south);
    }
    return null;
  },
  toDT(v) { if (!v) return ''; const d = v instanceof Date ? v : new Date(String(v).replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1')); if (isNaN(d)) return ''; d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); },

  // Planilha modelo para o usuário preencher
  template() {
    const rows = [
      ['Furo', 'De', 'Até', 'Material', 'Descrição', 'Recuperação', 'Amostra', 'Latitude', 'Longitude', 'Cota', 'Diâmetro'],
      ['FURO-30', 0, 1, 'Solo orgânico', 'Solo argiloso marrom escuro com raízes', 100, '', -19.9035, -43.9555, 852, 3],
      ['FURO-30', 1, 3, 'Laterita', 'Laterita vermelha com concreções ferruginosas', 90, 'AM-0001', '', '', '', ''],
      ['FURO-30', 3, 5.5, 'Saprolito', 'Saprolito de gnaisse, amarelado, friável', 85, '', '', '', '', ''],
      ['FURO-30', 5.5, 6.35, 'Saprolito fragmentário', 'Saprock com fragmentos de rocha', 70, 'AM-0002', '', '', '', ''],
      ['FURO-31', 0, 1, 'Solo orgânico', 'Solo marrom', 100, '', -19.9050, -43.9570, 848, 3],
      ['FURO-31', 1, 4, 'Saprolito', 'Saprolito argiloso avermelhado', 95, '', '', '', '', '']
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows); ws['!cols'] = [10, 6, 6, 22, 45, 12, 10, 12, 12, 8, 9].map(w => ({ wch: w }));
    const help = XLSX.utils.aoa_to_sheet([['Como preencher'], ['Uma linha por intervalo. "De" e "Até" em metros (aceita 6,35 ou 6.35).'],
      ['Furo: nome igual ao do app. Se o furo não existir, informe Latitude/Longitude (ou E, N e Fuso) para ele ser criado.'],
      ['Material, Descrição, Recuperação e Amostra são opcionais. A cor no 3D é escolhida pelo material.'],
      ['Coordenadas só precisam aparecer na primeira linha de cada furo.']]);
    help['!cols'] = [{ wch: 110 }];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Descrições'); XLSX.utils.book_append_sheet(wb, help, 'Instruções');
    return new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
};
