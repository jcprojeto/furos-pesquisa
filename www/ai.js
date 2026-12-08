// ===== IA: leitura da tela do GPS e descrição do material =====
// Online: usa a API do Claude (chave configurada em Ajustes).
// Offline: lê a tela do GPS com OCR no próprio celular; descrições de material ficam pendentes
// e são feitas automaticamente quando a internet voltar.
const AI = {
  MATERIAL_PROMPT: `Você é um geólogo de campo. A foto mostra material coletado (amostra de 1 metro) de um furo de sondagem/pesquisa mineral no Brasil.
Classifique e descreva de forma curta e técnica. Use, quando aplicável, esta classificação:
- Solo orgânico / cobertura
- Laterita / canga / crosta laterítica
- Saprolito granítico/gnáissico (saibro): arenoso a silto-argiloso, friável, cores claras, amareladas ou avermelhadas, mantém cristais e foliação.
- Saprolito de rochas máficas/ultramáficas (basalto, gabro, peridotito): mais argiloso, rico em óxidos de Fe e Mg, avermelhado, amarronzado ou esverdeado.
- Saprolito de rochas metamórficas foliadas (xisto, filito): preserva xistosidade/clivagem, mole e desagregável.
- Saprolito de rochas sedimentares (arenito, siltito, folhelho): mantém estratificação/fraturas.
- Saprolito pouco intemperizado / fragmentário (saprock): transição para rocha sã, com fragmentos e minerais primários.
- Saprolito argiloso ou arenoso (solo residual jovem): bem desagregado, quartzo + caulinita + óxidos de ferro.
- Saprolito mineralizado ou laterítico: concentração supergênica (Fe, bauxita, Au, Ni).
- Rocha sã / alterada
Responda SOMENTE com JSON: {"material":"nome curto da classe","cor":"cor predominante","textura":"granulometria/textura","descricao":"2 a 3 frases técnicas","confianca":"alta|média|baixa"}`,

  GPS_PROMPT: `A imagem é uma foto da tela de um aparelho GPS (Garmin ou similar), de um celular ou de um formulário com coordenadas.
Extraia os dados do ponto/waypoint mostrado. Converta para graus decimais WGS84 (sul e oeste negativos).
Se a coordenada estiver em UTM, informe também zona, hemisfério, E e N.
Responda SOMENTE com JSON: {"nome":"nome do ponto ou null","lat":número ou null,"lon":número ou null,"utm":{"zona":número,"hemisferio":"S|N","e":número,"n":número} ou null,"altitude":número em metros ou null,"data":"texto da data/hora ou null","precisao":"texto ou null","observacao":"qualquer outro dado útil ou null"}`,

  async prov() { return (await DB.get('aiProv')) || 'gemini'; },
  async key() { const p = await this.prov(); return (await DB.get({ gemini: 'geminiKey', openai: 'openaiKey', claude: 'apiKey' }[p])) || ''; },
  async model() {
    const p = await this.prov();
    if (p === 'gemini') return (await DB.get('geminiModel')) || 'gemini-3.8-flash';
    if (p === 'openai') return (await DB.get('openaiModel')) || 'gpt-4o-mini';
    return (await DB.get('aiModel')) || 'claude-sonnet-5-5';
  },
  // Gemini (Google AI Studio)
  async askGemini(b64, prompt, key, model) {
    const parts = [{ text: prompt }]; if (b64) parts.push({ inline_data: { mime_type: 'image/jpeg', data: b64 } });
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { maxOutputTokens: 1024 } })
    });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || ('Erro ' + r.status));
    return ((j.candidates || [])[0]?.content?.parts || []).map(p => p.text || '').join('');
  },
  // ChatGPT (API da OpenAI)
  async askOpenAI(b64, prompt, key, model) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, max_completion_tokens: 700, messages: [{ role: 'user', content: [
        { type: 'text', text: prompt }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }] }] })
    });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || ('Erro ' + r.status));
    return j.choices[0].message.content || '';
  },
  online() { return navigator.onLine; },

  async toBase64(blob, max = 1280) {
    const img = await createImageBitmap(blob);
    const s = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  },

  async toBase64png(blob) {
    const img = await createImageBitmap(blob); const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0); return c.toDataURL('image/png').split(',')[1];
  },
  async ask(blob, prompt) {
    const key = await this.key();
    if (!key) throw new Error('Configure a chave da IA em Ajustes');
    if (!this.online()) throw new Error('Sem internet');
    const prov = await this.prov();
    if (prov === 'openai' || prov === 'gemini') {
      const b64 = await this.toBase64(blob);
      const txt = prov === 'gemini' ? await this.askGemini(b64, prompt, key, await this.model()) : await this.askOpenAI(b64, prompt, key, await this.model());
      const m = txt.match(/\{[\s\S]*\}/); if (!m) throw new Error('Resposta da IA sem dados'); return JSON.parse(m[0]);
    }
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: await this.model(), max_tokens: 700, messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await this.toBase64(blob) } },
        { type: 'text', text: prompt }] }] })
    });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || ('Erro ' + r.status));
    const txt = j.content.map(c => c.text || '').join('');
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('Resposta da IA sem dados');
    return JSON.parse(m[0]);
  },

  // ---- Material ----
  async describeMaterial(photo) {
    const r = await this.ask(photo.blob, this.MATERIAL_PROMPT);
    photo.ai = r; photo.aiStatus = 'ok';
    await DB.putPhoto(photo);
    return r;
  },
  // Processa fotos que ficaram pendentes (tiradas sem internet)
  async processPending(onDone) {
    if (this._busy || !this.online() || !(await this.key()) || (await DB.get('aiAuto')) === false) return;
    this._busy = true;
    try {
      const pend = (await DB.allPhotos()).filter(p => p.aiStatus === 'pending' && p.meter >= 0);
      for (const p of pend) {
        try { await this.describeMaterial(p); onDone && onDone(p); }
        catch (e) { console.warn(e); if (!this.online()) break; }
      }
    } finally { this._busy = false; }
  },

  // ---- Foto da tela do GPS ----
  async readGpsScreen(blob) {
    if (this.online() && await this.key()) {
      try {
        const r = await this.ask(blob, this.GPS_PROMPT);
        let { lat, lon } = r;
        if ((lat == null || lon == null) && r.utm && r.utm.e) {
          const g = Geo.utmToLatLon(+r.utm.e, +r.utm.n, +r.utm.zona, (r.utm.hemisferio || 'S').toUpperCase() === 'S');
          lat = g.lat; lon = g.lon;
        }
        return { source: 'IA (online)', name: r.nome, lat, lon, alt: r.altitude, date: r.data, extra: [r.precisao, r.observacao].filter(Boolean).join(' · ') };
      } catch (e) { console.warn('IA falhou, usando OCR', e); }
    }
    const text = await this.ocr(blob);
    const p = Geo.parseCoordsText(text);
    return { source: 'leitura offline (OCR)', name: p.name, lat: p.lat, lon: p.lon, alt: p.alt, date: p.date, extra: text.replace(/\s+/g, ' ').slice(0, 200) };
  },
  // prepara o leitor offline em segundo plano (deixa a 1ª leitura rápida)
  warmup() { if (!this._wp) this._wp = (async () => {
      const base = new URL('lib/ocr/', location.href).href;
      const w = await Tesseract.createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base.replace(/\/$/, ''), gzip: true, workerBlobURL: false });
      await w.setParameters({ tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789°º'\".,:;-/ ", preserve_interword_spaces: '1' });
      return w; })().catch(e => { this._wp = null; throw e; });
    return this._wp; },
  async ocr(blob) {
    this._worker = await this.warmup();
    // aumenta contraste para telas de GPS (imagem menor = leitura mais rápida)
    const img = await createImageBitmap(blob);
    const s = Math.min(1.5, 1100 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
    const x = c.getContext('2d'); x.filter = 'grayscale(1) contrast(1.6)'; x.drawImage(img, 0, 0, c.width, c.height);
    const { data } = await this._worker.recognize(c);
    return data.text;
  }
};
