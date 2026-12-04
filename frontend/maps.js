/* Maps (Leaflet + OpenStreetMap): a pin picker for customers and a route map for delivery partners. */
(() => {
  "use strict";
  const { cfg } = KS;
  const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  function baseMap(el, center, zoom) {
    const map = L.map(el, { scrollWheelZoom: false }).setView(center, zoom);
    L.tileLayer(TILES, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(map);
    KS.onLeave(() => map.remove());
    setTimeout(() => map.invalidateSize(), 0);
    return map;
  }

  const pin = (label, cls) => L.divIcon({ className: "pin " + cls, html: `<span>${label}</span>`, iconSize: [32, 32], iconAnchor: [16, 16] });

  /* Customer: tap the map (or drag the pin) to mark the doorstep. */
  function picker(el, onChange) {
    const map = baseMap(el, cfg.MAP_CENTER, cfg.MAP_ZOOM);
    let marker = null, accuracyCircle = null;
    function clearAccuracy() {
      if (accuracyCircle) { accuracyCircle.remove(); accuracyCircle = null; }
    }
    function set(lat, lng, zoom) {
      if (!marker) {
        marker = L.marker([lat, lng], { draggable: true, icon: pin("⌂", "home"), title: "Delivery location" }).addTo(map);
        marker.on("dragstart", clearAccuracy);
        marker.on("dragend", () => { const p = marker.getLatLng(); onChange(p.lat, p.lng); });
      } else {
        marker.setLatLng([lat, lng]);
      }
      if (zoom) map.setView([lat, lng], Math.max(map.getZoom(), zoom));
      onChange(lat, lng);
    }
    function setAccuracy(lat, lng, accuracy, zoom) {
      set(lat, lng, zoom);
      clearAccuracy();
      if (Number.isFinite(accuracy) && accuracy > 0) {
        accuracyCircle = L.circle([lat, lng], {
          radius: accuracy, color: "#276bcb", weight: 2,
          fillColor: "#4b91ed", fillOpacity: 0.14,
        }).addTo(map).bindTooltip(`Device accuracy: about ${Math.round(accuracy)} m`);
      }
    }
    map.on("click", (e) => { clearAccuracy(); set(e.latlng.lat, e.latlng.lng); });
    return { set, setAccuracy, map };
  }

  /* Partner: numbered pins in visiting order, with the route drawn along roads. */
  function route(el, data) {
    const map = baseMap(el, cfg.MAP_CENTER, cfg.MAP_ZOOM);
    let alive = true;
    KS.onLeave(() => { alive = false; });
    const bounds = [];
    const add = (s, icon, title) => { L.marker([s.latitude, s.longitude], { icon, title }).addTo(map); bounds.push([s.latitude, s.longitude]); };

    data.completed.filter((s) => s.latitude != null).forEach((s) =>
      add(s, pin(s.status === "DELIVERED" ? "✓" : "✕", s.status === "DELIVERED" ? "done" : "failed"), s.customer_name));
    data.stops.forEach((s, i) => add(s, pin(s.sequence, i === 0 ? "next" : "todo"), `${s.sequence}. ${s.customer_name}`));

    const path = data.stops.map((s) => [s.latitude, s.longitude]);
    if (data.start) {
      const here = [data.start.latitude, data.start.longitude];
      L.circleMarker(here, { radius: 7, color: "#4a3225", weight: 2, fillColor: "#faf5ea", fillOpacity: 1 }).addTo(map).bindTooltip("Start");
      bounds.push(here);
      path.unshift(here);
    }
    if (bounds.length) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 });

    if (path.length > 1) {
      const dashed = L.polyline(path, { color: "#c8a24a", weight: 3, dashArray: "6 8" }).addTo(map);
      if (cfg.OSRM) {
        const coords = path.map((p) => `${p[1]},${p[0]}`).join(";");
        fetch(`${cfg.OSRM.replace(/\/$/, "")}/route/v1/driving/${coords}?overview=full&geometries=geojson`)
          .then((r) => r.json())
          .then((j) => {
            if (!alive || j.code !== "Ok") return;
            dashed.remove();
            L.geoJSON(j.routes[0].geometry, { style: { color: "#2f5d3a", weight: 4, opacity: 0.85 } }).addTo(map);
          })
          .catch(() => { /* keep the dashed straight lines */ });
      }
    }
    return { map };
  }

  KS.maps = { picker, route };
})();
