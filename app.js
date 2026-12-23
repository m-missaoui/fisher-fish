const fmtDA = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR')} DA`;
const todayISO = () => new Date().toISOString().slice(0, 10);
const yesterdayISO = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
};

const App = {
  state: {
    saleType: 'walkin',
    selectedCategory: 'ALL',
    cart: [],
    communes: [],
    restaurants: [],
    storeInfo: { name: 'FISHER FISH', tagline: 'Poissonnerie et traiteur', phone: '0553105870', lowStockThreshold: 3, defaultDeliveryFee: 400 },
    isSubmitting: false,
    swWaiting: null
  },

  async init() {
    await DB.init();
    this.registerSW();
    await this.loadSettings();

    const today = todayISO();
    document.getElementById('stockDate').value = today;
    document.getElementById('expDate').value = today;
    document.getElementById('repFrom').value = today;
    document.getElementById('repTo').value = today;
    document.getElementById('todayDateLabel').textContent = new Date().toLocaleDateString('fr-FR', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });

    this.bindEvents();
    await this.refreshAll();
    this.updateOnlineStatus();
  },

  registerSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./service-worker.js').then((reg) => {
      if (reg.waiting) {
        this.state.swWaiting = reg.waiting;
        document.getElementById('updateBanner').classList.remove('hidden');
      }
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            this.state.swWaiting = nw;
            document.getElementById('updateBanner').classList.remove('hidden');
          }
        });
      });
    }).catch(() => {});

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      window.location.reload();
    });
  },

  applyUpdate() {
    if (this.state.swWaiting) {
      this.state.swWaiting.postMessage({ type: 'SKIP_WAITING' });
    }
  },

  updateOnlineStatus() {
    const el = document.getElementById('offlineBadge');
    const sync = () => { el.textContent = navigator.onLine ? 'En ligne (cache prêt)' : 'Mode hors-ligne actif'; };
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
  },

  async loadSettings() {
    const c = await DB.get('settings', 'communes');
    this.state.communes = c ? c.value : [];
    const s = await DB.get('settings', 'storeInfo');
    if (s && s.value) this.state.storeInfo = { ...this.state.storeInfo, ...s.value };

    document.getElementById('setPhone').value = this.state.storeInfo.phone || '0553105870';
    document.getElementById('setLowStock').value = this.state.storeInfo.lowStockThreshold || 3;
    document.getElementById('setDefaultFee').value = this.state.storeInfo.defaultDeliveryFee || 400;

    const lb = this.state.storeInfo.lastBackup;
    const label = lb ? new Date(lb).toLocaleString('fr-FR') : 'Aucune';
    document.getElementById('backupReminder').textContent = `Sauvegarde : ${lb ? new Date(lb).toLocaleDateString('fr-FR') : 'aucune'}`;
    document.getElementById('lastBackupLabel').textContent = `Dernière sauvegarde : ${label}`;

    const stale = !lb || (Date.now() - new Date(lb).getTime()) > 7 * 86400000;
    document.getElementById('backupWarningBanner').classList.toggle('hidden', !stale);

    this.renderCommunesSelect();
    this.renderCommunesTable();
  },

  bindEvents() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.navigate(btn.dataset.view));
    });
    document.querySelectorAll('#saleTypeGroup .seg').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#saleTypeGroup .seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.state.saleType = btn.dataset.type;
        document.getElementById('deliveryFields').classList.toggle('hidden', this.state.saleType !== 'delivery');
        document.getElementById('restaurantFields').classList.toggle('hidden', this.state.saleType !== 'restaurant');
        document.getElementById('posPaymentStatus').value = this.state.saleType === 'delivery' ? 'À la livraison' : 'Payé';
        this.repriceCart();
        this.renderPOSProducts();
        this.renderCart();
      });
    });
    document.getElementById('delCommune').addEventListener('change', () => {
      const c = this.state.communes.find((x) => x.name === document.getElementById('delCommune').value);
      document.getElementById('delFeeOverride').value = c ? c.fee : (this.state.storeInfo.defaultDeliveryFee || 0);
      this.renderCart();
    });
  },

  navigate(view) {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    const titles = {
      dashboard: 'Tableau de bord', pos: 'Nouvelle vente', stock: 'Stock du jour',
      catalog: 'Catalogue produits', deliveries: 'Livraisons (Alger)', restaurants: 'Restaurants',
      history: 'Historique', expenses: 'Dépenses', reports: 'Rapports',
      story: 'Story Instagram', settings: 'Paramètres'
    };
    document.getElementById('viewTitle').textContent = titles[view] || view;
    if (view === 'story') this.loadStoryProducts();
    if (view === 'reports') this.renderReports();
    if (view === 'pos') this.renderPOSProducts();
    if (view === 'catalog') this.renderCatalog();
  },

  async refreshAll() {
    this.state.restaurants = await DB.getAll('restaurants');
    await Promise.all([
      this.renderDashboard(),
      this.renderStock(),
      this.renderCatalog(),
      this.renderPOSProducts(),
      this.renderDeliveries(),
      this.renderRestaurants(),
      this.renderHistory(),
      this.renderExpenses()
    ]);
  },

  // ---------- LOGIQUE DE TARIFICATION (Détail / Restaurant / Tarif spécial) ----------
  getApplicablePrice(stockItem) {
    if (this.state.saleType === 'restaurant') {
      const resId = document.getElementById('posRestaurantSelect').value;
      const res = this.state.restaurants.find((r) => r.id === resId);
      if (res && res.customPrices && res.customPrices[stockItem.productId] !== undefined) {
        return { price: Number(res.customPrices[stockItem.productId]), label: 'Tarif spécial' };
      }
      if (stockItem.restaurantPrice !== undefined && stockItem.restaurantPrice !== null && stockItem.restaurantPrice > 0) {
        return { price: Number(stockItem.restaurantPrice), label: 'Tarif Restaurant' };
      }
      return { price: Number(stockItem.retailPrice) || 0, label: 'Détail (secours)' };
    }
    return { price: Number(stockItem.retailPrice) || 0, label: 'Tarif Détail' };
  },

  onRestaurantSelected() {
    this.repriceCart();
    this.renderPOSProducts();
  },

  async repriceCart() {
    const today = todayISO();
    const stock = (await DB.getAll('daily_stock')).filter((s) => s.date === today);
    const map = new Map(stock.map((s) => [s.productId, s]));
    for (const item of this.state.cart) {
      const st = map.get(item.productId);
      if (st) item.price = this.getApplicablePrice(st).price;
    }
    const badge = document.getElementById('activePriceMode');
    badge.textContent = this.state.saleType === 'restaurant' ? 'Tarif Restaurant' : 'Tarif Détail';
    this.renderCart();
  },

  // ---------- TABLEAU DE BORD ----------
  async renderDashboard() {
    const today = todayISO();
    const [sales, expenses, stock, payments] = await Promise.all([
      DB.getAll('sales'), DB.getAll('expenses'), DB.getAll('daily_stock'), DB.getAll('payments')
    ]);
    // Exclut strictement les ventes annulées
    const validToday = sales.filter((s) => s.date === today && s.deliveryStatus !== 'Annulée' && s.status !== 'Annulée');
    const sumTotal = (arr) => arr.reduce((a, b) => a + (Number(b.total) || 0), 0);

    document.getElementById('kpiTotalSales').textContent = fmtDA(sumTotal(validToday));
    document.getElementById('kpiOrderCount').textContent = validToday.length;
    document.getElementById('kpiWalkIn').textContent = fmtDA(sumTotal(validToday.filter((s) => s.type === 'walkin')));
    document.getElementById('kpiDelivery').textContent = fmtDA(sumTotal(validToday.filter((s) => s.type === 'delivery')));
    document.getElementById('kpiRestaurant').textContent = fmtDA(sumTotal(validToday.filter((s) => s.type === 'restaurant')));

    // Cash encaissé réel = ventes comptoir/livraison payées + paiements restaurants du jour
    const cashDirect = validToday
      .filter((s) => s.type !== 'restaurant' && s.paymentStatus === 'Payé')
      .reduce((a, b) => a + Number(b.total || 0), 0);
    const cashRes = payments.filter((p) => p.date === today).reduce((a, b) => a + Number(b.amount || 0), 0);
    document.getElementById('kpiCashReceived').textContent = fmtDA(cashDirect + cashRes);

    const tExp = expenses.filter((e) => e.date === today).reduce((a, b) => a + Number(b.amount || 0), 0);
    document.getElementById('kpiExpenses').textContent = fmtDA(tExp);

    let debt = 0;
    for (const r of this.state.restaurants) {
      const rSales = sales
        .filter((s) => s.restaurantId === r.id && s.deliveryStatus !== 'Annulée' && s.status !== 'Annulée')
        .reduce((a, b) => a + Number(b.total || 0), 0);
      const rPaid = payments.filter((p) => p.restaurantId === r.id).reduce((a, b) => a + Number(b.amount || 0), 0);
      debt += Math.max(0, rSales - rPaid);
    }
    document.getElementById('kpiOutstanding').textContent = fmtDA(debt);

    const tStock = stock.filter((s) => s.date === today);
    const thresh = Number(this.state.storeInfo.lowStockThreshold || 3);
    const wrap = document.getElementById('dashboardStockTable');
    if (!tStock.length) {
      wrap.innerHTML = '<p class="muted">Aucune session de stock pour aujourd’hui. Allez dans Stock du jour.</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Produit</th><th>Restant</th><th>Détail</th><th>Restaurant</th><th>Statut</th></tr></thead><tbody>
      ${tStock.map((p) => {
        const cls = p.remainingQty <= 0 ? 'bad' : p.remainingQty <= thresh ? 'warn' : 'ok';
        const lbl = p.remainingQty <= 0 ? 'Rupture' : p.remainingQty <= thresh ? 'Faible' : 'OK';
        return `<tr><td><strong>${p.productName}</strong></td><td>${p.remainingQty} ${p.unit}</td><td>${fmtDA(p.retailPrice)}</td><td>${fmtDA(p.restaurantPrice)}</td><td><span class="pill ${cls}">${lbl}</span></td></tr>`;
      }).join('')}
    </tbody></table>`;
  },

  // ---------- CATALOGUE PERMANENT ----------
  async saveCatalogProduct(e) {
    e.preventDefault();
    const id = document.getElementById('catId').value || 'cat_' + Date.now();
    await DB.put('catalog', {
      id,
      name: document.getElementById('catName').value.trim(),
      category: document.getElementById('catCategory').value.trim() || 'Poisson',
      unit: document.getElementById('catUnit').value,
      defaultRetailPrice: Number(document.getElementById('catRetail').value),
      defaultRestaurantPrice: Number(document.getElementById('catRestaurant').value),
      defaultPurchasePrice: document.getElementById('catCost').value === '' ? null : Number(document.getElementById('catCost').value),
      active: true
    });
    document.getElementById('catalogForm').reset();
    document.getElementById('catId').value = '';
    await this.refreshAll();
  },

  async editCatalogProduct(id) {
    const p = await DB.get('catalog', id);
    if (!p) return;
    document.getElementById('catId').value = p.id;
    document.getElementById('catName').value = p.name;
    document.getElementById('catCategory').value = p.category || '';
    document.getElementById('catUnit').value = p.unit;
    document.getElementById('catRetail').value = p.defaultRetailPrice;
    document.getElementById('catRestaurant').value = p.defaultRestaurantPrice;
    document.getElementById('catCost').value = p.defaultPurchasePrice ?? '';
  },

  async toggleArchiveCatalog(id) {
    const p = await DB.get('catalog', id);
    if (!p) return;
    p.active = !p.active;
    await DB.put('catalog', p);
    await this.refreshAll();
  },

  async renderCatalog() {
    const q = (document.getElementById('catSearch')?.value || '').toLowerCase();
    const list = (await DB.getAll('catalog')).filter((p) => p.name.toLowerCase().includes(q));
    document.getElementById('catalogTableWrap').innerHTML = `<table><thead><tr><th>Produit</th><th>Catégorie</th><th>Détail</th><th>Restaurant</th><th>Statut</th><th>Actions</th></tr></thead><tbody>
      ${list.map((p) => `<tr>
        <td><strong>${p.name}</strong></td>
        <td>${p.category}</td>
        <td>${fmtDA(p.defaultRetailPrice)}/${p.unit}</td>
        <td>${fmtDA(p.defaultRestaurantPrice)}/${p.unit}</td>
        <td><span class="pill ${p.active ? 'ok' : 'bad'}">${p.active ? 'Actif' : 'Archivé'}</span></td>
        <td>
          <button class="btn sm" onclick="App.editCatalogProduct('${p.id}')">Modifier</button>
          <button class="btn sm" onclick="App.toggleArchiveCatalog('${p.id}')">${p.active ? 'Archiver' : 'Activer'}</button>
        </td>
      </tr>`).join('') || '<tr><td colspan="6">Aucun produit dans le catalogue.</td></tr>'}
    </tbody></table>`;
  },

  // ---------- STOCK DU JOUR ----------
  async loadCatalogIntoStock() {
    const date = document.getElementById('stockDate').value || todayISO();
    const cats = (await DB.getAll('catalog')).filter((c) => c.active);
    if (!cats.length) return alert('Ajoutez d’abord des produits dans le Catalogue.');
    for (const c of cats) {
      const id = `${date}__${c.id}`;
      const exists = await DB.get('daily_stock', id);
      if (!exists) {
        await DB.put('daily_stock', {
          id, date, productId: c.id, productName: c.name, category: c.category, unit: c.unit,
          initialQty: 0, adjustedQty: 0, soldQty: 0, remainingQty: 0,
          retailPrice: c.defaultRetailPrice, restaurantPrice: c.defaultRestaurantPrice, purchasePrice: c.defaultPurchasePrice
        });
      }
    }
    await this.refreshAll();
  },

  async copyYesterdayStock() {
    const targetDate = document.getElementById('stockDate').value || todayISO();
    const yest = yesterdayISO();
    const prev = (await DB.getAll('daily_stock')).filter((s) => s.date === yest);
    if (!prev.length) return alert(`Aucun stock trouvé pour le ${yest}.`);
    for (const p of prev) {
      const id = `${targetDate}__${p.productId}`;
      const exists = await DB.get('daily_stock', id);
      if (!exists) {
        await DB.put('daily_stock', {
          id, date: targetDate, productId: p.productId, productName: p.productName,
          category: p.category, unit: p.unit,
          initialQty: p.remainingQty, adjustedQty: 0, soldQty: 0, remainingQty: p.remainingQty,
          retailPrice: p.retailPrice, restaurantPrice: p.restaurantPrice, purchasePrice: p.purchasePrice
        });
      }
    }
    alert('Produits et prix copiés sans doublon. Vérifiez les quantités physiques.');
    await this.refreshAll();
  },

  async updateStockField(id, field, val) {
    const st = await DB.get('daily_stock', id);
    if (!st) return;
    st[field] = val === '' ? null : Number(val);
    st.remainingQty = +((Number(st.initialQty) || 0) + (Number(st.adjustedQty) || 0) - (Number(st.soldQty) || 0)).toFixed(2);
    await DB.put('daily_stock', st);
    await this.refreshAll();
  },

  async renderStock() {
    const date = document.getElementById('stockDate').value || todayISO();
    const list = (await DB.getAll('daily_stock')).filter((s) => s.date === date);
    const wrap = document.getElementById('stockTableWrap');
    if (!list.length) {
      wrap.innerHTML = '<p class="muted">Aucune session de stock pour cette date. Cliquez sur "Charger le catalogue" ou "Copier la veille".</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Produit</th><th>Qté initiale</th><th>Vendu</th><th>Restant</th><th>Prix Détail</th><th>Prix Resto</th><th>Prix Achat</th></tr></thead><tbody>
      ${list.map((s) => `<tr>
        <td><strong>${s.productName}</strong> (${s.unit})</td>
        <td><input type="number" step="0.1" value="${s.initialQty}" class="input-xs" onchange="App.updateStockField('${s.id}','initialQty',this.value)" /></td>
        <td>${s.soldQty}</td>
        <td><strong>${s.remainingQty} ${s.unit}</strong></td>
        <td><input type="number" step="10" value="${s.retailPrice}" class="input-xs" onchange="App.updateStockField('${s.id}','retailPrice',this.value)" /></td>
        <td><input type="number" step="10" value="${s.restaurantPrice}" class="input-xs" onchange="App.updateStockField('${s.id}','restaurantPrice',this.value)" /></td>
        <td><input type="number" step="10" value="${s.purchasePrice ?? ''}" class="input-xs" onchange="App.updateStockField('${s.id}','purchasePrice',this.value)" /></td>
      </tr>`).join('')}
    </tbody></table>`;
  },

  // ---------- POS ----------
  async renderPOSProducts() {
    const today = todayISO();
    const q = (document.getElementById('posSearch')?.value || '').toLowerCase();
    const stock = (await DB.getAll('daily_stock')).filter((s) => s.date === today);
    const cats = ['ALL', ...new Set(stock.map((s) => s.category || 'Poisson'))];
    document.getElementById('posCategoryChips').innerHTML = cats.map((c) =>
      `<button class="chip ${this.state.selectedCategory === c ? 'active' : ''}" onclick="App.setPOSCat('${c}')">${c === 'ALL' ? 'Tous' : c}</button>`
    ).join('');

    const filtered = stock.filter((s) =>
      (this.state.selectedCategory === 'ALL' || (s.category || 'Poisson') === this.state.selectedCategory) &&
      s.productName.toLowerCase().includes(q)
    );
    const thresh = Number(this.state.storeInfo.lowStockThreshold || 3);
    const grid = document.getElementById('posProductGrid');
    if (!filtered.length) {
      grid.innerHTML = '<p class="muted">Aucun produit en stock aujourd’hui.</p>';
      return;
    }
    grid.innerHTML = filtered.map((s) => {
      const pInfo = this.getApplicablePrice(s);
      const cls = s.remainingQty <= 0 ? 'out' : s.remainingQty <= thresh ? 'low' : '';
      return `<div class="prod-card ${cls}" onclick="App.addToCart('${s.id}')">
        <strong>${s.productName}</strong>
        <span class="price">${fmtDA(pInfo.price)} / ${s.unit}</span>
        <span class="muted">Dispo : ${s.remainingQty} ${s.unit}</span>
      </div>`;
    }).join('');
  },

  setPOSCat(c) {
    this.state.selectedCategory = c;
    this.renderPOSProducts();
  },

  async addToCart(stockId) {
    const st = await DB.get('daily_stock', stockId);
    if (!st) return;
    const pInfo = this.getApplicablePrice(st);
    const existing = this.state.cart.find((i) => i.stockId === st.id);
    if (existing) existing.qty = +(existing.qty + 1).toFixed(2);
    else {
      this.state.cart.push({
        stockId: st.id, productId: st.productId, name: st.productName, unit: st.unit,
        price: pInfo.price, cost: st.purchasePrice, qty: 1
      });
    }
    this.renderCart();
  },

  updateCartQty(idx, val) {
    this.state.cart[idx].qty = Math.max(0.1, Number(val) || 0.1);
    this.renderCart();
  },
  removeCartItem(idx) {
    this.state.cart.splice(idx, 1);
    this.renderCart();
  },
  clearCart() {
    this.state.cart = [];
    document.getElementById('cartDiscount').value = 0;
    this.renderCart();
  },

  renderCart() {
    const box = document.getElementById('cartItems');
    box.innerHTML = this.state.cart.length ? this.state.cart.map((i, idx) => `
      <div class="cart-item">
        <div><strong>${i.name}</strong><div class="muted">${fmtDA(i.price)}/${i.unit}</div></div>
        <input type="number" step="0.1" min="0.1" value="${i.qty}" onchange="App.updateCartQty(${idx},this.value)" />
        <strong>${fmtDA(i.qty * i.price)}</strong>
        <button class="btn sm danger" onclick="App.removeCartItem(${idx})">×</button>
      </div>
    `).join('') : '<p class="muted">Sélectionnez un produit.</p>';

    const subtotal = this.state.cart.reduce((a, i) => a + i.qty * i.price, 0);
    const discount = Math.max(0, Number(document.getElementById('cartDiscount').value) || 0);
    const fee = this.state.saleType === 'delivery' ? Math.max(0, Number(document.getElementById('delFeeOverride').value) || 0) : 0;
    const total = Math.max(0, subtotal - discount + fee);

    document.getElementById('cartSubtotal').textContent = fmtDA(subtotal);
    document.getElementById('cartDeliveryFee').textContent = fmtDA(fee);
    document.getElementById('cartDeliveryRow').classList.toggle('hidden', this.state.saleType !== 'delivery');
    document.getElementById('cartTotal').textContent = fmtDA(total);
  },

  async completeSale() {
    if (this.state.isSubmitting) return;
    if (!this.state.cart.length) return alert('Le panier est vide.');

    const type = this.state.saleType;
    let delivery = null, restaurantId = null, restaurantName = null;

    if (type === 'delivery') {
      const name = document.getElementById('delName').value.trim();
      const phone = document.getElementById('delPhone').value.trim();
      const commune = document.getElementById('delCommune').value;
      if (!name || !phone || !commune) return alert('Nom, téléphone et commune (Alger) sont obligatoires.');
      delivery = { name, phone, commune, notes: document.getElementById('delNotes').value.trim() };
    }
    if (type === 'restaurant') {
      restaurantId = document.getElementById('posRestaurantSelect').value;
      if (!restaurantId) return alert('Sélectionnez un restaurant.');
      const r = this.state.restaurants.find((x) => x.id === restaurantId);
      restaurantName = r ? r.name : '';
    }

    const subtotal = this.state.cart.reduce((a, i) => a + i.qty * i.price, 0);
    const discount = Math.max(0, Number(document.getElementById('cartDiscount').value) || 0);
    const deliveryFee = type === 'delivery' ? Math.max(0, Number(document.getElementById('delFeeOverride').value) || 0) : 0;
    const total = Math.max(0, subtotal - discount + deliveryFee);

    this.state.isSubmitting = true;
    try {
      const orderNumber = await DB.nextOrderNumber();
      const now = new Date();
      const sale = {
        id: 'sal_' + Date.now(),
        orderNumber,
        date: todayISO(),
        time: now.toTimeString().slice(0, 5),
        createdAt: now.toISOString(),
        type,
        items: this.state.cart.map((i) => ({ ...i, lineTotal: i.qty * i.price })),
        subtotal, discount, deliveryFee, total,
        paymentStatus: document.getElementById('posPaymentStatus').value,
        deliveryStatus: type === 'delivery' ? 'En attente' : null,
        status: 'Validée',
        delivery, restaurantId, restaurantName
      };
      await DB.put('sales', sale);

      // Déduction stock journalier
      for (const i of sale.items) {
        const st = await DB.get('daily_stock', i.stockId);
        if (st) {
          st.soldQty = +(Number(st.soldQty || 0) + Number(i.qty)).toFixed(2);
          st.remainingQty = +((Number(st.initialQty) || 0) + (Number(st.adjustedQty) || 0) - st.soldQty).toFixed(2);
          await DB.put('daily_stock', st);
        }
      }

      if (type === 'restaurant') {
        const paidNow = Number(document.getElementById('resPaidNow').value) || 0;
        if (paidNow > 0) {
          await DB.put('payments', {
            id: 'pay_' + Date.now(), restaurantId, date: sale.date, amount: paidNow,
            note: `Acompte sur ${orderNumber}`
          });
        }
      }

      await DB.logAudit('SALE_CREATED', `${orderNumber} ${fmtDA(total)}`);
      this.clearCart();
      document.getElementById('delName').value = '';
      document.getElementById('delPhone').value = '';
      document.getElementById('delNotes').value = '';
      document.getElementById('resPaidNow').value = 0;

      await this.refreshAll();
      if (type === 'delivery') this.printReceipt(sale.id, '80mm');
      else alert(`Vente enregistrée : ${orderNumber} — ${fmtDA(total)}`);
    } finally {
      this.state.isSubmitting = false;
    }
  },

  // ---------- LIVRAISONS & ANNULATION PROPRE (FIX CRITIQUE) ----------
  async renderDeliveries() {
    const filter = document.getElementById('deliveryStatusFilter').value;
    const list = (await DB.getAll('sales'))
      .filter((s) => s.type === 'delivery')
      .filter((s) => {
        if (filter === 'ALL') return true;
        if (filter === 'ACTIVE') return s.deliveryStatus !== 'Annulée' && s.deliveryStatus !== 'Livrée';
        return s.deliveryStatus === filter;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const wrap = document.getElementById('deliveriesTableWrap');
    if (!list.length) {
      wrap.innerHTML = '<p class="muted">Aucune livraison dans cette vue.</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Réf.</th><th>Client</th><th>Commune</th><th>Total</th><th>Statut</th><th>Actions</th></tr></thead><tbody>
      ${list.map((s) => `<tr>
        <td><strong>${s.orderNumber}</strong><div class="muted">${s.date} ${s.time}</div></td>
        <td>${s.delivery.name}<div class="muted">${s.delivery.phone}</div></td>
        <td><strong>${s.delivery.commune}</strong></td>
        <td><strong>${fmtDA(s.total)}</strong></td>
        <td>
          ${s.deliveryStatus === 'Annulée'
            ? `<span class="pill bad">Annulée</span>`
            : `<select onchange="App.changeDeliveryStatus('${s.id}', this.value)">
                ${['En attente', 'Confirmée', 'En préparation', 'En livraison', 'Livrée', 'Annulée'].map((st) =>
                  `<option value="${st}" ${s.deliveryStatus === st ? 'selected' : ''}>${st}</option>`
                ).join('')}
              </select>`}
        </td>
        <td>
          <button class="btn sm" onclick="App.printReceipt('${s.id}','80mm')">80mm</button>
          <button class="btn sm" onclick="App.printReceipt('${s.id}','a4')">A4</button>
          ${s.deliveryStatus !== 'Annulée' ? `<button class="btn sm danger" onclick="App.cancelOrder('${s.id}')">Annuler</button>` : ''}
        </td>
      </tr>`).join('')}
    </tbody></table>`;
  },

  async changeDeliveryStatus(id, status) {
    if (status === 'Annulée') return this.cancelOrder(id);
    const s = await DB.get('sales', id);
    if (!s || s.deliveryStatus === 'Annulée') return;
    s.deliveryStatus = status;
    await DB.put('sales', s);
    await DB.logAudit('DELIVERY_STATUS', `${s.orderNumber} -> ${status}`);
    await this.refreshAll();
  },

  async cancelOrder(id) {
    const s = await DB.get('sales', id);
    if (!s || s.status === 'Annulée' || s.deliveryStatus === 'Annulée') return;
    const reason = prompt(`Motif d'annulation pour ${s.orderNumber} :`, 'Annulation client');
    if (reason === null) return;

    s.status = 'Annulée';
    if (s.type === 'delivery') s.deliveryStatus = 'Annulée';
    s.cancelledAt = new Date().toISOString();
    s.cancelReason = reason.trim() || 'Non précisé';
    await DB.put('sales', s);

    // Restaure le stock vendu
    for (const i of s.items) {
      if (!i.stockId) continue;
      const st = await DB.get('daily_stock', i.stockId);
      if (st) {
        st.soldQty = Math.max(0, +(Number(st.soldQty || 0) - Number(i.qty)).toFixed(2));
        st.remainingQty = +((Number(st.initialQty) || 0) + (Number(st.adjustedQty) || 0) - st.soldQty).toFixed(2);
        await DB.put('daily_stock', st);
      }
    }
    await DB.logAudit('ORDER_CANCELLED', `${s.orderNumber} (${s.cancelReason})`);
    await this.refreshAll();
  },

  async printReceipt(saleId, format = '80mm') {
    const s = await DB.get('sales', saleId);
    if (!s) return;
    document.getElementById('printArea').innerHTML = `
      <div class="${format === '80mm' ? 'receipt-80mm' : 'receipt-a4'}">
        <div class="r-center">
          <div class="r-big">FISHER FISH</div>
          <div>Poissonnerie et traiteur</div>
          <div>Tél : ${this.state.storeInfo.phone}</div>
        </div>
        <div class="r-line"></div>
        <div><strong>Réf :</strong> ${s.orderNumber}</div>
        <div><strong>Date :</strong> ${s.date} ${s.time}</div>
        ${s.delivery ? `
          <div><strong>Client :</strong> ${s.delivery.name}</div>
          <div class="r-big">Tél : ${s.delivery.phone}</div>
          <div class="r-big">Commune : ${s.delivery.commune}</div>
          ${s.delivery.notes ? `<div>Note : ${s.delivery.notes}</div>` : ''}
        ` : ''}
        ${s.restaurantName ? `<div><strong>Restaurant :</strong> ${s.restaurantName}</div>` : ''}
        <div class="r-line"></div>
        ${s.items.map((i) => `<div>${i.name} — ${i.qty} ${i.unit} × ${fmtDA(i.price)} = <strong>${fmtDA(i.lineTotal)}</strong></div>`).join('')}
        <div class="r-line"></div>
        ${s.discount ? `<div>Remise : -${fmtDA(s.discount)}</div>` : ''}
        ${s.deliveryFee ? `<div>Livraison : ${fmtDA(s.deliveryFee)}</div>` : ''}
        <div class="r-big">TOTAL : ${fmtDA(s.total)}</div>
        <div>Paiement : ${s.paymentStatus}</div>
        <div class="r-line"></div>
        <div class="r-center">Merci de votre confiance !</div>
      </div>
    `;
    setTimeout(() => window.print(), 150);
  },

  // ---------- RESTAURANTS ----------
  async saveRestaurant(e) {
    e.preventDefault();
    const id = document.getElementById('resId').value || 'res_' + Date.now();
    const prev = await DB.get('restaurants', id);
    await DB.put('restaurants', {
      id,
      name: document.getElementById('resName').value.trim(),
      contact: document.getElementById('resContact').value.trim(),
      phone: document.getElementById('resPhone').value.trim(),
      address: document.getElementById('resAddress').value.trim(),
      notes: document.getElementById('resNotes').value.trim(),
      customPrices: prev?.customPrices || {}
    });
    document.getElementById('restaurantForm').reset();
    document.getElementById('resId').value = '';
    await this.refreshAll();
  },

  async renderRestaurants() {
    const [sales, payments] = await Promise.all([DB.getAll('sales'), DB.getAll('payments')]);
    document.getElementById('posRestaurantSelect').innerHTML =
      `<option value="">-- Choisir restaurant --</option>` +
      this.state.restaurants.map((r) => `<option value="${r.id}">${r.name}</option>`).join('');

    document.getElementById('restaurantsTableWrap').innerHTML = `<table><thead><tr><th>Restaurant</th><th>Téléphone</th><th>Achats</th><th>Payé</th><th>Reste dû</th><th>Actions</th></tr></thead><tbody>
      ${this.state.restaurants.map((r) => {
        const bought = sales.filter((s) => s.restaurantId === r.id && s.status !== 'Annulée' && s.deliveryStatus !== 'Annulée').reduce((a, b) => a + Number(b.total || 0), 0);
        const paid = payments.filter((p) => p.restaurantId === r.id).reduce((a, b) => a + Number(b.amount || 0), 0);
        return `<tr><td><strong>${r.name}</strong></td><td>${r.phone}</td><td>${fmtDA(bought)}</td><td>${fmtDA(paid)}</td><td><strong>${fmtDA(Math.max(0, bought - paid))}</strong></td>
          <td><button class="btn sm" onclick="App.openRestaurantAccount('${r.id}')">Compte / Tarifs</button></td></tr>`;
      }).join('') || '<tr><td colspan="6">Aucun restaurant.</td></tr>'}
    </tbody></table>`;
  },

  async openRestaurantAccount(id) {
    const r = await DB.get('restaurants', id);
    const [sales, payments, catalog] = await Promise.all([DB.getAll('sales'), DB.getAll('payments'), DB.getAll('catalog')]);
    const bought = sales.filter((s) => s.restaurantId === id && s.status !== 'Annulée').reduce((a, b) => a + Number(b.total || 0), 0);
    const paid = payments.filter((p) => p.restaurantId === id).reduce((a, b) => a + Number(b.amount || 0), 0);

    const panel = document.getElementById('restaurantAccountPanel');
    panel.classList.remove('hidden');
    panel.innerHTML = `
      <div class="panel-header"><h3>${r.name}</h3><strong>Reste dû : ${fmtDA(Math.max(0, bought - paid))}</strong></div>
      <form class="form-grid" onsubmit="App.addRestaurantPayment(event,'${r.id}')">
        <input type="number" id="payAmt" placeholder="Paiement reçu (DA)" min="1" required />
        <input type="text" id="payNote" placeholder="Note (espèces, chèque...)" />
        <button type="submit" class="btn primary">Enregistrer paiement</button>
      </form>
      <h4 style="margin:10px 0 6px;">Tarifs personnalisés (priorité sur prix restaurant défaut)</h4>
      <form class="form-grid" onsubmit="App.saveCustomPrice(event,'${r.id}')">
        <select id="cpProduct">${catalog.filter((c) => c.active).map((c) => `<option value="${c.id}">${c.name}</option>`).join('')}</select>
        <input type="number" id="cpPrice" placeholder="Prix spécial (DA)" min="1" required />
        <button type="submit" class="btn">Définir prix spécial</button>
      </form>
    `;
  },

  async saveCustomPrice(e, resId) {
    e.preventDefault();
    const r = await DB.get('restaurants', resId);
    r.customPrices = r.customPrices || {};
    r.customPrices[document.getElementById('cpProduct').value] = Number(document.getElementById('cpPrice').value);
    await DB.put('restaurants', r);
    await this.refreshAll();
    alert('Tarif spécial enregistré pour ce restaurant.');
  },

  async addRestaurantPayment(e, resId) {
    e.preventDefault();
    await DB.put('payments', {
      id: 'pay_' + Date.now(), restaurantId: resId, date: todayISO(),
      amount: Number(document.getElementById('payAmt').value),
      note: document.getElementById('payNote').value.trim()
    });
    await this.refreshAll();
    await this.openRestaurantAccount(resId);
  },

  // ---------- HISTORIQUE ----------
  async renderHistory() {
    const d = document.getElementById('histDate').value;
    const t = document.getElementById('histType').value;
    const st = document.getElementById('histStatus').value;
    const q = document.getElementById('histSearch').value.toLowerCase();

    const list = (await DB.getAll('sales')).filter((s) => {
      if (d && s.date !== d) return false;
      if (t && s.type !== t) return false;
      if (st === 'ACTIVE' && (s.status === 'Annulée' || s.deliveryStatus === 'Annulée')) return false;
      if (st === 'Annulée' && s.status !== 'Annulée' && s.deliveryStatus !== 'Annulée') return false;
      if (q) {
        const hay = `${s.orderNumber} ${s.delivery?.name || ''} ${s.delivery?.commune || ''} ${s.restaurantName || ''} ${s.items.map((i) => i.name).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    document.getElementById('historyTableWrap').innerHTML = `<table><thead><tr><th>Réf.</th><th>Date</th><th>Type</th><th>Client</th><th>Total</th><th>Statut</th><th>Actions</th></tr></thead><tbody>
      ${list.map((s) => {
        const cancelled = s.status === 'Annulée' || s.deliveryStatus === 'Annulée';
        return `<tr>
          <td><strong>${s.orderNumber}</strong></td><td>${s.date} ${s.time}</td><td>${s.type}</td>
          <td>${s.delivery?.name || s.restaurantName || 'Comptoir'}</td>
          <td><strong>${fmtDA(s.total)}</strong></td>
          <td><span class="pill ${cancelled ? 'bad' : 'ok'}">${cancelled ? 'Annulée' : (s.deliveryStatus || 'Validée')}</span></td>
          <td>
            <button class="btn sm" onclick="App.printReceipt('${s.id}','80mm')">Imprimer</button>
            ${!cancelled ? `<button class="btn sm danger" onclick="App.cancelOrder('${s.id}')">Annuler</button>` : ''}
          </td>
        </tr>`;
      }).join('') || '<tr><td colspan="7">Aucune vente trouvée.</td></tr>'}
    </tbody></table>`;
  },

  // ---------- DÉPENSES ----------
  async saveExpense(e) {
    e.preventDefault();
    await DB.put('expenses', {
      id: 'exp_' + Date.now(), desc: document.getElementById('expDesc').value.trim(),
      amount: Number(document.getElementById('expAmount').value),
      date: document.getElementById('expDate').value,
      category: document.getElementById('expCat').value,
      notes: document.getElementById('expNotes').value.trim()
    });
    document.getElementById('expenseForm').reset();
    document.getElementById('expDate').value = todayISO();
    await this.refreshAll();
  },
  async renderExpenses() {
    const list = (await DB.getAll('expenses')).sort((a, b) => b.date.localeCompare(a.date));
    document.getElementById('expensesTableWrap').innerHTML = `<table><thead><tr><th>Date</th><th>Description</th><th>Catégorie</th><th>Montant</th></tr></thead><tbody>
      ${list.map((e) => `<tr><td>${e.date}</td><td>${e.desc}</td><td>${e.category}</td><td><strong>${fmtDA(e.amount)}</strong></td></tr>`).join('') || '<tr><td colspan="4">Aucune dépense.</td></tr>'}
    </tbody></table>`;
  },

  // ---------- RAPPORTS ----------
  async renderReports() {
    const from = document.getElementById('repFrom').value || todayISO();
    const to = document.getElementById('repTo').value || todayISO();
    const [sales, expenses, payments] = await Promise.all([DB.getAll('sales'), DB.getAll('expenses'), DB.getAll('payments')]);
    const valid = sales.filter((s) => s.date >= from && s.date <= to && s.status !== 'Annulée' && s.deliveryStatus !== 'Annulée');
    const cancelled = sales.filter((s) => s.date >= from && s.date <= to && (s.status === 'Annulée' || s.deliveryStatus === 'Annulée'));
    const exp = expenses.filter((e) => e.date >= from && e.date <= to).reduce((a, b) => a + Number(b.amount || 0), 0);

    const rev = valid.reduce((a, b) => a + Number(b.total || 0), 0);
    const delFees = valid.filter((s) => s.type === 'delivery').reduce((a, b) => a + Number(b.deliveryFee || 0), 0);
    const cash = valid.filter((s) => s.type !== 'restaurant' && s.paymentStatus === 'Payé').reduce((a, b) => a + Number(b.total || 0), 0)
      + payments.filter((p) => p.date >= from && p.date <= to).reduce((a, b) => a + Number(b.amount || 0), 0);

    let cost = 0, missing = 0;
    for (const s of valid) for (const i of s.items) {
      if (i.cost !== null && i.cost !== undefined) cost += Number(i.cost) * Number(i.qty);
      else missing++;
    }
    const profit = missing === 0 ? fmtDA(rev - cost) : `Incomplet (${missing} ligne(s) sans prix d'achat)`;

    document.getElementById('reportContent').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><span>CA Validé</span><strong>${fmtDA(rev)}</strong></div>
        <div class="kpi-card ok"><span>Cash encaissé</span><strong>${fmtDA(cash)}</strong></div>
        <div class="kpi-card"><span>Frais livraison gagnés</span><strong>${fmtDA(delFees)}</strong></div>
        <div class="kpi-card"><span>Dépenses</span><strong>${fmtDA(exp)}</strong></div>
        <div class="kpi-card"><span>Marge brute</span><strong>${profit}</strong></div>
        <div class="kpi-card warning"><span>Annulées (exclues)</span><strong>${cancelled.length}</strong></div>
      </div>
    `;
  },

  printReport() {
    document.getElementById('printArea').innerHTML = `<div class="receipt-a4"><h2>FISHER FISH — Rapport (${document.getElementById('repFrom').value} au ${document.getElementById('repTo').value})</h2>${document.getElementById('reportContent').innerHTML}</div>`;
    setTimeout(() => window.print(), 150);
  },

  downloadCSV(name, rows) {
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = name; a.click();
  },
  async exportSalesCSV() {
    const sales = await DB.getAll('sales');
    this.downloadCSV('fisher-fish-ventes.csv', [
      ['Ref', 'Date', 'Type', 'Commune', 'Total DA', 'Statut', 'Paiement'],
      ...sales.map((s) => [s.orderNumber, s.date, s.type, s.delivery?.commune || '', s.total, s.deliveryStatus || s.status, s.paymentStatus])
    ]);
  },
  async exportStockCSV() {
    const st = await DB.getAll('daily_stock');
    this.downloadCSV('fisher-fish-stock.csv', [
      ['Date', 'Produit', 'Initial', 'Vendu', 'Restant', 'Prix Detail', 'Prix Restaurant'],
      ...st.map((s) => [s.date, s.productName, s.initialQty, s.soldQty, s.remainingQty, s.retailPrice, s.restaurantPrice])
    ]);
  },

  // ---------- PARAMÈTRES & 57 COMMUNES ----------
  renderCommunesSelect() {
    const enabled = this.state.communes.filter((c) => c.enabled !== false);
    document.getElementById('delCommune').innerHTML =
      `<option value="">-- Commune d'Alger (57) --</option>` +
      enabled.map((c) => `<option value="${c.name}">${c.name} (${fmtDA(c.fee)})</option>`).join('');
  },

  renderCommunesTable() {
    const q = (document.getElementById('communeSearch')?.value || '').toLowerCase();
    const rows = this.state.communes.map((c, idx) => ({ ...c, idx })).filter((c) => c.name.toLowerCase().includes(q));
    document.getElementById('communesTableWrap').innerHTML = `<table><thead><tr><th>Commune</th><th>Tarif (DA)</th><th>Active</th></tr></thead><tbody>
      ${rows.map((c) => `<tr>
        <td>${c.name}</td>
        <td><input type="number" step="50" min="0" value="${c.fee}" class="input-xs" onchange="App.updateCommune(${c.idx},'fee',this.value)" /></td>
        <td><input type="checkbox" ${c.enabled !== false ? 'checked' : ''} style="width:20px;height:20px;" onchange="App.updateCommune(${c.idx},'enabled',this.checked)" /></td>
      </tr>`).join('')}
    </tbody></table>`;
  },

  async updateCommune(idx, field, val) {
    this.state.communes[idx][field] = field === 'fee' ? Number(val) : Boolean(val);
    await DB.put('settings', { key: 'communes', value: this.state.communes });
    this.renderCommunesSelect();
  },

  async applyBulkCommuneFee() {
    const fee = Number(document.getElementById('bulkFeeInput').value);
    if (!fee || fee < 0) return alert('Entrez un tarif valide.');
    const q = (document.getElementById('communeSearch')?.value || '').toLowerCase();
    this.state.communes.forEach((c) => { if (c.name.toLowerCase().includes(q)) c.fee = fee; });
    await DB.put('settings', { key: 'communes', value: this.state.communes });
    this.renderCommunesSelect();
    this.renderCommunesTable();
  },

  async saveStoreSettings(e) {
    e.preventDefault();
    this.state.storeInfo.phone = document.getElementById('setPhone').value.trim() || '0553105870';
    this.state.storeInfo.lowStockThreshold = Number(document.getElementById('setLowStock').value) || 3;
    this.state.storeInfo.defaultDeliveryFee = Number(document.getElementById('setDefaultFee').value) || 400;
    await DB.put('settings', { key: 'storeInfo', value: this.state.storeInfo });
    alert('Paramètres enregistrés.');
    await this.refreshAll();
  },

  async backupJSON() {
    const dump = await DB.exportJSON();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' }));
    a.download = `fisher-fish-backup-${todayISO()}.json`; a.click();
    await this.loadSettings();
  },

  async restoreJSON(e) {
    const file = e.target.files[0];
    if (!file || !confirm('Restaurer cette sauvegarde remplacera les données actuelles. Continuer ?')) return;
    await DB.importJSON(JSON.parse(await file.text()));
    await this.loadSettings();
    await this.refreshAll();
    alert('Sauvegarde restaurée avec succès.');
  },

  // ---------- STORY INSTAGRAM 1080×1920 (REDESIGN COMMERCIAL) ----------
  async loadStoryProducts() {
    const today = todayISO();
    const list = (await DB.getAll('daily_stock')).filter((s) => s.date === today && s.remainingQty > 0);
    document.getElementById('storyProductList').innerHTML = list.length ? list.map((s) => `
      <label class="check-item">
        <input type="checkbox" checked data-name="${s.productName}" data-price="${s.retailPrice}" data-unit="${s.unit}" onchange="App.generateStory()" />
        <span><strong>${s.productName}</strong> — ${fmtDA(s.retailPrice)}/${s.unit}</span>
      </label>
    `).join('') : '<p class="muted">Aucun produit disponible aujourd’hui.</p>';
    this.generateStory();
  },

  generateStory() {
    const canvas = document.getElementById('storyCanvas');
    const ctx = canvas.getContext('2d');
    const tpl = document.getElementById('storyTemplate').value;

    const themes = {
      editorial: { bg: '#07111e', bg2: '#0f253d', text: '#ffffff', accent: '#38bdf8', gold: '#c9a24b', muted: '#94a3b8' },
      fresh: { bg: '#0c2340', bg2: '#1d4e89', text: '#ffffff', accent: '#7dd3fc', gold: '#fde68a', muted: '#cbd5e1' },
      minimal: { bg: '#f8fafc', bg2: '#e2e8f0', text: '#0d1b2a', accent: '#0284c7', gold: '#0d1b2a', muted: '#475569' }
    };
    const t = themes[tpl] || themes.editorial;

    const g = ctx.createLinearGradient(0, 0, 0, 1920);
    g.addColorStop(0, t.bg); g.addColorStop(1, t.bg2);
    ctx.fillStyle = g; ctx.fillRect(0, 0, 1080, 1920);

    // Vagues graphiques subtiles de fond marin
    ctx.save();
    ctx.strokeStyle = tpl === 'minimal' ? 'rgba(13,27,42,0.06)' : 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.arc(540, 1920, 420 + i * 160, Math.PI, 0);
      ctx.stroke();
    }
    ctx.restore();

    // Cadre éditorial fin
    ctx.strokeStyle = t.gold;
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, 968, 1808);

    ctx.textAlign = 'center';
    ctx.fillStyle = t.text;
    ctx.font = 'bold 84px Georgia, serif';
    ctx.fillText('FISHER FISH', 540, 210);

    ctx.fillStyle = t.muted;
    ctx.font = '32px sans-serif';
    ctx.fillText('POISSONNERIE ET TRAITEUR • ALGER', 540, 270);

    ctx.fillStyle = t.accent;
    ctx.font = 'bold 62px sans-serif';
    ctx.fillText(document.getElementById('storyHeadline').value || 'ARRIVAGE DU JOUR', 540, 390);

    ctx.fillStyle = t.muted;
    ctx.font = '32px sans-serif';
    ctx.fillText(new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase(), 540, 455);

    ctx.strokeStyle = t.gold;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(160, 515); ctx.lineTo(920, 515); ctx.stroke();

    const items = Array.from(document.querySelectorAll('#storyProductList input:checked'));
    let y = 650;
    const step = Math.min(130, 860 / Math.max(1, items.length));
    items.forEach((el) => {
      ctx.textAlign = 'left';
      ctx.fillStyle = t.text;
      ctx.font = 'bold 54px sans-serif';
      ctx.fillText(el.dataset.name, 120, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = t.gold;
      ctx.font = 'bold 52px sans-serif';
      ctx.fillText(`${fmtDA(el.dataset.price)} / ${el.dataset.unit}`, 960, y);

      ctx.strokeStyle = tpl === 'minimal' ? 'rgba(13,27,42,0.12)' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(120, y + 30); ctx.lineTo(960, y + 30); ctx.stroke();
      y += step;
    });

    // Bandeau téléphone pro
    ctx.fillStyle = t.gold;
    ctx.fillRect(140, 1590, 800, 155);
    ctx.textAlign = 'center';
    ctx.fillStyle = tpl === 'minimal' ? '#ffffff' : '#07111e';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('COMMANDEZ PAR TÉLÉPHONE', 540, 1648);
    ctx.font = 'bold 74px sans-serif';
    ctx.fillText(this.state.storeInfo.phone || '0553105870', 540, 1720);

    ctx.fillStyle = t.muted;
    ctx.font = '30px sans-serif';
    ctx.fillText('Livraison disponible sur Alger', 540, 1810);
  },

  downloadStory(type = 'png') {
    const a = document.createElement('a');
    a.href = document.getElementById('storyCanvas').toDataURL(`image/${type}`, 0.96);
    a.download = `fisher-fish-story-${todayISO()}.${type}`; a.click();
  },

  shareStory() {
    document.getElementById('storyCanvas').toBlob(async (blob) => {
      const file = new File([blob], `fisher-fish-story-${todayISO()}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'FISHER FISH — Arrivage du jour' });
      } else this.downloadStory('png');
    }, 'image/png');
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());
