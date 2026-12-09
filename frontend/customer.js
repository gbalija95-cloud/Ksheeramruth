/* Customer portal: start a subscription (with a map pin), pay by UPI, track deliveries. */
(() => {
  "use strict";
  const { esc, rupee, labels, api, toast, ui } = KS;
  const TABS = [{ id: "new", label: "New subscription" }, { id: "mine", label: "My subscriptions" }];

  KS.views.CUSTOMER = async () => {
    const user = KS.session.user;
    KS.pickTab(TABS);
    KS.shell(user, TABS, ui.tab, KS.loading());
    try {
      if (ui.tab === "new") await newSubscription(user); else await mySubscriptions();
    } catch (err) { KS.showError(err); }
  };

  /* ---------------------------------------------------------- UPI payment */
  function upiLink(info, sub) {
    const amount = sub.payment_method === "POSTPAID" ? sub.amount_due : sub.total_price;
    const q = new URLSearchParams({
      pa: info.upi_id, pn: info.payee_name, am: Number(amount).toFixed(2), cu: "INR", tn: `Ksheeramruth order ${sub.id}`,
    });
    return "upi://pay?" + q.toString().replace(/\+/g, "%20");
  }

  function qrSvg(text) {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: "QR code to pay by UPI" });
  }

  async function paymentInfo() {
    if (!ui.payInfo) ui.payInfo = await api("/payment-info", { auth: false });
    return ui.payInfo;
  }

  /* Shows the QR and the "I've paid" form. The order only becomes Paid after the admin checks the bank. */
  async function renderPayPanel(box, sub, onSubmitted) {
    const amount = sub.payment_method === "POSTPAID" ? sub.amount_due : sub.total_price;
    const info = await paymentInfo();
    if (!info.configured) {
      box.innerHTML = `<div class="pay-panel"><h3>Pay ${rupee(amount)} by UPI</h3>
        <p class="hint">Online payment isn't set up yet. Ask the Ksheeramruth team how to pay.</p></div>`;
      return;
    }
    const link = upiLink(info, sub);
    box.innerHTML = `
      <div class="pay-panel">
        <h3>Pay ${rupee(amount)} by UPI</h3>
        <div class="pay-grid">
          <div class="qr">${qrSvg(link)}</div>
          <div>
            <p>Scan with any UPI app, or pay to <strong>${esc(info.upi_id)}</strong>.</p>
            <p><a class="btn ghost small" href="${esc(link)}">Open my UPI app</a></p>
            <p class="hint">Pay exactly ${rupee(amount)}. Add order ${sub.id} in the note if your app lets you.</p>
          </div>
        </div>
        <form class="pay-form" novalidate>
          <div class="field"><label for="ref-${sub.id}">UPI transaction reference</label>
            <input id="ref-${sub.id}" type="text" inputmode="text" autocomplete="off" maxlength="35" placeholder="For example 412345678901">
            <span class="hint">After paying, your UPI app shows a 12-digit reference (UTR). Enter it here.</span></div>
          <button class="btn primary" type="submit">I've paid</button>
        </form>
      </div>`;
    box.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const ref = box.querySelector("input").value.trim();
      if (!/^[A-Za-z0-9]{8,35}$/.test(ref)) { toast("Enter the reference from your UPI app (letters and numbers only, at least 8).", "error"); return; }
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      try {
        await api(`/subscriptions/${sub.id}/payment`, { method: "POST", body: { reference: ref } });
        toast("Reference received. We'll confirm it once the payment reaches our bank account.", "ok");
        onSubmitted();
      } catch (err) { toast(err.message, "error"); btn.disabled = false; }
    });
  }

  function payBadge(s) {
    if (s.payment_method === "CASH") return `<span class="badge pending">Cash on delivery</span>`;
    if (s.payment_method === "POSTPAID" && s.payment_status === "UNPAID" && s.status !== "COMPLETED") {
      return `<span class="badge pending">Legacy UPI postpaid</span>`;
    }
    const m = {
      PAID: ["paid", "Paid"], SUBMITTED: ["submitted", "Awaiting confirmation"],
      UNPAID: ["unpaid", "Payment due"], REJECTED: ["cancelled", "Payment not confirmed"],
    }[s.payment_status] || ["pending", s.payment_status];
    return `<span class="badge ${m[0]}">${m[1]}</span>`;
  }

  /* ---------------------------------------------------------- new subscription */
  async function newSubscription(user) {
    if (!ui.pricing) ui.pricing = await api("/pricing", { auth: false });
    const pr = ui.pricing;
    const sizes = Object.keys(pr.price_per_day);
    const f = { size: sizes[sizes.length - 1], quantity: 1, plan_days: pr.plans_days[0], slot: "MORNING", payment_method: "UPI", lat: null, lng: null };

    const choice = (group, value, title, sub) =>
      `<button type="button" class="choice ${f[group] === value ? "active" : ""}" data-group="${group}" data-value="${value}" aria-pressed="${f[group] === value}"><strong>${esc(title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</button>`;

    KS.view().innerHTML = `
      <div class="page-head"><h2>Start a milk subscription</h2><p>Pure buffalo milk. The price is fixed per pack, per day.</p></div>
      <div class="grid-2">
        <form id="subForm" class="card" novalidate>
          <div class="field"><span class="field-label">Pack size</span>
            <div class="choice-row">${sizes.map((s) => choice("size", s, labels.size[s] || s, rupee(pr.price_per_day[s]) + " per day")).join("")}</div></div>
          <div class="field"><span class="field-label">Packs per day</span>
            <div class="stepper"><button type="button" data-qty="-1" aria-label="Fewer packs">−</button><output id="qty" aria-live="polite">1</output><button type="button" data-qty="1" aria-label="More packs">+</button></div></div>
          <div class="field"><span class="field-label">Plan length</span>
            <div class="choice-row">${[1, ...pr.plans_days].map((d) => choice("plan_days", d, d === 1 ? "One-time delivery" : d === 7 ? "Weekly (7 days)" : d + " days", d === 1 ? "Tomorrow only · cash on delivery" : d === 30 && pr.monthly_prepaid_discount_percent ? `${pr.monthly_prepaid_discount_percent}% off with UPI prepaid` : "")).join("")}</div></div>
          <div class="field"><span class="field-label">Delivery time</span>
            <div class="choice-row">${choice("slot", "MORNING", "Morning", "")}${choice("slot", "EVENING", "Evening", "")}</div></div>
          <div class="field"><span class="field-label">Payment</span>
            <div class="choice-row">${choice("payment_method", "UPI", "UPI prepaid", "Pay the plan total before deliveries begin")}${choice("payment_method", "CASH", "Cash on delivery", "Weekly and 15-day plans are collected on the final day")}</div></div>
          <div class="field"><label for="start">First delivery</label><input id="start" type="date" min="${KS.today()}" value="${KS.addDays(KS.today(), 1)}"></div>
          <div class="field"><label for="addr">Delivery address</label><textarea id="addr" placeholder="House number, street, area, landmark">${esc(user.address || "")}</textarea></div>
          <div class="field"><span class="field-label">Pin your doorstep</span>
            <div id="pickMap" class="map map-pick" role="application" aria-label="Map: tap to drop a pin at your delivery location"></div>
            <div class="map-actions"><button type="button" class="btn ghost small" id="locate">Use my current location</button>
              <span class="hint" id="locHint">Be at the delivery address, allow location access, then confirm the marker at your gate.</span></div></div>
          <button class="btn primary block" type="submit">Confirm subscription</button>
        </form>
        <aside class="card summary" aria-live="polite" id="summary"></aside>
      </div>`;

    const hint = document.getElementById("locHint");
    const picker = KS.maps.picker(document.getElementById("pickMap"), (lat, lng) => {
      f.lat = lat; f.lng = lng;
      hint.textContent = "Pin saved. Drag it if it's not exactly at your door.";
    });
    document.getElementById("locate").addEventListener("click", () => {
      if (!navigator.geolocation) { toast("Your browser can't share its location. Tap the map instead.", "error"); return; }
      hint.textContent = "Finding your location…";
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude, accuracy } = pos.coords;
          picker.setAccuracy(latitude, longitude, accuracy, 18);
          const metres = Math.round(accuracy);
          hint.textContent = metres > 50
            ? `Location estimate is within about ${metres} m. Try again outdoors, or move the marker to your gate.`
            : `Location estimate is within about ${metres} m. Confirm the marker is at your gate; drag it to adjust.`;
        },
        (err) => {
          hint.textContent = "Allow location access and try again, or tap the map to set your delivery location.";
          const message = err.code === err.PERMISSION_DENIED
            ? "Location permission was denied. Allow it in your browser settings, or tap the map instead."
            : err.code === err.TIMEOUT
              ? "Couldn't get a location fix in time. Try again outdoors, or tap the map instead."
              : "Couldn't get your location. Check that location services are on, or tap the map instead.";
          toast(message, "error");
        },
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
      );
    });

    const summary = () => {
      const start = document.getElementById("start").value || KS.addDays(KS.today(), 1);
      const rate = pr.price_per_day[f.size];
      const subtotal = rate * f.quantity * f.plan_days;
      const discountPercent = Number(pr.monthly_prepaid_discount_percent || 0);
      const discount = f.payment_method === "UPI" && f.plan_days === 30 ? subtotal * discountPercent / 100 : 0;
      const total = subtotal - discount;
      document.getElementById("summary").innerHTML = `
        <h2>Your plan</h2>
        <dl>
          <dt>Pack</dt><dd>${esc(labels.size[f.size])} × ${f.quantity}</dd>
          <dt>Rate</dt><dd>${rupee(rate)} per pack per day</dd>
          <dt>Length</dt><dd>${f.plan_days} days</dd>
          <dt>Time</dt><dd>${esc(labels.slot[f.slot])}</dd>
          <dt>Payment</dt><dd>${esc(labels.pay[f.payment_method])}</dd>
          <dt>Deliveries</dt><dd>${KS.fmtDate(start)} to ${KS.fmtDate(KS.addDays(start, f.plan_days - 1))}</dd>
          ${discount ? `<dt>Monthly prepaid discount (${discountPercent}%)</dt><dd>−${rupee(discount)}</dd>` : ""}
        </dl>
        <div class="total"><span>${f.payment_method === "UPI" ? "Total" : f.plan_days === 1 ? "Cash due tomorrow" : [7, 15].includes(f.plan_days) ? "Cash due on final day" : "Plan estimate"}</span><strong>${rupee(total)}</strong></div>
        <small>${f.payment_method === "UPI" ? `Skip any dates before paying; the UPI amount will update.${discount ? ` The ${discountPercent}% monthly discount is included.` : ""} Deliveries begin after admin confirms payment.` : f.plan_days === 1 ? "One-time order for tomorrow. Pay the delivery partner when the milk is delivered." : [7, 15].includes(f.plan_days) ? "The delivery partner collects the balance for successful delivery days on the final delivery day." : "Cash is collected from the delivery partner at each completed delivery."}</small>`;
    };
    summary();

    const form = document.getElementById("subForm");
    form.addEventListener("click", (e) => {
      const c = e.target.closest(".choice");
      if (c) {
        const g = c.dataset.group;
        f[g] = g === "plan_days" ? Number(c.dataset.value) : c.dataset.value;
        if (g === "plan_days" && f.plan_days === 1) f.payment_method = "CASH";
        if (g === "payment_method" && f.payment_method === "UPI" && f.plan_days === 1) f.plan_days = 7;
        form.querySelectorAll(`.choice[data-group="${g}"]`).forEach((x) => { const on = x === c; x.classList.toggle("active", on); x.setAttribute("aria-pressed", on); });
        if (g !== "payment_method") form.querySelectorAll('.choice[data-group="payment_method"]').forEach((x) => { const on = x.dataset.value === f.payment_method; x.classList.toggle("active", on); x.setAttribute("aria-pressed", on); });
        if (g !== "plan_days") form.querySelectorAll('.choice[data-group="plan_days"]').forEach((x) => { const on = Number(x.dataset.value) === f.plan_days; x.classList.toggle("active", on); x.setAttribute("aria-pressed", on); });
        const startInput = document.getElementById("start");
        if (f.plan_days === 1) {
          startInput.value = KS.addDays(KS.today(), 1);
          startInput.min = startInput.value;
          startInput.disabled = true;
        } else {
          startInput.disabled = false;
          startInput.min = KS.today();
        }
        summary();
      }
      const q = e.target.closest("[data-qty]");
      if (q) {
        f.quantity = Math.min(10, Math.max(1, f.quantity + Number(q.dataset.qty)));
        document.getElementById("qty").textContent = f.quantity;
        summary();
      }
    });
    document.getElementById("start").addEventListener("change", summary);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const address = document.getElementById("addr").value.trim();
      if (address.length < 5) { toast("Enter your delivery address.", "error"); return; }
      if (f.lat == null) { toast("Drop a pin on the map so the delivery partner can find you.", "error"); return; }
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        const sub = await api("/subscriptions", { method: "POST", body: {
          size: f.size, quantity: f.quantity, plan_days: f.plan_days, slot: f.slot, payment_method: f.payment_method, address,
          latitude: f.lat, longitude: f.lng, start_date: document.getElementById("start").value || null } });
        showConfirmation(sub);
      } catch (err) { toast(err.message, "error"); btn.disabled = false; }
    });
  }

  function showConfirmation(sub) {
    KS.view().innerHTML = `
      <div class="stack">
        <div class="card confirm">
          <h2>You're subscribed.</h2>
          <p>${esc(labels.size[sub.size])} × ${sub.quantity}, ${esc(labels.slot[sub.slot].toLowerCase())} delivery from ${KS.fmtDate(sub.start_date)} to ${KS.fmtDate(sub.end_date)}.</p>
          <p><strong>Total ${rupee(sub.total_price)}.</strong> ${sub.payment_method === "CASH"
            ? sub.plan_days === 1 ? "Pay the delivery partner when tomorrow's one-time delivery arrives. We'll assign one shortly."
              : [7, 15].includes(sub.plan_days) ? "The delivery partner collects the balance for delivered days on the final delivery day. We'll assign one shortly."
                : "Pay the delivery partner in cash at each delivery. We'll assign one shortly."
            : sub.payment_method === "POSTPAID"
              ? "Your final UPI bill is due after the plan ends. Only delivered days will be charged. We'll assign a delivery partner shortly."
              : "Pay the full plan amount below. Deliveries start after admin confirms payment; skipped dates must be selected before submitting payment."}</p>
          <div class="actions"><button class="btn primary" id="goMine">View my subscriptions</button><button class="btn ghost" id="again">Add another</button></div>
        </div>
        ${sub.payment_method === "UPI" ? `<div class="card" id="payBox">${KS.loading()}</div>` : ""}
      </div>`;
    document.getElementById("goMine").onclick = () => KS.setTab("mine");
    document.getElementById("again").onclick = () => KS.setTab("new");
    const box = document.getElementById("payBox");
    if (box) {
      renderPayPanel(box, sub, () => { box.innerHTML = `<div class="pay-panel"><h3>Thanks, we have your reference</h3><p>We'll mark the order as paid once the payment shows in our bank account.</p></div>`; })
        .catch((err) => { box.innerHTML = `<p class="hint">${esc(err.message)}</p>`; });
    }
  }

  /* ---------------------------------------------------------- my subscriptions */
  function dayDots(done, failed, total, skipped = 0) {
    let html = "";
    for (let i = 0; i < total; i++) html += `<span class="dot ${i < done ? "done" : i < done + failed ? "missed" : ""}"></span>`;
    return `<div class="dots" role="img" aria-label="${done} of ${total} deliveries done">${html}</div>
            <p class="dots-caption">${done} delivered${failed ? `, ${failed} not delivered` : ""}${skipped ? `, ${skipped} skipped` : ""} of ${total}</p>`;
  }

  async function mySubscriptions() {
    const subs = await api("/subscriptions/me");
    if (!subs.length) {
      KS.view().innerHTML = `<div class="card empty"><h2>No subscriptions yet</h2><p>Start a plan and your milk will arrive every day.</p><button class="btn primary" id="startNew">Start a subscription</button></div>`;
      document.getElementById("startNew").onclick = () => KS.setTab("new");
      return;
    }
    KS.view().innerHTML = `
      <div class="page-head"><h2>My subscriptions</h2></div>
      <div class="stack">${subs.map((s) => {
        const canPay = s.payment_method === "POSTPAID"
          ? s.status === "COMPLETED" && s.end_date <= KS.today() && s.amount_due > 0 && (s.payment_status === "UNPAID" || s.payment_status === "REJECTED")
          : s.status === "ACTIVE" && s.payment_method === "UPI" && (s.payment_status === "UNPAID" || s.payment_status === "REJECTED");
        const deliveryRows = (s.delivery_schedule || []).map((d) => {
          const label = d.status === "DELIVERED" ? "Delivered" : d.status === "FAILED" ? "Not delivered" : d.status === "SKIPPED" ? "Skipped" : "Scheduled";
          const canSkip = s.status === "ACTIVE" && d.status === "PENDING" && d.date > KS.today();
          return `<li><span>${KS.fmtDate(d.date)} — ${label}${d.reason ? ` (${esc(d.reason)})` : ""}</span>${canSkip ? `<button type="button" class="btn ghost small" data-skip-sub="${s.id}" data-skip-delivery="${d.id}">Skip this day</button>` : ""}</li>`;
        }).join("");
        return `
        <article class="card sub-card">
          <header>
            <div><h3>${esc(labels.size[s.size])} × ${s.quantity}, ${s.plan_days} days</h3>
              <span class="hint">${KS.fmtDate(s.start_date)} to ${KS.fmtDate(s.end_date)}</span></div>
            <span class="badge ${esc(s.status.toLowerCase())}">${esc(KS.cap(s.status))}</span>
          </header>
          <dl class="sub-meta">
            <div><dt>Delivery time</dt><dd>${esc(labels.slot[s.slot])}</dd></div>
            <div><dt>${["POSTPAID", "CASH"].includes(s.payment_method) ? "Plan estimate" : "Total"}</dt><dd>${rupee(s.total_price)}</dd></div>
            ${s.discount_amount > 0 ? `<div><dt>Monthly prepaid discount</dt><dd>−${rupee(s.discount_amount)}</dd></div>` : ""}
            ${["POSTPAID", "CASH"].includes(s.payment_method) ? `<div><dt>Delivered charges</dt><dd>${rupee(s.delivered_total)}</dd></div><div><dt>${s.payment_method === "CASH" ? "Cash collected" : "Total paid"}</dt><dd>${rupee(s.amount_paid)}</dd></div><div><dt>Balance due</dt><dd>${rupee(s.amount_due)}</dd></div>` : ""}
            <div><dt>Payment</dt><dd>${payBadge(s)}</dd></div>
            <div><dt>Delivery partner</dt><dd>${s.partner_name ? esc(s.partner_name) : "Not assigned yet"}</dd></div>
            <div><dt>Address</dt><dd>${esc(s.address)}</dd></div>
          </dl>
          ${s.payment_status === "REJECTED" && s.payment_note ? `<p class="hint">We couldn't confirm your payment: ${esc(s.payment_note)}. If you paid, enter the correct reference below.</p>` : ""}
          ${dayDots(s.deliveries_done, s.deliveries_failed, s.deliveries_total, s.deliveries_skipped)}
          ${deliveryRows ? `<details class="card"><summary>Delivery dates (${s.delivery_schedule.length})</summary><ul class="stack">${deliveryRows}</ul><p class="hint">Skip a future delivery by 10:00 PM the previous day.${s.payment_method === "UPI" ? " Skips reduce the prepaid total; submit payment after choosing skipped dates. Dates lock once you submit your UPI reference." : " Skipped and not-delivered days are not charged."}</p></details>` : ""}
          <div class="actions">
            ${canPay ? `<button class="btn primary small" data-pay="${s.id}">${s.payment_status === "REJECTED" ? "Enter reference again" : s.payment_method === "POSTPAID" ? "Pay final bill" : "Pay now"}</button>` : ""}
            ${s.status === "ACTIVE" ? `<button class="btn danger small" data-cancel="${s.id}">Cancel subscription</button>` : ""}
          </div>
          <div id="pay-${s.id}" class="pay-slot"></div>
        </article>`; }).join("")}</div>`;

    const byId = Object.fromEntries(subs.map((s) => [s.id, s]));
    KS.view().querySelectorAll("[data-pay]").forEach((b) => b.addEventListener("click", () => {
      const box = document.getElementById("pay-" + b.dataset.pay);
      if (box.innerHTML) { box.innerHTML = ""; return; }
      renderPayPanel(box, byId[b.dataset.pay], KS.render).catch((err) => { box.innerHTML = `<p class="hint">${esc(err.message)}</p>`; });
    }));
    KS.view().querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Cancel this subscription? Upcoming deliveries will be removed.")) return;
      b.disabled = true;
      try { await api(`/subscriptions/${b.dataset.cancel}/cancel`, { method: "POST" }); toast("Subscription cancelled.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
    KS.view().querySelectorAll("[data-skip-delivery]").forEach((b) => b.addEventListener("click", async () => {
      const date = b.closest("li")?.querySelector("span")?.textContent?.split(" — ")[0] || "this date";
      if (!confirm(`Skip delivery on ${date}? This date won't be charged.`)) return;
      b.disabled = true;
      try {
        await api(`/subscriptions/${b.dataset.skipSub}/deliveries/${b.dataset.skipDelivery}/skip`, { method: "POST" });
        toast("Delivery skipped. This date won't be charged.", "ok");
        KS.render();
      } catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
  }
})();
