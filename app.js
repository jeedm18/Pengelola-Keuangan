const STORAGE_KEY = "maruna-finance-v1";
const FX_CACHE_KEY = "trackly-fx-rates-v1";
const PREFERRED_CURRENCY_KEY = "trackly-preferred-currency-v1";
const DEVICE_PIN_KEY = "trackly-device-pin-v1";
const DEVICE_LOCKED_KEY = "trackly-device-locked-v1";
const BASE_CURRENCY = "IDR";
const iconByCategory = {
  Makanan: ["food", "🍽️"], Transportasi: ["transport", "🚗"], Belanja: ["shopping", "🛒"],
  Tagihan: ["bill", "🧾"], Gaji: ["salary", "💵"], Hiburan: ["fun", "🎬"],
  Kesehatan: ["health", "💊"], Lainnya: ["other", "📦"]
};
const commonCurrencies = ["IDR","USD","EUR","JPY","GBP","CNY","MYR","SGD","AUD","CAD","CHF","HKD","KRW","INR","THB","PHP","VND","NZD","ZAR","BRL","MXN","TRY"];
const commonCurrencySet = new Set(commonCurrencies);
const defaultBudgets = { Makanan: 1500000, Transportasi: 700000, Belanja: 1000000, Tagihan: 1200000, Hiburan: 500000, Kesehatan: 500000, Lainnya: 600000 };
const today = new Date();
const dateISO = (dayOffset = 0) => {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
let state;
let exchangeRateCache;
let exchangeRate;
let exchangeRateDate = null;
let activeFilter = "all";
let chartPeriodMonths = 6;
let reportPeriod = "year";
let calendarMonth = new Date(today.getFullYear(), today.getMonth(), 1);
let selectedCalendarDate = dateISO();
let balanceHidden = false;
let toastTimeout;

function readStoredObject(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value && typeof value === "object" ? value : null;
  } catch (error) {
    console.warn(`Data ${key} tidak dapat dibaca.`, error);
    return null;
  }
}
function migrateLegacyCloudDataToLocal() {
  try {
    const session = readStoredObject("trackly-supabase-session-v1");
    if (session?.user?.id) {
      const cloudState = readStoredObject(`trackly-cloud-cache-${session.user.id}`);
      const localState = readStoredObject(STORAGE_KEY);
      if (cloudState && Array.isArray(cloudState.transactions) && cloudState.budgets) {
        const transactions = new Map((localState?.transactions || []).map(item => [item.id, item]));
        cloudState.transactions.forEach(item => transactions.set(item.id, item));
        const notifications = new Map((localState?.notifications || []).map(item => [item.id, item]));
        (cloudState.notifications || []).forEach(item => notifications.set(item.id, item));
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          ...cloudState,
          transactions: [...transactions.values()],
          notifications: [...notifications.values()].slice(-30)
        }));
      }
    }
    localStorage.removeItem("trackly-supabase-config-v1");
    localStorage.removeItem("trackly-supabase-session-v1");
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (key?.startsWith("trackly-cloud-cache-")) localStorage.removeItem(key);
    }
  } catch (error) {
    console.warn("Data akun lama tidak dapat dipindahkan ke penyimpanan lokal.", error);
  }
}
function encodeBytes(bytes) {
  return btoa(String.fromCharCode(...bytes));
}
function decodeBytes(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}
function getDevicePin() {
  const record = readStoredObject(DEVICE_PIN_KEY);
  return record && typeof record.salt === "string" && typeof record.hash === "string" && Number.isSafeInteger(record.iterations) && record.iterations > 0
    ? record
    : null;
}
async function deriveDevicePinHash(pin, salt, iterations = 120000) {
  if (!crypto.subtle) throw new Error("Peramban ini tidak mendukung kunci PIN dengan aman.");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256);
  return encodeBytes(new Uint8Array(bits));
}
async function verifyDevicePin(pin, record) {
  const hash = await deriveDevicePinHash(pin, decodeBytes(record.salt), record.iterations);
  return hash === record.hash;
}
migrateLegacyCloudDataToLocal();
state = loadState();
exchangeRateCache = readStoredObject(FX_CACHE_KEY) || {};
exchangeRate = state.currency === BASE_CURRENCY ? 1 : null;
function preferredCurrency() {
  try {
    const currency = localStorage.getItem(PREFERRED_CURRENCY_KEY);
    return commonCurrencySet.has(currency) ? currency : null;
  } catch (error) {
    console.warn("Preferensi mata uang tidak dapat dibaca.", error);
    return null;
  }
}
function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.transactions) && saved.budgets) {
      const savedState = { ...saved };
      delete savedState.monthlyBudget;
      return {
        ...savedState,
        netBalanceThreshold: Number.isFinite(Number(saved.netBalanceThreshold)) && Number(saved.netBalanceThreshold) > 0 ? Number(saved.netBalanceThreshold) : null,
        notifications: Array.isArray(saved.notifications) ? saved.notifications : [],
        profile: {
          email: "",
          avatar: "",
          ...saved.profile,
          name: saved.profile?.name === "Pengguna Maruna" ? "Pengguna Trackly" : saved.profile?.name || "Pengguna Trackly"
        },
        currency: preferredCurrency() || (commonCurrencySet.has(saved.currency) ? saved.currency : "IDR")
      };
    }
    const legacy = JSON.parse(localStorage.getItem("rapi-finance-v1"));
    if (legacy && Array.isArray(legacy.transactions) && legacy.budgets) {
      const migrated = {
        ...legacy,
        netBalanceThreshold: null,
        notifications: [],
        profile: { name: "Pengguna Trackly", email: "", avatar: "" },
        currency: preferredCurrency() || (commonCurrencySet.has(legacy.currency) ? legacy.currency : "IDR")
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
  } catch (error) {
    console.warn("Data tersimpan tidak dapat dibaca; menggunakan data awal.", error);
  }
  return { transactions: [], budgets: { ...defaultBudgets }, netBalanceThreshold: null, notifications: [], profile: { name: "Pengguna Trackly", email: "", avatar: "" }, currency: preferredCurrency() || "IDR" };
}
function persist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}
function getTotalBudget() {
  return Object.values(state.budgets).reduce((total, limit) => {
    const amount = Number(limit);
    return total + (Number.isFinite(amount) && amount > 0 ? amount : 0);
  }, 0);
}
function hasCurrentMonthAlert(prefix) {
  return state.notifications.some(item => {
    if (!item.message.startsWith(prefix)) return false;
    const createdAt = new Date(item.created_at);
    return createdAt.getMonth() === today.getMonth() && createdAt.getFullYear() === today.getFullYear();
  });
}
function recordLocalNotification(message) {
  state.notifications.unshift({ id: crypto.randomUUID(), message, created_at: new Date().toISOString(), read: false });
  state.notifications = state.notifications.slice(0, 30);
  persist();
  renderNotifications();
}
function createAlertNotification(message) {
  recordLocalNotification(message);
  showToast(message);
}
async function evaluateLowBalanceAlerts() {
  const items = monthTransactions();
  if (!items.length) return;
  const income = items.filter(item => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0);
  const expense = items.filter(item => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0);
  const period = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(today);
  const budgetPrefix = "Peringatan anggaran menipis:";
  const monthlyBudget = getTotalBudget();
  if (monthlyBudget > 0 && expense > 0 && monthlyBudget - expense <= monthlyBudget * 0.1 && !hasCurrentMonthAlert(budgetPrefix)) {
    const remaining = Math.max(0, monthlyBudget - expense);
    await createAlertNotification(`${budgetPrefix} sisa anggaran ${money(remaining)} untuk ${period}.`);
  }
  const balancePrefix = "Peringatan saldo bersih:";
  const netBalance = income - expense;
  if (state.netBalanceThreshold > 0 && netBalance <= state.netBalanceThreshold && !hasCurrentMonthAlert(balancePrefix)) {
    await createAlertNotification(`${balancePrefix} saldo ${money(netBalance)} mencapai batas ${money(state.netBalanceThreshold)} untuk ${period}.`);
  }
}
function renderNotificationSettings() {
  const field = document.querySelector("#net-balance-threshold");
  if (document.activeElement !== field) {
    field.value = state.netBalanceThreshold ? inputAmountFromBase(state.netBalanceThreshold) : "";
  }
}
function renderDeviceLockSettings() {
  const configured = Boolean(getDevicePin());
  document.querySelector("#device-lock-status").textContent = configured
    ? "Kunci PIN aktif untuk aplikasi pada perangkat ini."
    : "Belum ada PIN. Atur PIN untuk mengunci akses aplikasi.";
  document.querySelector("#device-lock-button").textContent = configured ? "Kunci & keluar" : "Atur PIN & kunci";
  document.querySelector("#change-device-pin").classList.toggle("hidden", !configured);
}
function money(amount, compact = false) {
  if (exchangeRate === null) return "—";
  const convertedAmount = Number(amount) * exchangeRate;
  if (compact) {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: state.currency,
      notation: "compact",
      maximumFractionDigits: 1
    }).format(convertedAmount);
  }
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: state.currency
  }).format(convertedAmount);
}
function baseAmountFromInput(amount) {
  if (exchangeRate === null) throw new Error("Kurs mata uang belum tersedia.");
  return Math.round(Number(amount) / exchangeRate);
}
function inputAmountFromBase(amount) {
  if (exchangeRate === null) return "";
  const fractionDigits = new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: state.currency
  }).resolvedOptions().maximumFractionDigits;
  return Number((Number(amount) * exchangeRate).toFixed(fractionDigits));
}
function cachedExchangeRate(currency) {
  const entry = exchangeRateCache[currency];
  return Number.isFinite(Number(entry?.rate)) && Number(entry.rate) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(entry?.date || "") ? entry : null;
}
async function fetchExchangeRate(currency) {
  const url = `https://api.frankfurter.dev/v1/latest?base=${BASE_CURRENCY}&symbols=${encodeURIComponent(currency)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) throw new Error(`Layanan kurs merespons ${response.status}.`);
  const payload = await response.json();
  const rate = Number(payload.rates?.[currency]);
  if (!Number.isFinite(rate) || rate <= 0 || !payload.date) {
    throw new Error(`Kurs ${currency} tidak tersedia dari layanan.`);
  }
  const result = { rate, date: payload.date };
  exchangeRateCache[currency] = result;
  try {
    localStorage.setItem(FX_CACHE_KEY, JSON.stringify(exchangeRateCache));
  } catch (error) {
    console.warn("Kurs tidak dapat disimpan untuk penggunaan offline.", error);
  }
  return result;
}
function renderExchangeRateStatus(isStale = false) {
  const status = document.querySelector("#currency-rate-status");
  if (state.currency === BASE_CURRENCY) {
    status.textContent = "IDR adalah mata uang dasar penyimpanan.";
    return;
  }
  if (exchangeRate === null) {
    status.textContent = "Kurs belum tersedia; nilai dalam mata uang asing sementara tidak ditampilkan.";
    return;
  }
  const rateDate = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" })
    .format(new Date(`${exchangeRateDate}T00:00:00`));
  const rupiah = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(1 / exchangeRate);
  status.textContent = `${isStale ? "Kurs tersimpan" : "Kurs acuan"}: 1 ${state.currency} ≈ Rp${rupiah} • ${rateDate}${isStale ? " (offline)" : ""}`;
}
function activateCurrency(currency, rate, date) {
  state.currency = currency;
  exchangeRate = rate;
  exchangeRateDate = date;
  try {
    localStorage.setItem(PREFERRED_CURRENCY_KEY, currency);
  } catch (error) {
    console.warn("Preferensi mata uang tidak dapat disimpan.", error);
  }
  persist();
  document.querySelector("#currency-select").value = currency;
  document.querySelector("#currency-prefix").textContent = currencySymbol();
  document.querySelector("#budget-currency-prefix").textContent = currencySymbol();
  renderExchangeRateStatus();
  updateCurrencyControls();
}
async function initializeExchangeRate() {
  if (state.currency === BASE_CURRENCY) {
    renderExchangeRateStatus();
    return;
  }
  const currency = state.currency;
  const cached = cachedExchangeRate(currency);
  if (cached) {
    exchangeRate = Number(cached.rate);
    exchangeRateDate = cached.date;
    updateCurrencyControls();
    renderExchangeRateStatus(true);
  } else {
    document.querySelector("#currency-rate-status").textContent = "Mengambil kurs terbaru…";
  }
  try {
    const latest = await fetchExchangeRate(currency);
    if (state.currency !== currency) return;
    exchangeRate = latest.rate;
    exchangeRateDate = latest.date;
    updateCurrencyControls();
    renderExchangeRateStatus();
  } catch (error) {
    if (state.currency !== currency) return;
    if (!cached) {
      document.querySelector("#currency-rate-status").textContent = `Kurs gagal dimuat: ${error.message}`;
      showToast(`Kurs ${currency} gagal dimuat: ${error.message}`);
    } else {
      document.querySelector("#currency-rate-status").textContent = `Kurs tersimpan digunakan; pembaruan gagal: ${error.message}`;
      showToast(`Pembaruan kurs gagal. Menggunakan kurs ${cached.date} yang tersimpan.`);
    }
  }
}
async function changeCurrency(currency) {
  const select = document.querySelector("#currency-select");
  select.disabled = true;
  if (currency === BASE_CURRENCY) {
    activateCurrency(BASE_CURRENCY, 1, null);
    showToast("Mata uang diubah ke IDR.");
    select.disabled = false;
    return;
  }
  document.querySelector("#currency-rate-status").textContent = `Mengambil kurs ${currency}…`;
  const cached = cachedExchangeRate(currency);
  try {
    const latest = await fetchExchangeRate(currency);
    activateCurrency(currency, latest.rate, latest.date);
    showToast(`Mata uang diubah ke ${currency} menggunakan kurs ${latest.date}.`);
  } catch (error) {
    if (cached) {
      activateCurrency(currency, Number(cached.rate), cached.date);
      renderExchangeRateStatus(true);
      document.querySelector("#currency-rate-status").textContent += ` • pembaruan gagal: ${error.message}`;
      showToast(`Kurs terbaru gagal dimuat. Menggunakan kurs ${cached.date} yang tersimpan.`);
    } else {
      select.value = state.currency;
      renderExchangeRateStatus();
      document.querySelector("#currency-rate-status").textContent = `Kurs ${currency} gagal dimuat: ${error.message}`;
      showToast(`Kurs ${currency} gagal dimuat: ${error.message}`);
    }
  } finally {
    select.disabled = false;
  }
}
function currencySymbol() {
  try {
    const parts = new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: state.currency,
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 0
    }).formatToParts(0);
    return parts.find(part => part.type === "currency")?.value || state.currency;
  } catch {
    return state.currency;
  }
}
function populateCurrencyOptions() {
  let names = null;
  try {
    names = new Intl.DisplayNames(["id"], { type: "currency" });
  } catch {}
  const select = document.querySelector("#currency-select");
  select.innerHTML = commonCurrencies.map(code => {
    const label = names?.of(code) || code;
    return `<option value="${code}">${escapeHTML(code)} — ${escapeHTML(label)}</option>`;
  }).join("");
  select.value = state.currency;
}
function updateCurrencyControls() {
  document.querySelector("#currency-prefix").textContent = currencySymbol();
  document.querySelector("#budget-currency-prefix").textContent = currencySymbol();
  document.querySelector("#threshold-currency-prefix").textContent = currencySymbol();
  renderNotificationSettings();
  renderSummary();
  renderTransactions();
  renderBudgets();
  renderReports();
}
function monthTransactions(date = today) {
  return state.transactions.filter(item => {
    const parsed = new Date(`${item.date}T00:00:00`);
    return parsed.getMonth() === date.getMonth() && parsed.getFullYear() === date.getFullYear();
  });
}
function dateLabel(value) {
  const date = new Date(`${value}T00:00:00`);
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" }).format(date);
}
function categoryIcon(category) {
  const [className, symbol] = iconByCategory[category] || iconByCategory.Lainnya;
  return `<span class="transaction-icon ${className}">${symbol}</span>`;
}
function transactionRow(item, includeActions = false) {
  const amountClass = item.type === "income" ? "amount-income" : "amount-expense";
  const sign = item.type === "income" ? "+" : "−";
  return `<tr><td><div class="transaction-name">${categoryIcon(item.category)}<span>${escapeHTML(item.name)}<small>${item.type === "income" ? "Pemasukan" : "Pengeluaran"}</small></span></div></td><td>${escapeHTML(item.category)}</td><td>${dateLabel(item.date)}</td>${includeActions ? `<td><span class="kind-pill ${item.type}">${item.type === "income" ? "Pemasukan" : "Pengeluaran"}</span></td>` : ""}<td class="${amountClass}">${sign}${money(item.amount)}</td>${includeActions ? `<td><button class="delete-row" data-delete="${escapeHTML(item.id)}" aria-label="Hapus ${escapeHTML(item.name)}">×</button></td>` : ""}</tr>`;
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toLocaleUpperCase("id-ID") || "M";
}
function setAvatar(element, profile) {
  element.textContent = profile.avatar ? "" : initials(profile.name);
  element.style.backgroundImage = profile.avatar ? `url("${profile.avatar}")` : "";
  element.classList.toggle("has-photo", Boolean(profile.avatar));
}
function renderProfile() {
  const profile = state.profile;
  document.querySelector("#sidebar-profile-name").textContent = profile.name;
  document.querySelector("#sidebar-profile-email").textContent = profile.email || "Keuangan pribadi";
  document.querySelector("#welcome-name").textContent = profile.name.trim().split(/\s+/)[0] || "Pengguna";
  setAvatar(document.querySelector("#sidebar-avatar"), profile);
  setAvatar(document.querySelector("#top-avatar"), profile);
  setAvatar(document.querySelector("#profile-preview"), profile);
  document.querySelector("#profile-name").value = profile.name;
  document.querySelector("#profile-email").value = profile.email;
}
function renderSummary() {
  const current = monthTransactions();
  const income = current.filter(item => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0);
  const expense = current.filter(item => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0);
  document.querySelector("#balance-total").textContent = balanceHidden ? "••••••••" : money(income - expense);
  document.querySelector("#income-total").textContent = money(income);
  document.querySelector("#expense-total").textContent = money(expense);
  document.querySelector("#donut-total").textContent = money(expense, true);
  const recent = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  document.querySelector("#recent-transactions").innerHTML = recent.map(item => transactionRow(item)).join("");
  document.querySelector("#recent-empty").classList.toggle("hidden", recent.length > 0);
  document.querySelector("#nav-count").textContent = state.transactions.length;
  renderProfile();
  renderCategorySummary(current);
  renderChart();
  renderBudgets(current);
  renderReports();
}
function renderCategorySummary(items) {
  const expenses = items.filter(item => item.type === "expense");
  const totals = {};
  expenses.forEach(item => totals[item.category] = (totals[item.category] || 0) + Number(item.amount));
  const ordered = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  const colors = ["#397b5e", "#77a88a", "#a9cbb3", "#c5d9c8", "#dde9dd", "#5a8b73", "#9eb8a4", "#cad7cb"];
  const sum = ordered.reduce((value, row) => value + row[1], 0);
  let running = 0;
  const segments = ordered.map(([, value], index) => {
    const start = sum ? running / sum * 100 : 0;
    running += value;
    return `${colors[index % colors.length]} ${start}% ${sum ? running / sum * 100 : 100}%`;
  });
  document.querySelector(".donut-chart").style.background = ordered.length ? `conic-gradient(${segments.join(",")})` : "#eceef4";
  document.querySelector("#category-legend").innerHTML = ordered.length
    ? ordered.slice(0, 4).map(([category, amount], index) => `<div class="category-item"><i style="background:${colors[index % colors.length]}"></i>${escapeHTML(category)}<strong>${sum ? Math.round(amount / sum * 100) : 0}%</strong></div>`).join("")
    : `<div class="category-item">Belum ada pengeluaran bulan ini</div>`;
}
function renderChart() {
  const names = Array.from({ length: chartPeriodMonths }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth() - chartPeriodMonths + index + 1, 1);
    return { date, label: new Intl.DateTimeFormat("id-ID", { month: "short" }).format(date) };
  });
  const totals = names.map(({ date }) => {
    const items = state.transactions.filter(item => {
      const itemDate = new Date(`${item.date}T00:00:00`);
      return itemDate.getMonth() === date.getMonth() && itemDate.getFullYear() === date.getFullYear();
    });
    return ["income", "expense"].map(type => items.filter(item => item.type === type).reduce((sum, item) => sum + Number(item.amount), 0));
  });
  const max = Math.max(12000000, ...totals.flat());
  document.querySelectorAll(".y-labels span").forEach((label, index) => {
    label.textContent = money(max * (4 - index) / 4, true);
  });
  document.querySelector("#bar-groups").style.setProperty("--chart-month-count", names.length);
  document.querySelector("#chart-months").style.setProperty("--chart-month-count", names.length);
  document.querySelector("#bar-groups").innerHTML = totals.map(([income, expense]) => `<div class="bar-group"><i class="bar income" style="height:${Math.max(2, income / max * 100)}%"></i><i class="bar expense" style="height:${Math.max(2, expense / max * 100)}%"></i></div>`).join("");
  document.querySelector("#chart-months").innerHTML = names.map(item => `<span>${item.label}</span>`).join("");
}
function renderTransactions() {
  const search = document.querySelector("#transaction-search").value.trim().toLowerCase();
  const category = document.querySelector("#category-filter").value;
  const date = document.querySelector("#transaction-date-filter").value;
  const filtered = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date)).filter(item =>
    (activeFilter === "all" || item.type === activeFilter) &&
    (category === "all" || item.category === category) &&
    (!date || item.date === date) &&
    (!search || item.name.toLowerCase().includes(search) || item.category.toLowerCase().includes(search))
  );
  document.querySelector("#all-transactions").innerHTML = filtered.map(item => transactionRow(item, true)).join("");
  document.querySelector("#transactions-empty").classList.toggle("hidden", filtered.length > 0);
  document.querySelector("#table-footer").textContent = filtered.length ? `${filtered.length} transaksi` : "";
  document.querySelector("#clear-date-filter").classList.toggle("hidden", !date);
}
function localDateISO(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function renderCalendar() {
  const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(calendarMonth);
  document.querySelector("#current-month").textContent = monthLabel;
  document.querySelector("#calendar-title").textContent = monthLabel;
  const start = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1);
  const mondayOffset = (start.getDay() + 6) % 7;
  const daysInMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: Math.ceil((mondayOffset + daysInMonth) / 7) * 7 }, (_, index) => {
    const date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), index - mondayOffset + 1);
    const iso = localDateISO(date);
    const hasTransactions = state.transactions.some(item => item.date === iso);
    const classes = ["calendar-day"];
    if (date.getMonth() !== calendarMonth.getMonth()) classes.push("outside-month");
    if (iso === dateISO()) classes.push("today");
    if (iso === selectedCalendarDate) classes.push("selected");
    return `<button type="button" class="${classes.join(" ")}" data-calendar-date="${iso}" aria-label="${escapeHTML(dateLabel(iso))}" aria-pressed="${iso === selectedCalendarDate}">${date.getDate()}${hasTransactions ? '<i></i>' : ""}</button>`;
  });
  document.querySelector("#calendar-days").innerHTML = days.join("");
}
function renderNotifications() {
  const unread = state.notifications.filter(item => !item.read).length;
  document.querySelector("#notification-dot").classList.toggle("hidden", unread === 0);
  document.querySelector("#notification-list").innerHTML = state.notifications.length
    ? state.notifications.slice(0, 30).map(item => `<article class="notification-item ${item.read ? "" : "unread"}"><span class="notification-mark"></span><div><p>${escapeHTML(item.message)}</p><time>${new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(item.created_at))}</time></div></article>`).join("")
    : '<p class="notification-empty">Belum ada notifikasi</p>';
}
function renderBudgets(items = monthTransactions()) {
  const expenseTotals = {};
  items.filter(item => item.type === "expense").forEach(item => expenseTotals[item.category] = (expenseTotals[item.category] || 0) + Number(item.amount));
  const totalBudget = getTotalBudget();
  const hasTotalBudget = Number.isFinite(totalBudget) && totalBudget > 0;
  const spent = Object.values(expenseTotals).reduce((sum, amount) => sum + amount, 0);
  document.querySelector("#budget-limit").textContent = hasTotalBudget ? money(totalBudget) : "Belum diatur";
  document.querySelector("#budget-spent").textContent = money(spent);
  document.querySelector("#budget-remaining").textContent = hasTotalBudget ? money(Math.max(0, totalBudget - spent)) : "—";
  document.querySelector("#budget-used-caption").textContent = hasTotalBudget ? `${Math.round(spent / totalBudget * 100)}% dari total anggaran kategori` : "Atur anggaran kategori untuk menghitung total";
  document.querySelector("#budget-month").textContent = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(today);
  document.querySelector("#budget-list").innerHTML = Object.entries(state.budgets).map(([category, limit]) => {
    const used = expenseTotals[category] || 0;
    const ratio = limit ? used / limit : 0;
    const progressClass = ratio >= 1 ? "over" : ratio >= .75 ? "warning" : "";
    return `<div class="budget-row"><div class="budget-meta"><div class="budget-category">${categoryIcon(category)}${escapeHTML(category)}</div><div class="budget-values"><strong>${money(used)}</strong> / ${money(Number(limit))}</div></div><div class="progress-track"><div class="progress-fill ${progressClass}" style="width:${Math.min(100, ratio * 100)}%"></div></div><div class="budget-caption"><span>${ratio >= 1 ? "Anggaran tercapai" : `Sisa ${money(Math.max(0, limit - used))}`}</span><span>${Math.round(ratio * 100)}%</span></div></div>`;
  }).join("");
}
function renderReports() {
  const endDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let startDate;
  let periodLabel;
  let chartGranularity = "day";
  switch (reportPeriod) {
    case "7days":
      startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 6);
      periodLabel = "7 hari terakhir";
      break;
    case "30days":
      startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 29);
      periodLabel = "30 hari terakhir";
      break;
    default:
      const previousYear = endDate.getFullYear() - 1;
      const lastDayOfPreviousYearMonth = new Date(previousYear, endDate.getMonth() + 1, 0).getDate();
      startDate = new Date(previousYear, endDate.getMonth(), Math.min(endDate.getDate(), lastDayOfPreviousYearMonth));
      periodLabel = "1 tahun terakhir";
      chartGranularity = "month";
  }
  const periodItems = state.transactions.filter(item => {
    const date = new Date(`${item.date}T00:00:00`);
    return date >= startDate && date <= endDate;
  });
  const income = periodItems.filter(item => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0);
  const expense = periodItems.filter(item => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0);
  document.querySelector("#report-income").textContent = money(income);
  document.querySelector("#report-expense").textContent = money(expense);
  document.querySelector("#report-net").textContent = money(income - expense);
  document.querySelector("#report-income-period").textContent = periodLabel;
  document.querySelector("#report-expense-period").textContent = periodLabel;
  document.querySelector("#report-chart-title").textContent = chartGranularity === "month" ? "Ringkasan bulanan" : "Ringkasan harian";
  const buckets = [];
  if (chartGranularity === "month") {
    for (const date = new Date(startDate.getFullYear(), startDate.getMonth(), 1); date <= endDate; date.setMonth(date.getMonth() + 1)) {
      buckets.push({
        key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
        label: new Intl.DateTimeFormat("id-ID", { month: "short", year: "2-digit" }).format(date)
      });
    }
  } else {
    for (const date = new Date(startDate); date <= endDate; date.setDate(date.getDate() + 1)) {
      buckets.push({ key: localDateISO(date), label: new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short" }).format(date) });
    }
  }
  const bucketTotals = buckets.map(bucket => {
    const items = periodItems.filter(item => chartGranularity === "month"
      ? item.date.startsWith(bucket.key)
      : item.date === bucket.key);
    return {
      label: bucket.label,
      income: items.filter(item => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0),
      expense: items.filter(item => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0)
    };
  });
  const max = Math.max(1, ...bucketTotals.flatMap(bucket => [bucket.income, bucket.expense]));
  const denseChart = bucketTotals.length > 14;
  document.querySelector("#report-bars").innerHTML = bucketTotals.map((bucket, index) => {
    const label = denseChart && index % 2 ? "" : bucket.label;
    return `<div class="report-month${denseChart ? " dense" : ""}" style="width:${100 / bucketTotals.length}%"><i style="height:${Math.max(2, bucket.income / max * 100)}%"></i><i style="height:${Math.max(2, bucket.expense / max * 100)}%"></i><span>${label}</span></div>`;
  }).join("");
  const categoryTotals = {};
  periodItems.filter(item => item.type === "expense").forEach(item => categoryTotals[item.category] = (categoryTotals[item.category] || 0) + Number(item.amount));
  const categories = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const highest = categories[0]?.[1] || 1;
  document.querySelector("#report-categories").innerHTML = categories.length ? categories.map(([category, amount]) => `<div><div class="report-category-head"><span>${escapeHTML(category)}</span><strong>${money(amount, true)}</strong></div><div class="report-category-track"><i style="width:${amount / highest * 100}%"></i></div></div>`).join("") : `<div class="empty-state"><p>Belum ada data pengeluaran untuk ${escapeHTML(periodLabel.toLowerCase())}.</p></div>`;
}
function navigate(page) {
  document.querySelectorAll(".page-view").forEach(view => view.classList.toggle("active", view.id === `page-${page}`));
  document.querySelectorAll(".nav-link[data-page]").forEach(link => link.classList.toggle("active", link.dataset.page === page));
  const labels = { dashboard: "Ringkasan", transactions: "Transaksi", budgets: "Anggaran", reports: "Laporan", settings: "Pengaturan" };
  document.querySelector("#page-crumb").textContent = labels[page] || labels.dashboard;
  if (page === "transactions") renderTransactions();
  document.querySelector("#sidebar").classList.remove("mobile-open");
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("show"), 2600);
}
const modal = document.querySelector("#transaction-modal");
const budgetModal = document.querySelector("#budget-modal");
const devicePinModal = document.querySelector("#device-pin-modal");
function openDevicePinModal() {
  const configured = Boolean(getDevicePin());
  document.querySelector("#device-pin-title").textContent = configured ? "Ubah PIN perangkat" : "Buat PIN perangkat";
  document.querySelector("#current-device-pin-field").classList.toggle("hidden", !configured);
  document.querySelector("#current-device-pin").required = configured;
  document.querySelector("#device-pin-form").reset();
  document.querySelector("#device-pin-error").textContent = "";
  devicePinModal.classList.add("open");
  devicePinModal.setAttribute("aria-hidden", "false");
  setTimeout(() => document.querySelector(configured ? "#current-device-pin" : "#new-device-pin").focus(), 30);
}
function closeDevicePinModal() {
  devicePinModal.classList.remove("open");
  devicePinModal.setAttribute("aria-hidden", "true");
}
function showAppLock() {
  document.body.classList.add("app-locked");
  document.querySelector("#app-lock-screen").setAttribute("aria-hidden", "false");
  document.querySelector("#unlock-pin").value = "";
  document.querySelector("#unlock-error").textContent = "";
  setTimeout(() => document.querySelector("#unlock-pin").focus(), 30);
}
function lockApplication() {
  if (!getDevicePin()) {
    openDevicePinModal();
    return;
  }
  try {
    localStorage.setItem(DEVICE_LOCKED_KEY, "true");
  } catch (error) {
    showToast(`Aplikasi tidak dapat dikunci: ${error.message}`);
    return;
  }
  closeDevicePinModal();
  showAppLock();
}
function openModal() {
  if (!requireMonthlyBudget()) return;
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
  const form = document.querySelector("#transaction-form");
  form.elements.date.value = selectedCalendarDate || dateISO();
  setTimeout(() => form.elements.name.focus(), 30);
}
function closeModal() {
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}
function closeBudgetModal() {
  budgetModal.classList.remove("open");
  budgetModal.setAttribute("aria-hidden", "true");
}
function requireMonthlyBudget() {
  if (getTotalBudget() > 0) return true;
  showToast("Atur anggaran kategori sebelum mencatat pemasukan atau pengeluaran.");
  return false;
}

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(today).toUpperCase();
document.querySelector("#transaction-form").elements.date.value = dateISO();
populateCurrencyOptions();
updateCurrencyControls();
initializeExchangeRate();
renderSummary();
renderCalendar();
renderNotifications();
renderDeviceLockSettings();
document.querySelector("#data-mode-label").textContent = "Data lokal";

document.querySelectorAll(".nav-link[data-page]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
document.querySelectorAll("[data-navigate]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.navigate)));
document.querySelectorAll("[data-open-modal]").forEach(button => button.addEventListener("click", openModal));
document.querySelector("#currency-select").addEventListener("change", event => changeCurrency(event.currentTarget.value));
document.querySelector("#chart-period").addEventListener("change", event => {
  chartPeriodMonths = Number(event.currentTarget.value);
  renderChart();
});
document.querySelector("#report-period").addEventListener("change", event => {
  reportPeriod = event.currentTarget.value;
  renderReports();
});
document.querySelector("#device-lock-button").addEventListener("click", lockApplication);
document.querySelector("#change-device-pin").addEventListener("click", openDevicePinModal);
document.querySelector("#close-device-pin-modal").addEventListener("click", closeDevicePinModal);
document.querySelector("#cancel-device-pin-modal").addEventListener("click", closeDevicePinModal);
devicePinModal.addEventListener("click", event => { if (event.target === devicePinModal) closeDevicePinModal(); });
document.querySelector("#device-pin-form").addEventListener("submit", async event => {
  event.preventDefault();
  const errorMessage = document.querySelector("#device-pin-error");
  const currentPin = document.querySelector("#current-device-pin").value;
  const newPin = document.querySelector("#new-device-pin").value;
  const confirmPin = document.querySelector("#confirm-device-pin").value;
  const existingPin = getDevicePin();
  if (existingPin) {
    try {
      if (!await verifyDevicePin(currentPin, existingPin)) {
        errorMessage.textContent = "PIN saat ini tidak sesuai.";
        return;
      }
    } catch (error) {
      errorMessage.textContent = `PIN tidak dapat diverifikasi: ${error.message}`;
      return;
    }
  }
  if (!/^\d{4,8}$/.test(newPin)) {
    errorMessage.textContent = "PIN harus terdiri dari 4 sampai 8 angka.";
    return;
  }
  if (newPin !== confirmPin) {
    errorMessage.textContent = "Ulangan PIN belum cocok.";
    return;
  }
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iterations = 120000;
    const hash = await deriveDevicePinHash(newPin, salt, iterations);
    localStorage.setItem(DEVICE_PIN_KEY, JSON.stringify({ salt: encodeBytes(salt), hash, iterations }));
    renderDeviceLockSettings();
    closeDevicePinModal();
    if (existingPin) showToast("PIN perangkat berhasil diubah.");
    else lockApplication();
  } catch (error) {
    errorMessage.textContent = `PIN gagal disimpan: ${error.message}`;
  }
});
document.querySelector("#unlock-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = document.querySelector("#unlock-pin");
  const errorMessage = document.querySelector("#unlock-error");
  const pin = getDevicePin();
  if (!pin) {
    errorMessage.textContent = "PIN tidak ditemukan. Aplikasi tidak dapat dibuka.";
    return;
  }
  try {
    if (!await verifyDevicePin(input.value, pin)) {
      errorMessage.textContent = "PIN tidak sesuai. Coba lagi.";
      input.select();
      return;
    }
    localStorage.removeItem(DEVICE_LOCKED_KEY);
    document.body.classList.remove("app-locked");
    document.querySelector("#app-lock-screen").setAttribute("aria-hidden", "true");
    input.value = "";
    errorMessage.textContent = "";
    await evaluateLowBalanceAlerts();
  } catch (error) {
    errorMessage.textContent = `Aplikasi tidak dapat dibuka: ${error.message}`;
  }
});
document.querySelector("#save-net-balance-threshold").addEventListener("click", async () => {
  const input = document.querySelector("#net-balance-threshold").value.trim();
  let threshold = null;
  if (input) {
    const displayAmount = Number(input);
    if (!Number.isFinite(displayAmount) || displayAmount <= 0) {
      showToast("Masukkan batas saldo bersih yang valid atau kosongkan untuk menonaktifkannya.");
      return;
    }
    try {
      threshold = baseAmountFromInput(displayAmount);
    } catch (error) {
      showToast(error.message);
      return;
    }
    if (threshold <= 0) {
      showToast("Batas saldo terlalu kecil untuk mata uang dasar.");
      return;
    }
  }
  state.netBalanceThreshold = threshold;
  persist();
  renderNotificationSettings();
  showToast(threshold === null ? "Peringatan saldo bersih dinonaktifkan." : "Batas peringatan saldo disimpan.");
  await evaluateLowBalanceAlerts();
});
document.querySelector("#close-modal").addEventListener("click", closeModal);
document.querySelector("#cancel-modal").addEventListener("click", closeModal);
modal.addEventListener("click", event => { if (event.target === modal) closeModal(); });
document.querySelector("#close-budget-modal").addEventListener("click", closeBudgetModal);
document.querySelector("#cancel-budget-modal").addEventListener("click", closeBudgetModal);
budgetModal.addEventListener("click", event => { if (event.target === budgetModal) closeBudgetModal(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") { closeModal(); closeBudgetModal(); closeDevicePinModal(); } });
document.querySelectorAll(".type-option").forEach(button => button.addEventListener("click", () => {
  document.querySelectorAll(".type-option").forEach(option => option.classList.toggle("active", option === button));
  document.querySelector("#transaction-form").elements.type.value = button.dataset.type;
}));
document.querySelector("#transaction-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!requireMonthlyBudget()) {
    closeModal();
    return;
  }
  const form = event.currentTarget;
  const data = new FormData(form);
  const amount = Number(data.get("amount"));
  if (!Number.isFinite(amount) || amount <= 0) { showToast("Masukkan jumlah transaksi yang valid."); return; }
  let baseAmount;
  try {
    baseAmount = baseAmountFromInput(amount);
  } catch (error) {
    showToast(error.message);
    return;
  }
  const transaction = { id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, name: String(data.get("name")).trim(), category: data.get("category"), type: data.get("type"), amount: baseAmount, date: data.get("date") };
  state.transactions.push(transaction);
  persist();
  renderSummary();
  renderTransactions();
  form.reset();
  form.elements.type.value = "expense";
  document.querySelectorAll(".type-option").forEach(option => option.classList.toggle("active", option.dataset.type === "expense"));
  closeModal();
  recordLocalNotification("Transaksi disimpan");
  showToast("Transaksi berhasil disimpan.");
  await evaluateLowBalanceAlerts();
});
document.querySelectorAll(".filter-tab").forEach(button => button.addEventListener("click", () => {
  activeFilter = button.dataset.filter;
  document.querySelectorAll(".filter-tab").forEach(tab => tab.classList.toggle("active", tab === button));
  renderTransactions();
}));
document.querySelector("#transaction-search").addEventListener("input", renderTransactions);
document.querySelector("#category-filter").addEventListener("change", renderTransactions);
document.querySelector("#transaction-date-filter").addEventListener("change", renderTransactions);
document.querySelector("#clear-date-filter").addEventListener("click", () => {
  document.querySelector("#transaction-date-filter").value = "";
  renderTransactions();
});
document.querySelector("#all-transactions").addEventListener("click", async event => {
  const button = event.target.closest("[data-delete]");
  if (!button) return;
  const transaction = state.transactions.find(item => item.id === button.dataset.delete);
  if (!transaction) return;
  state.transactions = state.transactions.filter(item => item.id !== button.dataset.delete);
  persist();
  renderSummary();
  renderTransactions();
  recordLocalNotification("Transaksi dihapus");
  showToast("Transaksi dihapus.");
  await evaluateLowBalanceAlerts();
});
document.querySelector("#toggle-balance").addEventListener("click", event => {
  balanceHidden = !balanceHidden;
  renderSummary();
  event.currentTarget.setAttribute("aria-label", balanceHidden ? "Tampilkan saldo" : "Sembunyikan saldo");
});
document.querySelector("#mobile-menu").addEventListener("click", () => document.querySelector("#sidebar").classList.toggle("mobile-open"));
document.querySelector("#top-avatar").addEventListener("click", () => navigate("settings"));
document.querySelector("#calendar-trigger").addEventListener("click", () => {
  const popover = document.querySelector("#calendar-popover");
  popover.classList.toggle("hidden");
  document.querySelector("#calendar-trigger").setAttribute("aria-expanded", String(!popover.classList.contains("hidden")));
});
document.querySelector("#calendar-previous").addEventListener("click", () => {
  calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1);
  renderCalendar();
});
document.querySelector("#calendar-next").addEventListener("click", () => {
  calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1);
  renderCalendar();
});
document.querySelector("#calendar-days").addEventListener("click", event => {
  const day = event.target.closest("[data-calendar-date]");
  if (!day) return;
  selectedCalendarDate = day.dataset.calendarDate;
  const selected = new Date(`${selectedCalendarDate}T00:00:00`);
  calendarMonth = new Date(selected.getFullYear(), selected.getMonth(), 1);
  renderCalendar();
});
document.querySelector("#calendar-today").addEventListener("click", () => {
  selectedCalendarDate = dateISO();
  calendarMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  renderCalendar();
});
document.querySelector("#calendar-apply").addEventListener("click", () => {
  document.querySelector("#transaction-date-filter").value = selectedCalendarDate;
  document.querySelector("#calendar-popover").classList.add("hidden");
  document.querySelector("#calendar-trigger").setAttribute("aria-expanded", "false");
  navigate("transactions");
  renderTransactions();
});
document.querySelector("#notification-trigger").addEventListener("click", () => {
  const popover = document.querySelector("#notification-popover");
  popover.classList.toggle("hidden");
  document.querySelector("#notification-trigger").setAttribute("aria-expanded", String(!popover.classList.contains("hidden")));
});
document.querySelector("#notifications-read-all").addEventListener("click", () => {
  state.notifications.forEach(item => item.read = true);
  persist();
  renderNotifications();
});
document.addEventListener("click", event => {
  const path = event.composedPath();
  if (!path.includes(document.querySelector(".calendar-control"))) {
    document.querySelector("#calendar-popover").classList.add("hidden");
    document.querySelector("#calendar-trigger").setAttribute("aria-expanded", "false");
  }
  if (!path.includes(document.querySelector(".notification-control"))) {
    document.querySelector("#notification-popover").classList.add("hidden");
    document.querySelector("#notification-trigger").setAttribute("aria-expanded", "false");
  }
});
let pendingAvatar = null;
async function optimizeProfilePhoto(file) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 512 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.82));
  if (!blob) throw new Error("Foto tidak dapat diproses.");
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(new Error("Foto tidak dapat dibaca.")));
    reader.readAsDataURL(blob);
  });
}
document.querySelector("#profile-photo").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    showToast("Pilih foto JPG, PNG, atau WebP maksimal 5 MB.");
    event.target.value = "";
    return;
  }
  try {
    pendingAvatar = await optimizeProfilePhoto(file);
    setAvatar(document.querySelector("#profile-preview"), { ...state.profile, avatar: pendingAvatar });
  } catch (error) {
    pendingAvatar = null;
    event.target.value = "";
    showToast(error.message || "Foto tidak dapat diproses.");
  }
});
document.querySelector("#profile-name").addEventListener("input", event => {
  setAvatar(document.querySelector("#profile-preview"), {
    ...state.profile,
    name: event.currentTarget.value,
    avatar: pendingAvatar === null ? state.profile.avatar : pendingAvatar
  });
});
document.querySelector("#remove-photo").addEventListener("click", () => {
  pendingAvatar = "";
  setAvatar(document.querySelector("#profile-preview"), { ...state.profile, avatar: "" });
  document.querySelector("#profile-photo").value = "";
});
document.querySelector("#profile-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.elements.name.value.trim();
  if (!name) {
    showToast("Nama tampilan tidak boleh kosong.");
    form.elements.name.focus();
    return;
  }
  const profile = {
    name,
    email: form.elements.email.value.trim(),
    avatar: pendingAvatar === null ? state.profile.avatar : pendingAvatar
  };
  state.profile = profile;
  persist();
  pendingAvatar = null;
  renderProfile();
  document.querySelector("#profile-photo").value = "";
  showToast("Profil berhasil diperbarui.");
});
document.querySelector("#edit-budgets").addEventListener("click", () => {
  if (exchangeRate === null) {
    showToast("Kurs mata uang belum tersedia.");
    return;
  }
  const form = document.querySelector("#budget-form");
  form.elements.category.value = Object.keys(state.budgets)[0];
  form.elements.amount.value = inputAmountFromBase(state.budgets[form.elements.category.value] || 0);
  budgetModal.classList.add("open");
  budgetModal.setAttribute("aria-hidden", "false");
});
document.querySelector("#budget-form").addEventListener("submit", event => {
  event.preventDefault();
  const form = event.currentTarget;
  const category = form.elements.category.value;
  const displayAmount = Number(form.elements.amount.value);
  if (!Number.isFinite(displayAmount) || displayAmount <= 0) { showToast("Masukkan nilai anggaran yang valid."); return; }
  let amount;
  try {
    amount = baseAmountFromInput(displayAmount);
  } catch (error) {
    showToast(error.message);
    return;
  }
  state.budgets[category] = amount;
  persist();
  renderBudgets();
  closeBudgetModal();
  showToast(`Anggaran ${category} berhasil diperbarui.`);
});

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Service worker tidak dapat didaftarkan.", error)));
}
if (localStorage.getItem(DEVICE_LOCKED_KEY) === "true" && getDevicePin()) showAppLock();
else {
  if (localStorage.getItem(DEVICE_LOCKED_KEY) === "true") localStorage.removeItem(DEVICE_LOCKED_KEY);
  evaluateLowBalanceAlerts();
}
