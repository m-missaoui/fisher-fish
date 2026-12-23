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
    cart: [],
    communes: [],
    storeInfo: { name: 'Fisher Fish', tagline: 'Poissonnerie et traiteur', phone: '0553105870', lowStockThreshold: 3 },
    isSubmitting: false
  },

  async init() {
    await DB.init();
    this.registerSW();
    await this.loadSettings();

    const today = todayISO();
    document.getElementById('stockDate').value = today;
    document.getElementById('posStockDate').value = today;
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
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./service-worker.js').catch(() => {});
    }
  },

  updateOnlineStatus() {
    const el = document.getElementById('offlineBadge');
    el.textContent = navigator.onLine ? 'En ligne (cache prêt)' : 'Mode hors-ligne actif';
    window.addEventListener('online', () => { el.textContent = 'En ligne (cache prêt)'; });
    window.addEventListener('offline', () => { el.textContent = 'Mode hors-ligne actif'; });
  },

  async loadSettings() {
    const c = await DB.get('settings', 'communes');
    this.state.communes = c ? c.value : [];
    const s = await DB.get('settings', 'storeInfo');
    if (s && s.value) this.state.storeInfo = s.value;

    document.getElementById('setPhone').value = this.state.storeInfo.phone || '0553105870';
    document.getElementById('setLowStock').value = this.state.storeInfo.lowStockThreshold || 3;
    document.getElementById('backupReminder').textContent = this.state.storeInfo.lastBackup
      ? `Sauvegarde : ${new Date(this.state.storeInfo.lastBackup).toLocaleDateString('fr-FR')}`
      : 'Sauvegarde : aucune';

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
        if (this.state.saleType === 'delivery') {
          document.getElementById('posPaymentStatus').value = 'À la livraison';
        } else {
          document.getElementById('posPaymentStatus').value = 'Payé';
        }
        this.renderCart();
      });
    });
    document.getElementById('delCommune').addEventListener('change', () => this.renderCart());
    document.getElementById('cartDiscount').addEventListener('input', () => this.renderCart());
    document.getElementById('stockDate').addEventListener('change', () => this.renderStock());
    document.getElementById('posStockDate').addEventListener('change', () => this.renderPOSProducts());
  },

  navigate(view) {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    const titles = {
      dashboard: 'Tableau de bord',
      pos: 'Nouvelle vente',
      stock: 'Stock du jour',
      deliveries: 'Livraisons (Alger)',
      restaurants: 'Restaurants',
      history: 'Historique des ventes',
      expenses: 'Dépenses',
      reports: 'Rapports journaliers',
      story: 'Créer une Story Instagram',
      settings: 'Paramètres & Sauvegarde'
    };
    document.getElementById('viewTitle').textContent = titles[view] || view;
    if (view === 'story') this.loadStoryProducts();
    if (view === 'reports') this.renderReports();
    if (view === 'pos') this.renderPOSProducts();
  },

  async refreshAll() {
    await Promise.all([
      this.renderDashboard(),
      this.renderStock(),
      this.renderPOSProducts(),
      this.renderDeliveries(),
      this.renderRestaurants(),
      this.renderHistory(),
      this.renderExpenses()
    ]);
  },

  // ---------- DASHBOARD ----------
  async renderDashboard() {
    const today = todayISO();
    const [sales, expenses, products, restaurants, payments] = await Promise.all([
      DB.getAll('sales'),
      DB.getAll('expenses'),
      DB.getAll('products'),
      DB.getAll('restaurants'),
      DB.getAll('payments')
    ]);

    const tSales = sales.filter((s) => s.date === today && s.deliveryStatus !== 'Annulée');
    const sum = (arr) => arr.reduce((a, b) => a + (Number(b.total) || 0), 0);

    document.getElementById('kpiTotalSales').textContent = fmtDA(sum(tSales));
    document.getElementById('kpiOrderCount').textContent = tSales.length;
    document.getElementById('kpiWalkIn').textContent = fmtDA(sum(tSales.filter((s) => s.type === 'walkin')));
    document.getElementById('kpiDelivery').textContent = fmtDA(sum(tSales.filter((s) => s.type === 'delivery')));
    document.getElementById('kpiRestaurant').textContent = fmtDA(sum(tSales.filter((s) => s.type === 'restaurant')));

    const tExp = expenses.filter((e) => e.date === today).reduce((a, b) => a + Number(b.amount || 0), 0);
    document.getElementById('kpiExpenses').textContent = fmtDA(tExp);

    let outstanding = 0;
    for (const r of restaurants) {
      const rSales = sales.filter((s) => s.restaurantId === r.id).reduce((a, b) => a + Number(b.total || 0), 0);
      const rPaid = payments.filter((p) => p.restaurantId === r.id).reduce((a, b) => a + Number(b.amount || 0), 0);
      outstanding += Math.max(0, rSales - rPaid);
    }
    document.getElementById('kpiOutstanding').textContent = fmtDA(outstanding);

    const tProds = products.filter((p) => p.date === today);
    document.getElementById('kpiStockCount').textContent = tProds.length;

    const thresh = Number(this.state.storeInfo.lowStockThreshold || 3);
    const wrap = document.getElementById('dashboardStockTable');
    if (!tProds.length) {
      wrap.innerHTML = '<p class="muted">Aucun produit enregistré pour aujourd’hui.</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Produit</th><th>Stock restant</th><th>Prix vente</th><th>Statut</th></tr></thead><tbody>
      ${tProds.map((p) => {
        const cls = p.qty <= 0 ? 'bad' : p.qty <= thresh ? 'warn' : 'ok';
        const lbl = p.qty <= 0 ? 'Rupture' : p.qty <= thresh ? 'Stock faible' : 'Disponible';
        return `<tr><td><strong>${p.name}</strong></td><td>${p.qty} ${p.unit}</td><td>${fmtDA(p.price)} / ${p.unit}</td><td><span class="pill ${cls}">${lbl}</span></td></tr>`;
      }).join('')}
    </tbody></table>`;
  },

  // ---------- STOCK ----------
  resetProductForm() {
    document.getElementById('productForm').reset();
    document.getElementById('prodId').value = '';
    document.getElementById('prodUnit').value = 'kg';
  },

  async saveProduct(e) {
    e.preventDefault();
    const id = document.getElementById('prodId').value || 'prd_' + Date.now();
    const date = document.getElementById('stockDate').value || todayISO();
    const prod = {
      id,
      date,
      name: document.getElementById('prodName').value.trim(),
      qty: Number(document.getElementById('prodQty').value),
      unit: document.getElementById('prodUnit').value,
      price: Number(document.getElementById('prodPrice').value),
      cost: document.getElementById('prodCost').value === '' ? null : Number(document.getElementById('prodCost').value),
      category: document.getElementById('prodCategory').value.trim(),
      notes: document.getElementById('prodNotes').value.trim()
    };
    await DB.put('products', prod);
    this.resetProductForm();
    await this.refreshAll();
  },

  async editProduct(id) {
    const p = await DB.get('products', id);
    if (!p) return;
    document.getElementById('prodId').value = p.id;
    document.getElementById('prodName').value = p.name;
    document.getElementById('prodQty').value = p.qty;
    document.getElementById('prodUnit').value = p.unit;
    document.getElementById('prodPrice').value = p.price;
    document.getElementById('prodCost').value = p.cost ?? '';
    document.getElementById('prodCategory').value = p.category || '';
    document.getElementById('prodNotes').value = p.notes || '';
  },

  async deleteProduct(id) {
    if (!confirm('Supprimer ce produit du stock ?')) return;
    await DB.delete('products', id);
    await this.refreshAll();
  },

  async copyYesterdayStock() {
    const targetDate = document.getElementById('stockDate').value || todayISO();
    const yest = yesterdayISO();
    const all = await DB.getAll('products');
    const prev = all.filter((p) => p.date === yest);
    if (!prev.length) {
      alert(`Aucun stock trouvé pour la date du ${yest}.`);
      return;
    }
    for (const p of prev) {
      await DB.put('products', {
        ...p,
        id: 'prd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        date: targetDate
      });
    }
    await this.refreshAll();
  },

  async renderStock() {
    const date = document.getElementById('stockDate').value || todayISO();
    const all = await DB.getAll('products');
    const list = all.filter((p) => p.date === date);
    const wrap = document.getElementById('stockTableWrap');
    if (!list.length) {
      wrap.innerHTML = '<p class="muted">Aucun produit pour cette date.</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Produit</th><th>Stock</th><th>Prix vente</th><th>Prix achat</th><th>Catégorie</th><th>Actions</th></tr></thead><tbody>
      ${list.map((p) => `<tr>
        <td><strong>${p.name}</strong></td>
        <td>${p.qty} ${p.unit}</td>
        <td>${fmtDA(p.price)} / ${p.unit}</td>
        <td>${p.cost !== null ? fmtDA(p.cost) : '—'}</td>
        <td>${p.category || '—'}</td>
        <td>
          <button class="btn" onclick="App.editProduct('${p.id}')">Modifier</button>
          <button class="btn danger" onclick="App.deleteProduct('${p.id}')">Suppr.</button>
        </td>
      </tr>`).join('')}
    </tbody></table>`;
  },

  // ---------- POS & VENTES ----------
  async renderPOSProducts() {
    const date = document.getElementById('posStockDate').value || todayISO();
    const all = await DB.getAll('products');
    const list = all.filter((p) => p.date === date);
    const thresh = Number(this.state.storeInfo.lowStockThreshold || 3);
    const grid = document.getElementById('posProductGrid');
    if (!list.length) {
      grid.innerHTML = '<p class="muted">Aucun produit disponible pour cette date. Ajoutez-en dans Stock du jour.</p>';
      return;
    }
    grid.innerHTML = list.map((p) => {
      const cls = p.qty <= 0 ? 'out' : p.qty <= thresh ? 'low' : '';
      return `<div class="prod-card ${cls}" onclick="App.addToCart('${p.id}')">
        <strong>${p.name}</strong>
        <span class="price">${fmtDA(p.price)} / ${p.unit}</span>
        <span class="muted">Dispo : ${p.qty} ${p.unit}</span>
      </div>`;
    }).join('');
  },

  async addToCart(productId) {
    const p = await DB.get('products', productId);
    if (!p) return;
    const existing = this.state.cart.find((i) => i.productId === p.id);
    if (existing) {
      existing.qty = +(existing.qty + 1).toFixed(2);
    } else {
      this.state.cart.push({
        productId: p.id,
        name: p.name,
        unit: p.unit,
        price: Number(p.price),
        cost: p.cost,
        qty: 1,
        available: Number(p.qty)
      });
    }
    this.renderCart();
  },

  updateCartQty(idx, val) {
    const q = Math.max(0.1, Number(val) || 0.1);
    this.state.cart[idx].qty = q;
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

  getDeliveryFee() {
    if (this.state.saleType !== 'delivery') return 0;
    const name = document.getElementById('delCommune').value;
    const found = this.state.communes.find((c) => c.name === name);
    return found ? Number(found.fee) : 0;
  },

  renderCart() {
    const box = document.getElementById('cartItems');
    if (!this.state.cart.length) {
      box.innerHTML = '<p class="muted">Sélectionnez un poisson pour commencer.</p>';
    } else {
      box.innerHTML = this.state.cart.map((item, idx) => `
        <div class="cart-item">
          <div><strong>${item.name}</strong><div class="muted">${fmtDA(item.price)} / ${item.unit}</div></div>
          <input type="number" step="0.1" min="0.1" value="${item.qty}" onchange="App.updateCartQty(${idx}, this.value)" />
          <strong>${fmtDA(item.qty * item.price)}</strong>
          <button class="btn danger" onclick="App.removeCartItem(${idx})">×</button>
        </div>
      `).join('');
    }
    const subtotal = this.state.cart.reduce((a, i) => a + i.qty * i.price, 0);
    const discount = Math.max(0, Number(document.getElementById('cartDiscount').value) || 0);
    const deliveryFee = this.getDeliveryFee();
    const total = Math.max(0, subtotal - discount + deliveryFee);

    document.getElementById('cartSubtotal').textContent = fmtDA(subtotal);
    document.getElementById('cartDeliveryFee').textContent = fmtDA(deliveryFee);
    document.getElementById('cartDeliveryRow').classList.toggle('hidden', this.state.saleType !== 'delivery');
    document.getElementById('cartTotal').textContent = fmtDA(total);
  },

  async completeSale() {
    if (this.state.isSubmitting) return;
    if (!this.state.cart.length) {
      alert('Le panier est vide.');
      return;
    }

    // Vérification stock
    for (const item of this.state.cart) {
      const p = await DB.get('products', item.productId);
      if (p && item.qty > p.qty) {
        const ok = confirm(`Stock insuffisant pour ${p.name} (disponible : ${p.qty} ${p.unit}, demandé : ${item.qty}). Continuer quand même ?`);
        if (!ok) return;
      }
    }

    const type = this.state.saleType;
    let delivery = null;
    let restaurantId = null;
    let restaurantName = null;

    if (type === 'delivery') {
      const name = document.getElementById('delName').value.trim();
      const phone = document.getElementById('delPhone').value.trim();
      const commune = document.getElementById('delCommune').value;
      const address = document.getElementById('delAddress').value.trim();
      if (!name || !phone || !commune || !address) {
        alert('Veuillez remplir nom, téléphone, commune (Alger) et adresse.');
        return;
      }
      if (!this.state.communes.some((c) => c.name === commune)) {
        alert('Livraison non autorisée hors des communes configurées à Alger.');
        return;
      }
      delivery = { name, phone, commune, address, notes: document.getElementById('delNotes').value.trim() };
    }

    if (type === 'restaurant') {
      restaurantId = document.getElementById('posRestaurantSelect').value;
      if (!restaurantId) {
        alert('Veuillez sélectionner un restaurant.');
        return;
      }
      const r = await DB.get('restaurants', restaurantId);
      restaurantName = r ? r.name : '';
    }

    this.state.isSubmitting = true;
    try {
      const subtotal = this.state.cart.reduce((a, i) => a + i.qty * i.price, 0);
      const discount = Math.max(0, Number(document.getElementById('cartDiscount').value) || 0);
      const deliveryFee = this.getDeliveryFee();
      const total = Math.max(0, subtotal - discount + deliveryFee);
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
        subtotal,
        discount,
        deliveryFee,
        total,
        paymentStatus: document.getElementById('posPaymentStatus').value,
        deliveryStatus: type === 'delivery' ? 'En attente' : null,
        delivery,
        restaurantId,
        restaurantName
      };

      await DB.put('sales', sale);

      // Déduction stock
      for (const item of this.state.cart) {
        const p = await DB.get('products', item.productId);
        if (p) {
          p.qty = +(Number(p.qty) - Number(item.qty)).toFixed(2);
          await DB.put('products', p);
        }
      }

      // Paiement immédiat restaurant
      if (type === 'restaurant') {
        const paidNow = Number(document.getElementById('resPaidNow').value) || 0;
        if (paidNow > 0) {
          await DB.put('payments', {
            id: 'pay_' + Date.now(),
            restaurantId,
            date: sale.date,
            amount: paidNow,
            note: `Paiement sur commande ${orderNumber}`
          });
        }
      }

      await DB.logAudit('SALE_CREATED', `${orderNumber} - ${fmtDA(total)}`);
      this.clearCart();
      document.getElementById('delName').value = '';
      document.getElementById('delPhone').value = '';
      document.getElementById('delAddress').value = '';
      document.getElementById('delNotes').value = '';
      document.getElementById('resPaidNow').value = 0;

      await this.refreshAll();
      if (type === 'delivery') {
        this.printReceipt(sale.id, '80mm');
      } else {
        alert(`Vente enregistrée : ${orderNumber} (${fmtDA(total)})`);
      }
    } finally {
      this.state.isSubmitting = false;
    }
  },

  // ---------- LIVRAISONS & IMPRESSION ----------
  async renderDeliveries() {
    const filter = document.getElementById('deliveryStatusFilter').value;
    const all = await DB.getAll('sales');
    const list = all.filter((s) => s.type === 'delivery' && (filter === 'ALL' || s.deliveryStatus === filter))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const wrap = document.getElementById('deliveriesTableWrap');
    if (!list.length) {
      wrap.innerHTML = '<p class="muted">Aucune commande de livraison.</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Réf.</th><th>Client</th><th>Commune</th><th>Total</th><th>Statut</th><th>Actions</th></tr></thead><tbody>
      ${list.map((s) => `<tr>
        <td><strong>${s.orderNumber}</strong><div class="muted">${s.date} ${s.time}</div></td>
        <td>${s.delivery.name}<div class="muted">${s.delivery.phone}</div></td>
        <td>${s.delivery.commune}</td>
        <td><strong>${fmtDA(s.total)}</strong></td>
        <td>
          <select onchange="App.updateDeliveryStatus('${s.id}', this.value)">
            ${['En attente', 'Confirmée', 'En livraison', 'Livrée', 'Annulée'].map((st) =>
              `<option value="${st}" ${s.deliveryStatus === st ? 'selected' : ''}>${st}</option>`
            ).join('')}
          </select>
        </td>
        <td>
          <button class="btn" onclick="App.printReceipt('${s.id}','80mm')">Reçu 80mm</button>
          <button class="btn" onclick="App.printReceipt('${s.id}','a4')">A4</button>
        </td>
      </tr>`).join('')}
    </tbody></table>`;
  },

  async updateDeliveryStatus(id, status) {
    const s = await DB.get('sales', id);
    if (!s) return;
    s.deliveryStatus = status;
    await DB.put('sales', s);
    await DB.logAudit('DELIVERY_STATUS', `${s.orderNumber} -> ${status}`);
    await this.refreshAll();
  },

  async printReceipt(saleId, format = '80mm') {
    const s = await DB.get('sales', saleId);
    if (!s) return;
    const area = document.getElementById('printArea');
    area.innerHTML = `
      <div class="${format === '80mm' ? 'receipt-80mm' : 'receipt-a4'}">
        <div class="r-center">
          <img src="./assets/logo.png" alt="Fisher Fish" />
          <h3>${this.state.storeInfo.name}</h3>
          <div>${this.state.storeInfo.tagline}</div>
          <div>Tél : ${this.state.storeInfo.phone}</div>
        </div>
        <div class="r-line"></div>
        <div><strong>Réf :</strong> ${s.orderNumber}</div>
        <div><strong>Date :</strong> ${s.date} ${s.time}</div>
        ${s.delivery ? `
          <div><strong>Client :</strong> ${s.delivery.name}</div>
          <div><strong>Tél :</strong> ${s.delivery.phone}</div>
          <div><strong>Commune :</strong> ${s.delivery.commune}</div>
          <div><strong>Adresse :</strong> ${s.delivery.address}</div>
        ` : ''}
        ${s.restaurantName ? `<div><strong>Restaurant :</strong> ${s.restaurantName}</div>` : ''}
        <div class="r-line"></div>
        ${s.items.map((i) => `<div>${i.name} — ${i.qty} ${i.unit} × ${fmtDA(i.price)} = <strong>${fmtDA(i.lineTotal)}</strong></div>`).join('')}
        <div class="r-line"></div>
        ${s.discount ? `<div>Remise : -${fmtDA(s.discount)}</div>` : ''}
        ${s.deliveryFee ? `<div>Livraison : ${fmtDA(s.deliveryFee)}</div>` : ''}
        <div><strong>TOTAL : ${fmtDA(s.total)}</strong></div>
        <div>Statut paiement : ${s.paymentStatus}</div>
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
    await DB.put('restaurants', {
      id,
      name: document.getElementById('resName').value.trim(),
      contact: document.getElementById('resContact').value.trim(),
      phone: document.getElementById('resPhone').value.trim(),
      address: document.getElementById('resAddress').value.trim(),
      notes: document.getElementById('resNotes').value.trim()
    });
    document.getElementById('restaurantForm').reset();
    document.getElementById('resId').value = '';
    await this.refreshAll();
  },

  async renderRestaurants() {
    const [restaurants, sales, payments] = await Promise.all([
      DB.getAll('restaurants'),
      DB.getAll('sales'),
      DB.getAll('payments')
    ]);

    const sel = document.getElementById('posRestaurantSelect');
    sel.innerHTML = `<option value="">-- Choisir un restaurant --</option>` +
      restaurants.map((r) => `<option value="${r.id}">${r.name}</option>`).join('');

    const wrap = document.getElementById('restaurantsTableWrap');
    if (!restaurants.length) {
      wrap.innerHTML = '<p class="muted">Aucun restaurant enregistré.</p>';
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Restaurant</th><th>Téléphone</th><th>Achats</th><th>Payé</th><th>Reste dû</th><th>Actions</th></tr></thead><tbody>
      ${restaurants.map((r) => {
        const bought = sales.filter((s) => s.restaurantId === r.id).reduce((a, b) => a + Number(b.total || 0), 0);
        const paid = payments.filter((p) => p.restaurantId === r.id).reduce((a, b) => a + Number(b.amount || 0), 0);
        const due = Math.max(0, bought - paid);
        return `<tr>
          <td><strong>${r.name}</strong></td>
          <td>${r.phone}</td>
          <td>${fmtDA(bought)}</td>
          <td>${fmtDA(paid)}</td>
          <td><strong>${fmtDA(due)}</strong></td>
          <td><button class="btn" onclick="App.openRestaurantAccount('${r.id}')">Compte / Payer</button></td>
        </tr>`;
      }).join('')}
    </tbody></table>`;
  },

  async openRestaurantAccount(id) {
    const r = await DB.get('restaurants', id);
    const [sales, payments] = await Promise.all([DB.getAll('sales'), DB.getAll('payments')]);
    const rSales = sales.filter((s) => s.restaurantId === id);
    const rPays = payments.filter((p) => p.restaurantId === id);
    const bought = rSales.reduce((a, b) => a + Number(b.total || 0), 0);
    const paid = rPays.reduce((a, b) => a + Number(b.amount || 0), 0);

    const panel = document.getElementById('restaurantAccountPanel');
    panel.classList.remove('hidden');
    panel.innerHTML = `
      <div class="panel-header"><h3>Compte : ${r.name}</h3><strong>Reste à payer : ${fmtDA(Math.max(0, bought - paid))}</strong></div>
      <form class="form-grid" onsubmit="App.addRestaurantPayment(event, '${r.id}')">
        <input type="number" id="payAmt" placeholder="Montant payé (DA)" min="1" required />
        <input type="text" id="payNote" placeholder="Note (espèces, chèque...)" />
        <button type="submit" class="btn primary">Enregistrer le paiement</button>
      </form>
      <h4>Historique des paiements</h4>
      <table><thead><tr><th>Date</th><th>Montant</th><th>Note</th></tr></thead><tbody>
        ${rPays.map((p) => `<tr><td>${p.date}</td><td>${fmtDA(p.amount)}</td><td>${p.note || ''}</td></tr>`).join('') || '<tr><td colspan="3">Aucun paiement</td></tr>'}
      </tbody></table>
    `;
  },

  async addRestaurantPayment(e, restaurantId) {
    e.preventDefault();
    const amount = Number(document.getElementById('payAmt').value);
    await DB.put('payments', {
      id: 'pay_' + Date.now(),
      restaurantId,
      date: todayISO(),
      amount,
      note: document.getElementById('payNote').value.trim()
    });
    await this.refreshAll();
    await this.openRestaurantAccount(restaurantId);
  },

  // ---------- HISTORIQUE ----------
  async renderHistory() {
    const d = document.getElementById('histDate').value;
    const t = document.getElementById('histType').value;
    const pay = document.getElementById('histPayment').value;
    const q = document.getElementById('histSearch').value.toLowerCase();

    const sales = (await DB.getAll('sales')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const filtered = sales.filter((s) => {
      if (d && s.date !== d) return false;
      if (t && s.type !== t) return false;
      if (pay && s.paymentStatus !== pay) return false;
      if (q) {
        const hay = `${s.orderNumber} ${s.delivery?.name || ''} ${s.restaurantName || ''} ${s.items.map((i) => i.name).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const wrap = document.getElementById('historyTableWrap');
    wrap.innerHTML = `<table><thead><tr><th>Réf.</th><th>Date</th><th>Type</th><th>Client</th><th>Total</th><th>Paiement</th><th>Actions</th></tr></thead><tbody>
      ${filtered.map((s) => `<tr>
        <td><strong>${s.orderNumber}</strong></td>
        <td>${s.date} ${s.time}</td>
        <td>${s.type}</td>
        <td>${s.delivery?.name || s.restaurantName || 'Comptoir'}</td>
        <td><strong>${fmtDA(s.total)}</strong></td>
        <td>${s.paymentStatus}</td>
        <td><button class="btn" onclick="App.printReceipt('${s.id}','80mm')">Imprimer</button></td>
      </tr>`).join('') || '<tr><td colspan="7">Aucune vente trouvée.</td></tr>'}
    </tbody></table>`;
  },

  // ---------- DÉPENSES ----------
  async saveExpense(e) {
    e.preventDefault();
    await DB.put('expenses', {
      id: 'exp_' + Date.now(),
      desc: document.getElementById('expDesc').value.trim(),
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

  // ---------- RAPPORTS & EXPORTS CSV / PDF ----------
  async renderReports() {
    const from = document.getElementById('repFrom').value || todayISO();
    const to = document.getElementById('repTo').value || todayISO();
    const [sales, expenses] = await Promise.all([DB.getAll('sales'), DB.getAll('expenses')]);

    const rSales = sales.filter((s) => s.date >= from && s.date <= to && s.deliveryStatus !== 'Annulée');
    const rExp = expenses.filter((e) => e.date >= from && e.date <= to);
    const totalRev = rSales.reduce((a, b) => a + Number(b.total || 0), 0);
    const totalExp = rExp.reduce((a, b) => a + Number(b.amount || 0), 0);

    let knownCost = 0;
    let missingCostItems = 0;
    for (const s of rSales) {
      for (const i of s.items) {
        if (i.cost !== null && i.cost !== undefined) knownCost += Number(i.cost) * Number(i.qty);
        else missingCostItems++;
      }
    }
    const grossProfit = missingCostItems === 0 ? fmtDA(totalRev - knownCost) : `Partiel (coûts manquants sur ${missingCostItems} ligne(s))`;

    document.getElementById('reportContent').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><span>Chiffre d'affaires</span><strong>${fmtDA(totalRev)}</strong></div>
        <div class="kpi-card"><span>Commandes</span><strong>${rSales.length}</strong></div>
        <div class="kpi-card"><span>Dépenses</span><strong>${fmtDA(totalExp)}</strong></div>
        <div class="kpi-card"><span>Bénéfice brut estimé</span><strong>${grossProfit}</strong></div>
      </div>
    `;
  },

  printReport() {
    const content = document.getElementById('reportContent').innerHTML;
    document.getElementById('printArea').innerHTML = `
      <div class="receipt-a4">
        <img src="./assets/logo.png" alt="Fisher Fish" />
        <h2>Fisher Fish — Rapport (${document.getElementById('repFrom').value} au ${document.getElementById('repTo').value})</h2>
        ${content}
      </div>`;
    setTimeout(() => window.print(), 150);
  },

  downloadCSV(filename, rows) {
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  },

  async exportSalesCSV() {
    const sales = await DB.getAll('sales');
    this.downloadCSV('fisher-fish-ventes.csv', [
      ['Ref', 'Date', 'Heure', 'Type', 'Total DA', 'Paiement'],
      ...sales.map((s) => [s.orderNumber, s.date, s.time, s.type, s.total, s.paymentStatus])
    ]);
  },
  async exportReportCSV() { await this.exportSalesCSV(); },
  async exportStockCSV() {
    const prods = await DB.getAll('products');
    this.downloadCSV('fisher-fish-stock.csv', [
      ['Date', 'Produit', 'Quantite', 'Unite', 'Prix Vente DA', 'Prix Achat DA'],
      ...prods.map((p) => [p.date, p.name, p.qty, p.unit, p.price, p.cost ?? ''])
    ]);
  },
  async exportRestaurantsCSV() {
    const res = await DB.getAll('restaurants');
    this.downloadCSV('fisher-fish-restaurants.csv', [
      ['Nom', 'Contact', 'Telephone', 'Adresse'],
      ...res.map((r) => [r.name, r.contact, r.phone, r.address])
    ]);
  },

  // ---------- PARAMÈTRES & SAUVEGARDE ----------
  renderCommunesSelect() {
    document.getElementById('delCommune').innerHTML =
      `<option value="">-- Commune d'Alger --</option>` +
      this.state.communes.map((c) => `<option value="${c.name}">${c.name} (${fmtDA(c.fee)})</option>`).join('');
  },

  renderCommunesTable() {
    document.getElementById('communesTableWrap').innerHTML = `<table><thead><tr><th>Commune</th><th>Frais</th><th>Action</th></tr></thead><tbody>
      ${this.state.communes.map((c, idx) => `<tr><td>${c.name}</td><td>${fmtDA(c.fee)}</td><td><button class="btn danger" onclick="App.removeCommune(${idx})">Suppr.</button></td></tr>`).join('')}
    </tbody></table>`;
  },

  async addCommune(e) {
    e.preventDefault();
    const name = document.getElementById('newCommuneName').value.trim();
    const fee = Number(document.getElementById('newCommuneFee').value);
    this.state.communes.push({ name, fee });
    await DB.put('settings', { key: 'communes', value: this.state.communes });
    document.getElementById('newCommuneName').value = '';
    document.getElementById('newCommuneFee').value = '';
    await this.loadSettings();
  },

  async removeCommune(idx) {
    this.state.communes.splice(idx, 1);
    await DB.put('settings', { key: 'communes', value: this.state.communes });
    await this.loadSettings();
  },

  async saveStoreSettings(e) {
    e.preventDefault();
    this.state.storeInfo.phone = document.getElementById('setPhone').value.trim() || '0553105870';
    this.state.storeInfo.lowStockThreshold = Number(document.getElementById('setLowStock').value) || 3;
    await DB.put('settings', { key: 'storeInfo', value: this.state.storeInfo });
    alert('Paramètres enregistrés.');
    await this.refreshAll();
  },

  async backupJSON() {
    const dump = await DB.exportJSON();
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `fisher-fish-backup-${todayISO()}.json`;
    a.click();
    await this.loadSettings();
  },

  async restoreJSON(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (!confirm('Restaurer cette sauvegarde remplacera les données actuelles. Continuer ?')) return;
    const text = await file.text();
    await DB.importJSON(JSON.parse(text));
    await this.loadSettings();
    await this.refreshAll();
    alert('Base de données restaurée avec succès.');
  },

  // ---------- GÉNÉRATEUR DE STORY INSTAGRAM (1080 × 1920) ----------
  async loadStoryProducts() {
    const today = todayISO();
    const prods = (await DB.getAll('products')).filter((p) => p.date === today && p.qty > 0);
    const wrap = document.getElementById('storyProductList');
    if (!prods.length) {
      wrap.innerHTML = '<p class="muted">Ajoutez d’abord des produits disponibles dans Stock du jour.</p>';
    } else {
      wrap.innerHTML = prods.map((p) => `
        <label class="check-item">
          <input type="checkbox" checked data-name="${p.name}" data-price="${p.price}" data-unit="${p.unit}" onchange="App.generateStory()" />
          <span><strong>${p.name}</strong> — ${fmtDA(p.price)} / ${p.unit}</span>
        </label>
      `).join('');
    }
    this.generateStory();
  },

  generateStory() {
    const canvas = document.getElementById('storyCanvas');
    const ctx = canvas.getContext('2d');
    const tpl = document.getElementById('storyTemplate').value;

    const palette = tpl === 'minimal'
      ? { bg1: '#ffffff', bg2: '#e2e8f0', text: '#0d1b2a', accent: '#0d1b2a', sub: '#475569' }
      : tpl === 'midnight'
      ? { bg1: '#050a10', bg2: '#0f172a', text: '#ffffff', accent: '#d4af37', sub: '#cbd5e1' }
      : { bg1: '#071019', bg2: '#0d2238', text: '#ffffff', accent: '#e2e8f0', sub: '#94a3b8' };

    const grad = ctx.createLinearGradient(0, 0, 0, 1920);
    grad.addColorStop(0, palette.bg1);
    grad.addColorStop(1, palette.bg2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1080, 1920);

    // Bordure élégante
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 4;
    ctx.strokeRect(48, 48, 984, 1824);

    const drawContent = (logoImg) => {
      if (logoImg) {
        const size = 260;
        ctx.save();
        ctx.beginPath();
        ctx.arc(540, 240, size / 2 + 12, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.closePath();
        ctx.drawImage(logoImg, 540 - size / 2, 240 - size / 2, size, size);
        ctx.restore();
      }

      ctx.textAlign = 'center';
      ctx.fillStyle = palette.text;
      ctx.font = 'bold 72px Georgia, serif';
      ctx.fillText('FISHER FISH', 540, 470);

      ctx.fillStyle = palette.accent;
      ctx.font = 'bold 54px sans-serif';
      ctx.fillText(document.getElementById('storyHeadline').value || 'POISSON FRAIS DU JOUR', 540, 560);

      ctx.fillStyle = palette.sub;
      ctx.font = '36px sans-serif';
      ctx.fillText(document.getElementById('storySubline').value || 'Nos arrivages du jour !', 540, 625);

      ctx.font = '30px sans-serif';
      ctx.fillText(new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), 540, 680);

      // Ligne séparatrice
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(160, 730); ctx.lineTo(920, 730); ctx.stroke();

      // Produits sélectionnés
      const checked = Array.from(document.querySelectorAll('#storyProductList input:checked'));
      let y = 840;
      const step = Math.min(115, 720 / Math.max(1, checked.length));
      checked.forEach((el) => {
        ctx.textAlign = 'left';
        ctx.fillStyle = palette.text;
        ctx.font = 'bold 48px sans-serif';
        ctx.fillText(el.dataset.name, 130, y);

        ctx.textAlign = 'right';
        ctx.fillStyle = palette.accent;
        ctx.fillText(`${fmtDA(el.dataset.price)} / ${el.dataset.unit}`, 950, y);
        y += step;
      });

      // Pied de page / Téléphone
      ctx.textAlign = 'center';
      ctx.fillStyle = palette.text;
      ctx.font = '40px sans-serif';
      ctx.fillText('Commandez maintenant :', 540, 1620);

      ctx.fillStyle = palette.accent;
      ctx.font = 'bold 76px sans-serif';
      ctx.fillText(this.state.storeInfo.phone || '0553105870', 540, 1715);

      ctx.fillStyle = palette.sub;
      ctx.font = '34px sans-serif';
      ctx.fillText('Poissonnerie et traiteur — Alger', 540, 1800);
    };

    const img = new Image();
    img.onload = () => drawContent(img);
    img.onerror = () => drawContent(null);
    img.src = './assets/logo.png';
  },

  downloadStory(type = 'png') {
    const canvas = document.getElementById('storyCanvas');
    const a = document.createElement('a');
    a.href = canvas.toDataURL(`image/${type}`, 0.95);
    a.download = `fisher-fish-story-${todayISO()}.${type}`;
    a.click();
  },

  async shareStory() {
    const canvas = document.getElementById('storyCanvas');
    canvas.toBlob(async (blob) => {
      const file = new File([blob], `fisher-fish-story-${todayISO()}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Fisher Fish — Arrivages du jour' });
      } else {
        this.downloadStory('png');
      }
    }, 'image/png');
  },

  closeModal() {
    document.getElementById('modal').classList.add('hidden');
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());
