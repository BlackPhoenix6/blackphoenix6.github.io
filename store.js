// Datenspeicher: Firebase Firestore (online, für alle geteilt)
// oder Demo-Modus (localStorage, nur dieser Browser).
import { firebaseConfig } from './config.js?v=10';

const COLLECTIONS = ['players', 'rounds', 'tips', 'meta'];

export async function createStore(onChange, onError) {
  const forceDemo = new URLSearchParams(location.search).has('demo'); // zum Testen: ...?demo
  if (firebaseConfig && firebaseConfig.apiKey && !forceDemo) {
    return firebaseStore(onChange, onError);
  }
  return localStore(onChange);
}

async function firebaseStore(onChange, onError) {
  const V = '10.12.2';
  const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
  const fs = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);
  const app = initializeApp(firebaseConfig);
  const db = fs.getFirestore(app);

  const data = {};
  const loaded = new Set();
  COLLECTIONS.forEach(col => {
    data[col] = {};
    fs.onSnapshot(
      fs.collection(db, col),
      snap => {
        const o = {};
        snap.forEach(d => { o[d.id] = d.data(); });
        data[col] = o;
        loaded.add(col);
        if (loaded.size === COLLECTIONS.length) onChange(data);
      },
      err => onError && onError(err)
    );
  });

  return {
    mode: 'firebase',
    set: (col, id, val, merge = true) => fs.setDoc(fs.doc(db, col, id), val, { merge }),
    remove: (col, id) => fs.deleteDoc(fs.doc(db, col, id)),
  };
}

function localStore(onChange) {
  const KEY = 'dwm_demo_data';
  const load = () => {
    try {
      const d = JSON.parse(localStorage.getItem(KEY)) || {};
      COLLECTIONS.forEach(c => { d[c] = d[c] || {}; });
      return d;
    } catch {
      return Object.fromEntries(COLLECTIONS.map(c => [c, {}]));
    }
  };
  let data = load();
  const save = () => { localStorage.setItem(KEY, JSON.stringify(data)); onChange(data); };

  // Änderungen aus anderen Tabs übernehmen
  window.addEventListener('storage', e => { if (e.key === KEY) { data = load(); onChange(data); } });
  setTimeout(() => onChange(data), 0);

  return {
    mode: 'demo',
    async set(col, id, val, merge = true) {
      data[col][id] = merge ? deepMerge(data[col][id] || {}, val) : structuredClone(val);
      save();
    },
    async remove(col, id) {
      delete data[col][id];
      save();
    },
  };
}

function deepMerge(target, src) {
  const out = { ...target };
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = structuredClone(v);
    }
  }
  return out;
}
