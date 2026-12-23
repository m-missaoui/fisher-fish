const DB_NAME = 'FisherFishDB';
const DB_VERSION = 1;

const DEFAULT_COMMUNES = [
  { name: 'Alger Centre', fee: 400 },
  { name: 'Hydra', fee: 500 },
  { name: 'El Biar', fee: 500 },
  { name: 'Ben Aknoun', fee: 500 },
  { name: 'Kouba', fee: 400 },
  { name: 'Bir Mourad Raïs', fee: 450 },
  { name: 'Draria', fee: 500 },
  { name: 'Dély Ibrahim', fee: 500 },
  { name: 'Chéraga', fee: 550 },
  { name: 'Bab El Oued', fee: 450 },
  { name: 'Hussein Dey', fee: 450 },
  { name: 'El Mouradia', fee: 450 },
  { name: 'Birkhadem', fee: 500 },
  { name: 'Saoula', fee: 550 },
  { name: 'Aïn Benian', fee: 600 },
  { name: 'Zéralda', fee: 700 },
  { name: 'Bab Ezzouar', fee: 600 },
  { name: 'Dar El Beïda', fee: 650 }
];

const DB = {
  db: null,

  async init() {
    if (this.db) return this.db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('products')) {
          const s = db.createObjectStore('products', { keyPath: 'id' });
          s.createIndex('date', 'date', { unique: false });
        }
        if (!db.objectStoreNames.contains('sales')) {
          const s = db.createObjectStore('sales', { keyPath: 'id' });
          s.createIndex('date', 'date', { unique: false });
          s.createIndex('type', 'type', { unique: false });
          s.createIndex('restaurantId', 'restaurantId', { unique: false });
        }
        if (!db.objectStoreNames.contains('restaurants')) {
          db.createObjectStore('restaurants', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('payments')) {
          const s = db.createObjectStore('payments', { keyPath: 'id' });
          s.createIndex('restaurantId', 'restaurantId', { unique: false });
        }
        if (!db.objectStoreNames.contains('expenses')) {
          const s = db.createObjectStore('expenses', { keyPath: 'id' });
          s.createIndex('date', 'date', { unique: false });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('audit')) {
          db.createObjectStore('audit', { keyPath: 'id' });
        }
      };
      req.onsuccess = async (e) => {
        this.db = e.target.result;
        await this.ensureDefaults();
        resolve(this.db);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async ensureDefaults() {
    const communes = await this.get('settings', 'communes');
    if (!communes) {
      await this.put('settings', { key: 'communes', value: DEFAULT_COMMUNES });
    }
    const store = await this.get('settings', 'storeInfo');
    if (!store) {
      await this.put('settings', {
        key: 'storeInfo',
        value: {
          name: 'Fisher Fish',
          tagline: 'Poissonnerie et traiteur',
          phone: '0553105870',
          city: 'Alger, Algérie',
          lowStockThreshold: 3,
          lastBackup: null
        }
      });
    }
    const seq = await this.get('settings', 'orderSeq');
    if (!seq) {
      await this.put('settings', { key: 'orderSeq', value: 1 });
    }
  },

  tx(storeName, mode = 'readonly') {
    return this.db.transaction(storeName, mode).objectStore(storeName);
  },

  getAll(storeName) {
    return new Promise((resolve, reject) => {
      const req = this.tx(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  get(storeName, key) {
    return new Promise((resolve, reject) => {
      const req = this.tx(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  put(storeName, value) {
    return new Promise((resolve, reject) => {
      const req = this.tx(storeName, 'readwrite').put(value);
      req.onsuccess = () => resolve(value);
      req.onerror = () => reject(req.error);
    });
  },

  delete(storeName, key) {
    return new Promise((resolve, reject) => {
      const req = this.tx(storeName, 'readwrite').delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  },

  clear(storeName) {
    return new Promise((resolve, reject) => {
      const req = this.tx(storeName, 'readwrite').clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  },

  async nextOrderNumber() {
    const rec = (await this.get('settings', 'orderSeq')) || { key: 'orderSeq', value: 1 };
    const num = rec.value;
    rec.value = num + 1;
    await this.put('settings', rec);
    const d = new Date();
    const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `FF-${ymd}-${String(num).padStart(4, '0')}`;
  },

  async logAudit(action, details) {
    await this.put('audit', {
      id: 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      timestamp: new Date().toISOString(),
      action,
      details
    });
  },

  async exportJSON() {
    const stores = ['products', 'sales', 'restaurants', 'payments', 'expenses', 'settings', 'audit'];
    const dump = { exportedAt: new Date().toISOString(), app: 'Fisher Fish POS', version: DB_VERSION, data: {} };
    for (const s of stores) {
      dump.data[s] = await this.getAll(s);
    }
    const storeInfo = (await this.get('settings', 'storeInfo')) || { key: 'storeInfo', value: {} };
    storeInfo.value.lastBackup = dump.exportedAt;
    await this.put('settings', storeInfo);
    return dump;
  },

  async importJSON(dump) {
    if (!dump || !dump.data) throw new Error('Fichier de sauvegarde invalide.');
    const stores = ['products', 'sales', 'restaurants', 'payments', 'expenses', 'settings', 'audit'];
    for (const s of stores) {
      if (Array.isArray(dump.data[s])) {
        await this.clear(s);
        for (const item of dump.data[s]) {
          await this.put(s, item);
        }
      }
    }
    await this.ensureDefaults();
  }
};
