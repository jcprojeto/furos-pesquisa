// Armazenamento local (IndexedDB) — tudo fica no celular e funciona offline
const DB = (() => {
  let db;
  const open = () => new Promise((res, rej) => {
    if (db) return res(db);
    const r = indexedDB.open('furos-db', 2);
    r.onupgradeneeded = e => {
      const d = r.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('holes', { keyPath: 'id' });
        d.createObjectStore('photos', { keyPath: 'id' }).createIndex('hole', 'holeId');
      }
      if (e.oldVersion < 2) {
        d.createObjectStore('tiles');                       // cache de mapa/relevo (chave = URL)
        d.createObjectStore('tracks', { keyPath: 'id' });  // trilhas importadas
        d.createObjectStore('settings');                    // configurações
      }
    };
    r.onsuccess = () => { db = r.result; res(db); };
    r.onerror = () => rej(r.error);
  });
  const run = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), req = fn(t.objectStore(store));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    allHoles: () => run('holes', 'readonly', s => s.getAll()),
    getHole: id => run('holes', 'readonly', s => s.get(id)),
    putHole: h => run('holes', 'readwrite', s => s.put(h)),
    delHole: async id => { for (const p of await DB.photosOf(id)) await DB.delPhoto(p.id); return run('holes', 'readwrite', s => s.delete(id)); },
    allPhotos: () => run('photos', 'readonly', s => s.getAll()),
    getPhoto: id => run('photos', 'readonly', s => s.get(id)),
    photosOf: id => run('photos', 'readonly', s => s.index('hole').getAll(id)),
    putPhoto: p => run('photos', 'readwrite', s => s.put(p)),
    delPhoto: id => run('photos', 'readwrite', s => s.delete(id)),
    getTile: k => run('tiles', 'readonly', s => s.get(k)),
    putTile: (k, b) => run('tiles', 'readwrite', s => s.put(b, k)),
    countTiles: () => run('tiles', 'readonly', s => s.count()),
    clearTiles: () => run('tiles', 'readwrite', s => s.clear()),
    allTracks: () => run('tracks', 'readonly', s => s.getAll()),
    putTrack: t => run('tracks', 'readwrite', s => s.put(t)),
    delTrack: id => run('tracks', 'readwrite', s => s.delete(id)),
    get: k => run('settings', 'readonly', s => s.get(k)),
    set: (k, v) => run('settings', 'readwrite', s => s.put(v, k)),
  };
})();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// Busca com cache: usa a internet quando há, guarda e serve do celular quando não há
async function cachedBlob(url) {
  const c = await DB.getTile(url).catch(() => null);
  if (c) return c;
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const b = await r.blob();
  DB.putTile(url, b).catch(() => {});
  return b;
}

// Intervalos do furo: cada item tem "len" em metros (padrão 1 m; pode ser fração, ex.: 0,35 m = 35 cm)
const fmtM = v => (Math.round(v * 100) / 100).toString().replace('.', ',');
function depthOf(h) { return Math.round(h.meters.reduce((s, m) => s + (m.len ?? 1), 0) * 100) / 100; }
function ivOf(h, i) { let de = 0; for (let k = 0; k < i; k++) de += h.meters[k].len ?? 1; const ate = de + ((h.meters[i] && h.meters[i].len) ?? 1); return { de: Math.round(de * 100) / 100, ate: Math.round(ate * 100) / 100 }; }
function ivTxt(h, i) { const v = ivOf(h, i); return `${fmtM(v.de)}–${fmtM(v.ate)} m`; }
