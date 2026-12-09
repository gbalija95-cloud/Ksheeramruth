/* Delivery partner portal: today's stops on a map, in the order to visit them. */
(() => {
  "use strict";
  const { esc, labels, api, toast, ui } = KS;
  const FAIL_REASONS = ["Customer not available", "Address not found", "Customer asked to skip today", "Could not reach the customer"];

  KS.views.DELIVERY_PARTNER = async () => {
    const user = KS.session.user;
    ui.tab = "route";
    ui.slot = ui.slot || KS.defaultSlot();
    KS.shell(user, [{ id: "route", label: "Today's route" }], ui.tab, KS.loading("Planning your route…"));
    try {
      draw(await api(`/partner/route?slot=${ui.slot}`));
    } catch (err) { KS.showError(err); }
  };

  const payNote = (s) => {
    if (s.payment_method === "CASH" && [7, 15].includes(s.plan_days)) {
      if (s.cash_collected) return `<span class="badge paid">Cash collected ₹${Number(s.cash_collected_amount || 0).toLocaleString("en-IN")}</span>`;
      return s.cash_due_today
        ? `<span class="badge cash">Collect ₹${Number(s.cash_amount || 0).toLocaleString("en-IN")} today</span>`
        : `<span class="badge cash">Cash collection on final day</span>`;
    }
    if (s.payment_method === "CASH") return `<span class="badge cash">Collect ₹${Number(s.cash_amount || 0).toLocaleString("en-IN")}</span>`;
    if (s.payment_method === "POSTPAID") return `<span class="badge pending">Legacy UPI postpaid</span>`;
    return s.payment_status === "PAID" ? `<span class="badge paid">Paid by UPI</span>` : `<span class="badge pending">UPI not confirmed yet</span>`;
  };

  function actions(s) {
    const finalDayCash = s.payment_method === "CASH" && [7, 15].includes(s.plan_days);
    return `<div class="actions">
      <a class="btn ghost small" href="${KS.mapsLink(s.latitude, s.longitude)}" target="_blank" rel="noopener">Navigate</a>
      <a class="btn ghost small" href="tel:${esc(s.customer_phone)}">Call</a>
      ${finalDayCash ? `<button class="btn ghost small" data-collect-cash="${s.delivery_id}" ${s.cash_due_today && !s.cash_collected ? "" : "disabled"}>${s.cash_collected ? "Cash collected" : s.cash_due_today ? `Collect ₹${Number(s.cash_amount || 0).toLocaleString("en-IN")}` : "Collect cash on final day"}</button>` : ""}
      <button class="btn primary small" data-done="${s.delivery_id}">${finalDayCash ? "Mark delivered" : s.payment_method === "CASH" ? "Delivered + cash collected" : "Delivered"}</button>
      <button class="btn danger small" data-fail="${s.delivery_id}" data-name="${esc(s.customer_name)}">Not delivered</button>
    </div>`;
  }

  function stopCard(s, isNext) {
    return `
      <article class="card stop ${isNext ? "stop-next" : ""}">
        <div class="seq" aria-label="Stop ${s.sequence}">${s.sequence}</div>
        <div class="stop-body">
          <h3>${isNext ? "Next: " : ""}${esc(s.customer_name)}</h3>
          <p>${esc(labels.size[s.size])} × ${s.quantity} ${payNote(s)}</p>
          <p>${esc(s.address)}</p>
          <p><a href="tel:${esc(s.customer_phone)}">${esc(s.customer_phone)}</a></p>
          ${s.leg_km != null ? `<p class="hint">About ${s.leg_km} km ${s.sequence === 1 ? "from where you start" : "after the previous stop"}</p>` : ""}
          ${actions(s)}
        </div>
      </article>`;
  }

  function doneRow(s) {
    if (s.status === "SKIPPED") return `<li class="done-row"><span class="badge cancelled">Skipped</span><span><strong>${esc(s.customer_name)}</strong>, ${esc(s.address)}${s.failure_reason ? `<br><span class="hint">${esc(s.failure_reason)}</span>` : ""}</span></li>`;
    const ok = s.status === "DELIVERED";
    return `<li class="done-row"><span class="badge ${ok ? "delivered" : "cancelled"}">${ok ? "Delivered" : "Not delivered"}</span>
      <span><strong>${esc(s.customer_name)}</strong>, ${esc(s.address)}${!ok && s.failure_reason ? `<br><span class="hint">${esc(s.failure_reason)}</span>` : ""}</span></li>`;
  }

  function draw(data) {
    const sm = data.summary;
    const slotBtn = (v) => `<button type="button" class="${ui.slot === v ? "active" : ""}" data-slot="${v}">${labels.slot[v]}</button>`;
    const next = data.stops[0];
    const skippedToday = data.completed.filter((s) => s.status === "SKIPPED");
    const closedStops = data.completed.filter((s) => s.status !== "SKIPPED");

    KS.view().innerHTML = `
      <div class="page-head"><h2>Today's route</h2>
        <p>${sm.assigned ? `${sm.delivered + sm.failed + (sm.skipped || 0)} of ${sm.assigned} stops done.` : `Nothing assigned for ${labels.slot[ui.slot].toLowerCase()} today.`}</p></div>
      <div class="toolbar">
        <div class="seg seg-inline" role="group" aria-label="Delivery time">${slotBtn("MORNING")}${slotBtn("EVENING")}</div>
        ${data.stops.length > 1 ? `<button class="btn ghost small" id="replan">Re-plan from my location</button>` : ""}
      </div>
      <div class="stats stats-4">
        <div class="stat"><strong>${sm.assigned}</strong><span class="stat-label">Assigned</span></div>
        <div class="stat"><strong>${sm.delivered}</strong><span class="stat-label">Delivered</span></div>
        <div class="stat"><strong>${sm.remaining}</strong><span class="stat-label">Remaining</span></div>
        <div class="stat"><strong>${sm.failed}</strong><span class="stat-label">Not delivered</span></div>
        <div class="stat"><strong>${sm.skipped || 0}</strong><span class="stat-label">Skipped</span></div>
      </div>
      ${skippedToday.length || data.upcoming_skips?.length ? `<section class="card done-list">
        <h3>Customer skipped deliveries</h3>
        ${skippedToday.length ? `<p><strong>Today</strong></p><ul>${skippedToday.map((s) => `<li>${KS.fmtDate(s.date)} — <strong>${esc(s.customer_name)}</strong>, ${esc(s.address)}${s.failure_reason ? `<br><span class="hint">${esc(s.failure_reason)}</span>` : ""}</li>`).join("")}</ul>` : ""}
        ${data.upcoming_skips?.length ? `<p><strong>Upcoming</strong></p><ul>${data.upcoming_skips.map((s) => `<li>${KS.fmtDate(s.date)} — <strong>${esc(s.customer_name)}</strong>${s.customer_phone ? ` · <a href="tel:${esc(s.customer_phone)}">${esc(s.customer_phone)}</a>` : ""}, ${esc(s.address)}${s.reason ? `<br><span class="hint">${esc(s.reason)}</span>` : ""}</li>`).join("")}</ul>` : ""}
      </section>` : ""}
      ${data.cash_handover_status === "RECEIVED" ? `<div class="card"><strong>Cash handover confirmed by admin.</strong></div>`
        : data.cash_handover_status === "SUBMITTED" ? `<div class="card"><strong>Cash handover submitted.</strong> Waiting for office confirmation.</div>`
        : data.cash_to_handover > 0 ? `<div class="card"><h3>Cash to hand over: ₹${Number(data.cash_to_handover).toLocaleString("en-IN")}</h3><p>After collecting today's cash from customers, hand it to the Ksheeramruth office${data.cash_pending_deliveries ? `. Complete ${data.cash_pending_deliveries} remaining cash delivery/deliveries first.` : " and submit the handover."}</p>${data.cash_pending_deliveries ? "" : `<button class="btn primary" id="cashHandover">I handed cash to the office</button>`}</div>` : ""}
      ${data.stops.length || data.completed.some((s) => s.latitude != null) ? `
        <div id="routeMap" class="map map-route" role="application" aria-label="Map of today's stops"></div>
        ${data.stops.length ? `<p class="hint map-note">About ${data.approx_km} km in a straight line along the plan.${data.planning && data.planning.distances === "straight-line" ? " Road times were not available, so the order uses straight-line distances." : ""}</p>` : ""}` : ""}
      ${data.unmapped.length ? `<div class="error-box"><p><strong>${data.unmapped.length} ${data.unmapped.length === 1 ? "customer has" : "customers have"} no map pin</strong>, so they aren't in the route:</p>
        <ul>${data.unmapped.map((s) => `<li>${esc(s.customer_name)}, ${esc(s.address)}</li>`).join("")}</ul></div>` : ""}
      ${next ? `<div class="stack">${data.stops.map((s, i) => stopCard(s, i === 0)).join("")}</div>`
        : sm.assigned && !data.unmapped.length ? `<div class="card empty"><h2>All stops done</h2><p>Every delivery for ${labels.slot[ui.slot].toLowerCase()} is closed. Good work.</p></div>`
        : !sm.assigned ? `<div class="card empty"><h2>No deliveries for this time</h2><p>When the admin assigns customers to you, today's stops show up here in the order to visit them.</p><button class="btn ghost" data-act="retry">Refresh</button></div>` : ""}
      ${closedStops.length ? `<details class="card done-list"><summary>Done or not delivered (${closedStops.length})</summary><ul>${closedStops.map(doneRow).join("")}</ul></details>` : ""}`;

    if (document.getElementById("routeMap")) KS.maps.route(document.getElementById("routeMap"), data);

    KS.view().querySelectorAll("[data-slot]").forEach((b) => b.addEventListener("click", () => { ui.slot = b.dataset.slot; KS.render(); }));
    KS.view().querySelectorAll("[data-done]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await api(`/partner/deliveries/${b.dataset.done}/complete`, { method: "POST" }); toast("Marked as delivered.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
    KS.view().querySelectorAll("[data-collect-cash]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`Confirm that you collected ₹${Number(b.textContent.replace(/[^0-9.]/g, "")).toLocaleString("en-IN")} from the customer?`)) return;
      b.disabled = true;
      try {
        const result = await api(`/partner/deliveries/${b.dataset.collectCash}/cash-collection`, { method: "POST" });
        toast(`Collected ₹${Number(result.amount).toLocaleString("en-IN")} from the customer.`, "ok");
        KS.render();
      } catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));
    KS.view().querySelectorAll("[data-fail]").forEach((b) => b.addEventListener("click", async () => {
      const reason = await KS.askReason({ title: `Why wasn't ${b.dataset.name} delivered?`, presets: FAIL_REASONS, confirmLabel: "Mark not delivered" });
      if (!reason) return;
      b.disabled = true;
      try { await api(`/partner/deliveries/${b.dataset.fail}/fail`, { method: "POST", body: { reason } }); toast("Marked as not delivered.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); b.disabled = false; }
    }));

    const handover = document.getElementById("cashHandover");
    if (handover) handover.addEventListener("click", async () => {
      if (!confirm(`Confirm you handed ₹${Number(data.cash_to_handover).toLocaleString("en-IN")} to the Ksheeramruth office?`)) return;
      handover.disabled = true;
      try { await api("/partner/cash-handover", { method: "POST" }); toast("Cash handover submitted to admin.", "ok"); KS.render(); }
      catch (err) { toast(err.message, "error"); handover.disabled = false; }
    });

    const replan = document.getElementById("replan");
    if (replan) replan.addEventListener("click", () => {
      replan.disabled = true;
      const go = async (query) => {
        try { draw(await api(`/partner/route/optimize?slot=${ui.slot}${query}`, { method: "POST" })); toast("Route planned again.", "ok"); }
        catch (err) { toast(err.message, "error"); replan.disabled = false; }
      };
      if (!navigator.geolocation) { toast("Location isn't available, so the route starts from your last stop."); go(""); return; }
      navigator.geolocation.getCurrentPosition(
        (p) => go(`&lat=${p.coords.latitude}&lng=${p.coords.longitude}`),
        () => { toast("Couldn't get your location, so the route starts from your last stop."); go(""); },
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });
  }
})();
