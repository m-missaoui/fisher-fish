const DB_NAME = 'FisherFishDB';
const DB_VERSION = 2; // Séparé de APP_VERSION

// Liste officielle des 57 communes de la Wilaya d'Alger
const ALGIERS_57_COMMUNES = [
  "Alger-Centre", "Sidi M'Hamed", "El Madania", "Mohamed Belouizdad", "Bab El Oued",
  "Bologhine", "Casbah", "Oued Koriche", "Bir Mourad Raïs", "El Biar",
  "Bouzaréah", "Birkhadem", "El Harrach", "Baraki", "Oued Smar",
  "Bourouba", "Hussein Dey", "Kouba", "Bach Djerrah", "Dar El Beïda",
  "Bab Ezzouar", "Ben Aknoun", "Dely Ibrahim", "Hammamet", "Raïs Hamidou",
  "Djasr Kasentina", "El Mouradia", "Hydra", "Mohammadia", "Bordj El Kiffan",
  "El Magharia", "Béni Messous", "Les Eucalyptus", "Birtouta", "Tessala El Merdja",
  "Ouled Chebel", "Sidi Moussa", "Aïn Taya", "Bordj El Bahri", "El Marsa",
  "Heraoua", "Rouiba", "Réghaïa", "Aïn Benian", "Staouéli",
  "Zéralda", "Mahelma", "Rahmania", "Souidania", "Chéraga",
  "Ouled Fayet", "El Achour", "Draria", "Douéra", "Baba Hacène",
  "Khraïssia", "Saoula"
].map((name) => ({ name, fee: 400, enabled: true, notes: '' }));

const DB = {
  db: null,

  async init() {
    if (this.db) return this.db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        const tx = e.target.transaction;
        const oldVersion = e.oldVersion;

        // V1 stores (conservés intégralement)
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

        // V2 new stores (Catalogue permanent + Stock journalier + Ajustements)
        if (!db.objectStoreNames.contains('catalog')) {
          const s = db.createObjectStore('catalog', { keyPath: 'id' });
          s.createIndex('name', 'name', { unique: false });
          s.createIndex('active', 'active', { unique: false });
        }
        if (!db.objectStoreNames.contains('daily_stock')) {
          const s = db.createObjectStore('daily_stock', { keyPath: 'id' });
          s.createIndex('date', 'date', { unique: false });
          s.createIndex('productId', 'productId', { unique: false });
        }

        // Migration douce V1 -> V2 sans supprimer aucune donnée existante
        if (oldVersion === 1 && db.objectStoreNames.contains('products')) {
          const oldProdsReq = tx.objectStore('products').getAll();
          oldProdsReq.onsuccess = () => {
            const oldProds = oldProdsReq.result || [];
            const catStore = tx.objectStore('catalog');
            const stockStore = tx.objectStore('daily_stock');
            const seenNames = new Map();

            for (const p of oldProds) {
              const key = (p.name || '').trim().toLowerCase();
              if (!key) continue;
              let catId = seenNames.get(key);
              if (!catId) {
                catId = 'cat_' + p.id;
                seenNames.set(key, catId);
                catStore.put({
                  id: catId,
                  name: p.name.trim(),
                  category: p.category || 'Poisson',
                  unit: p.unit || 'kg',
                  defaultRetailPrice: Number(p.price) || 0,
                  defaultRestaurantPrice: Number(p.price) || 0,
                  defaultPurchasePrice: p.cost !== undefined && p.cost !== null ? Number(p.cost) : null,
                  active: true
                });
              }
              stockStore.put({
                id: `${p.date}__${catId}`,
                date: p.date,
                productId: catId,
                productName: p.name.trim(),
                category: p.category || 'Poisson',
                unit: p.unit || 'kg',
                initialQty: Number(p.qty) || 0,
                adjustedQty: 0,
                soldQty: 0,
                remainingQty: Number(p.qty) || 0,
                retailPrice: Number(p.price) || 0,
                restaurantPrice: Number(p.price) || 0,
                purchasePrice: p.cost !== undefined && p.cost !== null ? Number(p.cost) : null
              });
            }
          };
        }
      };

      req.onsuccess = async (e) => {
        this.db = e.target.result;
        await this.ensureDefaults();
        try {
          if (navigator.storage && navigator.storage.persist) {
            await navigator.storage.persist();
          }
        } catch (_) {}
        resolve(this.db);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async ensureDefaults() {
    // Merge les 57 communes en préservant les tarifs personnalisés déjà configurés
    const existingCommunesRec = await this.get('settings', 'communes');
    if (!existingCommunesRec || !Array.isArray(existingCommunesRec.value)) {
      await this.put('settings', { key: 'communes', value: ALGIERS_57_COMMUNES });
    } else {
      const existingMap = new Map(existingCommunesRec.value.map((c) => [c.name.toLowerCase(), c]));
      const merged = ALGIERS_57_COMMUNES.map((def) => {
        const prev = existingMap.get(def.name.toLowerCase());
        return prev
          ? { name: def.name, fee: Number(prev.fee) || 400, enabled: prev.enabled !== false, notes: prev.notes || '' }
          : def;
      });
      await this.put('settings', { key: 'communes', value: merged });
    }

    const store = await this.get('settings', 'storeInfo');
    if (!store) {
      await this.put('settings', {
        key: 'storeInfo',
        value: {
          name: 'FISHER FISH',
          tagline: 'Poissonnerie et traiteur',
          phone: '0553105870',
          city: 'Alger, Algérie',
          lowStockThreshold: 3,
          defaultDeliveryFee: 400,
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
    const num = Number(rec.value) || 1;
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
    const stores = ['catalog', 'daily_stock', 'products', 'sales', 'restaurants', 'payments', 'expenses', 'settings', 'audit'];
    const dump = {
      app: 'FISHER FISH POS',
      dbVersion: DB_VERSION,
      exportedAt: new Date().toISOString(),
      data: {}
    };
    for (const s of stores) {
      dump.data[s] = await this.getAll(s);
    }
    const storeInfo = (await this.get('settings', 'storeInfo')) || { key: 'storeInfo', value: {} };
    storeInfo.value.lastBackup = dump.exportedAt;
    await this.put('settings', storeInfo);
    return dump;
  },

  async importJSON(dump) {
    if (!dump || !dump.data || typeof dump.data !== 'object') {
      throw new Error('Structure de sauvegarde JSON invalide.');
    }
    const stores = ['catalog', 'daily_stock', 'products', 'sales', 'restaurants', 'payments', 'expenses', 'settings', 'audit'];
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
