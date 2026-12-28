const STORAGE_KEY = "maruna-finance-v1";
const SUPABASE_CONFIG_KEY = "trackly-supabase-config-v1";
const SUPABASE_SESSION_KEY = "trackly-supabase-session-v1";
const FX_CACHE_KEY = "trackly-fx-rates-v1";
const PREFERRED_CURRENCY_KEY = "trackly-preferred-currency-v1";
const BASE_CURRENCY = "IDR";
const TOTAL_BUDGET_CATEGORY = "__monthly_total__";
const NET_BALANCE_THRESHOLD_CATEGORY = "__net_balance_threshold__";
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
let state = loadState();
let supabaseConfig = readStoredObject(SUPABASE_CONFIG_KEY);
let supabaseSession = readStoredObject(SUPABASE_SESSION_KEY);
let exchangeRateCache = readStoredObject(FX_CACHE_KEY) || {};
let exchangeRate = state.currency === BASE_CURRENCY ? 1 : null;
let exchangeRateDate = null;
let localStateBeforeCloud = JSON.parse(JSON.stringify(state));
let activeFilter = "all";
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
      return {
        ...saved,
        monthlyBudget: Number.isFinite(Number(saved.monthlyBudget)) && Number(saved.monthlyBudget) > 0 ? Number(saved.monthlyBudget) : null,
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
        monthlyBudget: null,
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
  return { transactions: [], budgets: { ...defaultBudgets }, monthlyBudget: null, netBalanceThreshold: null, notifications: [], profile: { name: "Pengguna Trackly", email: "", avatar: "" }, currency: preferredCurrency() || "IDR" };
}
function persist() {
  const key = supabaseSession?.user?.id ? `trackly-cloud-cache-${supabaseSession.user.id}` : STORAGE_KEY;
  localStorage.setItem(key, JSON.stringify(state));
}
function supabaseHeaders(token = supabaseConfig?.anonKey) {
  return { apikey: supabaseConfig.anonKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}
function supabaseErrorMessage(payload, response) {
  return payload?.msg || payload?.message || payload?.error_description || payload?.error || response.statusText || "Permintaan Supabase gagal.";
}
async function supabaseRequest(path, options = {}) {
  if (!supabaseConfig?.url || !supabaseConfig?.anonKey) throw new Error("Konfigurasi Supabase belum lengkap.");
  const url = `${supabaseConfig.url.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  const response = await fetch(url, {
    ...options,
    headers: { ...supabaseHeaders(options.token || supabaseSession?.access_token), ...options.headers }
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = { message: text }; }
  }
  if (!response.ok) throw new Error(supabaseErrorMessage(payload, response));
  return payload;
}
async function validAccessToken() {
  if (!supabaseSession?.access_token) throw new Error("Silakan masuk ke akun Supabase.");
  if (Date.now() < Number(supabaseSession.expires_at || 0) - 30000) return supabaseSession.access_token;
  if (!supabaseSession.refresh_token) throw new Error("Sesi berakhir. Silakan masuk kembali.");
  const refreshed = await supabaseRequest("auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    token: supabaseConfig.anonKey,
    body: JSON.stringify({ refresh_token: supabaseSession.refresh_token })
  });
  supabaseSession = {
    ...refreshed,
    expires_at: Date.now() + Number(refreshed.expires_in || 3600) * 1000
  };
  localStorage.setItem(SUPABASE_SESSION_KEY, JSON.stringify(supabaseSession));
  return supabaseSession.access_token;
}
async function cloudRequest(path, options = {}) {
  const token = await validAccessToken();
  return supabaseRequest(`rest/v1/${path}`, { ...options, token });
}
async function loadCloudState() {
  const userId = supabaseSession.user.id;
  const [transactions, budgets, profiles, notifications] = await Promise.all([
    cloudRequest(`transactions?select=id,name,category,type,amount,date&order=date.desc`),
    cloudRequest("budgets?select=category,amount"),
    cloudRequest(`profiles?select=display_name,email,avatar&user_id=eq.${encodeURIComponent(userId)}&limit=1`),
    cloudRequest("notifications?select=id,message,created_at,read&order=created_at.desc&limit=30")
  ]);
  localStateBeforeCloud = loadState();
  const monthlyBudgetRecord = budgets.find(item => item.category === TOTAL_BUDGET_CATEGORY);
  const netBalanceThresholdRecord = budgets.find(item => item.category === NET_BALANCE_THRESHOLD_CATEGORY);
  state = {
    transactions: transactions.map(item => ({ ...item, amount: Number(item.amount) })),
    budgets: { ...defaultBudgets, ...Object.fromEntries(budgets.filter(item => ![TOTAL_BUDGET_CATEGORY, NET_BALANCE_THRESHOLD_CATEGORY].includes(item.category)).map(item => [item.category, Number(item.amount)])) },
    monthlyBudget: Number(monthlyBudgetRecord?.amount) > 0 ? Number(monthlyBudgetRecord.amount) : localStateBeforeCloud.monthlyBudget,
    netBalanceThreshold: Number(netBalanceThresholdRecord?.amount) > 0 ? Number(netBalanceThresholdRecord.amount) : localStateBeforeCloud.netBalanceThreshold,
    notifications,
    profile: profiles[0]
      ? { name: profiles[0].display_name, email: profiles[0].email || "", avatar: profiles[0].avatar || "" }
      : { name: supabaseSession.user.email?.split("@")[0] || "Pengguna Trackly", email: supabaseSession.user.email || "", avatar: "" },
    currency: preferredCurrency() || localStateBeforeCloud.currency || state.currency || "IDR"
  };
  persist();
  const remoteHasData = transactions.length > 0 || budgets.length > 0 || profiles.length > 0 || notifications.length > 0;
  document.querySelector("#upload-local-data").classList.toggle("hidden", remoteHasData || !hasLocalData(localStateBeforeCloud));
  renderSummary();
  renderTransactions();
  renderNotifications();
  updateDatabaseStatus();
  await evaluateLowBalanceAlerts();
}
function hasLocalData(candidate) {
  return candidate.transactions.length > 0 ||
    candidate.profile.name !== "Pengguna Trackly" ||
    Boolean(candidate.profile.email || candidate.profile.avatar) ||
    candidate.monthlyBudget !== null ||
    candidate.netBalanceThreshold !== null ||
    Object.entries(candidate.budgets).some(([category, amount]) => defaultBudgets[category] !== amount);
}
async function saveCloudNotification(message) {
  const notification = { id: crypto.randomUUID(), message, created_at: new Date().toISOString(), read: false };
  await cloudRequest("notifications", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ ...notification, user_id: supabaseSession.user.id })
  });
  state.notifications.unshift(notification);
  state.notifications = state.notifications.slice(0, 30);
  persist();
  renderNotifications();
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
async function sendPushToDevices(message) {
  if (!supabaseSession || !supabaseConfig?.vapidPublicKey) return;
  const token = await validAccessToken();
  const response = await fetch(`${supabaseConfig.url}/functions/v1/send-push`, {
    method: "POST",
    headers: {
      apikey: supabaseConfig.anonKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      title: "Peringatan keuangan Trackly",
      body: message,
      url: new URL("./", location.href).href,
      tag: `${message.startsWith("Peringatan anggaran menipis:") ? "budget" : "balance"}-${today.getFullYear()}-${today.getMonth() + 1}`
    })
  });
  const responseText = await response.text();
  if (!response.ok) throw new Error(responseText || response.statusText || "Layanan push gagal.");
}
async function createAlertNotification(message) {
  if (supabaseSession) {
    try {
      await saveCloudNotification(message);
    } catch (error) {
      recordLocalNotification(message);
      showToast(`Peringatan tersimpan di perangkat ini; sinkronisasi gagal: ${error.message}`);
    }
    if (supabaseConfig?.vapidPublicKey) {
      try {
        await sendPushToDevices(message);
      } catch (error) {
        showToast(`Peringatan tersimpan, tetapi push gagal: ${error.message}`);
      }
    }
    return;
  }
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
  if (state.monthlyBudget > 0 && expense > 0 && state.monthlyBudget - expense <= state.monthlyBudget * 0.1 && !hasCurrentMonthAlert(budgetPrefix)) {
    const remaining = Math.max(0, state.monthlyBudget - expense);
    await createAlertNotification(`${budgetPrefix} sisa anggaran ${money(remaining)} untuk ${period}.`);
  }
  const balancePrefix = "Peringatan saldo bersih:";
  const netBalance = income - expense;
  if (state.netBalanceThreshold > 0 && netBalance <= state.netBalanceThreshold && !hasCurrentMonthAlert(balancePrefix)) {
    await createAlertNotification(`${balancePrefix} saldo ${money(netBalance)} mencapai batas ${money(state.netBalanceThreshold)} untuk ${period}.`);
  }
}
function updateDatabaseStatus(message) {
  const connected = Boolean(supabaseConfig?.url && supabaseConfig?.anonKey);
  const signedIn = Boolean(supabaseSession?.access_token);
  const label = message || (signedIn ? `Tersinkron • ${supabaseSession.user.email}` : connected ? "Konfigurasi tersimpan • masuk untuk sinkronisasi" : "Database lokal • data tersimpan di browser ini");
  document.querySelector("#database-status").textContent = label;
  document.querySelector("#data-mode-label").textContent = signedIn ? "Sinkronisasi cloud aktif" : "Database lokal";
  document.querySelector("#auth-form").classList.toggle("hidden", !connected || signedIn);
  document.querySelector("#sign-out").classList.toggle("hidden", !signedIn);
  document.querySelector("#clear-supabase-config").classList.toggle("hidden", !connected);
  document.querySelector("#supabase-url").value = supabaseConfig?.url || "";
  document.querySelector("#supabase-anon-key").value = supabaseConfig?.anonKey || "";
  document.querySelector("#supabase-vapid-public-key").value = supabaseConfig?.vapidPublicKey || "";
  document.querySelector("#supabase-url").disabled = signedIn;
  document.querySelector("#supabase-anon-key").disabled = signedIn;
  document.querySelector("#supabase-vapid-public-key").disabled = signedIn;
  document.querySelector("#save-supabase-config").disabled = signedIn;
  renderNotificationSettings();
  updatePushNotificationControls();
}
function renderNotificationSettings() {
  const field = document.querySelector("#net-balance-threshold");
  if (document.activeElement !== field) {
    field.value = state.netBalanceThreshold ? inputAmountFromBase(state.netBalanceThreshold) : "";
  }
}
async function updatePushNotificationControls(message) {
  const status = document.querySelector("#push-notification-status");
  const enableButton = document.querySelector("#enable-push-notifications");
  const disableButton = document.querySelector("#disable-push-notifications");
  const supported = window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const hasPushConfig = Boolean(supabaseConfig?.vapidPublicKey);
  const signedIn = Boolean(supabaseSession?.access_token);
  enableButton.classList.remove("hidden");
  enableButton.disabled = !supported || !hasPushConfig || !signedIn;
  disableButton.classList.add("hidden");
  if (!supported) {
    status.textContent = message || "Browser ini tidak mendukung push; iPhone harus memasang aplikasi ke Layar Utama.";
    return;
  }
  if (!signedIn) {
    status.textContent = message || "Masuk ke akun Supabase di setiap perangkat agar push dapat dikirim ke semuanya.";
    return;
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      enableButton.classList.add("hidden");
      disableButton.classList.remove("hidden");
      status.textContent = message || (Notification.permission === "granted" ? "Push aktif di perangkat ini." : "Langganan push perangkat ini ditemukan.");
      return;
    }
  } catch (error) {
    status.textContent = `Status push tidak dapat diperiksa: ${error.message}`;
    return;
  }
  if (!hasPushConfig) {
    status.textContent = message || "Simpan kunci publik VAPID dan konfigurasi Supabase untuk mengaktifkan push.";
    return;
  }
  enableButton.classList.remove("hidden");
  status.textContent = message || (Notification.permission === "denied" ? "Izin notifikasi diblokir di pengaturan browser." : "Push belum diaktifkan di perangkat ini.");
}
function pushKeyBytes(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}
async function enablePushNotifications() {
  if (!supabaseSession) {
    showToast("Masuk ke akun Supabase di perangkat ini terlebih dahulu.");
    return;
  }
  if (!supabaseConfig?.vapidPublicKey) {
    showToast("Masukkan kunci publik VAPID pada konfigurasi Supabase.");
    return;
  }
  const button = document.querySelector("#enable-push-notifications");
  button.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      await updatePushNotificationControls(permission === "denied" ? "Izin notifikasi ditolak; ubah izin situs di pengaturan browser." : "Izin notifikasi belum diberikan.");
      return;
    }
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: pushKeyBytes(supabaseConfig.vapidPublicKey)
    });
    await cloudRequest("push_subscriptions?on_conflict=user_id,endpoint", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        user_id: supabaseSession.user.id,
        endpoint: subscription.endpoint,
        subscription: subscription.toJSON()
      })
    });
    showToast("Notifikasi perangkat berhasil diaktifkan.");
    await updatePushNotificationControls();
  } catch (error) {
    showToast(`Notifikasi push gagal diaktifkan: ${error.message}`);
    await updatePushNotificationControls(`Aktivasi push gagal: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}
async function disablePushNotifications() {
  const button = document.querySelector("#disable-push-notifications");
  button.disabled = true;
  try {
    await removeCurrentPushSubscription();
    showToast("Notifikasi perangkat dinonaktifkan.");
    await updatePushNotificationControls();
  } catch (error) {
    showToast(`Notifikasi push gagal dinonaktifkan: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}
async function removeCurrentPushSubscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  if (supabaseSession) {
    await cloudRequest(`push_subscriptions?endpoint=eq.${encodeURIComponent(subscription.endpoint)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" }
    });
  }
  await subscription.unsubscribe();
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
  document.querySelector("#total-budget-currency-prefix").textContent = currencySymbol();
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
  const names = [];
  for (let offset = 5; offset >= 0; offset--) {
    const date = new Date(today.getFullYear(), today.getMonth() - offset, 1);
    names.push({ date, label: new Intl.DateTimeFormat("id-ID", { month: "short" }).format(date) });
  }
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
  const totalBudget = state.monthlyBudget;
  const hasTotalBudget = Number.isFinite(totalBudget) && totalBudget > 0;
  const spent = Object.values(expenseTotals).reduce((sum, amount) => sum + amount, 0);
  document.querySelector("#budget-limit").textContent = hasTotalBudget ? money(totalBudget) : "Belum diatur";
  document.querySelector("#budget-spent").textContent = money(spent);
  document.querySelector("#budget-remaining").textContent = hasTotalBudget ? money(Math.max(0, totalBudget - spent)) : "—";
  document.querySelector("#budget-used-caption").textContent = hasTotalBudget ? `${Math.round(spent / totalBudget * 100)}% dari anggaran` : "Atur total sebelum mencatat transaksi";
  document.querySelector("#edit-total-budget").textContent = hasTotalBudget ? "Ubah total" : "Atur total";
  document.querySelector("#budget-month").textContent = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(today);
  document.querySelector("#budget-list").innerHTML = Object.entries(state.budgets).map(([category, limit]) => {
    const used = expenseTotals[category] || 0;
    const ratio = limit ? used / limit : 0;
    const progressClass = ratio >= 1 ? "over" : ratio >= .75 ? "warning" : "";
    return `<div class="budget-row"><div class="budget-meta"><div class="budget-category">${categoryIcon(category)}${escapeHTML(category)}</div><div class="budget-values"><strong>${money(used)}</strong> / ${money(Number(limit))}</div></div><div class="progress-track"><div class="progress-fill ${progressClass}" style="width:${Math.min(100, ratio * 100)}%"></div></div><div class="budget-caption"><span>${ratio >= 1 ? "Anggaran tercapai" : `Sisa ${money(Math.max(0, limit - used))}`}</span><span>${Math.round(ratio * 100)}%</span></div></div>`;
  }).join("");
}
function renderReports() {
  const yearItems = state.transactions.filter(item => new Date(`${item.date}T00:00:00`).getFullYear() === today.getFullYear());
  const income = yearItems.filter(item => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0);
  const expense = yearItems.filter(item => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0);
  document.querySelector("#report-income").textContent = money(income);
  document.querySelector("#report-expense").textContent = money(expense);
  document.querySelector("#report-net").textContent = money(income - expense);
  const months = Array.from({ length: 12 }, (_, month) => {
    const items = yearItems.filter(item => new Date(`${item.date}T00:00:00`).getMonth() === month);
    return [items.filter(item => item.type === "income").reduce((sum, item) => sum + Number(item.amount), 0), items.filter(item => item.type === "expense").reduce((sum, item) => sum + Number(item.amount), 0)];
  });
  const max = Math.max(1, ...months.flat());
  document.querySelector("#report-bars").innerHTML = months.map(([inc, exp], index) => `<div class="report-month"><i style="height:${Math.max(2, inc / max * 100)}%"></i><i style="height:${Math.max(2, exp / max * 100)}%"></i><span>${new Intl.DateTimeFormat("id-ID", { month: "short" }).format(new Date(today.getFullYear(), index, 1))}</span></div>`).join("");
  const categoryTotals = {};
  yearItems.filter(item => item.type === "expense").forEach(item => categoryTotals[item.category] = (categoryTotals[item.category] || 0) + Number(item.amount));
  const categories = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const highest = categories[0]?.[1] || 1;
  document.querySelector("#report-categories").innerHTML = categories.length ? categories.map(([category, amount]) => `<div><div class="report-category-head"><span>${escapeHTML(category)}</span><strong>${money(amount, true)}</strong></div><div class="report-category-track"><i style="width:${amount / highest * 100}%"></i></div></div>`).join("") : `<div class="empty-state"><p>Belum ada data pengeluaran tahun ini.</p></div>`;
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
const totalBudgetModal = document.querySelector("#total-budget-modal");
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
function openTotalBudgetModal() {
  if (exchangeRate === null) {
    showToast("Kurs mata uang belum tersedia.");
    return;
  }
  const form = document.querySelector("#total-budget-form");
  form.elements.amount.value = state.monthlyBudget ? inputAmountFromBase(state.monthlyBudget) : "";
  totalBudgetModal.classList.add("open");
  totalBudgetModal.setAttribute("aria-hidden", "false");
  setTimeout(() => form.elements.amount.focus(), 30);
}
function closeTotalBudgetModal() {
  totalBudgetModal.classList.remove("open");
  totalBudgetModal.setAttribute("aria-hidden", "true");
}
function requireMonthlyBudget() {
  if (Number.isFinite(state.monthlyBudget) && state.monthlyBudget > 0) return true;
  showToast("Atur total anggaran bulanan sebelum mencatat pemasukan atau pengeluaran.");
  openTotalBudgetModal();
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
updateDatabaseStatus();

document.querySelectorAll(".nav-link[data-page]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
document.querySelectorAll("[data-navigate]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.navigate)));
document.querySelectorAll("[data-open-modal]").forEach(button => button.addEventListener("click", openModal));
document.querySelector("#currency-select").addEventListener("change", event => changeCurrency(event.currentTarget.value));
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
  if (supabaseSession) {
    try {
      if (threshold === null) {
        await cloudRequest(`budgets?category=eq.${encodeURIComponent(NET_BALANCE_THRESHOLD_CATEGORY)}`, {
          method: "DELETE",
          headers: { Prefer: "return=minimal" }
        });
      } else {
        await cloudRequest("budgets?on_conflict=user_id,category", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ user_id: supabaseSession.user.id, category: NET_BALANCE_THRESHOLD_CATEGORY, amount: threshold })
        });
      }
    } catch (error) {
      showToast(`Batas saldo gagal disinkronkan: ${error.message}`);
      return;
    }
  }
  state.netBalanceThreshold = threshold;
  persist();
  renderNotificationSettings();
  showToast(threshold === null ? "Peringatan saldo bersih dinonaktifkan." : "Batas peringatan saldo disimpan.");
  await evaluateLowBalanceAlerts();
});
document.querySelector("#enable-push-notifications").addEventListener("click", enablePushNotifications);
document.querySelector("#disable-push-notifications").addEventListener("click", disablePushNotifications);
document.querySelector("#close-modal").addEventListener("click", closeModal);
document.querySelector("#cancel-modal").addEventListener("click", closeModal);
modal.addEventListener("click", event => { if (event.target === modal) closeModal(); });
document.querySelector("#close-budget-modal").addEventListener("click", closeBudgetModal);
document.querySelector("#cancel-budget-modal").addEventListener("click", closeBudgetModal);
budgetModal.addEventListener("click", event => { if (event.target === budgetModal) closeBudgetModal(); });
document.querySelector("#edit-total-budget").addEventListener("click", openTotalBudgetModal);
document.querySelector("#close-total-budget-modal").addEventListener("click", closeTotalBudgetModal);
document.querySelector("#cancel-total-budget-modal").addEventListener("click", closeTotalBudgetModal);
totalBudgetModal.addEventListener("click", event => { if (event.target === totalBudgetModal) closeTotalBudgetModal(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") { closeModal(); closeBudgetModal(); closeTotalBudgetModal(); } });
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
  if (supabaseSession) {
    try {
      await cloudRequest("transactions", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ ...transaction, user_id: supabaseSession.user.id }) });
    } catch (error) {
      showToast(`Transaksi gagal disimpan: ${error.message}`);
      return;
    }
  }
  state.transactions.push(transaction);
  persist();
  renderSummary();
  renderTransactions();
  form.reset();
  form.elements.type.value = "expense";
  document.querySelectorAll(".type-option").forEach(option => option.classList.toggle("active", option.dataset.type === "expense"));
  closeModal();
  if (supabaseSession) {
    try {
      await saveCloudNotification("Transaksi disimpan");
      await sendPushToDevices("Transaksi disimpan");
      showToast("Transaksi berhasil disimpan.");
    } catch (error) {
      showToast(`Transaksi tersimpan, notifikasi gagal: ${error.message}`);
    }
  } else {
    recordLocalNotification("Transaksi disimpan");
    showToast("Transaksi berhasil disimpan.");
  }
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
  if (supabaseSession) {
    try {
      await cloudRequest(`transactions?id=eq.${encodeURIComponent(transaction.id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    } catch (error) {
      showToast(`Transaksi gagal dihapus: ${error.message}`);
      return;
    }
  }
  state.transactions = state.transactions.filter(item => item.id !== button.dataset.delete);
  persist();
  renderSummary();
  renderTransactions();
  if (supabaseSession) {
    try {
      await saveCloudNotification("Transaksi dihapus");
      await sendPushToDevices("Transaksi dihapus");
      showToast("Transaksi dihapus.");
    } catch (error) {
      showToast(`Transaksi dihapus, notifikasi gagal: ${error.message}`);
    }
  } else {
    recordLocalNotification("Transaksi dihapus");
    showToast("Transaksi dihapus.");
  }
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
document.querySelector("#notifications-read-all").addEventListener("click", async () => {
  if (supabaseSession) {
    try {
      await cloudRequest("notifications?read=eq.false", { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ read: true }) });
    } catch (error) {
      showToast(`Notifikasi gagal diperbarui: ${error.message}`);
      return;
    }
  }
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
document.querySelector("#save-supabase-config").addEventListener("click", () => {
  const url = document.querySelector("#supabase-url").value.trim().replace(/\/+$/, "");
  const anonKey = document.querySelector("#supabase-anon-key").value.trim();
  const vapidPublicKey = document.querySelector("#supabase-vapid-public-key").value.trim();
  try {
    const parsedUrl = new URL(url);
    if (!["https:", "http:"].includes(parsedUrl.protocol) || (parsedUrl.protocol === "http:" && !["localhost", "127.0.0.1"].includes(parsedUrl.hostname)) || !anonKey) throw new Error();
  } catch {
    showToast("Masukkan URL proyek dan anon/public key Supabase yang valid.");
    return;
  }
  if (vapidPublicKey) {
    try {
      const key = pushKeyBytes(vapidPublicKey);
      if (key.length !== 65 || key[0] !== 4) throw new Error();
    } catch {
      showToast("Kunci publik VAPID tidak valid.");
      return;
    }
  }
  supabaseConfig = { url, anonKey, vapidPublicKey };
  localStorage.setItem(SUPABASE_CONFIG_KEY, JSON.stringify(supabaseConfig));
  updateDatabaseStatus();
  showToast("Konfigurasi Supabase disimpan.");
});
document.querySelector("#clear-supabase-config").addEventListener("click", () => {
  if (supabaseSession) return;
  localStorage.removeItem(SUPABASE_CONFIG_KEY);
  supabaseConfig = null;
  updateDatabaseStatus();
});
async function authenticate(mode) {
  const form = document.querySelector("#auth-form");
  if (!form.reportValidity()) return;
  const email = document.querySelector("#auth-email").value.trim();
  const password = document.querySelector("#auth-password").value;
  const button = document.querySelector(mode === "login" ? "#sign-in" : "#sign-up");
  button.disabled = true;
  try {
    const result = await supabaseRequest(mode === "login" ? "auth/v1/token?grant_type=password" : "auth/v1/signup", {
      method: "POST",
      token: supabaseConfig.anonKey,
      body: JSON.stringify({ email, password })
    });
    if (!result.access_token) {
      document.querySelector("#auth-message").textContent = "Periksa email untuk mengonfirmasi akun, lalu masuk.";
      return;
    }
    supabaseSession = { ...result, expires_at: Date.now() + Number(result.expires_in || 3600) * 1000 };
    localStorage.setItem(SUPABASE_SESSION_KEY, JSON.stringify(supabaseSession));
    document.querySelector("#auth-message").textContent = "";
    updateDatabaseStatus("Mengambil data akun...");
    await loadCloudState();
    showToast(mode === "login" ? "Berhasil masuk." : "Akun berhasil dibuat.");
  } catch (error) {
    updateDatabaseStatus(`Koneksi gagal • ${error.message}`);
    showToast(`Autentikasi gagal: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}
document.querySelector("#sign-in").addEventListener("click", () => authenticate("login"));
document.querySelector("#sign-up").addEventListener("click", () => authenticate("signup"));
document.querySelector("#sign-out").addEventListener("click", async () => {
  const button = document.querySelector("#sign-out");
  button.disabled = true;
  try {
    await removeCurrentPushSubscription();
  } catch (error) {
    showToast(`Keluar dibatalkan karena push belum dapat dinonaktifkan: ${error.message}`);
    button.disabled = false;
    return;
  }
  try {
    if (supabaseSession?.access_token) await supabaseRequest("auth/v1/logout", { method: "POST", token: supabaseSession.access_token });
  } catch (error) {
    showToast(`Sesi lokal ditutup, tetapi server menolak logout: ${error.message}`);
  }
  supabaseSession = null;
  localStorage.removeItem(SUPABASE_SESSION_KEY);
  state = loadState();
  renderSummary();
  renderTransactions();
  renderNotifications();
  updateDatabaseStatus();
  button.disabled = false;
});
document.querySelector("#upload-local-data").addEventListener("click", async event => {
  const button = event.currentTarget;
  const userId = supabaseSession?.user?.id;
  if (!userId) return;
  button.disabled = true;
  try {
    if (localStateBeforeCloud.transactions.length) {
      await cloudRequest("transactions?on_conflict=id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(localStateBeforeCloud.transactions.map(item => ({ ...item, user_id: userId })))
      });
    }
    await cloudRequest("budgets?on_conflict=user_id,category", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([
        ...Object.entries(localStateBeforeCloud.budgets).map(([category, amount]) => ({ user_id: userId, category, amount })),
        ...(localStateBeforeCloud.monthlyBudget ? [{ user_id: userId, category: TOTAL_BUDGET_CATEGORY, amount: localStateBeforeCloud.monthlyBudget }] : []),
        ...(localStateBeforeCloud.netBalanceThreshold ? [{ user_id: userId, category: NET_BALANCE_THRESHOLD_CATEGORY, amount: localStateBeforeCloud.netBalanceThreshold }] : [])
      ])
    });
    await cloudRequest("profiles?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: userId, display_name: localStateBeforeCloud.profile.name, email: localStateBeforeCloud.profile.email, avatar: localStateBeforeCloud.profile.avatar })
    });
    await loadCloudState();
    showToast("Data perangkat berhasil dikirim ke akun.");
  } catch (error) {
    showToast(`Data belum berhasil dikirim: ${error.message}`);
  } finally {
    button.disabled = false;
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
  if (supabaseSession) {
    try {
      await cloudRequest("profiles?on_conflict=user_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: supabaseSession.user.id, display_name: profile.name, email: profile.email, avatar: profile.avatar })
      });
    } catch (error) {
      showToast(`Profil gagal disinkronkan: ${error.message}`);
      return;
    }
  }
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
document.querySelector("#total-budget-form").addEventListener("submit", async event => {
  event.preventDefault();
  const displayAmount = Number(event.currentTarget.elements.amount.value);
  if (!Number.isFinite(displayAmount) || displayAmount <= 0) {
    showToast("Masukkan total anggaran yang valid.");
    return;
  }
  let amount;
  try {
    amount = baseAmountFromInput(displayAmount);
  } catch (error) {
    showToast(error.message);
    return;
  }
  if (supabaseSession) {
    try {
      await cloudRequest("budgets?on_conflict=user_id,category", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: supabaseSession.user.id, category: TOTAL_BUDGET_CATEGORY, amount })
      });
    } catch (error) {
      showToast(`Total anggaran gagal disinkronkan: ${error.message}`);
      return;
    }
  }
  state.monthlyBudget = amount;
  persist();
  renderBudgets();
  closeTotalBudgetModal();
  showToast("Total anggaran bulanan berhasil disimpan.");
  await evaluateLowBalanceAlerts();
});
document.querySelector("#budget-form").addEventListener("submit", async event => {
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
  if (supabaseSession) {
    try {
      await cloudRequest("budgets?on_conflict=user_id,category", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: supabaseSession.user.id, category, amount })
      });
    } catch (error) {
      showToast(`Anggaran gagal disinkronkan: ${error.message}`);
      return;
    }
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
if (supabaseConfig?.url && supabaseConfig?.anonKey && supabaseSession?.access_token) {
  updateDatabaseStatus("Mengambil data akun...");
  loadCloudState().catch(error => {
    updateDatabaseStatus(`Sinkronisasi gagal • ${error.message}`);
    showToast(`Data akun gagal dimuat: ${error.message}`);
  });
} else evaluateLowBalanceAlerts();
