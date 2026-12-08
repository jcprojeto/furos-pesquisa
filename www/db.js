// Armazenamento local (IndexedDB): furos e fotos — funciona offline
const DB = (() => {
  let db;
  const open = () => new Promise((res, rej) => {
    if (db) return res(db);
    const r = indexedDB.open('furos-db', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('holes', { keyPath: 'id' });
      const p = d.createObjectStore('photos', { keyPath: 'id' });
      p.createIndex('hole', 'holeId');
    };
    r.onsuccess = () => { db = r.result; res(db); };
    r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    allHoles: () => tx('holes', 'readonly', s => s.getAll()),
    getHole: id => tx('holes', 'readonly', s => s.get(id)),
    putHole: h => tx('holes', 'readwrite', s => s.put(h)),
    delHole: async id => {
      const ph = await DB.photosOf(id);
      for (const p of ph) await DB.delPhoto(p.id);
      return tx('holes', 'readwrite', s => s.delete(id));
    },
    allPhotos: () => tx('photos', 'readonly', s => s.getAll()),
    photosOf: id => tx('photos', 'readonly', s => s.index('hole').getAll(id)),
    putPhoto: p => tx('photos', 'readwrite', s => s.put(p)),
    delPhoto: id => tx('photos', 'readwrite', s => s.delete(id)),
  };
})();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
