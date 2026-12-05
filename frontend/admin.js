/* Admin portal: overview, assign deliveries, today's progress, payment checks, delivery partners. */
(() => {
  "use strict";
  const { esc, rupee, labels, api, toast, ui } = KS;
  const MAX_ASSIGN = 50;
  const TABS = [
    { id: "overview", label: "Overview" }, { id: "assign", label: "Assign deliveries" }, { id: "progress", label: "Today's progress" },
    { id: "payments", label: "Payments" }, { id: "cash", label: "Cash handovers" }, { id: "customers", label: "Customers" }, { id: "partners", label: "Delivery partners" },
  ];
  const REJECT_REASONS = ["Payment not found in the bank account", "Amount doesn't match", "Reference number looks wrong"];

  KS.views.ADMIN = async () => {
    const user = KS.session.user;
    KS.pickTab(TABS);
    KS.shell(user, TABS, ui.tab, KS.loading());
    try {
      await ({ overview, assign, progress, payments, cash: cashHandovers, customers, partners }[ui.tab])();
    } catch (err) { KS.showError(err); }
  };

  const select = (id, label, options, value) =>
    `<label class="hint">${label} <select id="${id}">${options.map(([v, t]) => `<option value="${v}" ${String(v) === String(value) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
  const SLOT_FILTER = [["", "Morning and evening"], ["MORNING", "Morning"], ["EVENING", "Evening"]];

  /* ---------------------------------------------------------- overview */
  function scheduleOverviewRefresh(timezone) {
    const now = new Date();
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]));
    const localAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    const offset = localAsUtc - now.getTime();
    let next = Date.UTC(+parts.year, +parts.month - 1, +parts.day, 22, 0, 0) - offset;
    if (next <= now.getTime()) next += 24 * 60 * 60 * 1000;
    const timer = setTimeout(() => {
      if (KS.session.user?.role === "ADMIN" && ui.tab === "overview") KS.render();
    }, next - now.getTime());
    KS.onLeave(() => clearTimeout(timer));
  }

  async function overview() {
    const s = await api("/admin/stats");
    const litres = (n) => n == null ? "Restart backend" : `${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 1 })} L`;
    const items = [
      ["Paid and confirmed", rupee(s.revenue_verified)], ["Total booked", rupee(s.revenue_booked)],
      ["Legacy postpaid bills due", rupee(s.postpaid_due)], ["Cash collected today", rupee(s.cash_collected_today)],
      ["Litres booked (full plans)", litres(s.litres_booked)], ["Milk needed tomorrow", litres(s.litres_tomorrow)],
      ["Morning needed tomorrow", litres(s.litres_morning_tomorrow)], ["Evening needed tomorrow", litres(s.litres_evening_tomorrow)],
      ["Customers tomorrow", s.customers_tomorrow ?? "Restart backend"],
      ["Morning customers", s.customers_morning_tomorrow ?? "Restart backend"],
      ["Evening customers", s.customers_evening_tomorrow ?? "Restart backend"],
      ["Payments to check", s.payments_to_check], ["Active subscriptions", s.active_subscriptions],
      ["Customers", s.customers], ["Delivery partners", s.partners],
      ["Delivered today", `${s.delivered_today} of ${s.deliveries_today}`], ["Not delivered today", s.failed_today],
    ];
    const zone = s.timezone || "Asia/Kolkata";
    const updatedAt = new Intl.DateTimeFormat("en-IN", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date());
    KS.view().innerHTML = `<div class="page-head"><h2>Overview</h2></div>
      <div class="stats">${items.map(([l, v]) => `<div class="stat"><strong>${esc(v)}</strong><span class="stat-label">${esc(l)}</span></div>`).join("")}</div>
      <p class="hint">Tomorrow's milk totals refresh at 10:00 PM (${esc(zone)}). Last updated ${esc(updatedAt)}.</p>
      ${s.payments_to_check ? `<p><button class="btn primary" data-tab="payments">Check ${s.payments_to_check} ${s.payments_to_check === 1 ? "payment" : "payments"}</button></p>` : ""}`;
    scheduleOverviewRefresh(zone);
  }

  /* ---------------------------------------------------------- assign deliveries */
  async function assign() {
    const f = ui.assignFilter || (ui.assignFilter = { slot: "", unassigned: true });
    const qs = new URLSearchParams({ status: "ACTIVE" });
    if (f.slot) qs.set("slot", f.slot);
    if (f.unassigned) qs.set("unassigned", "true");
    const [subs, partnersList] = await Promise.all([api("/admin/subscriptions?" + qs), api("/admin/partners")]);
    const chosen = new Set();

    KS.view().innerHTML = `
      <div class="page-head"><h2>Assign deliveries</h2><p>Tick customers and give them to one delivery partner. The partner gets a map with the stops in the best order.</p></div>
      <div class="card assign-bar">
        ${select("fSlot", "Show", SLOT_FILTER, f.slot)}
        <label class="check"><input type="checkbox" id="fUn" ${f.unassigned ? "checked" : ""}> Only customers without a partner</label>
        ${select("partnerSel", "Delivery partner", [["", partnersList.length ? "Choose a partner" : "Add a partner first"], ...partnersList.map((p) => [p.id, p.name])], "")}
        <button class="btn primary" id="assignBtn" disabled>Assign selected</button>
      </div>
      <p class="hint" id="count"></p>
      ${subs.length ? `<div class="table-wrap"><table>
        <thead><tr><th><input type="checkbox" id="all" aria-label="Select all shown"></th><th>Customer</th><th>Address</th><th>Subscription dates</th><th>Time</th><th>Pack</th><th>Partner</th><th>Pin</th></tr></thead>
        <tbody>${subs.map((s) => `<tr>
          <td><input type="checkbox" data-pick="${s.id}" aria-label="Select ${esc(s.customer_name)}"></td>
          <td><strong>${esc(s.customer_name)}</strong><br><span class="hint">${esc(s.customer_phone)}</span></td>
          <td>${esc(s.address)}</td>
          <td>${esc(KS.fmtDate(s.start_date))} – ${esc(KS.fmtDate(s.end_date))}</td>
          <td>${esc(labels.slot[s.slot])}</td>
          <td>${esc(labels.size[s.size])} × ${s.quantity}</td>
          <td>${s.partner_name ? esc(s.partner_name) : '<span class="hint">None</span>'}</td>
          <td>${s.latitude != null ? `<a href="https://www.google.com/maps?q=${s.latitude},${s.longitude}" target="_blank" rel="noopener">View map</a>` : '<span class="badge cancelled">Missing</span>'}</td>
        </tr>`).join("")}</tbody></table></div>`
        : `<div class="card empty"><h2>No customers ready to assign</h2><p>${f.unassigned ? "Cash orders are ready to assign. UPI orders appear here after payment is confirmed in Payments." : "Active subscriptions show here once they are ready for delivery."}</p></div>`}`;

    const btn = document.getElementById("assignBtn"), sel = document.getElementById("partnerSel"), count = document.getElementById("count");
    const refresh = () => {
      const n = chosen.size;
      count.textContent = n > MAX_ASSIGN ? `You can assign up to ${MAX_ASSIGN} customers at a time. Untick ${n - MAX_ASSIGN}.` : `${n} selected. You can assign 1 to ${MAX_ASSIGN} at a time.`;
      btn.disabled = n < 1 || n > MAX_ASSIGN || !sel.value;
      btn.textContent = n ? `Assign ${n} ${n === 1 ? "customer" : "customers"}` : "Assign selected";
    };
    refresh();
    sel.addEventListener("change", refresh);
    document.getElementById("fSlot").addEventListener("change", (e) => { f.slot = e.target.value; KS.render(); });
    document.getElementById("fUn").addEventListener("change", (e) => { f.unassigned = e.target.checked; KS.render(); });
    KS.view().querySelectorAll("[data-pick]").forEach((c) => c.addEventListener("change", () => {
      c.checked ? chosen.add(Number(c.dataset.pick)) : chosen.delete(Number(c.dataset.pick));
      refresh();
    }));
    const all = document.getElementById("all");
    if (all) all.addEventListener("change", () => {
      KS.view().querySelectorAll("[data-pick]").forEach((c) => { c.checked = all.checked; all.checked ? chosen.add(Number(c.dataset.pick)) : chosen.delete(Number(c.dataset.pick)); });
      refresh();
    });
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await api("/admin/assignments", { method: "POST", body: { partner_id: Number(sel.value), subscription_ids: [...chosen] } });
        toast(`${r.assigned} ${r.assigned === 1 ? "customer" : "customers"} assigned to ${r.partner.name}.`, "ok");
        KS.render();
      } catch (err) { toast(err.message, "error"); refresh(); }
    });
  }

  /* ---------------------------------------------------------- today's progress */
  async function progress() {
    const slot = ui.progressSlot || "";
    const p = await api("/admin/progress" + (slot ? `?slot=${slot}` : ""));
    const t = p.totals;
    const pct = (n, of) => (of ? Math.round((n / of) * 100) : 0);
    KS.view().innerHTML = `
      <div class="toolbar"><h2>Today's progress</h2>
        <div class="toolbar-right">${select("pSlot", "Show", SLOT_FILTER, slot)}<button class="btn ghost small" data-act="retry">Refresh</button></div></div>
      <div class="stats stats-4">
        <div class="stat"><strong>${t.assigned}</strong><span class="stat-label">Assigned</span></div>
        <div class="stat"><strong>${t.delivered}</strong><span class="stat-label">Delivered</span></div>
        <div class="stat"><strong>${t.pending}</strong><span class="stat-label">Pending</span></div>
        <div class="stat"><strong>${t.failed}</strong><span class="stat-label">Not delivered</span></div>
        <div class="stat"><strong>${t.skipped || 0}</strong><span class="stat-label">Skipped</span></div>
      </div>
      ${p.unassigned ? `<div class="error-box"><p><strong>${p.unassigned} ${p.unassigned === 1 ? "delivery has" : "deliveries have"} no delivery partner today.</strong></p>
        <button class="btn ghost small" data-tab="assign">Assign them</button></div>` : ""}
      <div class="stack progress-list">${p.partners.length ? p.partners.map((x) => `
        <article class="card">
          <header class="sub-card-head"><h3>${esc(x.partner_name)}</h3><span class="hint">${x.delivered + x.failed + (x.skipped || 0)} of ${x.assigned} closed</span></header>
          <div class="bar" role="img" aria-label="${x.delivered} delivered, ${x.failed} not delivered, ${x.pending} pending">
            <span class="b-done" style="width:${pct(x.delivered, x.assigned)}%"></span><span class="b-failed" style="width:${pct(x.failed, x.assigned)}%"></span></div>
          <dl class="sub-meta">
            <div><dt>Delivered</dt><dd>${x.delivered}</dd></div><div><dt>Pending</dt><dd>${x.pending}</dd></div>
            <div><dt>Not delivered</dt><dd>${x.failed}</dd></div><div><dt>Assigned</dt><dd>${x.assigned}</dd></div>
            <div><dt>Skipped</dt><dd>${x.skipped || 0}</dd></div>
          </dl>
        </article>`).join("") : `<div class="card empty"><h2>No delivery partners yet</h2><p>Add a partner, then assign customers to them.</p></div>`}</div>
      ${p.skips.length ? `<h2 class="section-gap">Skipped deliveries</h2><div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Customer</th><th>Delivery time</th><th>Partner</th><th>Reason</th></tr></thead>
        <tbody>${p.skips.map((x) => `<tr><td>${esc(KS.fmtDate(x.date))}</td><td><strong>${esc(x.customer_name)}</strong><br><a href="tel:${esc(x.customer_phone)}">${esc(x.customer_phone)}</a><br>${esc(x.address)}</td><td>${esc(labels.slot[x.slot])}</td><td>${esc(x.partner_name)}</td><td>${esc(x.reason || "Skipped by customer")}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${p.failures.length ? `<h2 class="section-gap">Not delivered today</h2><div class="table-wrap"><table>
        <thead><tr><th>Customer</th><th>Address</th><th>Partner</th><th>Reason</th></tr></thead>
        <tbody>${p.failures.map((x) => `<tr><td><strong>${esc(x.customer_name)}</strong><br><a href="tel:${esc(x.customer_phone)}">${esc(x.customer_phone)}</a></td>
          <td>${esc(x.address)}</td><td>${esc(x.partner_name)}</td><td>${esc(x.reason || "")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
    document.getElementById("pSlot").addEventListener("change", (e) => { ui.progressSlot = e.target.value; KS.render(); });
  }

  /* ---------------------------------------------------------- cash handovers */
  async function cashHandovers() {
    const data = await api("/admin/cash-handovers");
    KS.view().innerHTML = `
      <div class="page-head"><h2>Cash handovers</h2><p>Cash collected by delivery partners on ${esc(KS.fmtDate(data.date))}.</p></div>
      <div class="stack">${data.partners.length ? data.partners.map((p) => `
        <article class="card"><h3>${esc(p.partner_name)}</h3><dl class="sub-meta">
          <div><dt>Collected from customers</dt><dd>${rupee(p.collected)}</dd></div>
          <div><dt>Handed to office</dt><dd>${rupee(p.handed_over)}</dd></div>
          <div><dt>Waiting for office confirmation</dt><dd>${rupee(p.awaiting_confirmation)}</dd></div>
          <div><dt>Not yet submitted</dt><dd>${rupee(p.not_submitted)}</dd></div>
        </dl></article>`).join("") : `<div class="card empty"><h2>No cash collected today</h2></div>`}</div>
      ${data.handovers.length ? `<h2 class="section-gap">Partner handovers</h2><div class="stack">${data.handovers.map((h) => `
        <article class="card pay-card"><div><h3>${esc(h.partner_name)}</h3><p class="amount">${rupee(h.amount)}</p>
          <p>${h.status === "RECEIVED" ? "Received by office" : "Submitted, awaiting confirmation"}</p>
          <p class="hint">Submitted ${esc(KS.fmtDateTime(h.submitted_at))}${h.received_at ? ` · Received ${esc(KS.fmtDateTime(h.received_at))}` : ""}</p></div>
          ${h.status === "SUBMITTED" ? `<button class="btn primary" data-cash-confirm="${h.id}" data-amount="${h.amount}">Confirm cash received</button>` : ""}</article>`).join("")}</div>` : ""}`;
    KS.view().querySelectorAll("[data-cash-confirm]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`Confirm that the office received ${rupee(b.dataset.amount)} from this partner?`)) return;
      b.disabled = true;
      try { await api(`/admin/cash-handovers/${b.dataset.cashConfirm}/confirm`, { method: "POST" }); toast("Cash handover confirmed.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
  }

  /* ---------------------------------------------------------- payments */
  async function payments() {
    const status = ui.payStatus || "SUBMITTED";
    const list = await api(`/admin/payments?status=${status}`);
    const tabs = [["SUBMITTED", "To check"], ["PAID", "Paid"], ["REJECTED", "Not found"], ["UNPAID", "Not paid yet"]];
    KS.view().innerHTML = `
      <div class="page-head"><h2>Payments</h2>
        <p>UPI customers pay the plan total before deliveries begin. Assign orders after confirming the UPI reference against the bank. Cash collected by partners is tracked under Cash handovers.</p></div>
      <div class="seg seg-inline" role="group" aria-label="Payment status">${tabs.map(([v, t]) => `<button type="button" class="${v === status ? "active" : ""}" data-status="${v}">${t}</button>`).join("")}</div>
      <div class="stack pay-list">${list.length ? list.map((x) => `
        <article class="card pay-card">
          <div>
            <h3>Order ${x.subscription_id}, ${esc(x.customer_name)}</h3>
            <p class="amount">${rupee(x.amount)}</p>
            ${x.discount_amount > 0 ? `<p>30-day UPI discount: −${rupee(x.discount_amount)}</p>` : ""}
            <p>${x.payment_method === "POSTPAID" ? `Legacy UPI postpaid · Due after ${esc(KS.fmtDate(x.due_date))}` : "UPI prepaid"}</p>
            <p>${x.reference ? `Reference <strong class="mono">${esc(x.reference)}</strong>` : "No reference yet"}</p>
            <p class="hint">${x.submitted_at ? `Entered ${esc(KS.fmtDateTime(x.submitted_at))}. ` : ""}${x.verified_at ? `${status === "PAID" ? "Confirmed" : "Checked"} ${esc(KS.fmtDateTime(x.verified_at))}. ` : ""}<a href="tel:${esc(x.customer_phone)}">${esc(x.customer_phone)}</a></p>
            ${x.note ? `<p class="hint">Reason: ${esc(x.note)}</p>` : ""}
          </div>
          ${status === "SUBMITTED" ? `<div class="actions">
            <button class="btn primary" data-verify="${x.subscription_id}" data-amount="${x.amount}" data-ref="${esc(x.reference)}">Mark as paid</button>
            <button class="btn danger" data-reject="${x.subscription_id}">Can't find it</button></div>` : ""}
        </article>`).join("") : `<div class="card empty"><h2>${status === "SUBMITTED" ? "Nothing to check" : "Nothing here"}</h2><p>${status === "SUBMITTED" ? "New payments appear here after customers enter their UPI reference." : "No payments with this status."}</p></div>`}</div>`;

    KS.view().querySelectorAll("[data-status]").forEach((b) => b.addEventListener("click", () => { ui.payStatus = b.dataset.status; KS.render(); }));
    KS.view().querySelectorAll("[data-verify]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`Mark ${rupee(b.dataset.amount)} as paid?\n\nOnly do this if you can see this amount with reference ${b.dataset.ref} in your bank account.`)) return;
      b.disabled = true;
      try { await api(`/admin/payments/${b.dataset.verify}/verify`, { method: "POST" }); toast("Marked as paid.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
    KS.view().querySelectorAll("[data-reject]").forEach((b) => b.addEventListener("click", async () => {
      const reason = await KS.askReason({ title: "Why can't you confirm this payment?", presets: REJECT_REASONS, confirmLabel: "Send to customer" });
      if (!reason) return;
      b.disabled = true;
      try { await api(`/admin/payments/${b.dataset.reject}/reject`, { method: "POST", body: { reason } }); toast("The customer will see the reason and can enter the reference again.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
  }

  /* ---------------------------------------------------------- delivery partners */
  async function customers() {
    const [list, requests] = await Promise.all([api("/admin/customers"), api("/admin/password-reset-requests")]);
    KS.view().innerHTML = `
      <div class="page-head"><h2>Customers</h2><p>Verify identity through the customer's registered phone before creating a one-time password reset link.</p></div>
      ${requests.length ? `<h3>Password reset requests</h3><div class="stack">${requests.map((r) => `
        <article class="card pay-card"><div><h3>${esc(r.customer_name)}</h3><p>${esc(r.customer_email)} · <a href="tel:${esc(r.customer_phone)}">${esc(r.customer_phone)}</a></p>
          <p class="hint">Requested ${esc(KS.fmtDateTime(r.requested_at))}</p></div>
          <button class="btn primary small" data-request-reset="${r.customer_id}" data-name="${esc(r.customer_name)}" data-phone="${esc(r.customer_phone)}">Verify and create link</button></article>`).join("")}</div>` : `<div class="card"><p>No pending password reset requests.</p></div>`}
      <h3 class="section-gap">Customer accounts</h3>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Registered phone</th><th>Email</th><th>Password access</th></tr></thead>
        <tbody>${list.map((c) => `<tr><td><strong>${esc(c.name)}</strong></td><td><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></td><td>${esc(c.email)}</td>
          <td><button class="btn ghost small" data-reset-customer="${c.id}" data-name="${esc(c.name)}" data-phone="${esc(c.phone)}">Generate reset link</button></td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card empty"><h2>No customers yet</h2></div>`}`;

    const issueLink = async (button, customerId) => {
      const verified = confirm(`Verify identity by calling the registered phone number (${button.dataset.phone}).\n\nHave you verified you are speaking with ${button.dataset.name}?`);
      if (!verified) return false;
      button.disabled = true;
      try {
        const result = await api(`/admin/customers/${customerId}/password-reset`, {
          method: "POST", body: { identity_verified: true },
        });
        try {
          await navigator.clipboard.writeText(result.reset_url);
          alert(`Reset link copied. Share it privately with ${button.dataset.name}. It expires in 30 minutes and works once.\n\n${result.reset_url}`);
        } catch (_) {
          prompt(`Copy this one-time reset link and share it privately with ${button.dataset.name}. It expires in 30 minutes and works once:`, result.reset_url);
        }
        return true;
      } catch (err) { toast(err.message, "error"); }
      finally { button.disabled = false; }
      return false;
    };
    KS.view().querySelectorAll("[data-reset-customer]").forEach((button) => button.addEventListener("click", async () => {
      if (await issueLink(button, button.dataset.resetCustomer)) KS.render();
    }));
    KS.view().querySelectorAll("[data-request-reset]").forEach((button) => button.addEventListener("click", async () => {
      if (await issueLink(button, button.dataset.requestReset)) KS.render();
    }));
  }

  /* ---------------------------------------------------------- delivery partners */
  async function partners() {
    const list = await api("/admin/partners");
    KS.view().innerHTML = `
      <div class="page-head"><h2>Delivery partners</h2></div>
      <div class="grid-2">
        <div class="stack">${list.length ? list.map((p) => `
          <article class="card"><h3>${esc(p.name)}</h3><p style="margin:0">${esc(p.email)}<br><a href="tel:${esc(p.phone)}">${esc(p.phone)}</a></p></article>`).join("")
          : `<div class="card empty"><h2>No delivery partners yet</h2><p>Add your first partner using the form.</p></div>`}</div>
        <form id="partnerForm" class="card" novalidate>
          <h3>Add a delivery partner</h3>
          <div class="field"><label for="p-name">Full name</label><input id="p-name" type="text" required></div>
          <div class="field"><label for="p-email">Email</label><input id="p-email" type="email" required></div>
          <div class="field"><label for="p-phone">Phone number</label><input id="p-phone" type="tel" required></div>
          <div class="field"><label for="p-pass">Password</label><input id="p-pass" type="password" autocomplete="new-password" required><span class="hint">At least 6 characters. Share it with the partner so they can sign in.</span></div>
          <button class="btn primary block" type="submit">Add partner</button>
        </form>
      </div>`;
    document.getElementById("partnerForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        await api("/admin/partners", { method: "POST", body: {
          name: document.getElementById("p-name").value.trim(), email: document.getElementById("p-email").value.trim(),
          phone: document.getElementById("p-phone").value.trim(), password: document.getElementById("p-pass").value } });
        toast("Delivery partner added.", "ok");
        KS.render();
      } catch (err) { toast(err.message, "error"); btn.disabled = false; }
    });
  }
})();
