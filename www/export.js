// ===== Exportação: salvar/compartilhar arquivos e relatório PDF do furo =====
const Export = {
  // No Android (APK) grava o arquivo e abre o menu "Compartilhar" (WhatsApp, Drive, e-mail, Arquivos…).
  // No navegador faz download normal.
  async share(name, blob) {
    const Cap = window.Capacitor, P = Cap && Cap.Plugins;
    if (Cap && Cap.isNativePlatform && Cap.isNativePlatform() && P && P.Filesystem && P.Share) {
      const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
      const w = await P.Filesystem.writeFile({ path: name, data, directory: 'CACHE' });
      await P.Share.share({ title: 'BBX · ' + name, files: [w.uri], dialogTitle: 'Salvar / enviar ' + name });
      return;
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  },
  text(name, txt, type) { return this.share(name, new Blob([txt], { type })); },

  fmtDT(s) { if (!s) return '—'; const d = new Date(s); return isNaN(d) ? s : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); },
  hours(h) { if (h == null || isNaN(h)) return '—'; const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${hh} h ${String(mm).padStart(2, '0')} min`; },

  // Tempo de serviço: soma do diário de obra; se não houver diário, usa início→fim menos paralisações
  serviceHours(h) {
    const log = h.log || [];
    if (log.length) return log.reduce((s, d) => {
      if (!d.hIni || !d.hFim) return s;
      const [a, b] = [d.hIni, d.hFim].map(t => { const [x, y] = t.split(':'); return +x + (+y) / 60; });
      return s + Math.max(0, b - a) - (+d.pausa || 0);
    }, 0);
    if (h.start && h.end) return Math.max(0, (new Date(h.end) - new Date(h.start)) / 36e5 - (+h.pauseHours || 0));
    return null;
  },

  csvAll(holes) {
    const head = ['Furo', 'Latitude', 'Longitude', 'UTM', 'Cota', 'Diâmetro (pol)', 'Profundidade (m)', 'Início', 'Fim', 'Tempo de serviço (h)', 'Status', 'Método', 'Supervisor', 'Equipe'];
    const rows = holes.map(h => {
      const u = Geo.latLonToUtm(h.lat, h.lon), t = h.team || {};
      return [h.name, h.lat.toFixed(7), h.lon.toFixed(7), `${u.zone}${u.hem} ${u.E.toFixed(1)} ${u.N.toFixed(1)}`, h.alt ?? '', h.diameter, depthOf(h),
        this.fmtDT(h.start), this.fmtDT(h.end), (this.serviceHours(h) ?? '').toString().replace('.', ','), h.status || '', h.method || '',
        (t.supervisor && t.supervisor.name) || '', (t.members || []).map(m => m.name).join(' / ')];
    });
    return '﻿' + [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
  },

  async reportPDF(h, withPhotos = true) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const W = 210, M = 14; let y = 16;
    const t = h.team || {};
    doc.setFillColor(43, 58, 70); doc.rect(0, 0, W, 30, 'F'); doc.setFillColor(91, 181, 122); doc.rect(0, 30, W, 1.5, 'F');
    try { const lg = await (await fetch('img/logo.png')).blob(); doc.addImage('data:image/png;base64,' + await AI.toBase64png(lg), 'PNG', M, 4, 22, 22); } catch (er) { console.warn(er); }
    doc.setTextColor(91, 181, 122); doc.setFontSize(18); doc.setFont(undefined, 'bold'); doc.text('BBX MINERALS', M + 27, 13);
    doc.setTextColor(255, 255, 255); doc.setFontSize(9); doc.setFont(undefined, 'normal'); doc.text('Pesquisa Mineral · Relatório de Furo', M + 27, 19);
    doc.text(`Gerado em ${new Date().toLocaleString('pt-BR')}`, W - M, 13, { align: 'right' });
    doc.setTextColor(0, 0, 0); y = 40;
    doc.setFontSize(15); doc.setFont(undefined, 'bold'); doc.text(`Relatório do Furo ${h.name}`, M, y); doc.setFont(undefined, 'normal');
    y += 5;
    const sh = this.serviceHours(h);
    doc.autoTable({ startY: y, theme: 'grid', styles: { fontSize: 9 }, headStyles: { fillColor: [40, 46, 54] },
      head: [['Dados gerais', '']], columnStyles: { 0: { fontStyle: 'bold', cellWidth: 55 } },
      body: [
        ...[['plan', 'Planejada'], ['exec', 'Executada']].map(([k, lb]) => { const la = h[k + 'Lat'], lo = h[k + 'Lon'];
          if (la == null) return [`Coordenada ${lb.toLowerCase()}`, 'não registrada'];
          const uu = Geo.latLonToUtm(la, lo); return [`Coordenada ${lb.toLowerCase()}`, `${la.toFixed(7)}, ${lo.toFixed(7)}  |  UTM ${uu.zone}${uu.hem} E ${uu.E.toFixed(2)} N ${uu.N.toFixed(2)}`]; }),
        ['Desvio planejada x executada', h.planLat != null && h.execLat != null ? `${L.latLng(h.planLat, h.planLon).distanceTo([h.execLat, h.execLon]).toFixed(2)} m` : '—'],
        ['Cota', h.alt != null ? `${h.alt} m` : '—'],
        ['Diâmetro', `${h.diameter}" (${(h.diameter * 25.4).toFixed(1)} mm)`],
        ['Método / equipamento', h.method || '—'],
        ['Azimute / inclinação', `${h.azimuth || 0}° / ${h.dip ?? 90}°`],
        ['Status', h.status || '—'],
        ['Início', this.fmtDT(h.start)], ['Término', this.fmtDT(h.end)],
        ['Profundidade atingida', `${fmtM(depthOf(h))} m`],
        ['Tempo de serviço', this.hours(sh)],
        ['Produtividade', sh ? `${(depthOf(h) / sh).toFixed(2).replace('.', ',')} m/h` : '—'],
        ['Observações', h.notes || '—']] });
    y = doc.lastAutoTable.finalY + 6;
    doc.autoTable({ startY: y, theme: 'grid', styles: { fontSize: 9 }, headStyles: { fillColor: [40, 46, 54] },
      head: [['Equipe', 'Nome', 'Função']],
      body: [['Supervisor', (t.supervisor || {}).name || '—', 'Supervisor'],
        ...(t.members || []).map((m, i) => [`Membro ${i + 1}`, m.name, m.role || ''])] });
    y = doc.lastAutoTable.finalY + 6;
    if ((h.log || []).length) {
      doc.autoTable({ startY: y, theme: 'grid', styles: { fontSize: 9 }, headStyles: { fillColor: [40, 46, 54] },
        head: [['Diário — Data', 'Início', 'Fim', 'Paradas (h)', 'De (m)', 'Até (m)', 'Observação']],
        body: h.log.map(d => [d.date ? d.date.split('-').reverse().join('/') : '', d.hIni || '', d.hFim || '', d.pausa || 0, d.de ?? '', d.ate ?? '', d.obs || '']) });
      y = doc.lastAutoTable.finalY + 6;
    }
    const photos = await DB.photosOf(h.id);
    doc.autoTable({ startY: y, theme: 'grid', styles: { fontSize: 8.5 }, headStyles: { fillColor: [40, 46, 54] },
      head: [['', 'Intervalo', 'Material', 'Descrição', 'Recup.', 'Amostra', 'Fotos']],
      body: h.meters.map((m, i) => ['', ivTxt(h, i), m.material || '', [m.desc, m.aiDesc ? '(IA) ' + m.aiDesc : ''].filter(Boolean).join('\n'),
        m.recovery != null ? m.recovery + '%' : '', m.sample ? m.sample.id : '', photos.filter(p => p.meter === i).length]),
      columnStyles: { 0: { cellWidth: 5 }, 3: { cellWidth: 75 }, 5: { fontStyle: 'bold', textColor: [198, 40, 40] } },
      didParseCell: d => { if (d.section === 'body' && d.column.index === 0) d.cell.styles.fillColor = this.rgb(h.meters[d.row.index].color); } });
    if (withPhotos && photos.length) {
      doc.addPage(); y = 16; doc.setFontSize(13); doc.setFont(undefined, 'bold'); doc.text('Registro fotográfico', M, y); y += 6;
      const cw = (W - 2 * M - 8) / 3, ch = cw * 0.75; let col = 0;
      for (const p of photos.sort((a, b) => a.meter - b.meter)) {
        if (y + ch + 10 > 287) { doc.addPage(); y = 16; col = 0; }
        const d = await AI.toBase64(p.blob, 900);
        doc.addImage('data:image/jpeg;base64,' + d, 'JPEG', M + col * (cw + 4), y, cw, ch, undefined, 'FAST');
        doc.setFontSize(8); doc.setFont(undefined, 'normal');
        const m = h.meters[p.meter];
        doc.text(p.meter < 0 ? 'Tela do GPS / geral' : `${ivTxt(h, p.meter)} ${m && m.material ? '· ' + m.material : ''}`, M + col * (cw + 4), y + ch + 4, { maxWidth: cw });
        col++; if (col === 3) { col = 0; y += ch + 10; }
      }
    }
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(8); doc.text(`BBX Minerals · Pesquisa Mineral · ${h.name} · pág. ${i}/${n}`, W / 2, 292, { align: 'center' }); }
    return doc.output('blob');
  },
  // Planilha Excel (.xlsx) com abas: Furos (planejada x executada), Metros, Equipe, Diário
  async xlsx(holes) {
    const allPh = await DB.allPhotos();
    const dt = v => { if (!v) return ''; const d = new Date(v); return isNaN(d) ? v : d; };
    const utm = (la, lo) => la != null ? Geo.latLonToUtm(la, lo) : null;
    const r2 = v => v == null || v === '' || isNaN(v) ? '' : Math.round(v * 100) / 100;
    const furos = holes.map(h => {
      const up = utm(h.planLat, h.planLon), ue = utm(h.execLat, h.execLon), sh = this.serviceHours(h), t = h.team || { supervisor: {}, members: [] };
      const dev = h.planLat != null && h.execLat != null ? L.latLng(h.planLat, h.planLon).distanceTo([h.execLat, h.execLon]) : '';
      return {
        'Furo': h.name, 'Status': h.status || '',
        'Lat planejada': h.planLat ?? '', 'Long planejada': h.planLon ?? '', 'Fuso': (up || ue) ? `${(up || ue).zone}${(up || ue).hem}` : '',
        'E planejada': up ? r2(up.E) : '', 'N planejada': up ? r2(up.N) : '',
        'Lat executada': h.execLat ?? '', 'Long executada': h.execLon ?? '', 'E executada': ue ? r2(ue.E) : '', 'N executada': ue ? r2(ue.N) : '',
        'Desvio (m)': r2(dev), 'Cota (m)': h.alt ?? '', 'Diâmetro (pol)': h.diameter, 'Diâmetro (mm)': r2(h.diameter * 25.4),
        'Método': h.method || '', 'Azimute (°)': h.azimuth ?? '', 'Inclinação (°)': h.dip ?? '',
        'Profundidade (m)': depthOf(h), 'Início': dt(h.start), 'Término': dt(h.end),
        'Tempo de serviço (h)': r2(sh), 'Produtividade (m/h)': sh ? r2(depthOf(h) / sh) : '',
        'Supervisor': (t.supervisor && t.supervisor.name) || '', 'Equipe': (t.members || []).map(m => m.name + (m.role ? ` (${m.role})` : '')).join('; '),
        'Amostras': h.meters.filter(m => m.sample).map(m => m.sample.id).join(', '),
        'Fotos': allPh.filter(p => p.holeId === h.id).length, 'Observações': h.notes || ''
      };
    });
    const metros = holes.flatMap(h => h.meters.map((m, i) => ({ 'Furo': h.name, 'De (m)': ivOf(h, i).de, 'Até (m)': ivOf(h, i).ate, 'Comprimento (m)': m.len ?? 1, 'Material': m.material || '',
      'Descrição': m.desc || '', 'Descrição IA': m.aiDesc || '', 'Recuperação (%)': m.recovery ?? '', 'Amostra': m.sample ? m.sample.id : '', 'Cor': m.color,
      'Fotos': allPh.filter(p => p.holeId === h.id && p.meter === i).length })));
    const amostras = holes.flatMap(h => h.meters.map((m, i) => m.sample ? { 'Amostra': m.sample.id, 'Furo': h.name, 'De (m)': ivOf(h, i).de, 'Até (m)': ivOf(h, i).ate,
      'Comprimento (m)': m.len ?? 1, 'Tipo': m.sample.tipo || '', 'Data': m.sample.data ? new Date(m.sample.data + 'T12:00') : '', 'Peso (kg)': m.sample.peso ?? '',
      'Material': m.material || '', 'Observação': m.sample.obs || '',
      'Lat': h.execLat ?? h.planLat ?? h.lat, 'Long': h.execLon ?? h.planLon ?? h.lon } : null).filter(Boolean));
    const equipe = holes.flatMap(h => { const t = h.team || { supervisor: {}, members: [] }; return [
      { 'Furo': h.name, 'Função': 'Supervisor', 'Nome': t.supervisor.name || '' },
      ...(t.members || []).map(m => ({ 'Furo': h.name, 'Função': m.role || 'Membro', 'Nome': m.name || '' }))]; });
    const diario = holes.flatMap(h => (h.log || []).map(d => {
      const hrs = d.hIni && d.hFim ? (([a, b]) => b - a)([d.hIni, d.hFim].map(t => { const [x, y] = t.split(':'); return +x + (+y) / 60; })) - (+d.pausa || 0) : '';
      return { 'Furo': h.name, 'Data': d.date ? new Date(d.date + 'T12:00') : '', 'Hora início': d.hIni || '', 'Hora fim': d.hFim || '', 'Paradas (h)': +d.pausa || 0,
        'Horas trabalhadas': r2(hrs), 'De (m)': d.de ?? '', 'Até (m)': d.ate ?? '', 'Observação': d.obs || '' }; }));
    const wb = XLSX.utils.book_new();
    const add = (rows, name, fmt = {}) => {
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '(vazio)': '' }], { cellDates: true, dateNF: 'dd/mm/yyyy hh:mm' });
      const keys = Object.keys(rows[0] || { '(vazio)': '' });
      ws['!cols'] = keys.map(k => ({ wch: Math.min(45, Math.max(k.length + 2, ...rows.map(r => String(r[k] instanceof Date ? '00/00/0000 00:00' : r[k] ?? '').length + 1))) }));
      if (rows.length) ws['!autofilter'] = { ref: ws['!ref'] };
      Object.entries(fmt).forEach(([col, z]) => { const ci = keys.indexOf(col); if (ci < 0) return;
        for (let r = 1; r <= rows.length; r++) { const c = ws[XLSX.utils.encode_cell({ r, c: ci })]; if (c && c.t === 'n') c.z = z; if (c && c.t === 'd') c.z = z; } });
      XLSX.utils.book_append_sheet(wb, ws, name);
    };
    const c7 = '0.0000000';
    add(furos, 'Furos', { 'Lat planejada': c7, 'Long planejada': c7, 'Lat executada': c7, 'Long executada': c7, 'E planejada': '0.00', 'N planejada': '0.00', 'E executada': '0.00', 'N executada': '0.00', 'Desvio (m)': '0.00', 'Início': 'dd/mm/yyyy hh:mm', 'Término': 'dd/mm/yyyy hh:mm' });
    add(metros, 'Metros'); add(amostras, 'Amostras', { 'Data': 'dd/mm/yyyy', 'Lat': '0.0000000', 'Long': '0.0000000' }); add(equipe, 'Equipe'); add(diario, 'Diário', { 'Data': 'dd/mm/yyyy' });
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array', cellDates: true });
    return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  },
  // Pacote .furos (zip) para enviar a outro celular: furos + fotos + equipe + diário
  async packHoles(holes, withPhotos = true) {
    const zip = new JSZip(), photos = [];
    if (withPhotos) for (const h of holes) for (const p of await DB.photosOf(h.id)) {
      const file = `fotos/${p.id}.jpg`; zip.file(file, p.blob);
      photos.push({ id: p.id, holeId: p.holeId, meter: p.meter, name: p.name, date: p.date, ai: p.ai || null, aiStatus: p.aiStatus || null, file });
    }
    zip.file('furos.json', JSON.stringify({ tipo: 'furos-pacote', v: 1, enviado: new Date().toISOString(), holes, photos }));
    return zip.generateAsync({ type: 'blob', compression: 'STORE' });
  },
  // Produção do dia: usa o Diário de hoje; se não houver, soma os intervalos cadastrados hoje
  dayInfo(h, day) {
    const logs = (h.log || []).filter(d => d.date === day);
    if (logs.length) {
      const prod = logs.reduce((s, d) => s + Math.max(0, (+d.ate || 0) - (+d.de || 0)), 0);
      const ini = logs.map(d => d.hIni).filter(Boolean).sort()[0] || '', fim = logs.map(d => d.hFim).filter(Boolean).sort().pop() || '';
      const de = Math.min(...logs.map(d => +d.de || 0)), ate = Math.max(...logs.map(d => +d.ate || 0));
      return { prod, de, ate, ini, fim };
    }
    let de = null, ate = null, prod = 0, t0 = null, t1 = null;
    h.meters.forEach((m, i) => { if (m.created && new Date(m.created).toISOString().slice(0, 10) === day) {
      const v = ivOf(h, i); prod += v.ate - v.de; de = de == null ? v.de : Math.min(de, v.de); ate = ate == null ? v.ate : Math.max(ate, v.ate);
      t0 = t0 == null ? m.created : Math.min(t0, m.created); t1 = t1 == null ? m.created : Math.max(t1, m.created); } });
    const hhmm = t => t ? new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
    return { prod, de, ate, ini: hhmm(t0), fim: hhmm(t1) };
  },
  // Relatório em texto para o WhatsApp
  summaryText(holes) {
    const day = new Date().toISOString().slice(0, 10), dBR = new Date().toLocaleDateString('pt-BR');
    let total = 0;
    const blocks = holes.map(h => {
      const t = h.team || { supervisor: {}, members: [] }, di = this.dayInfo(h, day); total += di.prod;
      const loc = h.execLat != null ? [h.execLat, h.execLon, 'executada'] : [h.planLat ?? h.lat, h.planLon ?? h.lon, 'planejada'];
      const u = Geo.latLonToUtm(loc[0], loc[1]), am = h.meters.filter(m => m.sample).map(m => m.sample.id);
      return [
        `🕳 *Furo ${h.name}* — ${h.status}`,
        `👷 Equipe: ${t.name || '—'}`,
        `🧑‍💼 Responsável: ${(t.supervisor && t.supervisor.name) || '—'}`,
        `📍 Local: ${h.local || '—'}`,
        `🌐 Coordenadas (${loc[2]}): ${loc[0].toFixed(6)}, ${loc[1].toFixed(6)}`,
        `     UTM ${u.zone}${u.hem}  E ${u.E.toFixed(0)}  N ${u.N.toFixed(0)}${h.alt != null ? `  ·  Cota ${h.alt} m` : ''}`,
        `📏 Profundidade atual: ${fmtM(depthOf(h))} m  ·  Ø ${h.diameter}"`,
        `⛏ Produção do dia: ${fmtM(di.prod)} m${di.de != null && di.prod ? ` (de ${fmtM(di.de)} a ${fmtM(di.ate)} m)` : ''}`,
        `⏱ Início: ${di.ini || '—'}  ·  Fim: ${di.fim || '—'}`,
        `🗓 Furo iniciado em ${this.fmtDT(h.start)}${h.end ? ' · concluído em ' + this.fmtDT(h.end) : ''}`,
        am.length ? `🧪 Amostras: ${am.join(', ')}` : '',
        `🗺 Localização: https://maps.google.com/?q=${loc[0].toFixed(6)},${loc[1].toFixed(6)}`
      ].filter(Boolean).join('\n');
    });
    return `*BBX · Relatório diário de sondagem*\n📅 ${dBR}\n\n` + blocks.join('\n\n') + (holes.length > 1 ? `\n\n*Produção total do dia: ${fmtM(total)} m*` : '');
  },
  async shareText(text) {
    const P = window.Capacitor && Capacitor.Plugins;
    if (P && P.Share && Capacitor.isNativePlatform()) return P.Share.share({ text, dialogTitle: 'Enviar resumo' });
    try { await navigator.clipboard.writeText(text); toast('Resumo copiado'); } catch { prompt('Copie o resumo:', text); }
  },
  // ZIP com os furos finalizados: planilha Excel, relatórios PDF, fotos organizadas e KML
  async finishedZip(holes, withPdf, onStatus = () => {}) {
    const zip = new JSZip(), d = new Date().toISOString().slice(0, 10);
    onStatus('Planilha…'); zip.file(`Furos_finalizados_${d}.xlsx`, await this.xlsx(holes));
    zip.file(`Furos_finalizados_${d}.kml`, Geo.toKML(holes));
    for (const [i, h] of holes.entries()) {
      const safe = h.name.replace(/[^\w.-]+/g, '_');
      if (withPdf) { onStatus(`Relatório ${i + 1}/${holes.length}…`); zip.file(`Relatorios/Relatorio_${safe}.pdf`, await this.reportPDF(h, true)); }
      const ph = (await DB.photosOf(h.id)).sort((a, b) => a.meter - b.meter);
      ph.forEach((p, k) => zip.file(`Fotos/${safe}/${p.meter < 0 ? 'tela-gps' : ivTxt(h, p.meter).replace(/[ m]/g, '').replace('–', '-') + 'm'}_${k + 1}.jpg`, p.blob));
    }
    onStatus('Compactando…');
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  },
  rgb(hex) { const v = parseInt((hex || '#888888').slice(1), 16); return [v >> 16, (v >> 8) & 255, v & 255]; }
};
