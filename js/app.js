/* Raccord PV — pré-étude de raccordement en injection.
 * Sources : capareseau.fr (instantané data/postes.json), projets-environnement.gouv.fr (API live),
 * Géoplateforme IGN (itinéraire piéton, géocodage, fonds), OSRM (itinéraire de secours). */
(() => {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const API_PROJ = "https://www.projets-environnement.gouv.fr/api/explore/v2.1/catalog/datasets/projets-environnement-diffusion/records";
  const IGN_ROUTE = "https://data.geopf.fr/navigation/itineraire";
  const OSRM_FOOT = "https://routing.openstreetmap.de/routed-foot/route/v1/foot/";
  const GEOCODE = "https://data.geopf.fr/geocodage/search";
  const PV_RE = /photovolta|solaire|agrivolta|\bPV\b|ombri[eè]re/i;

  const state = { postes: [], meta: null, site: null, results: [], sel: 0, localProj: [], importedProj: [], projects: [], routeSeq: 0,
    corr: {}, corrRepo: {}, lastDrag: 0, corrError: null, reporting: null, collected: [], projMeta: null, live: null, liveSig: null, liveErr: null, etf: null, prives: [], privMeta: null };
  const LS_CORR = "raccordpv.positions"; // positions corrigées dans ce navigateur

  /* ---------- utilitaires ---------- */
  const num = (v) => { if (v === undefined || v === null || v === "") return null; const n = parseFloat(String(v).replace(",", ".").replace(/[^\d.\-]/g, "")); return Number.isFinite(n) ? n : null; };
  const fmt = (n, d = 1) => n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const km = (m) => m === null || m === undefined ? "—" : (m >= 10000 ? fmt(m / 1000, 1) : fmt(m / 1000, 2)) + " km";
  const keur = (e) => !Number.isFinite(e) ? "—" : (e >= 1e6 ? fmt(e / 1e6, 2) + " M€" : fmt(e / 1e3, 0) + " k€");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  function haversine(a, b) {
    const R = 6371008.8, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const params = () => ({
    p: Math.max(0.1, num($("#p").value) || 10), n: parseInt($("#n").value, 10) || 5,
    minCap: Math.max(0, num($("#minCap").value) || 0), radius: Math.min(80, Math.max(2, num($("#radius").value) || 20)),
    withCap: $("#withCap").checked, withRte: $("#withRte").checked, projYears: $("#projYears").checked,
    cMl: num($("#cMl").value) ?? 140, cMl2: num($("#cMl2").value) ?? 230,
    pDep: Math.max(1, num($("#pDep").value) || 17), cCell: (num($("#cCell").value) ?? 90) * 1e3,
    cMlB: num($("#cMlB").value) ?? 110, cMl2B: num($("#cMl2B").value) ?? 190,
    cPdl: (num($("#cPdl").value) ?? 180) * 1e3, kDet: num($("#kDet").value) || 1.3,
    kV: Math.min(36, Math.max(5, num($("#kV").value) || 20)), duMax: Math.max(0.5, num($("#duMax").value) || 6),
    tphi: Math.max(-1, Math.min(1, num($("#tphi").value) ?? 0)), kIz: Math.max(0.3, num($("#kIz").value) || 1),
    p240: Math.max(0, num($("#p240").value) ?? 11.8),
    htaOn: $("#htaOn").checked, htaPmax: Math.max(0, num($("#htaPmax").value) ?? 2),
    htaDmax: Math.min(10, Math.max(0.1, num($("#htaDmax").value) || 2)), htaZone: $("#htaZone").value === "ZFB" ? "ZFB" : "ZFA", htaArm: $("#htaArm").checked, refac: $("#refac").checked,
    htaCap: $("#htaCap").value,
  });
  const capOf = (p) => num(p.v.INFO_NA);
  function capClass(cap, P) { if (cap === null || cap <= 0) return "none"; return cap >= P ? "ok" : "part"; }
  const capColor = (cls) => css(cls === "ok" ? "--ok" : cls === "part" ? "--part" : "--none");
  const isGrd = (p) => !!(p.g1 || p.g2);
  // position exploitable : en France métropolitaine (Capareseau publie quelques coordonnées nulles ou fausses)
  const placed = (p) => p.moved || (p.pos !== "inconnue" && p.lat > 41.3 && p.lat < 51.2 && p.lon > -5.2 && p.lon < 9.7);

  /* ---------- positions corrigées des postes ----------
   * Ordre de priorité : data/postes-corrections.json (dépôt) < ce navigateur < lien (paramètre mv). */
  const keyOf = (p) => `${p.r}:${p.c}`;
  function loadLocalCorr() {
    try { const o = JSON.parse(localStorage.getItem(LS_CORR) || "{}"); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; }
  }
  function saveLocalCorr() {
    // on ne garde dans le navigateur que ce qui diffère du fichier du dépôt
    const own = {};
    for (const [k, v] of Object.entries(state.corr)) { const r = state.corrRepo[k]; if (!r || r.lat !== v.lat || r.lon !== v.lon) own[k] = v; }
    for (const k of Object.keys(state.corrRepo)) if (!state.corr[k]) own[k] = null; // retour à la position Capareseau
    try { localStorage.setItem(LS_CORR, JSON.stringify(own)); } catch (_) {}
  }
  function mergeCorr(src) {
    for (const [k, v] of Object.entries(src || {})) {
      if (v === null) delete state.corr[k];
      else if (v && Number.isFinite(+v.lat) && Number.isFinite(+v.lon)) state.corr[k] = { lat: +(+v.lat).toFixed(6), lon: +(+v.lon).toFixed(6), n: v.n };
    }
  }
  function applyCorrections() {
    for (const p of state.postes) {
      if (p.lat0 === undefined) { p.lat0 = p.lat; p.lon0 = p.lon; }
      const c = state.corr[keyOf(p)];
      p.lat = c ? c.lat : p.lat0; p.lon = c ? c.lon : p.lon0; p.moved = !!c;
    }
    const nLocal = Object.keys(state.corr).filter((k) => { const r = state.corrRepo[k], v = state.corr[k]; return !r || r.lat !== v.lat || r.lon !== v.lon; }).length
      + Object.keys(state.corrRepo).filter((k) => !state.corr[k]).length;
    const b = $("#copyCorr");
    b.hidden = !nLocal;
    b.textContent = `Enregistrer les positions (${nLocal})`;
    b.title = "Enregistrer les postes déplacés dans le dépôt GitHub (data/postes-corrections.json)";
  }
  function setPosteLatLng(p, latlng) {
    if (latlng) state.corr[keyOf(p)] = { lat: +latlng.lat.toFixed(6), lon: +latlng.lng.toFixed(6), n: p.n };
    else delete state.corr[keyOf(p)];
    saveLocalCorr();
    applyCorrections();
    drawAllPostes();
    for (const r of state.results) if (r.p === p) { r.d = haversine(state.site, p); r.route = null; r.routeGeom = null; r.routeSrc = null; routeOne(r); }
    // reclassement par distance (même ordre qu'à l'ouverture d'un lien partagé), le poste déplacé reste sélectionné
    state.results.sort((a, b) => a.d - b.d);
    const i = state.results.findIndex((r) => r.p === p);
    if (i >= 0) state.sel = i;
    writeHash();
    refreshResults();
    refreshProjects();
  }

  /* ---------- carte ---------- */
  const ign = (layer, fmtImg = "image/png", style = "normal") =>
    `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=${style}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=${fmtImg}`;
  const ignAttr = '&copy; <a href="https://geoservices.ign.fr/" target="_blank" rel="noopener">IGN</a>';
  const base = {
    "Plan IGN": L.tileLayer(ign("GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2"), { maxZoom: 19, attribution: ignAttr }),
    "Photographies aériennes": L.tileLayer(ign("ORTHOIMAGERY.ORTHOPHOTOS", "image/jpeg"), { maxZoom: 19, attribution: ignAttr }),
    "OpenStreetMap": L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }),
  };
  const overlays = {
    "Cadastre": L.tileLayer(ign("CADASTRALPARCELS.PARCELLAIRE_EXPRESS", "image/png", "PCI vecteur"), { maxZoom: 19, minZoom: 13, attribution: ignAttr, opacity: 0.8 }),
  };
  const map = L.map("map", { zoomControl: true, preferCanvas: false }).setView([46.6, 2.5], 6);
  base["Plan IGN"].addTo(map);
  const canvas = L.canvas({ padding: 0.5 });
  const lyrAll = L.layerGroup().addTo(map);
  const lyrLinks = L.layerGroup().addTo(map);
  const lyrRoute = L.layerGroup().addTo(map);
  const lyrPostes = L.layerGroup().addTo(map);
  const lyrProj = L.layerGroup().addTo(map);
  const lyrRadius = L.layerGroup().addTo(map);
  const lyrPriv = L.layerGroup().addTo(map);
  const lyrHta = L.layerGroup().addTo(map);
  overlays["Réseau HTA Enedis (autour du site)"] = lyrHta;
  overlays["Tous les postes Capareseau"] = lyrAll;
  overlays["Postes privés (OSM)"] = lyrPriv;
  overlays["Projets voisins"] = lyrProj;
  const layersCtl = L.control.layers(base, overlays, { collapsed: true }).addTo(map);
  L.control.scale({ imperial: false }).addTo(map);

  /* ---------- version mobile : panneau coulissant (aperçu / moitié / plein écran) à onglets ---------- */
  const mobile = window.matchMedia("(max-width: 760px)");
  const panelEl = $("#panel");
  const SHEETS = ["peek", "half", "full"];
  function setSheet(v) { if (SHEETS.includes(v)) panelEl.dataset.sheet = v; }
  function setTab(t) {
    panelEl.dataset.tab = t;
    panelEl.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
    panelEl.scrollTop = 0;
  }
  panelEl.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
    const same = panelEl.dataset.tab === b.dataset.tab;
    setTab(b.dataset.tab);
    if (panelEl.dataset.sheet === "peek") setSheet("half"); else if (same) setSheet(panelEl.dataset.sheet === "half" ? "full" : "half");
  }));
  $("#sheetGrip").addEventListener("click", () => { if (Date.now() - (state.sheetDragEnd || 0) < 300) return; setSheet(SHEETS[(SHEETS.indexOf(panelEl.dataset.sheet) + 1) % 3]); });
  // glisser la poignée ou les onglets vers le haut / le bas
  (() => {
    let y0 = null, h0 = 0, moved = false;
    const bar = $("#sheetBar");
    bar.addEventListener("pointerdown", (e) => { if (!mobile.matches) return; y0 = e.clientY; h0 = panelEl.getBoundingClientRect().height; moved = false; });
    window.addEventListener("pointermove", (e) => {
      if (y0 === null) return;
      const dy = e.clientY - y0;
      if (!moved && Math.abs(dy) < 8) return;
      moved = true; panelEl.classList.add("dragging");
      const H = panelEl.parentElement.getBoundingClientRect().height;
      panelEl.style.height = Math.max(90, Math.min(H - 8, h0 - dy)) + "px";
    });
    window.addEventListener("pointerup", () => {
      if (y0 === null) return;
      y0 = null; panelEl.classList.remove("dragging");
      if (!moved) return;
      state.sheetDragEnd = Date.now();
      const H = panelEl.parentElement.getBoundingClientRect().height, h = panelEl.getBoundingClientRect().height / H;
      panelEl.style.height = "";
      setSheet(h < 0.33 ? "peek" : h < 0.76 ? "half" : "full");
    });
  })();
  $("#legendToggle").addEventListener("click", (e) => { const o = $("#legend").classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", String(o)); });
  // les cadrages tiennent compte du panneau qui recouvre le bas de la carte
  function sheetPx() {
    if (!mobile.matches) return 0;
    const H = panelEl.parentElement.getBoundingClientRect().height, sh = panelEl.dataset.sheet;
    return sh === "peek" ? 128 : Math.round(H * 0.52);
  }
  const fitBounds0 = map.fitBounds.bind(map);
  map.fitBounds = (b, o = {}) => fitBounds0(b, mobile.matches ? { ...o, paddingTopLeft: [16, 56], paddingBottomRight: [16, sheetPx() + 16] } : o);
  // sur mobile, montrer la carte quand on choisit un élément de liste
  const showMapForItem = () => { if (mobile.matches) setSheet("peek"); };

  /* ---------- position GPS de l'utilisateur ---------- */
  const geo = { watch: null, marker: null, circle: null, first: true, last: null };
  function toast(msg, ms = 4000) {
    let t = $("#toast");
    if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.querySelector(".mapwrap").appendChild(t); }
    t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), ms);
  }
  function geoPopup() {
    const p = geo.last; if (!p) return "";
    return `<b>Votre position</b><div class="pm">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} · précision ± ${fmt(p.acc, 0)} m</div><div class="plinks"><button type="button" class="ghost geo-site">Placer le site ici</button></div>`;
  }
  function geoStop() {
    if (geo.watch !== null) navigator.geolocation.clearWatch(geo.watch);
    geo.watch = null; geo.first = true;
    geo.marker?.remove(); geo.circle?.remove(); geo.marker = geo.circle = null;
    geoBtn.classList.remove("on", "wait"); geoBtn.setAttribute("aria-pressed", "false");
  }
  function geoFix(pos) {
    const { latitude: lat, longitude: lon, accuracy: acc } = pos.coords;
    geo.last = { lat, lon, acc };
    geoBtn.classList.remove("wait"); geoBtn.classList.add("on");
    if (!geo.marker) {
      geo.circle = L.circle([lat, lon], { radius: acc, color: "#1c7ed6", weight: 1, fillColor: "#1c7ed6", fillOpacity: 0.12, interactive: false }).addTo(map);
      geo.marker = L.marker([lat, lon], { icon: L.divIcon({ className: "", html: '<div class="pin-gps"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1200, keyboard: false })
        .bindPopup(geoPopup).addTo(map);
      geo.marker.on("popupopen", (e) => e.popup.getElement().querySelector(".geo-site")?.addEventListener("click", () => {
        map.closePopup(); setSite(geo.last.lat, geo.last.lon, false);
      }));
    } else { geo.marker.setLatLng([lat, lon]); geo.circle.setLatLng([lat, lon]).setRadius(acc); }
    if (geo.first) { geo.first = false; map.setView([lat, lon], Math.max(map.getZoom(), acc > 1500 ? 12 : 15)); }
  }
  function geoErr(e) {
    const msg = e.code === 1 ? "Localisation refusée : autorisez l'accès à la position pour ce site dans les réglages du navigateur."
      : e.code === 3 ? "Position introuvable pour l'instant (délai dépassé). Réessayez à découvert." : "Position indisponible.";
    toast(msg, 6000); geoStop();
  }
  const GeoCtl = L.Control.extend({
    options: { position: "topright" },
    onAdd() {
      const b = L.DomUtil.create("button", "geo-btn");
      b.type = "button"; b.title = "Afficher ma position"; b.setAttribute("aria-label", "Afficher ma position"); b.setAttribute("aria-pressed", "false");
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="2"/></svg>';
      L.DomEvent.disableClickPropagation(b);
      return b;
    },
  });
  const geoBtn = new GeoCtl().addTo(map).getContainer();
  geoBtn.addEventListener("click", () => {
    if (!("geolocation" in navigator)) return toast("Ce navigateur ne donne pas accès à la position.");
    if (geo.watch !== null) {
      // déjà actif : recentrer, ou arrêter si la carte est déjà centrée sur la position
      const p = geo.last;
      if (p && map.getBounds().pad(-0.3).contains([p.lat, p.lon])) return geoStop();
      if (p) map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15));
      return;
    }
    geoBtn.classList.add("wait"); geoBtn.setAttribute("aria-pressed", "true");
    showMapForItem();
    geo.watch = navigator.geolocation.watchPosition(geoFix, geoErr, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  });
  function tabCount(tab, n) {
    const b = panelEl.querySelector(`.tabs button[data-tab="${tab}"]`); if (!b) return;
    let el = b.querySelector(".n"); if (!el) { el = document.createElement("span"); el.className = "n"; b.appendChild(el); }
    el.textContent = n ? String(n) : "";
  }
  let siteMarker = null;
  // Carte ouverte dans un onglet masqué, rotation d'écran, redimensionnement : on remesure la carte,
  // et si elle avait une taille nulle, on recadre sur le site et les postes.
  let mapW = map.getContainer().clientWidth;
  if ("ResizeObserver" in window) new ResizeObserver(() => {
    const w = map.getContainer().clientWidth;
    map.invalidateSize();
    if (mapW === 0 && w > 0 && state.site && state.results.length)
      map.fitBounds(L.latLngBounds([[state.site.lat, state.site.lon], ...state.results.map((r) => [r.p.lat, r.p.lon])]).pad(0.15));
    mapW = w;
  }).observe(map.getContainer());

  function drawAllPostes() {
    lyrAll.clearLayers();
    const P = params().p;
    for (const p of state.postes) {
      if (!placed(p)) continue;
      const cls = capClass(capOf(p), P);
      const pj = p.pj === "1";
      L.circleMarker([p.lat, p.lon], pj
        ? { renderer: canvas, radius: 4.5, weight: 1.6, color: capColor(cls), dashArray: "2 2", fillColor: capColor(cls), fillOpacity: 0.18 }
        : { renderer: canvas, radius: 3.5, weight: 1, color: "#fff", fillColor: capColor(cls), fillOpacity: 0.85 })
        .bindTooltip(`${esc(p.n)} · ${fmt(capOf(p))} MW${pj ? " · poste en projet S3REnR" : ""}${p.pos === "commune" || p.pos === "lieudit" ? ` · position approximative${p.posn ? " (" + esc(p.posn) + ")" : ""}` : ""}`, { direction: "top" })
        .on("click", (e) => { L.DomEvent.stopPropagation(e); showPostePopup(p, e.latlng); })
        .addTo(lyrAll);
    }
  }
  function showPostePopup(p, latlng) {
    L.popup().setLatLng(latlng || [p.lat, p.lon]).setContent(postePopupHtml(p)).openOn(map);
  }
  function postePopupHtml(p) {
    const v = p.v;
    return `<h3>${esc(p.n)}</h3><div class="pm">${esc(p.c)} · ${esc(p.g1 || "RTE")}${p.ht ? " · " + esc(p.ht) : ""}${p.pj === "1" ? " · poste en projet" : ""}</div>
      <div>Reste à affecter S3REnR : <b>${fmt(num(v.INFO_NA))} MW</b></div>
      <div>Capacité réservée : ${fmt(num(v.INFO_CR))} MW · remplissage ${esc(v.INFO_TX || "—")}</div>
      <div>File d'attente S3REnR : ${fmt(num(v.INFO_FAS3R))} MW · en service : ${fmt(num(v.INFO_ESS3R))} MW</div>
      <div>Quote-part : ${esc(v.INFO_QP || "—")}</div>
      <div class="pm">Capareseau, mise à jour ${esc(p.up || "—")}${p.moved ? " · position corrigée à la main" : ""}</div>${etfLine(p)}`;
  }

  /* ---------- ETF S3REnR (data/etf.json) ---------- */
  const etfOf = (p) => (state.etf && state.etf.postes && state.etf.postes[keyOf(p)]) || null;
  const frDate = (d) => (d ? new Date(d).toLocaleDateString("fr-FR") : "");
  function etfLine(p) {
    const e = etfOf(p);
    if (!state.etf) return "";
    if (!e) return `<div class="etf pm">Poste non cité dans les états techniques et financiers S3REnR publiés par RTE</div>`;
    const pages = e.pp && e.pp.length > 1 ? `pages ${e.pp.slice(0, 6).join(", ")}${e.pp.length > 6 ? "…" : ""}` : `page ${e.p}`;
    return `<div class="etf"><a href="${esc(e.u)}#page=${e.p}" target="_blank" rel="noopener" title="État technique et financier ${e.y} du S3REnR ${esc(e.n)}${e.d ? ", publié en " + esc(new Date(e.d).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })) : ""}">ETF S3REnR ${e.y} – ${esc(e.n)}</a> <span class="pm">poste cité ${pages}</span></div>`;
  }

  /* ---------- postes privés (data/postes-prives.json, OpenStreetMap) ---------- */
  const PRIV_T = { prod: "poste privé de producteur", ind: "poste privé de client (industriel)", autre: "poste privé" };
  function privTip(q, d) {
    return `<div class="pt">${esc(q.n || (q.op ? "Poste " + q.op : "Poste sans nom"))}${q.ref ? ` <span class="pm">(${esc(q.ref)})</span>` : ""}</div>
      <div>${esc(PRIV_T[q.t] || "poste privé")}${q.kv.length ? " · " + q.kv.map((v) => v + " kV").join(" / ") : ""}</div>
      ${q.op ? `<div>Exploitant : ${esc(q.op)}${q.own ? ` · propriétaire : ${esc(q.own)}` : ""}</div>` : ""}
      ${q.start ? `<div class="pm">Mise en service : ${esc(q.start)}</div>` : ""}
      ${d !== undefined ? `<div class="pm">${km(d)} du site à vol d'oiseau</div>` : ""}
      ${q.x ? `<div class="x">${esc(q.x)}</div>` : ""}
      <div class="pm">Absent de Capareseau : pas de capacité S3REnR publiée. Source : ${q.loc ? "postes privés ajoutés au dépôt" : "OpenStreetMap"}.</div>`;
  }
  function drawPrives() {
    lyrPriv.clearLayers();
    if (!state.prives.length || map.getZoom() < 8) return;
    const b = map.getBounds().pad(0.2);
    for (const q of state.prives) {
      if (!b.contains([q.lat, q.lon])) continue;
      L.marker([q.lat, q.lon], { icon: L.divIcon({ className: "", html: `<div class="pin-priv t-${q.t}"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] }), keyboard: false })
        .bindTooltip(privTip(q, state.site ? haversine(state.site, q) : undefined), { direction: "top", className: "ptip", opacity: 1 })
        .bindPopup(privTip(q, state.site ? haversine(state.site, q) : undefined) + (q.loc ? (q.src ? `<div class="plinks"><a href="${esc(q.src)}" target="_blank" rel="noopener">Source</a></div>` : "") : `<div class="plinks"><a href="https://www.openstreetmap.org/${{ n: "node", w: "way", r: "relation" }[q.id[0]]}/${q.id.slice(1)}" target="_blank" rel="noopener">Fiche OpenStreetMap</a></div>`), { maxWidth: 320 })
        .addTo(lyrPriv);
    }
  }
  function renderPrives() {
    const box = $("#privList"); if (!box) return;
    if (!state.site || !state.prives.length) { box.hidden = true; return; }
    const R = Math.max(params().radius, 20) * 1000;
    const near = state.prives.map((q) => ({ q, d: haversine(state.site, q) })).filter((x) => x.d <= R).sort((a, b) => a.d - b.d);
    box.hidden = false;
    box.innerHTML = `<div class="ph"><i class="pin-priv t-prod"></i>Postes privés à moins de ${fmt(R / 1000, 0)} km du site <span class="pm">(OpenStreetMap, hors Capareseau)</span></div>` + (near.length
      ? `<ul>${near.slice(0, 8).map(({ q, d }) => `<li data-id="${esc(q.id)}"><b>${esc(q.n || (q.op ? "Poste " + q.op : "Poste sans nom"))}</b> <span class="pm">${esc(PRIV_T[q.t])}${q.kv.length ? " · " + q.kv.join("/") + " kV" : ""}${q.op ? " · " + esc(q.op) : ""} · ${km(d)}</span></li>`).join("")}</ul>${near.length > 8 ? `<div class="pm">… et ${near.length - 8} autres sur la carte</div>` : ""}`
      : `<div class="pm">Aucun poste privé recensé dans ce rayon.</div>`);
    box.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => {
      const q = state.prives.find((x) => x.id === li.dataset.id); if (!q) return;
      showMapForItem();
      map.setView([q.lat, q.lon], Math.max(map.getZoom(), 12));
      setTimeout(() => lyrPriv.eachLayer((l) => { const ll = l.getLatLng(); if (ll.lat === q.lat && ll.lng === q.lon) l.openPopup(); }), 300);
    }));
  }

  /* ---------- état dans l'URL ----------
   * #45.61000,5.15000&p=10&n=5&min=0&r=20&cap=1&rte=0&y=1&ml=160&dep=12&cell=120&pdl=90&k=1.3
   * Le site est facultatif ; les anciens liens « #lat,lon » restent valides. */
  const URL_FIELDS = [
    ["nom", "#nom"], ["p", "#p"], ["n", "#n"], ["min", "#minCap"], ["r", "#radius"],
    ["cap", "#withCap"], ["rte", "#withRte"], ["y", "#projYears"], ["tpv", "#t_pv"], ["teol", "#t_eol"], ["tbess", "#t_bess"], ["pu", "#projUnknown"],
    ["ml", "#cMl"], ["ml2", "#cMl2"], ["mlb", "#cMlB"], ["ml2b", "#cMl2B"], ["pcab", "#pDep"], ["cell", "#cCell"], ["pdl", "#cPdl"], ["k", "#kDet"], ["kv", "#kV"], ["du", "#duMax"], ["p240", "#p240"], ["tphi", "#tphi"], ["kiz", "#kIz"],
    ["hta", "#htaOn"], ["hpm", "#htaPmax"], ["hdm", "#htaDmax"], ["hz", "#htaZone"], ["harm", "#htaArm"], ["hcap", "#htaCap"], ["rf", "#refac"],
  ];
  const COST_KEYS = ["ml", "ml2", "mlb", "ml2b", "pcab", "cell", "pdl", "k"];
  const CAB_KEYS = ["kv", "du", "tphi", "kiz", "p240"];
  const HTA_KEYS = ["hta", "hpm", "hdm", "hz", "harm"];
  const DEFAULTS = Object.fromEntries(URL_FIELDS.map(([k, s]) => { const el = $(s); return [k, el.type === "checkbox" ? (el.checked ? "1" : "0") : el.value]; }));
  function setTitle() { const n = $("#nom").value.trim(); document.title = n ? `${n} · Raccord PV` : "Raccord PV"; }
  function writeHash() {
    const parts = [];
    if (state.site) parts.push(`${state.site.lat.toFixed(5)},${state.site.lon.toFixed(5)}`);
    for (const [k, s] of URL_FIELDS) {
      const el = $(s);
      const v = el.type === "checkbox" ? (el.checked ? "1" : "0") : el.type === "text" ? el.value.trim() : String(el.value).trim().replace(",", ".");
      if (v !== "") parts.push(`${k}=${encodeURIComponent(v)}`);
    }
    // positions corrigées des postes affichés, pour qu'un lien partagé donne les mêmes distances
    const shown = new Set(state.results.map((r) => keyOf(r.p)));
    const mv = Object.entries(state.corr).filter(([k]) => shown.has(k)).map(([k, v]) => `${k}:${v.lat}:${v.lon}`);
    if (mv.length) parts.push("mv=" + encodeURIComponent(mv.join(";")));
    try { history.replaceState(null, "", "#" + parts.join("&")); } catch (_) {}
  }
  function readHash() {
    let site = null, costChanged = false, cabChanged = false;
    for (const tok of location.hash.slice(1).split("&")) {
      if (!tok) continue;
      const eq = tok.indexOf("=");
      if (eq < 0) {
        const c = tok.split(",").map(Number);
        if (c.length === 2 && c.every(Number.isFinite) && Math.abs(c[0]) <= 90 && Math.abs(c[1]) <= 180) site = { lat: c[0], lon: c[1] };
        continue;
      }
      const k = tok.slice(0, eq);
      let raw; try { raw = decodeURIComponent(tok.slice(eq + 1)); } catch (_) { continue; }
      if (k === "mv") {
        const o = {};
        for (const item of raw.split(";")) {
          const a = item.split(":"); if (a.length < 4) continue;
          const lon = num(a.pop()), lat = num(a.pop());
          if (Number.isFinite(lat) && Number.isFinite(lon)) o[a.join(":")] = { lat, lon };
        }
        mergeCorr(o);
        continue;
      }
      const f = URL_FIELDS.find(([key]) => key === k); if (!f) continue;
      const el = $(f[1]);
      if (el.type === "checkbox") el.checked = raw === "1" || raw === "true";
      else if (el.tagName === "SELECT") { if ([...el.options].some((o) => o.value === raw)) el.value = raw; }
      else if (el.type === "text") el.value = raw.slice(0, 120);
      else if (Number.isFinite(num(raw))) el.value = num(raw);
      if (COST_KEYS.includes(k) && String(num(raw)) !== String(num(DEFAULTS[k]))) costChanged = true;
      if (CAB_KEYS.includes(k) && String(num(raw)) !== String(num(DEFAULTS[k]))) cabChanged = true;
      if (HTA_KEYS.includes(k) && raw !== DEFAULTS[k]) $("#hypHta").open = true;
    }
    if (costChanged) $(".hyp").open = true; // montre que des hypothèses non standard sont appliquées
    if (cabChanged) $("#hypCab").open = true;
    setTitle();
    return site;
  }

  /* ---------- placement du site ---------- */
  map.on("click", (e) => setSite(e.latlng.lat, e.latlng.lng, true));
  function setSite(lat, lon, fromClick = false) {
    if (state.site && haversine(state.site, { lat, lon }) > 1) $("#htaCap").value = ""; // capacités HTA saisies : propres au site
    state.site = { lat, lon };
    if (!siteMarker) {
      siteMarker = L.marker([lat, lon], { draggable: true, icon: L.divIcon({ className: "", html: '<div class="pin-site"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000 })
        .addTo(map).bindTooltip("Site envisagé (déplaçable)");
      siteMarker.on("dragend", () => { const ll = siteMarker.getLatLng(); setSite(ll.lat, ll.lng, true); });
    } else siteMarker.setLatLng([lat, lon]);
    writeHash();
    if (mobile.matches) { setTab("results"); if (panelEl.dataset.sheet === "peek") setSheet("half"); }
    analyse(!fromClick);
  }

  /* ---------- analyse ---------- */
  function nearest(site, P) {
    const pr = params();
    const cands = state.postes.filter((p) => placed(p) && (pr.withRte || isGrd(p)));
    const withD = cands.map((p) => ({ p, d: haversine(site, p) })).sort((a, b) => a.d - b.d);
    const ok = withD.filter(({ p }) => { const c = capOf(p); if (pr.withCap && !(c > 0)) return false; return (c ?? 0) >= pr.minCap; });
    const firstFull = withD.find(({ p }) => (capOf(p) ?? 0) >= P);
    return { list: ok.slice(0, pr.n), firstFull };
  }

  function analyse(fit) {
    if (!state.site || !state.postes.length) return;
    const pr = params();
    const { list, firstFull } = nearest(state.site, pr.p);
    state.results = list.map((x, i) => ({ ...x, i, route: null, routeSrc: null, routeGeom: null }));
    state.sel = 0; state.selUser = false; state.htaPrio = false;
    $("#site").textContent = `Site : ${state.site.lat.toFixed(5)}, ${state.site.lon.toFixed(5)}`;
    $("#hint").hidden = true;
    renderZone();
    renderList(firstFull);
    renderPrives();
    tabCount("results", state.results.length);
    drawPostes();
    writeHash(); // inclut les positions corrigées des postes affichés
    if (fit && state.results.length) {
      const b = L.latLngBounds([[state.site.lat, state.site.lon], ...state.results.map((r) => [r.p.lat, r.p.lon])]);
      map.fitBounds(b.pad(0.15));
    } else if (state.results.length) {
      const b = L.latLngBounds([[state.site.lat, state.site.lon], ...state.results.map((r) => [r.p.lat, r.p.lon])]);
      if (!map.getBounds().contains(b)) map.fitBounds(b.pad(0.15));
    }
    computeRoutes();
    loadHta();
    loadProjects();
  }

  /* ---------- dimensionnement du câble HTA ----------
   * Câbles aluminium 12/20 kV (NF C 33-226), 3 câbles unipolaires en trèfle, enterrés.
   * R à 90 °C et X en Ω/km, Iz en A (pose enterrée, sol 20 °C, 1 K·m/W, un circuit) : valeurs typiques de catalogue.
   * Chute (élévation) de tension en injection : ΔU/U = (R·P + X·Q)·L / U², P et Q triphasés par départ, U composée.
   * Q = P·tan φ (tan φ < 0 : le producteur absorbe du réactif, ce qui réduit l'élévation de tension). */
  const CABLES = [
    { s: 240, r: 0.161, x: 0.11, iz: 375, prix: (pr) => pr.cMl, prixB: (pr) => pr.cMlB, pmax: (pr) => pr.p240 }, // 240 mm² : ≤ 11,8 MW par câble
    { s: 400, r: 0.102, x: 0.105, iz: 480, prix: (pr) => pr.cMl2, prixB: (pr) => pr.cMl2B, pmax: () => Infinity },
  ];
  /* Liaison : 17 MW au plus par câble ; au-delà, câbles doublés (parts égales), le premier au prix normal,
   * chaque câble supplémentaire au prix « câble doublé » (110 €/m en 240 mm², 190 €/m en 400 mm²).
   * Solution la moins chère respectant chute de tension, intensité admissible et limite du 240 mm². */
  function cableSizing(Pmw, Lkm, pr, depMin) {
    const U = pr.kV * 1e3;
    const calc = (n) => {
      const P = (Pmw * 1e6) / n, Q = P * pr.tphi, S = Math.hypot(P, Q), I = S / (Math.sqrt(3) * U);
      const rows = CABLES.map((c) => {
        const du = (100 * (c.r * P + c.x * Q) * Lkm) / (U * U);
        const izc = c.iz * pr.kIz, prix = c.prix(pr), prixB = c.prixB(pr);
        // un câble triphasé = une cellule départ au poste source + un poste de livraison
        const liaison = Lkm * 1000 * (prix + (n - 1) * prixB), cells = n * pr.cCell, pdls = n * pr.cPdl;
        return { s: c.s, r: c.r, x: c.x, iz: c.iz, izc, prix, prixB, du, okDu: Math.abs(du) <= pr.duMax, okI: I <= izc,
          okP: P / 1e6 <= c.pmax(pr) + 1e-9, loss: (100 * c.r * Lkm * S * S) / (U * U) / P, liaison, cells, pdls, cost: liaison + cells + pdls };
      }).map((c) => ({ ...c, ok: c.okDu && c.okI && c.okP }));
      return { n, P: P / 1e6, I, rows };
    };
    // autant de câbles que l'impose la limite par câble ; un câble de plus seulement si aucune section ne tient la chute de tension
    let best = null;
    for (let n = depMin; n <= depMin + 6 && !best; n++) {
      const r = calc(n);
      for (const c of r.rows) if (c.ok && (!best || c.cost < best.best.cost)) best = { ...r, best: c };
    }
    if (best) return { ...best, added: best.n - depMin, ref: calc(depMin), calc };
    const r = calc(depMin);
    return { ...r, best: null, added: 0, fail: true, ref: r, calc };
  }

  /* ---------- réfaction tarifaire des producteurs EnR ----------
   * Arrêté du 30 novembre 2017 modifié par l'arrêté du 22 mars 2022, art. 3 (régions dotées d'un S3REnR), P en MW :
   *   ouvrages propres : 60 % jusqu'à 500 kW ; 40 % jusqu'à 1 MW ; 40 % − (P − 1) × 10 % de 1 à 5 MW ; rien au-delà ;
   *   quote-part : non due jusqu'à 250 kVA ; 60 % − (P − 0,25) × 80 % jusqu'à 500 kW ; 40 % − (P − 0,5) × 40 % jusqu'à 1 MW ;
   *                20 % − (P − 1) × 10 % jusqu'à 3 MW ; rien au-delà. */
  function refacRates(P, on = true) {
    const clamp = (x) => Math.max(0, Math.min(1, x));
    const qpDue = P > 0.25;
    if (!on) return { op: 0, qp: 0, qpDue };
    const op = P <= 0.5 ? 0.6 : P <= 1 ? 0.4 : P < 5 ? 0.4 - (P - 1) * 0.1 : 0;
    const qp = !qpDue ? 0 : P <= 0.5 ? 0.6 - (P - 0.25) * 0.8 : P <= 1 ? 0.4 - (P - 0.5) * 0.4 : P <= 3 ? 0.2 - (P - 1) * 0.1 : 0;
    return { op: clamp(op), qp: clamp(qp), qpDue };
  }
  const pct = (x) => fmt(x * 100, x * 100 % 1 ? 1 : 0) + " %";

  function costFor(r, pr) {
    const qp = num(r.p.v.INFO_QP); // k€/MW
    const L_m = r.route ?? r.d * pr.kDet;
    const depP = Math.ceil(pr.p / pr.pDep);
    const cab = cableSizing(pr.p, L_m / 1000, pr, depP);
    const dep = cab.fail ? depP : cab.n;
    const prixMl = cab.best ? cab.best.prix : pr.cMl2, prixMlB = cab.best ? cab.best.prixB : pr.cMl2B;
    const liaison = cab.best ? cab.best.liaison : L_m * (prixMl + (dep - 1) * prixMlB);
    const cell = dep * pr.cCell, pdl = dep * pr.cPdl;
    const rf = refacRates(pr.p, pr.refac);
    const qpart = qp !== null ? (rf.qpDue ? qp * 1e3 * pr.p : 0) : NaN;
    const refOP = rf.op * (liaison + cell), refQP = Number.isFinite(qpart) ? rf.qp * qpart : 0;
    const raccord = liaison + cell + (Number.isFinite(qpart) ? qpart : 0) - refOP - refQP;
    return { qp, L_m, dep, depP, cab, prixMl, prixMlB, liaison, cell, qpart, rf, refOP, refQP, pdl, raccord, total: raccord + pdl, estimated: r.route === null };
  }

  function refacRows(c) {
    let h = "";
    if (c.refOP > 0) h += `<div class="row refac"><span>Réfaction ${pct(c.rf.op)} sur les ouvrages</span><b>− ${keur(c.refOP)}</b></div>`;
    if (c.refQP > 0) h += `<div class="row refac"><span>Réfaction ${pct(c.rf.qp)} sur la quote-part</span><b>− ${keur(c.refQP)}</b></div>`;
    return h;
  }
  function cabLine(c, pr) {
    const b = c.cab.best;
    if (!b) return `Câble : ni le 240 ni le 400 mm² ne tiennent ${fmt(pr.duMax, 1)} % de chute de tension, même avec ${c.dep + 6} câbles (${fmt(Math.abs(c.cab.rows.at(-1).du), 1)} % en 400 mm² avec ${c.dep} câble${c.dep > 1 ? "s" : ""})`;
    return `Câble${c.dep > 1 ? "s " + c.dep + " × " : " "}3×1×${b.s} mm² Alu · ΔU ${fmt(b.du, 1)} % · ${fmt(c.cab.I, 0)} A / ${fmt(b.izc, 0)} A · pertes ${fmt(b.loss, 1)} %`;
  }
  function cabTitle(c, pr) {
    return `${fmt(pr.kV, 1)} kV, ${fmt(c.cab.P, 2)} MW par câble, ${fmt(c.L_m / 1000, 2)} km, tan φ ${fmt(pr.tphi, 2)}\n` +
      c.cab.ref.rows.map((x) => `${c.cab.ref.n} câble${c.cab.ref.n > 1 ? "s" : ""} en ${x.s} mm² : ΔU ${fmt(x.du, 2)} %${x.okDu ? "" : " (trop)"} · Iz ${fmt(x.izc, 0)} A${x.okI ? "" : " (insuffisant)"}${x.okP ? "" : ` · réservé aux projets ≤ ${fmt(pr.p240, 1)} MW`} · ${keur(x.cost)}`).join("\n");
  }
  function renderList(firstFull) {
    const pr = params();
    const ol = $("#list");
    ol.innerHTML = "";
    if (!state.results.length) {
      ol.innerHTML = `<li class="notice">Aucun poste ne répond aux filtres. Baissez la capacité minimale ou décochez « uniquement avec capacité ».</li>`;
      $("#copy").hidden = true;
      return;
    }
    state.results.forEach((r, idx) => {
      const p = r.p, v = p.v, cap = capOf(p), cls = capClass(cap, pr.p), c = costFor(r, pr);
      const li = document.createElement("li");
      li.className = "poste" + (idx === state.sel ? " sel" : "") + (p.pj === "1" ? " pj" : "");
      li.style.setProperty("--c", capColor(cls));
      li.tabIndex = 0;
      const chips = [];
      chips.push(`<span class="chip">${esc(p.g1 || "RTE")}${p.g2 ? " / " + esc(p.g2) : ""}</span>`);
      if (p.ht) chips.push(`<span class="chip">${esc(p.ht)}</span>`);
      if (p.moved) chips.push(`<span class="chip moved">position corrigée</span>`);
      else if (p.pos === "commune" || p.pos === "lieudit") chips.push(`<span class="chip warn" title="Position inconnue dans Capareseau : poste placé ${p.pos === "commune" ? "au centre de la commune" : "sur le lieu-dit"} ${esc(p.posn || "du même nom")}. Déplacez-le sur la vue aérienne.">position approximative (${p.pos === "commune" ? "commune" : "lieu-dit"})</span>`);
      else if (p.pos === "osm" || p.pos === "inversion") chips.push(`<span class="chip" title="Coordonnées Capareseau aberrantes, position reprise ${p.pos === "osm" ? "d'OpenStreetMap" : "en inversant latitude et longitude"}">position ${p.pos === "osm" ? "OSM" : "rectifiée"}</span>`);
      if (p.pj === "1") chips.push(`<span class="chip warn">poste en projet S3REnR</span>`);
      const zc = zoneChip(p); if (zc) chips.push(zc);
      if (cls === "part") chips.push(`<span class="chip warn">capacité &lt; ${fmt(pr.p)} MW</span>`);
      if (c.dep > 1) chips.push(`<span class="chip warn">câbles doublés (${c.dep} × ${fmt(c.cab.P, 1)} MW${c.cab.added ? ", chute de tension" : ""})</span>`);
      const gm = `https://www.google.com/maps/dir/?api=1&origin=${state.site.lat},${state.site.lon}&destination=${p.lat},${p.lon}&travelmode=walking`;
      const tvx = v.RTE_TVX && !/sans objet/i.test(v.RTE_TVX) ? `<div class="tvx">Travaux S3REnR : ${esc(v.RTE_TVX)}</div>` : "";
      li.innerHTML = `
        <div class="t"><div class="name"><span class="rank">${idx + 1}</span>${esc(p.n)}</div><div class="cap">${fmt(cap)} MW</div></div>
        <div class="kv">
          <div><span>Vol d'oiseau</span><b>${km(r.d)}</b></div>
          <div><span>Trajet piéton</span><b class="rt">${r.route !== null ? km(r.route) : (r.routeSrc === "err" ? "indispo." : "calcul…")}</b></div>
          <div><span>Remplissage</span><b>${esc(v.INFO_TX || "—")}</b></div>
          <div><span>Réservée S3REnR</span><b>${fmt(num(v.INFO_CR))} MW</b></div>
          <div><span>File d'attente</span><b>${fmt(num(v.INFO_FAS3R))} MW</b></div>
          <div><span>Quote-part</span><b>${c.qp !== null ? fmt(c.qp, 2) + " k€/MW" : "—"}</b></div>
        </div>
        <div class="chips">${chips.join("")}</div>
        ${tvx}
        <div class="cost">
          <div class="row"><span>Quote-part S3REnR (${fmt(pr.p)} MW)</span><b>${c.rf.qpDue ? keur(c.qpart) : "non due ≤ 250 kVA"}</b></div>
          <div class="row"><span>Liaison HTA ${km(c.L_m)}${c.estimated ? " (estimée)" : ""} à ${fmt(c.prixMl, 0)} €/m${c.dep > 1 ? ` + ${c.dep > 2 ? c.dep - 1 + " × " : ""}${fmt(c.prixMlB, 0)} €/m (câble doublé)` : ""}</span><b>${keur(c.liaison)}</b></div>
          <div class="cab${c.cab.fail ? " fail" : ""}" title="${esc(cabTitle(c, pr))}">${cabLine(c, pr)}</div>
          <div class="row"><span>${c.dep > 1 ? c.dep + " cellules" : "Cellule"} départ poste source</span><b>${keur(c.cell)}</b></div>
          ${refacRows(c)}
          <div class="row tot"><span>Raccordement indicatif</span><b>${keur(c.raccord)}</b></div>
          <div class="row"><span>+ ${c.dep > 1 ? c.dep + " postes" : "poste"} de livraison</span><b>${keur(c.total)}</b></div>
        </div>
        <div class="links"><button type="button" class="ghost rep"${state.reporting !== null ? " disabled" : ""}>${state.reporting === idx ? "Rapport en cours…" : "Rapport PDF"}</button><a href="${gm}" target="_blank" rel="noopener">Itinéraire Google Maps</a><a href="https://www.capareseau.fr/region/${esc(p.r)}?postCode=${encodeURIComponent(p.c)}" target="_blank" rel="noopener">Fiche Capareseau</a>${p.moved ? `<button type="button" class="linkbtn reset">Rétablir la position Capareseau</button>` : ""}<span class="pm">màj ${esc(p.up || "—")}</span></div>${etfLine(p)}`;
      li.querySelector(".reset")?.addEventListener("click", (e) => { e.stopPropagation(); setPosteLatLng(p, null); });
      li.querySelector(".rep").addEventListener("click", (e) => { e.stopPropagation(); report(idx, e.currentTarget); });
      li.addEventListener("click", (e) => { if (e.target.closest("a, button")) return; select(idx); });
      li.addEventListener("keydown", (e) => { if (e.key === "Enter") select(idx); });
      ol.appendChild(li);
    });
    if (firstFull && !state.results.some((r) => r.p === firstFull.p)) {
      const li = document.createElement("li");
      li.className = "notice";
      li.innerHTML = `Aucun de ces postes n'a ${fmt(pr.p)} MW restants. Le plus proche qui les a : <b>${esc(firstFull.p.n)}</b> (${fmt(capOf(firstFull.p))} MW) à ${km(firstFull.d)} à vol d'oiseau.`;
      ol.appendChild(li);
    }
    $("#copy").hidden = false;
    $("#dragHint").hidden = false;
  }
  /* ---------- rapport PDF ---------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function reportData(idx) {
    const pr = params();
    const baseName = Object.keys(base).find((k) => map.hasLayer(base[k])) || "Plan IGN";
    return {
      nom: $("#nom").value.trim(), p: pr.p, pr, site: { ...state.site }, sel: idx, projYears: pr.projYears,
      base: baseName.startsWith("Photo") ? "ortho" : baseName === "OpenStreetMap" ? "osm" : "plan",
      postes: state.results.map((r) => {
        const p = r.p, cap = capOf(p);
        return { nom: p.n, code: p.c, r: p.r, grd: [p.g1 || "RTE", p.g2].filter(Boolean).join(" / "), ht: p.ht, pj: p.pj, up: p.up, moved: !!p.moved,
          lat: p.lat, lon: p.lon, v: p.v, cap, cls: capClass(cap, pr.p), d: r.d, route: r.route, routeSrc: r.routeSrc, routeGeom: r.routeGeom, cost: costFor(r, pr), etf: etfOf(p) };
      }),
      projets: state.projects.map((x) => ({ label: x.label, kind: x.kind, n: x.n, t: x.t, mw: x.mw, mwh: x.mwh, st: x.st, pr: x.pr, date: x.d, com: x.com, dep: x.dep,
        d: x.d0, dP: x.dP, lat: x.lat, lon: x.lon, same: x.same,
        arcs: racTargets(x).map(({ r, i, p }) => ({ lat: p.lat, lon: p.lon, alt: i > 0, hit: !!(idx >= 0 && state.results[idx] && keyOf(state.results[idx].p) === r.k) })), geo: x.geo, rac: x.rac.map((r) => r.n + (r.km ? ` (${fmt(r.km, 0)} km)` : "")), src: x.src })),
      zone: (() => { const A = projArea(); return { R: A.R, centers: A.centers, rings: unionRings(A.centers, A.R) }; })(),
      projMeta: state.projMeta,
      zoneC: (() => { const zi = zoneInfo(state.site.lat, state.site.lon); return zi ? { k: zi.k, t: zi.t, d: zi.d, edge: zi.edge || null, pub: state.zonesMeta?.publication || null } : null; })(),
      hta: (() => {
        const h = state.hta; if (!pr.htaOn || !h || h.loading || h.err) return null;
        const c = htaCost(pr), st = htaStatus(pr, c || { L_m: Infinity });
        return { best: h.best, R: h.R, route: h.route, routeSrc: h.routeSrc, routeGeom: h.routeGeom, cost: c, status: st, cap: HTA_CLASSES[capsGet()[h.cur]]?.t || null, cur: h.cur, n: h.cands?.length || 0,
          seen: (h.cands || []).map((x, i) => ({ i, d: x.d, type: x.type, com: x.com, tooFar: !!x.tooFar, k: capsGet()[i] })).filter((x) => x.i !== h.cur && (capInsufficient(x.k, pr.p) || x.tooFar))
            .map((x) => `n° ${x.i + 1} à ${fmt(x.d / 1000, 2)} km (${x.type}${x.com ? ", " + x.com : ""}) : ${x.tooFar && !capInsufficient(x.k, pr.p) ? "liaison trop longue" : x.k === "x" ? "écarté" : HTA_CLASSES[x.k].t + ", insuffisant"}`) };
      })(),
      cableAt: (n) => { const r = state.results[idx]; if (!r) return []; const c = costFor(r, pr); return c.cab.calc(n).rows; },
      regionNom: (code) => state.meta?.regions?.[code]?.nom || code,
      extraction: state.meta ? new Date(state.meta.extraction).toLocaleDateString("fr-FR") : null,
      url: location.href,
    };
  }
  async function report(idx, btn) {
    if (state.reporting !== null || !window.RaccordReport) return;
    if (state.sel !== idx) select(idx); // zone et projets voisins calculés pour ce poste
    state.reporting = idx; refreshResults();
    let msg = null;
    try {
      const r = state.results[idx], t0 = Date.now();
      while (r && r.routeSrc === null && Date.now() - t0 < 10000) await sleep(250); // laisse finir le calcul d'itinéraire
      await window.RaccordReport.generate(reportData(state.results.indexOf(r)));
    } catch (e) { msg = `Rapport impossible : ${e.message || e}`; }
    state.reporting = null; refreshResults();
    if (msg) { const b = document.querySelectorAll("#list .poste .rep")[idx]; if (b) { b.textContent = msg; setTimeout(refreshResults, 5000); } }
  }

  // rapport de la solution « raccordement sur le réseau HTA » : aucun poste sélectionné, zone des projets autour du site
  async function reportHta(btn) {
    if (state.reporting !== null || !window.RaccordReport || !state.hta?.best) return;
    if (state.sel !== -1) {
      state.sel = -1;
      document.querySelectorAll("#list .poste").forEach((el) => el.classList.remove("sel"));
      drawPostes(); refreshProjects();
    }
    state.reporting = "hta"; refreshResults();
    let msg = null;
    try {
      const t0 = Date.now();
      while (state.hta.best && state.hta.best.routeSrc === null && Date.now() - t0 < 10000) await sleep(250);
      await window.RaccordReport.generate(reportData(-1));
    } catch (e) { msg = `Rapport impossible : ${e.message || e}`; }
    state.reporting = null; refreshResults();
    if (msg) toast(msg, 6000);
  }

  function refreshResults() {
    if (!state.site) return;
    renderList(nearest(state.site, params().p).firstFull);
    renderHta();
    document.querySelectorAll("#list .poste").forEach((el, i) => el.classList.toggle("sel", i === state.sel));
    drawPostes();
  }

  function drawPostes() {
    lyrPostes.clearLayers(); lyrLinks.clearLayers(); lyrRoute.clearLayers();
    const pr = params();
    state.results.forEach((r, idx) => {
      const cls = capClass(capOf(r.p), pr.p), col = capColor(cls);
      // réseau HTA retenu en priorité (aucun poste sélectionné) : pas de tracé vers les postes sources
      const hideLinks = state.sel < 0;
      const line = L.polyline([[state.site.lat, state.site.lon], [r.p.lat, r.p.lon]], { color: col, weight: idx === state.sel ? 2.5 : 1.5, dashArray: "6 6", opacity: hideLinks ? 0 : 0.9, interactive: false }).addTo(lyrLinks);
      const html = `<div class="pin-poste${r.p.moved ? " moved" : ""}${r.p.pj === "1" ? " pj" : ""}" style="--c:${col}"><div class="pt"></div><div class="lab">${idx + 1} · ${fmt(capOf(r.p))} MW</div></div>`;
      L.marker([r.p.lat, r.p.lon], { icon: L.divIcon({ className: "", html, iconSize: [0, 0] }), zIndexOffset: 500 - idx, draggable: true, autoPan: true })
        .bindTooltip(r.p.moved ? "Position corrigée — glisser pour ajuster" : "Glisser pour corriger la position", { direction: "bottom", offset: [0, 12] })
        .on("dragstart", () => map.closePopup())
        .on("drag", (e) => line.setLatLngs([[state.site.lat, state.site.lon], e.target.getLatLng()]))
        .on("dragend", (e) => { state.lastDrag = Date.now(); setPosteLatLng(r.p, e.target.getLatLng()); })
        .on("click", () => { if (Date.now() - state.lastDrag > 400) select(idx); })
        .bindPopup(postePopupHtml(r.p)).addTo(lyrPostes);
      if (r.routeGeom && !hideLinks) {
        L.geoJSON(r.routeGeom, { style: { color: idx === state.sel ? css("--accent") : col, weight: idx === state.sel ? 5 : 2.5, opacity: idx === state.sel ? 0.9 : 0.45 } }).addTo(lyrRoute);
      }
    });
  }
  function select(idx) {
    state.sel = idx; state.selUser = true;
    document.querySelectorAll("#list .poste").forEach((el, i) => el.classList.toggle("sel", i === idx));
    drawPostes();
    refreshProjects();
    const r = state.results[idx];
    if (r) {
      const pts = [[state.site.lat, state.site.lon], [r.p.lat, r.p.lon]];
      if (r.routeGeom) L.geoJSON(r.routeGeom).getLayers().forEach((l) => l.getLatLngs && pts.push(...l.getLatLngs().flat(2)));
      map.fitBounds(L.latLngBounds(pts).pad(0.2));
    }
  }

  /* ---------- itinéraires ---------- */
  async function routeIGN(a, b) {
    const u = `${IGN_ROUTE}?resource=bdtopo-pgr&profile=pedestrian&optimization=shortest&start=${a.lon},${a.lat}&end=${b.lon},${b.lat}&geometryFormat=geojson&getSteps=false&distanceUnit=meter`;
    const r = await fetch(u); if (!r.ok) throw new Error("IGN " + r.status);
    const j = await r.json();
    let d = num(j.distance); if (d === null) throw new Error("IGN sans distance");
    if (/kilo/i.test(j.distanceUnit || "")) d *= 1000;
    return { d, geom: j.geometry, src: "IGN" };
  }
  async function routeOSRM(a, b) {
    const r = await fetch(`${OSRM_FOOT}${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`);
    if (!r.ok) throw new Error("OSRM " + r.status);
    const j = await r.json(); if (j.code !== "Ok" || !j.routes?.length) throw new Error("OSRM " + j.code);
    return { d: j.routes[0].distance, geom: j.routes[0].geometry, src: "OSM" };
  }
  let routeTok = 0;
  async function fetchRoute(a, b) {
    try { return await routeIGN(a, b); } catch (_) { try { return await routeOSRM(a, b); } catch (__) { return null; } }
  }
  async function computeRoutes() {
    const seq = ++state.routeSeq;
    for (const r of state.results) {
      await routeOne(r);
      if (seq !== state.routeSeq) return; // un autre calcul a démarré
    }
  }
  // (re)calcule l'itinéraire d'un poste ; ignoré si le poste ou le site a bougé entre-temps
  async function routeOne(r) {
    const tok = (r.tok = ++routeTok), site = state.site, to = { lat: r.p.lat, lon: r.p.lon };
    const res = await fetchRoute(site, to);
    if (r.tok !== tok || state.site !== site || !state.results.includes(r)) return;
    if (res) { r.route = res.d; r.routeGeom = res.geom; r.routeSrc = res.src; } else { r.routeSrc = "err"; }
    refreshResults();
  }

  /* ---------- zones en contrainte Enedis / RTE ----------
   * Carte des zones en contrainte pour raccorder de nouveaux projets de production HTA/BT (observatoire Enedis, avec RTE) :
   * une zone par territoire de poste source. Copie simplifiée (≈ 80 m) dans data/zones-contrainte.json, coordonnées en
   * entiers × 1e4 codées en écarts successifs. */
  const ZONES_PAGE = "https://observatoire.enedis.fr/services/carte-zones-contrainte-projets-enr/carte";
  const ZONE_ST = {
    S: { cls: "sat", t: "Zone saturée", d: "aucune capacité disponible avant au moins 5 ans, sous réserve que les projets ayant réservé leur capacité soient réalisés dans les délais annoncés" },
    T: { cls: "ten", t: "Zone partiellement saturée (en tension)", d: "capacité disponible sur le réseau de distribution à vérifier dans la cartographie des capacités Enedis, sous réserve de confirmation pour le réseau de transport (RTE)" },
    F: { cls: "fav", t: "Zone non saturée (favorable)", d: "capacité disponible sur le réseau de distribution à vérifier dans la cartographie des capacités Enedis, sous réserve de confirmation pour le réseau de transport (RTE)" },
    V: { cls: "fav", t: "Zone non saturée (très favorable)", d: "capacité disponible sur le réseau de distribution à vérifier dans la cartographie des capacités Enedis, sous réserve de confirmation pour le réseau de transport (RTE)" },
    E: { cls: "eld", t: "Zone non opérée par Enedis", d: "réseau d'une entreprise locale de distribution : se renseigner auprès de ce gestionnaire" },
  };
  state.zones = null; state.zonesMeta = null;
  async function loadZones() {
    try {
      const j = await fetch("data/zones-contrainte.json").then((r) => (r.ok ? r.json() : null));
      if (!j || !Array.isArray(j.zones)) return;
      state.zones = j.zones.map(([id, s, polys]) => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const P = polys.map((rings) => rings.map((d) => {
          const r = new Float64Array(d.length);
          let x = 0, y = 0;
          for (let i = 0; i < d.length; i += 2) {
            x = i ? x + d[i] : d[0]; y = i ? y + d[i + 1] : d[1];
            r[i] = x / 1e4; r[i + 1] = y / 1e4;
            if (r[i] < x0) x0 = r[i]; if (r[i] > x1) x1 = r[i]; if (r[i + 1] < y0) y0 = r[i + 1]; if (r[i + 1] > y1) y1 = r[i + 1];
          }
          return r;
        }));
        return { id, s, P, bb: [x0, y0, x1, y1] };
      });
      state.zonesMeta = { publication: j.publication, maj: j.maj };
      drawZones();
      if (state.site) { renderZone(); if (state.results.length) refreshResults(); }
    } catch (_) {}
  }
  const inRing = (r, x, y) => {
    let inside = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  // distance (m) du point au bord de la zone, pour signaler un site en limite
  function edgeDist(z, lat, lon) {
    const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    let best = Infinity;
    for (const rings of z.P) for (const r of rings) for (let i = 2; i < r.length; i += 2) {
      const ax = (r[i - 2] - lon) * kx, ay = (r[i - 1] - lat) * ky, bx = (r[i] - lon) * kx, by = (r[i + 1] - lat) * ky;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
    return best;
  }
  function zoneAt(lat, lon) {
    if (!state.zones) return null;
    for (const z of state.zones) {
      const [x0, y0, x1, y1] = z.bb;
      if (lon < x0 || lon > x1 || lat < y0 || lat > y1) continue;
      for (const rings of z.P) if (inRing(rings[0], lon, lat) && !rings.slice(1).some((h) => inRing(h, lon, lat))) return z;
    }
    return null;
  }
  const lyrZones = L.layerGroup().addTo(map);
  layersCtl.addOverlay(lyrZones, "Zones en contrainte Enedis / RTE");
  function drawZones() {
    lyrZones.clearLayers();
    if (!state.zones) return;
    const sty = { S: { color: "#c92a2a", fillColor: "#e03131", fillOpacity: 0.16 }, T: { color: "#e8590c", fillColor: "#fd7e14", fillOpacity: 0.1 } };
    for (const z of state.zones) {
      const st = sty[z.s]; if (!st) continue;
      const latlngs = z.P.map((rings) => rings.map((r) => { const a = []; for (let i = 0; i < r.length; i += 2) a.push([r[i + 1], r[i]]); return a; }));
      L.polygon(latlngs, { renderer: canvas, weight: 0.8, opacity: 0.6, interactive: false, ...st }).addTo(lyrZones);
    }
    lyrZones.eachLayer((l) => l.bringToBack && l.bringToBack());
  }
  function zoneInfo(lat, lon) {
    const z = zoneAt(lat, lon);
    if (!z) return state.zones ? { k: "out", t: "Hors des zones publiées", d: "le site n'est couvert par aucune zone de la carte Enedis / RTE" } : null;
    const near = edgeDist(z, lat, lon);
    return { k: z.s, ...ZONE_ST[z.s], id: z.id, edge: near < 300 ? near : null };
  }
  function renderZone() {
    const box = $("#zoneBox"); if (!box) return;
    const zi = state.site && zoneInfo(state.site.lat, state.site.lon);
    if (!zi) { box.innerHTML = ""; return; }
    const pub = state.zonesMeta?.publication ? ` (données Enedis / RTE publiées le ${esc(state.zonesMeta.publication.replace(/\./g, "/"))})` : "";
    box.innerHTML = `<div class="zone-card z-${ZONE_ST[zi.k]?.cls || "out"}"><div><b>${esc(zi.t)}</b> : ${esc(zi.d)}.${zi.edge !== null && zi.edge !== undefined ? ` <span class="pm">Site à ${fmt(zi.edge, 0)} m d'une limite de zone : vérifier sur la carte Enedis.</span>` : ""}</div>
      <div class="pm"><a href="${ZONES_PAGE}" target="_blank" rel="noopener">Carte des zones en contrainte</a>${pub}</div></div>`;
  }
  const zoneChip = (p) => {
    const z = zoneAt(p.lat, p.lon); if (!z) return "";
    if (z.s === "S") return `<span class="chip zsat" title="${esc(ZONE_ST.S.d)}">zone saturée (pas de capacité avant 5 ans)</span>`;
    if (z.s === "T") return `<span class="chip warn" title="${esc(ZONE_ST.T.d)}">zone partiellement saturée</span>`;
    return "";
  };

  /* ---------- raccordement sur le réseau HTA existant ----------
   * Tracé des lignes HTA : open data Enedis (data-fair, jeux reseau-hta et reseau-souterrain-hta), interrogé autour du site.
   * Pas de section ni de charges dans ces données : la capacité de la ligne se lit dans la cartographie des capacités
   * réseau Enedis (Espace Entreprise) et se reporte dans le pavé. Priorité au réseau HTA s'il est proche et suffisant. */
  const ENEDIS_OD = "https://opendata.enedis.fr/data-fair/api/v1/datasets/";
  const ENEDIS_CAP = "https://mon-compte-entreprise.enedis.fr/cartographie-capacites-reseau";
  const HTA_CLASSES = { a: { t: "0 – 0,5 MW", lo: 0, hi: 0.5 }, b: { t: "0,5 – 2 MW", lo: 0.5, hi: 2 }, c: { t: "2 – 4 MW", lo: 2, hi: 4 }, d: { t: "> 4 MW", lo: 4, hi: Infinity } };
  state.hta = null;
  /* tronçons candidats : point le plus proche du site sur chaque tronçon, du plus près au plus loin,
   * en écartant les points à moins de 250 m d'un candidat déjà retenu (même portion de réseau) */
  function htaCandidates(site, lines, Dmax) {
    const r = Math.PI / 180, kx = 111320 * Math.cos(site.lat * r), ky = 110540;
    const X = (lon) => (lon - site.lon) * kx, Y = (lat) => (lat - site.lat) * ky;
    const per = [];
    for (const ln of lines) {
      let best = null;
      for (const part of ln.parts) for (let i = 1; i < part.length; i++) {
        const ax = X(part[i - 1][0]), ay = Y(part[i - 1][1]), bx = X(part[i][0]), by = Y(part[i][1]);
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
        const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(px, py);
        if (!best || d < best.d) best = { d, x: px, y: py, lat: site.lat + py / ky, lon: site.lon + px / kx, type: ln.type, com: ln.com };
      }
      if (best && best.d <= Dmax) per.push(best);
    }
    per.sort((a, b) => a.d - b.d);
    const out = [];
    for (const c of per) {
      if (out.some((o) => Math.hypot(o.x - c.x, o.y - c.y) < 250)) continue;
      out.push({ ...c, route: null, routeSrc: null, routeGeom: null, addr: undefined });
    }
    return out;
  }
  async function fetchHtaLines(site, R) {
    const dLat = R / 110540, dLon = R / (111320 * Math.cos(site.lat * Math.PI / 180));
    const bbox = [site.lon - dLon, site.lat - dLat, site.lon + dLon, site.lat + dLat].map((x) => x.toFixed(5)).join(",");
    const get = async (ds, type) => {
      const r = await fetch(`${ENEDIS_OD}${ds}/lines?bbox=${bbox}&size=10000&format=geojson&select=nom_commune`);
      if (!r.ok) throw new Error(`Enedis ${r.status}`);
      const j = await r.json();
      return (j.features || []).filter((f) => f.geometry).map((f) => ({
        type, com: f.properties?.nom_commune || "",
        parts: f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [f.geometry.coordinates],
      }));
    };
    const [a, b] = await Promise.all([get("reseau-hta", "aérienne"), get("reseau-souterrain-hta", "souterraine")]);
    return a.concat(b);
  }
  // capacités saisies par tronçon candidat (dans l'ordre des candidats), gardées dans l'URL : « a.b.-.x »
  const capsGet = () => ($("#htaCap").value || "").split(".").map((x) => (x === "-" ? "" : x));
  function capsSet(i, v) {
    const c = capsGet(); while (c.length <= i) c.push("");
    c[i] = v;
    while (c.length && !c[c.length - 1]) c.pop();
    $("#htaCap").value = c.map((x) => x || "-").join(".");
    writeHash();
  }
  const capInsufficient = (k, P) => k === "x" || (HTA_CLASSES[k] && P > HTA_CLASSES[k].hi);
  async function loadHta() {
    const pr = params();
    lyrHta.clearLayers();
    if (!state.site || !pr.htaOn) { state.hta = null; renderHta(); return; }
    const site = state.site, seq = (state.htaSeq = (state.htaSeq || 0) + 1);
    const R = Math.min(6000, Math.max(800, pr.htaDmax * 1000 * 1.2));
    state.hta = { site, R, loading: true };
    renderHta();
    let lines;
    try { lines = await fetchHtaLines(site, R); } catch (e) {
      if (seq !== state.htaSeq) return;
      state.hta = { site, R, err: String(e.message || e) }; renderHta(); return;
    }
    if (seq !== state.htaSeq) return;
    state.hta = { site, R, seq, lines, cands: htaCandidates(site, lines, pr.htaDmax * 1000), cur: -1, best: null };
    await htaPick();
  }
  // choisit le tronçon courant : le plus proche qui n'est ni écarté par sa capacité, ni trop loin par le trajet
  async function htaPick() {
    const h = state.hta; if (!h || !h.cands) return;
    const pr = params(), caps = capsGet();
    let cur = -1;
    for (let i = 0; i < h.cands.length; i++) {
      const c = h.cands[i];
      if (capInsufficient(caps[i], pr.p)) continue;
      if (c.route === null && c.routeSrc === null) {
        const res = await fetchRoute(h.site, c);
        if (state.hta !== h) return;
        if (res) Object.assign(c, { route: res.d, routeSrc: res.src, routeGeom: res.geom }); else c.routeSrc = "err";
      }
      if ((c.route ?? c.d * pr.kDet) > pr.htaDmax * 1000) { c.tooFar = true; continue; }
      cur = i; break;
    }
    h.cur = cur;
    const c = h.cands[cur] || null;
    Object.assign(h, { best: c, route: c?.route ?? null, routeSrc: c?.routeSrc ?? null, routeGeom: c?.routeGeom ?? null });
    drawHta(); renderHta();
    if (c && c.addr === undefined) {
      c.addr = null;
      c.addr = await fetch(`https://data.geopf.fr/geocodage/reverse?lon=${c.lon}&lat=${c.lat}&index=address&limit=1`)
        .then((r) => (r.ok ? r.json() : null)).then((j) => j?.features?.[0]?.properties?.label || null).catch(() => null);
    }
  }
  function drawHta() {
    lyrHta.clearLayers();
    const h = state.hta; if (!h || !h.lines) return;
    const col = css("--hta") || "#d9480f", pr = params(), caps = capsGet();
    for (const ln of h.lines) for (const part of ln.parts)
      L.polyline(part.map(([x, y]) => [y, x]), { renderer: canvas, color: col, weight: 2, opacity: 0.75, dashArray: ln.type === "aérienne" ? "6 4" : null, interactive: false }).addTo(lyrHta);
    if (h.best) {
      if (h.routeGeom) L.geoJSON(h.routeGeom, { style: { color: col, weight: 4, opacity: 0.9 } }).addTo(lyrHta);
      else L.polyline([[h.site.lat, h.site.lon], [h.best.lat, h.best.lon]], { color: col, weight: 2, dashArray: "2 5" }).addTo(lyrHta);
    }
    h.cands.forEach((c, i) => {
      const rej = capInsufficient(caps[i], pr.p) || c.tooFar, curr = i === h.cur;
      if (!curr && !rej && i > h.cur && h.cur >= 0) return; // tronçons suivants : affichés seulement une fois examinés
      L.marker([c.lat, c.lon], { icon: L.divIcon({ className: "", html: `<div class="pin-hta${curr ? " cur" : rej ? " rej" : ""}">${i + 1}</div>`, iconSize: [20, 20], iconAnchor: [10, 10] }), zIndexOffset: curr ? 900 : 600 })
        .bindTooltip(`Tronçon HTA n° ${i + 1} (${esc(c.type)}${c.com ? ", " + esc(c.com) : ""}) à ${km(c.d)} du site${curr ? "<br>tronçon proposé" : rej ? "<br>" + (c.tooFar ? "liaison trop longue" : "capacité insuffisante ou écarté") : ""}`, { direction: "top" })
        .on("click", () => { if (!curr) htaChoose(i); })
        .addTo(lyrHta);
    });
  }
  // l'utilisateur rétablit un tronçon écarté
  function htaChoose(i) {
    const caps = capsGet();
    if (capInsufficient(caps[i], params().p)) capsSet(i, "");
    htaPick();
  }
  /* Barème de raccordement Enedis V8 (Enedis-NMO-RAC_009E, approuvé par la délibération CRE n° 2026-160, en vigueur au
   * 28/10/2026), § 7.4 extensions HTA et § 19 armoire de coupure, en € HT :
   * (CFha + L × CvE) + CFda + Cf, CvE dégressif au-delà de 400 m (ZFB au-delà de 400 m : sur devis). */
  const BAREME = {
    ref: "barème Enedis V8 (28/10/2026)",
    ZFA: { fha: 6183, fda: 3863, cv1: 145, cv2: 107 },
    ZFB: { fha: 7980, fda: 3506, cv1: 202, cv2: null },
    arm: 25631,
  };
  function htaCost(pr) {
    const h = state.hta; if (!h || !h.best) return null;
    const L_m = h.route ?? h.best.d * pr.kDet;
    const cab = cableSizing(pr.p, L_m / 1000, pr, 1); // contrôle de chute de tension sur la liaison
    const z = BAREME[pr.htaZone];
    const devis = z.cv2 === null && L_m > 400 || pr.p > 0.5 && pr.htaZone === "ZFB" && L_m > 400;
    const cv = Math.min(L_m, 400) * z.cv1 + Math.max(0, L_m - 400) * (z.cv2 ?? z.cv1);
    const ext = z.fha + cv + z.fda, arm = pr.htaArm ? BAREME.arm : 0, travaux = ext + arm;
    // quote-part S3REnR : celle de la région (poste Capareseau le plus proche qui la publie)
    const qpP = state.postes.filter((p) => placed(p) && num(p.v.INFO_QP) !== null).map((p) => ({ p, d: haversine(h.site, p) })).sort((a, b2) => a.d - b2.d)[0];
    const qp = qpP ? num(qpP.p.v.INFO_QP) : null;
    const rf = refacRates(pr.p, pr.refac);
    const qpart = qp !== null && rf.qpDue ? qp * 1e3 * pr.p : 0;
    const refOP = rf.op * travaux, refQP = rf.qp * qpart;
    const raccord = travaux + qpart - refOP - refQP;
    return { L_m, cab, z, zone: pr.htaZone, cv, ext, arm, travaux, devis, qp, qpPoste: qpP?.p, qpart, rf, refOP, refQP, raccord, pdl: pr.cPdl, total: raccord + pr.cPdl, estimated: h.route === null };
  }
  function htaStatus(pr, c) {
    const h = state.hta;
    if (pr.p > pr.htaPmax) return { k: "off", t: `Projet de ${fmt(pr.p)} MW, au-delà du seuil de ${fmt(pr.htaPmax)} MW retenu pour un raccordement sur le réseau HTA : raccordement au poste source.` };
    if (!h.best) {
      const n = h.cands ? h.cands.length : 0;
      return { k: "off", t: n ? `Aucun des ${n} tronçon${n > 1 ? "s" : ""} HTA à moins de ${fmt(pr.htaDmax)} km n'a la capacité ou une liaison assez courte : raccordement au poste source.` : `Aucune ligne HTA Enedis à moins de ${fmt(pr.htaDmax)} km du site : raccordement au poste source.` };
    }
    if (c.L_m > pr.htaDmax * 1000) return { k: "off", t: `Liaison de ${km(c.L_m)}, au-delà des ${fmt(pr.htaDmax)} km retenus : raccordement au poste source.` };
    const cl = HTA_CLASSES[capsGet()[h.cur]];
    if (!cl) return { k: "verif", t: "Capacité de la ligne à lire dans la cartographie Enedis, puis à reporter ici." };
    if (pr.p <= cl.lo + 1e-9) return { k: "ok", t: `Capacité de la ligne (${cl.t}) suffisante : raccordement sur le réseau HTA à privilégier.` };
    if (pr.p <= cl.hi) return { k: "limite", t: `Capacité de la ligne (${cl.t}) peut-être suffisante pour ${fmt(pr.p)} MW : à confirmer par la simulation Enedis.` };
    return { k: "insuf", t: `Capacité de la ligne (${cl.t}) insuffisante pour ${fmt(pr.p)} MW.` };
  }
  function renderHta() {
    const box = $("#htaBox"); if (!box) return;
    const pr = params(), h = state.hta;
    if (!pr.htaOn || !state.site || !h) { box.innerHTML = ""; return; }
    const btn = `<button type="button" class="ghost enedis">Capacités Enedis ↗</button>`;
    let body;
    if (h.loading) body = `<div class="pm">Lecture du réseau HTA Enedis autour du site…</div>`;
    else if (h.err) body = `<div class="pm">Réseau HTA Enedis indisponible (${esc(h.err)}).</div>`;
    else {
      const c = htaCost(pr), st = htaStatus(pr, c || { L_m: Infinity });
      const caps = capsGet();
      const seen = (h.cands || []).map((c, i) => ({ c, i, k: caps[i] })).filter(({ c, i, k }) => i !== h.cur && (capInsufficient(k, pr.p) || c.tooFar));
      const seenHtml = seen.length ? `<ul class="hta-seen">${seen.map(({ c, i, k }) => `<li>Tronçon n° ${i + 1} à ${km(c.d)} (${esc(c.type)}${c.com ? ", " + esc(c.com) : ""}) : ${c.tooFar && !capInsufficient(k, pr.p) ? `liaison de plus de ${fmt(pr.htaDmax)} km` : k === "x" ? "écarté" : `${HTA_CLASSES[k].t}, insuffisant`}${capInsufficient(k, pr.p) ? ` <button type="button" class="linkbtn hta-back" data-i="${i}">rétablir</button>` : ""}</li>`).join("")}</ul>` : "";
      const near = h.best ? `${h.cands.length > 1 ? `<b>Tronçon n° ${h.cur + 1}</b> sur ${h.cands.length} à moins de ${fmt(pr.htaDmax)} km · ` : ""}Ligne ${esc(h.best.type)} à <b>${km(h.best.d)}</b> à vol d'oiseau${h.best.com ? ` (${esc(h.best.com)})` : ""} · liaison ${c.estimated ? `estimée ${km(c.L_m)} (vol d'oiseau × ${fmt(pr.kDet, 2)})` : `<b>${km(c.L_m)}</b> par le trajet ${h.routeSrc === "OSM" ? "OSM" : "IGN"}`}` : "";
      const cmp = (() => {
        if (!c || !state.results.length) return "";
        const ps = state.results.map((r, i) => ({ i, t: costFor(r, pr).total, n: r.p.n })).sort((a, b) => a.t - b.t)[0];
        const dlt = ps.t - c.total;
        return `<div class="pm">Poste source le moins cher : n° ${ps.i + 1} ${esc(ps.n)}, ${keur(ps.t)} (${dlt >= 0 ? keur(dlt) + " de plus" : keur(-dlt) + " de moins"} que le réseau HTA)</div>`;
      })();
      body = `<div class="hta-st st-${st.k}">${esc(st.t)}</div>
        ${near ? `<div class="hta-near">${near}</div>` : ""}
        ${seenHtml}
        ${c && st.k !== "off" ? `
        <div class="hta-capline"><label class="hta-cap">Capacité du tronçon n° ${h.cur + 1} lue dans l'outil Enedis
          <select class="hcap"><option value="">non renseignée</option>${Object.entries(HTA_CLASSES).map(([k, v]) => `<option value="${k}"${caps[h.cur] === k ? " selected" : ""}>${v.t}</option>`).join("")}</select></label>
          <button type="button" class="ghost hta-next" title="Écarter ce tronçon (introuvable dans l'outil Enedis, tracé impossible…) et passer au suivant">Tronçon suivant</button></div>
        <div class="cost">
          <div class="row"><span>Quote-part S3REnR${c.qp !== null && c.rf.qpDue ? ` (${fmt(c.qp, 2)} k€/MW × ${fmt(pr.p)} MW)` : ""}</span><b>${c.rf.qpDue ? keur(c.qpart) : "non due ≤ 250 kVA"}</b></div>
          <div class="row" title="${pr.htaZone} : ${fmt(c.z.fha, 0)} € + ${fmt(c.z.fda, 0)} € de parts fixes, ${fmt(c.z.cv1, 0)} €/m sur 400 m${c.z.cv2 ? `, ${fmt(c.z.cv2, 0)} €/m au-delà` : ""}"><span>Extension HTA ${km(c.L_m)}${c.estimated ? " (estimée)" : ""}, barème ${pr.htaZone}${c.devis ? " (sur devis au-delà de 400 m)" : ""}</span><b>${keur(c.ext)}</b></div>
          <div class="cab${c.cab.fail ? " fail" : ""}">${cabLine({ cab: c.cab, dep: 1 }, pr)}</div>
          ${c.arm ? `<div class="row"><span>Armoire de coupure HTA</span><b>${keur(c.arm)}</b></div>` : ""}
          ${refacRows(c)}
          <div class="row tot"><span>Raccordement indicatif</span><b>${keur(c.raccord)}</b></div>
          <div class="row"><span>+ poste de livraison</span><b>${keur(c.total)}</b></div>
        </div>${cmp}` : ""}`;
    }
    const st = h.loading || h.err ? "" : htaStatus(pr, htaCost(pr) || { L_m: Infinity }).k;
    htaPriority(st === "ok");
    box.innerHTML = `<div class="hta-card st-${st}${st === "ok" ? " prio" : ""}">
      <div class="hta-h"><b>Réseau HTA Enedis</b>${st === "ok" ? `<span class="chip okc">solution prioritaire</span>` : st === "limite" || st === "verif" ? `<span class="chip warn">à vérifier</span>` : st ? `<span class="chip">non retenu</span>` : ""}</div>
      ${body}
      <div class="links">${h.best && st && st !== "off" ? `<button type="button" class="ghost rep-hta"${state.reporting !== null ? " disabled" : ""}>${state.reporting === "hta" ? "Rapport en cours…" : "Rapport PDF"}</button>` : ""}${btn}${h.best ? `<a href="https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=${h.site.lat},${h.site.lon}&destination=${h.best.lat.toFixed(6)},${h.best.lon.toFixed(6)}" target="_blank" rel="noopener">Itinéraire Google Maps</a>` : ""}</div>
    </div>`;
    box.querySelector(".hcap")?.addEventListener("change", (e) => {
      const i = state.hta.cur, v = e.target.value;
      capsSet(i, v);
      if (capInsufficient(v, pr.p)) { toast(`Capacité insuffisante sur le tronçon n° ${i + 1} : tronçon suivant proposé.`, 4000); htaPick(); }
      else { drawHta(); renderHta(); }
    });
    box.querySelector(".hta-next")?.addEventListener("click", () => { capsSet(state.hta.cur, "x"); htaPick(); });
    box.querySelectorAll(".hta-back").forEach((b) => b.addEventListener("click", () => htaChoose(+b.dataset.i)));
    box.querySelector(".enedis").addEventListener("click", openEnedis);
    box.querySelector(".rep-hta")?.addEventListener("click", (e) => reportHta(e.currentTarget));
    // ordre d'affichage : le réseau HTA en tête s'il est la solution à privilégier, sinon après les postes sources
    const list = $("#list");
    if (st === "ok" ? box.nextElementSibling !== list : list.nextElementSibling !== box) list.parentNode.insertBefore(box, st === "ok" ? list : list.nextSibling);
  }
  // le réseau HTA passe en tête : on retire le tracé vers le poste source sélectionné ; un clic sur un poste le réaffiche
  function htaPriority(prio) {
    if (prio === !!state.htaPrio) return;
    state.htaPrio = prio;
    if (prio) state.sel = -1;
    else if (state.sel < 0) state.sel = 0;
    else return;
    document.querySelectorAll("#list .poste").forEach((el, i) => el.classList.toggle("sel", i === state.sel));
    drawPostes(); refreshProjects();
    const h = state.hta;
    if (prio && h?.best) {
      const pts = [[h.site.lat, h.site.lon], [h.best.lat, h.best.lon]];
      if (h.routeGeom) L.geoJSON(h.routeGeom).getLayers().forEach((l) => l.getLatLngs && pts.push(...l.getLatLngs().flat(2)));
      map.fitBounds(L.latLngBounds(pts).pad(0.6));
    }
  }
  function openEnedis() {
    const h = state.hta, s = state.site;
    window.open(ENEDIS_CAP, "_blank", "noopener"); // ouvert tout de suite, sinon bloqué comme fenêtre surgissante
    if (!s) return;
    const pt = h?.best || s, what = h?.best ? `du tronçon n° ${h.cur + 1}` : "du site";
    const coords = `${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)}`;
    const addr = h?.best ? h.best.addr : null;
    const txt = addr || coords;
    const done = () => toast(`${addr ? "Adresse" : "Coordonnées"} ${what} copiée${addr ? "" : "s"} : « ${txt} ». Collez-la dans la recherche de la cartographie Enedis (connexion à l'Espace Entreprise requise). Coordonnées : ${coords}.`, 9000);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(done, () => toast(`Recherchez dans la cartographie Enedis : « ${txt} » (${coords}).`, 9000));
    else toast(`Recherchez dans la cartographie Enedis : « ${txt} » (${coords}).`, 9000);
  }

  /* ---------- projets voisins (PV, éolien, stockage ≥ 1 MW) ----------
   * Source principale : data/projets.json (collecte hebdomadaire : projets-environnement, avis MRAe, préfectures),
   * complété par data/projets-locaux.geojson et les fichiers importés. À défaut de collecte, interrogation directe
   * de projets-environnement.gouv.fr.
   * Zone : union des cercles de rayon R autour du site et du poste sélectionné. */
  const TYPES = { pv: "PV", eol: "Éolien", bess: "Stockage" };
  const TYPE_RX = {
    eol: /[ée]olien|a[ée]rog[ée]n[ée]rateur/i,
    bess: /stockage (?:d['’ ]?)?(?:[ée]nergie|[ée]lectricit[ée]|par batterie)|batteries? de stockage|\bBESS\b|stockage par batteries?|syst[èe]me de stockage/i,
    pv: /photovolta|agrivolta|agrisolaire|centrale solaire|parc solaire|ferme solaire|ombri[èe]re|solaire flottant|solaire au sol/i,
  };
  const typesOf = (txt) => Object.keys(TYPE_RX).filter((k) => TYPE_RX[k].test(txt || "")).sort((a, b) => ["pv", "eol", "bess"].indexOf(a) - ["pv", "eol", "bess"].indexOf(b));
  function mwOf(txt) {
    const t = String(txt || "").replace(/[  ]/g, " ");
    const m = t.match(/(\d{1,3}(?: \d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)\s*(GWc?|MWc|MWp|MWe|MW|kWc|kWp|kW)\b(?!\s*h)/i);
    if (!m) return null;
    let v = parseFloat(m[1].replace(/ /g, "").replace(",", "."));
    const u = m[2].toLowerCase();
    if (u.startsWith("k")) v /= 1000; else if (u.startsWith("g")) v *= 1000;
    return Number.isFinite(v) ? v : null;
  }
  const normName = (s) => String(s || "").replace(/[’'`´]/g, " ").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase()
    .replace(/\(.*?\)/g, " ").replace(/[^A-Z0-9]+/g, " ").replace(/\bSTE\b/g, "SAINTE").replace(/\bST\b/g, "SAINT").replace(/\bMT\b/g, "MONT").replace(/\s+/g, " ").trim();
  // « Pons », « 75:PONS » ou « PONS, JONZAC » → postes Capareseau proches (60 km)
  function postesFromText(txt, lat, lon) {
    const out = [];
    for (const part of String(txt || "").split(/[;,/]|\bou\b/i).map((x) => x.trim()).filter(Boolean)) {
      const byKey = state.postes.find((p) => keyOf(p) === part.toUpperCase());
      const nn = normName(part);
      const hit = byKey || state.postes.filter((p) => normName(p.n) === nn).sort((a, b) => haversine({ lat, lon }, a) - haversine({ lat, lon }, b))[0];
      if (hit && haversine({ lat, lon }, hit) < 60000 && !out.some((r) => r.k === keyOf(hit))) out.push({ k: keyOf(hit), n: hit.n, km: null });
    }
    return out;
  }
  const projOf = (o) => ({ t: [], mw: null, mwh: null, geo: "p", com: null, dep: null, d: "", st: "", pr: "", src: [], l: [], rac: [], x: null, raw: [], ...o });

  function projArea() {
    const R = params().radius * 1000, sel = state.results[state.sel] || null;
    const centers = [{ lat: state.site.lat, lon: state.site.lon }];
    if (sel) centers.push({ lat: sel.p.lat, lon: sel.p.lon });
    return { R, centers, sel };
  }
  // contour de l'union de deux cercles (repère local en mètres)
  function unionRings(centers, R) {
    const c0 = centers[0], k = Math.cos((c0.lat * Math.PI) / 180);
    const toXY = (c) => [(c.lon - c0.lon) * 111320 * k, (c.lat - c0.lat) * 110574];
    const toLL = ([x, y]) => [c0.lat + y / 110574, c0.lon + x / (111320 * k)];
    const N = 180, ring = (c) => { const [cx, cy] = toXY(c); return Array.from({ length: N }, (_, i) => [cx + R * Math.cos((2 * Math.PI * i) / N), cy + R * Math.sin((2 * Math.PI * i) / N)]); };
    if (centers.length < 2) return [ring(c0).map(toLL)];
    const [a, b] = centers.map(toXY), d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d < 1) return [ring(c0).map(toLL)];
    if (d >= 2 * R) return centers.map((c) => ring(c).map(toLL));
    const ra = ring(centers[0]), rb = ring(centers[1]);
    const outside = (pts, o) => pts.map(([x, y]) => Math.hypot(x - o[0], y - o[1]) > R);
    const run = (pts, out) => { // portion hors de l'autre cercle, dans l'ordre trigonométrique
      const s = out.findIndex((v, i) => v && !out[(i - 1 + N) % N]);
      const r = []; for (let i = 0; i < N && out[(s + i) % N]; i++) r.push(pts[(s + i) % N]);
      return r;
    };
    return [[...run(ra, outside(ra, b)), ...run(rb, outside(rb, a))].map(toLL)];
  }

  // repli : interrogation directe de projets-environnement.gouv.fr tant que la collecte n'existe pas
  async function liveFallback(A) {
    const sig = A.centers.map((c) => c.lat.toFixed(3) + "," + c.lon.toFixed(3)).join(";") + "|" + A.R;
    if (state.liveSig === sig) return;
    state.liveSig = sig; state.live = [];
    const zone = A.centers.map((c) => `within_distance(geo_point_2d, geom'POINT(${c.lon.toFixed(5)} ${c.lat.toFixed(5)})', ${A.R / 1000}km)`).join(" or ");
    const where = `(${zone}) and (search("photovolta") or search("solaire") or search("agrivolta") or search("éolien") or search("aérogénérateur") or search("stockage"))`;
    const sel = "dc_title,descriptif_du_projet,dc_type,vp_status,dc_date,dc_location,geo_point_2d,dc_relation_decision,dc_relation_expertise_avisae,dc_relation_synthesis,dc_relation_informationnote,dc_relation_websitedebate,dc_subject_category,recordsid";
    try {
      const j = await fetch(API_PROJ + "?" + new URLSearchParams({ where, select: sel, limit: "100", order_by: "dc_date desc" })).then((r) => r.json());
      state.live = (j.results || []).filter((x) => x.geo_point_2d).map((x) => {
        const t = typesOf([x.dc_title, x.descriptif_du_projet, x.dc_subject_category].flat().join(" "));
        return projOf({ kind: "pe", id: "pe:" + x.recordsid, n: x.dc_title, t, mw: mwOf(x.descriptif_du_projet) ?? mwOf(x.dc_title),
          lat: x.geo_point_2d.lat, lon: x.geo_point_2d.lon, dep: (x.dc_location || "").slice(0, 2), d: (x.dc_date || "").slice(0, 10),
          st: x.vp_status === "ouvert" ? "Consultation du public en cours" : x.dc_relation_decision ? "Décision publiée" : x.dc_relation_expertise_avisae ? "Avis AE publié" : "Dossier publié",
          pr: [].concat(x.dc_type || []).join(", "), src: ["PE"],
          l: [["Avis AE", x.dc_relation_expertise_avisae], ["Résumé non technique", x.dc_relation_synthesis], ["Décision", x.dc_relation_decision], ["Page préfecture", x.dc_relation_informationnote || x.dc_relation_websitedebate]].filter((l) => l[1] && /^https?:/.test(l[1])) });
      }).filter((p) => p.t.length);
    } catch (e) { state.liveErr = e.message || String(e); }
    refreshProjects();
  }

  function refreshProjects() {
    if (!state.site) return;
    const pr = params(), A = projArea(), selKey = A.sel ? keyOf(A.sel.p) : null;
    const types = ["pv", "eol", "bess"].filter((t) => $("#t_" + t).checked);
    const withUnknown = $("#projUnknown").checked;
    const cut = new Date(); cut.setFullYear(cut.getFullYear() - 5); const cutoff = cut.toISOString().slice(0, 10);
    if (!state.collected.length) liveFallback(A);
    const pool = [...(state.collected.length ? state.collected : state.live || []), ...state.localProj, ...state.importedProj];
    state.projects = [];
    for (const p of pool) {
      if (p.mw !== null && p.mw < 1) continue;
      if (p.mw === null && !withUnknown) continue;
      if (!p.t.some((t) => types.includes(t)) && p.t.length) continue;
      if (pr.projYears && (p.kind === "collecte" || p.kind === "pe") && p.d && p.d < cutoff) continue;
      const dS = haversine(state.site, p), dP = A.sel ? haversine(A.sel.p, p) : Infinity;
      if (Math.min(dS, dP) > A.R) continue;
      const same = !!selKey && p.rac.some((r) => r.k === selKey);
      state.projects.push({ ...p, d0: dS, dP, same });
    }
    state.projects.sort((a, b) => (b.same - a.same) || (Math.min(a.d0, a.dP) - Math.min(b.d0, b.dP)));
    state.projects.forEach((p, i) => (p.label = "P" + (i + 1)));
    drawProjects(A);
  }
  // compat : appelé par analyse()
  const loadProjects = () => refreshProjects();

  const fmtMW = (p) => (p.mw !== null && p.mw !== undefined ? `${fmt(p.mw, p.mw < 10 ? 1 : 0)} MW` : "puissance non renseignée") + (p.mwh ? ` / ${fmt(p.mwh, 0)} MWh` : "");
  function racHtml(p, selKey) {
    if (!p.rac.length) return p.raw && p.raw.length ? `<div class="rac">Poste cité, absent de Capareseau : ${esc(p.raw.join(", "))}</div>` : `<div class="rac pm">Poste de raccordement non indiqué dans les documents lus</div>`;
    return `<div class="rac">Raccordement envisagé : ${p.rac.map((r, i) => `<b class="${r.k === selKey ? "hit" : ""}">${esc(r.n)}</b>${r.km ? ` (${fmt(r.km, 0)} km)` : ""}${p.rac.length > 1 && i === 0 ? "" : ""}`).join(p.rac.length > 1 ? " ou " : "")}${p.rac.length > 1 ? " (options)" : ""}</div>`;
  }
  function projTip(p, selKey, inPopup) {
    const ty = p.t.map((t) => `<span class="tchip t-${t}">${TYPES[t]}</span>`).join("");
    return `<div class="ptip-in${p.same ? " same" : ""}">
      ${p.same ? `<div class="flag">Raccordement envisagé sur le poste étudié</div>` : ""}
      <div class="pt">${esc(p.n)}</div>
      <div>${ty} <b>${fmtMW(p)}</b>${p.com ? " · " + esc(p.com) : ""}${p.dep ? ` (${esc(p.dep)})` : ""}</div>
      <div class="pm">${esc(p.st || "")}${p.d ? " · " + esc(new Date(p.d).toLocaleDateString("fr-FR")) : ""}${p.pr && !String(p.st).includes(p.pr) ? " · " + esc(p.pr) : ""}</div>
      ${racHtml(p, selKey)}
      ${p.x ? `<div class="x">${esc(p.x.slice(0, 260))}</div>` : ""}
      <div class="pm">${km(p.d0)} du site${Number.isFinite(p.dP) ? ` · ${km(p.dP)} du poste étudié` : ""}${p.geo === "c" ? " · position approximative (centre de la commune)" : ""}${p.src.length ? " · " + esc(p.src.join(", ")) : ""}</div>
      ${!inPopup && docsOf(p).length ? `<div class="pm dhint">${docsOf(p).length} document${docsOf(p).length > 1 ? "s" : ""} : cliquer pour la liste</div>` : ""}
    </div>`;
  }
  const SRC_LABEL = { PE: "projets-environnement.gouv.fr", MRAe: "MRAe", "Préfecture": "Préfecture" };
  const docsOf = (p) => (p.dl && p.dl.length ? p.dl : (p.l || []).map(([t, u]) => [t, u, (p.src || [])[0] || ""]));
  function fmtKo(ko) { return !ko ? "" : ko >= 1024 ? fmt(ko / 1024, ko >= 10240 ? 0 : 1) + " Mo" : fmt(ko, 0) + " ko"; }
  function projPopup(p, selKey) {
    const docs = docsOf(p);
    const groups = {};
    for (const d of docs) (groups[d[2] || ""] = groups[d[2] || ""] || []).push(d);
    const html = Object.entries(groups).map(([src, ds]) => `<div class="dsrc">${esc(SRC_LABEL[src] || src || "Source")}</div><ul>${ds.map(([t, u, , ko]) =>
      `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>${ko ? ` <span class="pm">${fmtKo(ko)}</span>` : ""}</li>`).join("")}</ul>`).join("");
    return projTip(p, selKey, true) + (docs.length ? `<div class="pdocs"><div class="dh">Documents trouvés (${docs.length})</div>${html}</div>` : `<div class="pm">Aucun document en ligne trouvé.</div>`);
  }
  // arc entre un projet et son poste de raccordement : courbe de Bézier quadratique, flèche vers la droite du trajet
  function arcPts(a, b, bend = 0.18, n = 24) {
    const kx = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
    const ax = a.lon * kx, ay = a.lat, bx = b.lon * kx, by = b.lat;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay;
    const cx = mx - dy * bend, cy = my + dx * bend; // point de contrôle décalé perpendiculairement
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, u = 1 - t;
      out.push([u * u * ay + 2 * u * t * cy + t * t * by, (u * u * ax + 2 * u * t * cx + t * t * bx) / kx]);
    }
    return out;
  }
  const posteByKey = (k) => {
    if (!state._pk || state._pk.size !== state.postes.length) state._pk = new Map(state.postes.map((p) => [keyOf(p), p]));
    const p = state._pk.get(k); return p && placed(p) ? p : null;
  };
  // postes de raccordement envisagés d'un projet, avec leur position (première option = la plus probable)
  const racTargets = (p) => p.rac.map((r, i) => ({ r, i, p: posteByKey(r.k) })).filter((x) => x.p);

  function drawProjects(A) {
    lyrProj.clearLayers(); lyrRadius.clearLayers();
    for (const ring of unionRings(A.centers, A.R))
      L.polygon(ring, { color: css("--proj"), weight: 1.4, dashArray: "5 6", fillColor: css("--proj"), fillOpacity: 0.04, interactive: false }).addTo(lyrRadius);
    const selKey = A.sel ? keyOf(A.sel.p) : null;
    const ul = $("#projList"); ul.innerHTML = "";
    const same = state.projects.filter((p) => p.same);
    // les projets sur le poste étudié sont dessinés en dernier (au-dessus)
    for (const p of [...state.projects].reverse()) {
      const t0 = p.t[0] || "pv", man = p.kind === "local" || p.kind === "import";
      // arcs vers le ou les postes de raccordement envisagés (options suivantes en pointillés)
      for (const { r, i, p: ps } of racTargets(p)) {
        const hit = r.k === selKey;
        L.polyline(arcPts(p, ps), {
          color: hit ? css("--accent") : css(`--${t0}`) || css("--proj"), weight: hit ? 2.6 : i === 0 ? 1.8 : 1.3,
          opacity: hit ? 0.95 : i === 0 ? 0.75 : 0.5, dashArray: i === 0 ? null : "3 5", interactive: false,
        }).addTo(lyrProj);
      }
      const sz = p.same ? 20 : 13;
      L.marker([p.lat, p.lon], {
        icon: L.divIcon({ className: "", html: `<div class="pin-p t-${t0}${p.same ? " same" : ""}${man ? " man" : ""}${p.geo === "c" ? " approx" : ""}"><span>${p.same ? "⚡" : ""}</span></div>`, iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2] }),
        zIndexOffset: p.same ? 400 : 0, keyboard: false,
      }).bindTooltip(projTip(p, selKey), { direction: "top", offset: [0, -sz / 2], className: "ptip", opacity: 1 })
        .bindPopup(projPopup(p, selKey), { maxWidth: 380, className: "ppop" }).addTo(lyrProj);
    }
    state.projects.slice(0, 80).forEach((p) => {
      const li = document.createElement("li");
      li.className = "proj t-" + (p.t[0] || "pv") + (p.same ? " same" : "") + (p.kind === "local" || p.kind === "import" ? " loc" : "");
      li.innerHTML = `<div class="pt">${esc(p.label)} · ${esc(p.n)}</div>
        <div class="pm">${p.t.map((t) => TYPES[t]).join(" + ")} · ${fmtMW(p)} · ${esc(p.st || p.pr || "")}${p.d ? " · " + esc(p.d.slice(0, 7)) : ""} · ${km(Math.min(p.d0, p.dP))}</div>
        ${p.rac.length ? `<div class="pm">→ ${p.rac.map((r) => (r.k === selKey ? `<b>${esc(r.n)}</b>` : esc(r.n))).join(" ou ")}</div>` : ""}`;
      li.addEventListener("click", () => { showMapForItem(); map.setView([p.lat, p.lon], Math.max(map.getZoom(), 12)); lyrProj.eachLayer((l) => { if (l.getLatLng && l.getLatLng().lat === p.lat && l.getLatLng().lng === p.lon) l.openPopup(); }); });
      ul.appendChild(li);
    });
    // bilan
    tabCount("projects", state.projects.length);
    const pr = params(), n = state.projects.length, byT = (t) => state.projects.filter((p) => p.t.includes(t)).length;
    const sumSame = same.reduce((a, p) => a + (p.mw || 0), 0), unk = same.filter((p) => p.mw === null).length;
    const cap = A.sel ? capOf(A.sel.p) : null;
    const meta = state.projMeta;
    $("#projSummary").innerHTML = `
      <p>${n} projet${n > 1 ? "s" : ""} (PV ${byT("pv")}, éolien ${byT("eol")}, stockage ${byT("bess")}) dans un rayon de ${fmt(pr.radius, 0)} km autour du site${A.sel ? ` et du poste n° ${state.sel + 1} ${esc(A.sel.p.n)}` : ""}.${n > 80 ? " Liste limitée aux 80 plus proches." : ""}</p>
      ${A.sel ? `<p class="${same.length ? "samebox" : ""}">${same.length
        ? `<b>${same.length} projet${same.length > 1 ? "s" : ""} envisage${same.length > 1 ? "nt" : ""} un raccordement sur ${esc(A.sel.p.n)}</b> : ${fmt(sumSame, 1)} MW${unk ? ` + ${unk} de puissance non renseignée` : ""}, pour ${fmt(cap)} MW de capacité réservée restante.`
        : `Aucun projet du rayon ne cite ${esc(A.sel.p.n)} comme poste de raccordement dans les documents lus.`}</p>` : ""}
      ${meta ? "" : state.liveErr ? `<p class="notice">Collecte indisponible et projets-environnement.gouv.fr injoignable (${esc(state.liveErr)}).</p>` : `<p class="pm">Collecte hebdomadaire pas encore disponible : projets lus en direct sur projets-environnement.gouv.fr, sans poste de raccordement.</p>`}`;
  }

  /* projets ajoutés à la main : data/projets-locaux.geojson + import de fichiers
   * propriétés lues : nom, type (pv / éolien / stockage), puissance_mw (ou puissance_mwc), procedure, statut, date,
   * commune, poste_raccordement (nom du poste, ou « région:code »), source (URL), commentaire */
  function featureToProj(f, kind) {
    const g = f.geometry; if (!g) return null;
    let lat, lon;
    if (g.type === "Point") [lon, lat] = g.coordinates;
    else { const b = L.geoJSON(f).getBounds(); if (!b.isValid()) return null; ({ lat, lng: lon } = b.getCenter()); }
    const pp = f.properties || {};
    const t = typesOf(pp.type || "") .length ? typesOf(pp.type) : /eol|éol/i.test(pp.type || "") ? ["eol"] : /stock|bess|batt/i.test(pp.type || "") ? ["bess"] : typesOf((pp.nom || "") + " " + (pp.commentaire || "")).length ? typesOf((pp.nom || "") + " " + (pp.commentaire || "")) : ["pv"];
    const mw = num(pp.puissance_mw ?? pp.puissance_mwc ?? pp.puissance);
    return projOf({ kind, id: kind + ":" + (pp.nom || lat + "," + lon), n: pp.nom || pp.name || pp.titre || "Projet", t, mw, lat, lon, geo: "p",
      com: pp.commune || null, d: pp.date || "", st: pp.statut || "", pr: pp.procedure || "", src: [kind === "local" ? "Projets ajoutés" : "Import"],
      l: pp.source && /^https?:/.test(pp.source) ? [["Source", pp.source]] : [], x: pp.commentaire || null,
      rac: pp.poste_raccordement ? postesFromText(pp.poste_raccordement, lat, lon) : [] });
  }
  function parseCsv(text) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ";" : ",";
    const head = lines[0].split(sep).map((h) => h.trim().toLowerCase());
    const ix = (names) => head.findIndex((h) => names.includes(h));
    const iLat = ix(["lat", "latitude", "y"]), iLon = ix(["lon", "lng", "long", "longitude", "x"]);
    if (iLat < 0 || iLon < 0) throw new Error("colonnes lat / lon introuvables");
    return lines.slice(1).map((l) => {
      const c = l.split(sep), props = {};
      head.forEach((h, i) => (props[h] = (c[i] || "").trim()));
      return { type: "Feature", geometry: { type: "Point", coordinates: [num(c[iLon]), num(c[iLat])] }, properties: props };
    }).filter((f) => f.geometry.coordinates.every(Number.isFinite));
  }
  $("#import").addEventListener("change", async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const text = await file.text();
      const feats = /\.csv$/i.test(file.name) ? parseCsv(text) : (JSON.parse(text).features || []);
      state.importedProj = feats.map((f) => featureToProj(f, "import")).filter(Boolean);
      $("#projSummary").textContent = `${state.importedProj.length} projet(s) importé(s) depuis ${file.name}.`;
      if (state.site) refreshProjects();
    } catch (err) { $("#projSummary").textContent = `Import impossible : ${err.message}. Attendu : GeoJSON, ou CSV avec colonnes lat et lon.`; }
    e.target.value = "";
  });

  /* ---------- recherche d'adresse ---------- */
  let sugg = [], sIdx = -1, sTimer = null;
  const coordRe = /^\s*(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)\s*$/;
  $("#q").addEventListener("input", () => {
    clearTimeout(sTimer);
    const q = $("#q").value.trim();
    if (q.length < 3 || coordRe.test(q)) { $("#suggest").hidden = true; return; }
    sTimer = setTimeout(async () => {
      try {
        const j = await fetch(`${GEOCODE}?${new URLSearchParams({ q, limit: "6" })}`).then((r) => r.json());
        sugg = (j.features || []).map((f) => ({ label: f.properties.label + (f.properties.context ? " — " + f.properties.context : ""), lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
        renderSuggest();
      } catch (_) { $("#suggest").hidden = true; }
    }, 250);
  });
  function renderSuggest() {
    const ul = $("#suggest"); ul.innerHTML = ""; sIdx = -1;
    sugg.forEach((s, i) => { const li = document.createElement("li"); li.textContent = s.label; li.addEventListener("mousedown", (e) => { e.preventDefault(); go(i); }); ul.appendChild(li); });
    ul.hidden = !sugg.length;
  }
  function go(i) { const s = sugg[i]; if (!s) return; $("#suggest").hidden = true; $("#q").value = s.label; map.setView([s.lat, s.lon], 14); setSite(s.lat, s.lon); }
  $("#q").addEventListener("keydown", (e) => {
    const lis = [...$("#suggest").children];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (!lis.length) return; sIdx = (sIdx + (e.key === "ArrowDown" ? 1 : -1) + lis.length) % lis.length; lis.forEach((l, i) => l.setAttribute("aria-selected", i === sIdx)); }
    if (e.key === "Escape") $("#suggest").hidden = true;
  });
  $("#q").addEventListener("blur", () => setTimeout(() => ($("#suggest").hidden = true), 150));
  $("#search").addEventListener("submit", (e) => {
    e.preventDefault();
    const m = $("#q").value.match(coordRe);
    if (m) { const a = num(m[1]), b = num(m[2]); const [lat, lon] = Math.abs(a) <= 90 && a > 40 ? [a, b] : [b, a]; map.setView([lat, lon], 14); setSite(lat, lon); return; }
    go(sIdx >= 0 ? sIdx : 0);
  });

  /* ---------- paramètres & export ---------- */
  ["#p", "#n", "#minCap", "#withCap", "#withRte"].forEach((s) => $(s).addEventListener("change", () => { writeHash(); if (s === "#p") drawAllPostes(); analyse(false); }));
  $("#nom").addEventListener("input", () => { setTitle(); writeHash(); });
  ["#t_pv", "#t_eol", "#t_bess", "#projUnknown"].forEach((s) => $(s).addEventListener("change", () => { writeHash(); refreshProjects(); }));
  ["#radius", "#projYears"].forEach((s) => $(s).addEventListener("change", () => { writeHash(); if (state.site) { loadProjects(); renderPrives(); } }));
  ["#cMl", "#cMl2", "#cMlB", "#cMl2B", "#pDep", "#cCell", "#cPdl", "#kDet", "#kV", "#duMax", "#tphi", "#kIz", "#p240", "#htaPmax"].forEach((s) => $(s).addEventListener("input", () => { writeHash(); if (state.results.length) refreshResults(); else renderHta(); }));
  ["#htaZone", "#htaArm", "#refac"].forEach((s) => $(s).addEventListener("change", () => { writeHash(); if (state.results.length) refreshResults(); else renderHta(); }));
  ["#htaOn", "#htaDmax"].forEach((s) => $(s).addEventListener("change", () => { writeHash(); loadHta(); }));
  // enregistrement des positions corrigées dans le dépôt (js/editor.js)
  function localChanges() {
    const ch = {};
    for (const [k, v] of Object.entries(state.corr)) { const r = state.corrRepo[k]; if (!r || r.lat !== v.lat || r.lon !== v.lon) ch[k] = { lat: v.lat, lon: v.lon, n: v.n }; }
    for (const k of Object.keys(state.corrRepo)) if (!state.corr[k]) ch[k] = null;
    return ch;
  }
  $("#copyCorr").addEventListener("click", () => {
    if (!window.RaccordEditor) return;
    window.RaccordEditor.open(localChanges(), (saved) => {
      state.corrRepo = {};
      for (const [k, v] of Object.entries(saved)) if (v && Number.isFinite(+v.lat) && Number.isFinite(+v.lon)) state.corrRepo[k] = { lat: +(+v.lat).toFixed(6), lon: +(+v.lon).toFixed(6), n: v.n };
      saveLocalCorr();   // plus rien de propre à ce navigateur
      applyCorrections();
      refreshResults();
    });
  });
  $("#copy").addEventListener("click", async () => {
    const pr = params();
    const head = ["Rang", "Poste", "Code", "GRD", "Reste à affecter S3REnR (MW)", "Capacité réservée (MW)", "Remplissage", "Vol d'oiseau (km)", "Trajet piéton (km)", "Quote-part (k€/MW)", "Quote-part (k€)", "Liaison HTA (km)", "Câbles en parallèle", "Câble (mm² Alu)", "Chute de tension (%)", "Courant par départ (A)", "Prix HTA (€/m)", "Liaison HTA (k€)", "Cellules (k€)", "Raccordement (k€)", "Avec poste de livraison (k€)", "Màj Capareseau"];
    const rows = state.results.map((r, i) => { const c = costFor(r, pr), v = r.p.v; return [i + 1, r.p.n, r.p.c, r.p.g1 || "RTE", num(v.INFO_NA), num(v.INFO_CR), v.INFO_TX || "", (r.d / 1000).toFixed(2), r.route !== null ? (r.route / 1000).toFixed(2) : "", c.qp ?? "", Math.round(c.qpart / 1e3) || "", (c.L_m / 1000).toFixed(2), c.dep, c.cab.best ? c.cab.best.s : "aucune", c.cab.best ? c.cab.best.du.toFixed(2) : "", Math.round(c.cab.I), c.prixMl, Math.round(c.liaison / 1e3), Math.round(c.cell / 1e3), Math.round(c.raccord / 1e3), Math.round(c.total / 1e3), (r.p.up || "") + (r.p.moved ? " (position corrigée)" : "")]; });
    const title = `Site ${state.site.lat.toFixed(5)}, ${state.site.lon.toFixed(5)} — ${fmt(pr.p)} MW — ${fmt(pr.kV, 1)} kV, chute de tension max ${fmt(pr.duMax, 1)} %, tan φ ${fmt(pr.tphi, 2)} — 240 mm² ${pr.cMl} €/m, 400 mm² ${pr.cMl2} €/m, ${pr.cCell / 1e3} k€/cellule, ${pr.cPdl / 1e3} k€/poste de livraison, ${pr.pDep} MW/départ`;
    const tsv = [title, head.join("\t"), ...rows.map((r) => r.map((x) => String(x).replace(".", ",")).join("\t"))].join("\n");
    const btn = $("#copy");
    try { await navigator.clipboard.writeText(tsv); btn.textContent = "Tableau copié"; } catch (_) { btn.textContent = "Copie refusée par le navigateur"; }
    setTimeout(() => (btn.textContent = "Copier le tableau"), 2000);
  });

  /* ---------- démarrage ---------- */
  async function boot() {
    try {
      const [postes, meta] = await Promise.all([fetch("data/postes.json").then((r) => r.json()), fetch("data/meta.json").then((r) => r.json()).catch(() => null)]);
      state.postes = postes; state.meta = meta;
    } catch (e) {
      $("#hint").textContent = "Impossible de charger data/postes.json. Ouvrez la page via un serveur web (GitHub Pages) plutôt qu'en fichier local.";
      return;
    }
    try {
      const cj = await fetch("data/postes-corrections.json").then(async (r) => {
        if (!r.ok) return {};
        const txt = await r.text();
        try { return JSON.parse(txt); } catch (e) { state.corrError = e.message; return {}; }
      });
      for (const [k, v] of Object.entries(cj || {})) if (v && Number.isFinite(+v.lat) && Number.isFinite(+v.lon)) state.corrRepo[k] = { lat: +(+v.lat).toFixed(6), lon: +(+v.lon).toFixed(6), n: v.n };
    } catch (_) {}
    mergeCorr(state.corrRepo);
    mergeCorr(loadLocalCorr());
    try {
      const [pj, pm] = await Promise.all([
        fetch("data/projets.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
        fetch("data/projets-meta.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      state.collected = (Array.isArray(pj) ? pj : []).map((p) => projOf({ ...p, kind: "collecte", id: "c:" + p.id, rac: p.rac || [], l: p.l || [], src: p.src || [] }));
      state.projMeta = state.collected.length ? pm : null;
    } catch (_) {}
    loadZones(); // en arrière-plan (≈ 2,6 Mo)
    try {
      const [etf, pv] = await Promise.all([
        fetch("data/etf.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch("data/postes-prives.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      state.etf = etf && etf.postes ? etf : null;
      state.prives = pv && Array.isArray(pv.postes) ? pv.postes : [];
      // postes privés connus ajoutés à la main : data/postes-prives-locaux.geojson
      const gl = await fetch("data/postes-prives-locaux.geojson").then((r) => (r.ok ? r.json() : null)).catch(() => null);
      for (const [i, f] of (gl?.features || []).entries()) {
        const g = f.geometry, pp = f.properties || {};
        if (!g || g.type !== "Point") continue;
        const kv = String(pp.tension_kv ?? "").split(/[;,/ ]+/).map(Number).filter((x) => x > 0);
        state.prives.push({ id: "l" + i, loc: true, n: pp.nom || null, op: pp.exploitant || null, own: null, kv, t: /indus|client/i.test(pp.type || "") ? "ind" : "prod",
          lat: g.coordinates[1], lon: g.coordinates[0], start: pp.mise_en_service || null, x: pp.commentaire || null, src: /^https?:/.test(pp.source || "") ? pp.source : null });
      }
      state.privMeta = pv ? pv.meta : null;
    } catch (_) {}
    try {
      const gj = await fetch("data/projets-locaux.geojson").then((r) => (r.ok ? r.json() : null));
      state.localProj = (gj?.features || []).map((f) => featureToProj(f, "local")).filter(Boolean);
    } catch (_) {}
    drawAllPostes();
    const m = state.meta;
    const regs = m ? Object.values(m.regions).map((r) => r.maj_max).filter(Boolean).sort() : [];
    $("#meta").innerHTML = `<p>${m ? m.nb_postes.toLocaleString("fr-FR") : state.postes.length} postes · extraction Capareseau du ${m ? new Date(m.extraction).toLocaleDateString("fr-FR") : "—"}${regs.length ? ` (données régionales mises à jour entre le ${new Date(regs[0]).toLocaleDateString("fr-FR")} et le ${new Date(regs[regs.length - 1]).toLocaleDateString("fr-FR")})` : ""}. Corse et outre-mer non couverts par les S3REnR.${Object.keys(state.corrRepo).length ? ` ${Object.keys(state.corrRepo).length} position(s) de poste corrigée(s) dans le dépôt.` : ""}</p>
      ${state.projMeta ? `<p>Projets voisins : collecte du ${new Date(state.projMeta.collecte).toLocaleDateString("fr-FR")} (${state.collected.length.toLocaleString("fr-FR")} projets PV, éolien et stockage depuis ${new Date(state.projMeta.depuis).getFullYear()} ; sources : projets-environnement.gouv.fr, avis MRAe, sites des préfectures). Le poste de raccordement provient des documents lus (avis, résumé non technique, avis d'enquête).</p>` : ""}
      ${state.corrError ? `<p class="notice">Le fichier data/postes-corrections.json du dépôt est illisible (${esc(state.corrError)}) : ses positions corrigées ne sont pas appliquées. Vérifiez les virgules et les accolades.</p>` : ""}
      ${(() => { const u = state.postes.filter((p) => !placed(p) && !state.corr[keyOf(p)]); return u.length ? `<p>${u.length} poste${u.length > 1 ? "s" : ""} sans position connue, absent${u.length > 1 ? "s" : ""} de la carte : ${u.map((p) => `${esc(p.n)} (${esc(keyOf(p))}${p.pj === "1" ? ", en projet" : ""})`).join(", ")}. Pour les afficher, ajoutez leur position dans data/postes-corrections.json.</p>` : ""; })()}
      ${state.etf ? `<p>États techniques et financiers S3REnR (RTE) : ${state.etf.docs.length} documents régionaux lus le ${frDate(state.etf.maj)}, ${Object.keys(state.etf.postes).length.toLocaleString("fr-FR")} postes cités.</p>` : ""}
      ${state.privMeta ? `<p>Postes privés : ${state.privMeta.n.toLocaleString("fr-FR")} postes HTB (≥ 45 kV) exploités par des producteurs ou des industriels, relevés dans OpenStreetMap le ${frDate(state.privMeta.maj)} (recensement contributif, non exhaustif).</p>` : ""}
      <p>Sources : <a href="https://www.capareseau.fr/" target="_blank" rel="noopener">Capareseau</a> (RTE, GRD), <a href="https://www.projets-environnement.gouv.fr/" target="_blank" rel="noopener">projets-environnement.gouv.fr</a>, itinéraires <a href="https://geoservices.ign.fr/" target="_blank" rel="noopener">IGN Géoplateforme</a> (secours OSRM/OSM). Les capacités évoluent en continu : seule une demande de raccordement (PTF) engage le gestionnaire de réseau.</p>`;
    const site = readHash();
    applyCorrections();
    drawAllPostes(); // couleurs et positions selon l'URL
    drawPrives();
    map.on("moveend", drawPrives);
    if (site) { map.setView([site.lat, site.lon], 11); setSite(site.lat, site.lon); } else if (location.hash) writeHash();
  }
  // lien collé dans le même onglet : on réapplique tout
  window.addEventListener("hashchange", () => {
    const site = readHash();
    applyCorrections();
    drawAllPostes();
    if (site) { map.setView([site.lat, site.lon], 11); setSite(site.lat, site.lon); } else analyse(false);
  });
  boot();
})();
