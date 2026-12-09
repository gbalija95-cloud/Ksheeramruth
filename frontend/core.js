/* Ksheeramruth frontend core: API calls, session, page shell, shared helpers.
   Portals register themselves in KS.views (customer.js, partner.js, admin.js). */
(() => {
  "use strict";

  const cfg = Object.assign({ API: "http://localhost:8000", MAP_CENTER: [20.5937, 78.9629], MAP_ZOOM: 5, OSRM: "" }, window.KS_CONFIG);
  const API = cfg.API.replace(/\/$/, "");
  const root = document.getElementById("app");

  const KS = (window.KS = {
    cfg, views: {}, root,
    ui: { authMode: "login", resetToken: new URLSearchParams(window.location.search).get("reset_token"), tab: null, pricing: null, payInfo: null },
    labels: {
      size: { HALF_LITRE: "Half litre", FULL_LITRE: "Full litre" },
      slot: { MORNING: "Morning", EVENING: "Evening" },
      role: { CUSTOMER: "Customer", DELIVERY_PARTNER: "Delivery partner", ADMIN: "Admin" },
      pay: { CASH: "Cash on delivery", UPI: "UPI prepaid", POSTPAID: "Legacy UPI postpaid" },
    },
  });
  if (KS.ui.resetToken) {
    KS.ui.authMode = "reset";
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  const appUrl = window.location.pathname + window.location.search + window.location.hash;
  const appHistoryState = (extra = {}) => ({
    ksApp: true, mode: KS.ui.authMode, tab: KS.ui.tab, ...extra,
  });
  const pushAppHistory = (extra = {}) => window.history.pushState(appHistoryState(extra), "", appUrl);
  const replaceAppHistory = (extra = {}) => window.history.replaceState(appHistoryState(extra), "", appUrl);
  window.history.replaceState(appHistoryState({ root: true }), "", appUrl);
  window.history.pushState(appHistoryState({ guard: true }), "", appUrl);
  window.addEventListener("popstate", (event) => {
    const state = event.state;
    if (!state?.ksApp) {
      // Keep the browser on this SPA if there is no earlier in-app screen to return to.
      window.history.pushState(appHistoryState({ guard: true }), "", appUrl);
      return;
    }
    KS.ui.authMode = state.mode || "login";
    KS.ui.tab = state.tab || null;
    KS.render();
    if (state.root) window.history.pushState(appHistoryState({ guard: true }), "", appUrl);
  });

  /* ---------------------------------------------------------- helpers */
  KS.esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  KS.rupee = (n) => "₹" + Number(n).toLocaleString("en-IN");
  KS.ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  KS.addDays = (str, n) => { const d = new Date(str + "T00:00:00"); d.setDate(d.getDate() + n); return KS.ymd(d); };
  KS.today = () => KS.ymd(new Date());
  KS.fmtDate = (str) => new Date(str + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  KS.fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  KS.cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();
  KS.defaultSlot = () => (new Date().getHours() < 14 ? "MORNING" : "EVENING");
  KS.mapsLink = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;

  KS.icon = `<img class="brand-mark" src="ksheeramruth-mark.png?v=20261204" alt="" aria-hidden="true">`;
  KS.wordmark = `<img class="brand-wordmark" src="ksheeramruth-wordmark.png?v=20261204" alt="Ksheeramruth">`;

  KS.session = {
    get token() { try { return localStorage.getItem("ks_token"); } catch { return null; } },
    get user() { try { return JSON.parse(localStorage.getItem("ks_user")); } catch { return null; } },
    set(token, user) { try { localStorage.setItem("ks_token", token); localStorage.setItem("ks_user", JSON.stringify(user)); } catch { /* storage blocked */ } },
    clear() { try { localStorage.removeItem("ks_token"); localStorage.removeItem("ks_user"); } catch { /* storage blocked */ } },
  };

  function errorText(data, status) {
    if (data && typeof data.detail === "string") return data.detail;
    if (data && Array.isArray(data.detail)) return data.detail.map((d) => `${(d.loc || []).slice(1).join(" ")}: ${d.msg}`).join("; ");
    return `Request failed (${status}).`;
  }

  KS.api = async (path, { method = "GET", body, auth = true } = {}) => {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (auth && KS.session.token) headers.Authorization = "Bearer " + KS.session.token;
    let res;
    try {
      res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error(`Can't reach the server at ${API}. Check that the API is running.`);
    }
    let data = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401 && auth) {
      KS.session.clear();
      KS.ui.tab = null;
      KS.render();
      throw new Error("Your session ended. Sign in again.");
    }
    if (!res.ok) throw new Error(errorText(data, res.status));
    return data;
  };

  KS.toast = (message, type = "") => {
    const el = document.createElement("div");
    el.className = "toast " + type;
    el.textContent = message;
    document.getElementById("toasts").appendChild(el);
    setTimeout(() => el.remove(), 4500);
  };

  /* Cleanup hooks (maps) run before every re-render. */
  let cleanups = [];
  KS.onLeave = (fn) => cleanups.push(fn);

  /* A small dialog that asks for a reason: pick one, or write your own under "Other". */
  KS.askReason = ({ title, presets, confirmLabel }) => new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "dlg";
    dlg.innerHTML = `
      <form>
        <h3>${KS.esc(title)}</h3>
        <div class="stack">${presets.map((p, i) => `
          <label class="radio"><input type="radio" name="why" value="${KS.esc(p)}" ${i === 0 ? "checked" : ""}> ${KS.esc(p)}</label>`).join("")}
          <label class="radio"><input type="radio" name="why" value="__other"> Other</label>
          <textarea id="whyOther" placeholder="Write the reason" hidden></textarea>
        </div>
        <div class="actions"><button type="button" class="btn ghost" data-cancel>Cancel</button>
          <button type="submit" class="btn primary">${KS.esc(confirmLabel)}</button></div>
      </form>`;
    document.body.appendChild(dlg);
    const other = dlg.querySelector("#whyOther");
    const done = (value) => { dlg.close(); dlg.remove(); resolve(value); };
    dlg.addEventListener("change", () => { other.hidden = dlg.querySelector("input:checked").value !== "__other"; if (!other.hidden) other.focus(); });
    dlg.querySelector("[data-cancel]").onclick = () => done(null);
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); done(null); });
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = dlg.querySelector("input:checked").value;
      const reason = v === "__other" ? other.value.trim() : v;
      if (reason.length < 3) { other.focus(); KS.toast("Write a short reason.", "error"); return; }
      done(reason);
    });
    dlg.showModal();
  });

  /* ---------------------------------------------------------- page shell */
  KS.shell = (user, tabs, active, bodyHtml) => {
    root.innerHTML = `
      <header class="topbar">
        <div class="brand">${KS.icon}${KS.wordmark}</div>
        <div class="who">
          <span class="role-badge">${KS.esc(KS.labels.role[user.role] || user.role)}</span>
          <span class="who-name">${KS.esc(user.name)}</span>
          <button class="btn ghost small" data-act="logout">Sign out</button>
        </div>
      </header>
      ${tabs.length > 1 ? `<nav class="tabs" aria-label="Sections">${tabs.map((t) =>
        `<button class="tab ${t.id === active ? "active" : ""}" data-tab="${t.id}" ${t.id === active ? 'aria-current="page"' : ""}>${KS.esc(t.label)}</button>`).join("")}</nav>` : ""}
      <main class="container" id="view">${bodyHtml}</main>`;
  };
  KS.view = () => document.getElementById("view");
  KS.loading = (text = "Loading…") => `<p class="loading">${KS.esc(text)}</p>`;
  KS.showError = (err) => {
    const v = KS.view();
    if (v) v.innerHTML = `<div class="error-box"><p>${KS.esc(err.message)}</p><button class="btn ghost small" data-act="retry">Try again</button></div>`;
  };
  KS.setTab = (id) => { KS.ui.tab = id; pushAppHistory(); KS.render(); };
  KS.pickTab = (tabs) => { if (!tabs.some((t) => t.id === KS.ui.tab)) KS.ui.tab = tabs[0].id; };

  root.addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]");
    if (t) { KS.setTab(t.dataset.tab); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "logout") { KS.session.clear(); KS.ui.tab = null; KS.ui.authMode = "login"; pushAppHistory(); KS.render(); }
    if (a.dataset.act === "retry") KS.render();
  });

  KS.render = () => {
    cleanups.forEach((fn) => { try { fn(); } catch { /* map already gone */ } });
    cleanups = [];
    if (KS.ui.resetToken) { KS.session.clear(); return KS.viewAuth(); }
    const user = KS.session.user;
    if (!KS.session.token || !user) return KS.viewAuth();
    (KS.views[user.role] || KS.viewAuth)();
  };

  /* ---------------------------------------------------------- sign in / register */
  KS.viewAuth = () => {
    const mode = KS.ui.authMode;
    const reg = mode === "register";
    const forgot = mode === "forgot";
    const reset = mode === "reset";
    const adminRequest = mode === "adminRequest";
    const recovery = forgot || reset || adminRequest;
    root.innerHTML = `
      <div class="auth">
        <section class="auth-hero">
          <div class="brand">${KS.icon}${KS.wordmark}</div>
          <div>
            <h1>Buffalo milk, at your door every day.</h1>
            <p>Pick a pack, choose morning or evening, and we deliver for 7, 15 or 30 days. Thick, creamy and fresh.</p>
          </div>
          <div class="rates">
            <div class="rate"><strong>₹40</strong><span>Half litre, per day</span></div>
            <div class="rate"><strong>₹80</strong><span>Full litre, per day</span></div>
          </div>
        </section>
        <section class="auth-form-side">
          <div class="auth-card card">
            ${recovery ? `<h2>${reset ? "Choose a new password" : adminRequest ? "Ask the admin for help" : "Reset your password"}</h2><p>${reset ? "Set a new password for your customer account." : adminRequest ? "Enter your account email. The admin will verify your identity before creating a one-time reset link." : "Enter your email to receive a reset link, or ask the admin to help."}</p>` : `<div class="seg" role="tablist">
              <button type="button" class="${reg ? "" : "active"}" data-mode="login">Sign in</button>
              <button type="button" class="${reg ? "active" : ""}" data-mode="register">Create account</button>
            </div>`}
            <form id="authForm" novalidate>
              ${reg ? `<div class="field"><label for="a-name">Full name</label><input id="a-name" type="text" autocomplete="name" required></div>` : ""}
              ${!reset ? `<div class="field"><label for="a-email">Email</label><input id="a-email" type="email" autocomplete="email" required></div>` : ""}
              ${reg ? `<div class="field"><label for="a-phone">Phone number</label><input id="a-phone" type="tel" autocomplete="tel" required></div>` : ""}
              ${reg || reset ? `<div class="field"><label for="a-pass">${reset ? "New password" : "Password"}</label><input id="a-pass" type="password" autocomplete="new-password" required><span class="hint">At least 8 characters.</span></div>` : ""}
              ${!reg && !recovery ? `<div class="field"><label for="a-pass">Password</label><input id="a-pass" type="password" autocomplete="current-password" required></div>` : ""}
              ${reg ? `<div class="field"><label for="a-addr">Delivery address <span class="hint">(optional)</span></label><textarea id="a-addr" autocomplete="street-address"></textarea></div>` : ""}
              <button class="btn primary block" type="submit">${reg ? "Create account" : forgot ? "Send reset link" : adminRequest ? "Send request to admin" : reset ? "Update password" : "Sign in"}</button>
            </form>
            ${!recovery && !reg ? `<p class="footnote"><button type="button" class="text-button" data-mode="forgot">Forgot password?</button></p>` : ""}
            ${recovery ? `<p class="footnote">${!reset ? `<button type="button" class="text-button" data-mode="${adminRequest ? "forgot" : "adminRequest"}">${adminRequest ? "Back to email reset" : "Request help from admin"}</button> · ` : ""}<button type="button" class="text-button" data-mode="login">Back to sign in</button></p>` : `<p class="footnote">${reg ? "Delivery partner and admin accounts are created by the Ksheeramruth admin." : "Delivery partners and admins sign in here too."}</p>`}
          </div>
        </section>
      </div>`;

    root.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => {
      KS.ui.authMode = b.dataset.mode;
      KS.ui.tab = null;
      pushAppHistory();
      KS.viewAuth();
    }));
    document.getElementById("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = (id) => (document.getElementById(id)?.value || "").trim();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        const pass = document.getElementById("a-pass")?.value || "";
        const data = reg
          ? await KS.api("/auth/register", { method: "POST", auth: false, body: { name: val("a-name"), email: val("a-email"), phone: val("a-phone"), password: pass, address: val("a-addr") || null } })
          : recovery
            ? await KS.api(reset ? "/auth/password-reset/confirm" : adminRequest ? "/auth/password-reset/admin-request" : "/auth/password-reset/request", { method: "POST", auth: false, body: reset ? { token: KS.ui.resetToken, password: pass } : { email: val("a-email") } })
            : await KS.api("/auth/login", { method: "POST", auth: false, body: { email: val("a-email"), password: pass } });
        if (recovery) {
          if (reset) { KS.ui.resetToken = null; KS.ui.authMode = "login"; KS.viewAuth(); }
          KS.toast(data.message, "ok");
          return;
        }
        KS.session.set(data.token, data.user);
        KS.ui.tab = null;
        replaceAppHistory({ mode: "login", tab: null });
        if (reg) window.alert("Registration successful! Your account has been created.");
        else KS.toast(`Welcome, ${data.user.name}.`, "ok");
        KS.render();
      } catch (err) {
        KS.toast(err.message, "error");
        btn.disabled = false;
      }
    });
  };
})();
