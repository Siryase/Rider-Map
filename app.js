// RIDER MAP v2 - harita, arama, rota, sürüş (hesaplamalar geo.js içinde)
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var body = document.body;
  var ISTANBUL = [41.0082, 28.9784];

  // ---------- Harita ----------
  var map = L.map("map", {
    center: ISTANBUL,
    zoom: 12,
    zoomControl: false,
    attributionControl: false
  });

  // OpenStreetMap verisinden üretilen, yazıları okunaklı koyu harita (CARTO)
  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
    subdomains: "abcd",
    maxZoom: 19,
    keepBuffer: 1
  }).addTo(map);

  map.createPane("terrain").style.zIndex = 410;
  var routePane = map.createPane("route");
  routePane.style.zIndex = 420;
  routePane.classList.add("leaflet-route-pane");

  var terrainRenderer = L.canvas({ pane: "terrain", padding: 0.3 });
  var terrainGroup = L.layerGroup().addTo(map);

  // ---------- Durum ----------
  var state = "idle";   // idle | routing | preview | drive
  var mode = "city";    // city | terrain
  function setState(s) { state = s; body.dataset.state = s; }

  // ---------- Küçük yardımcılar ----------
  var toastTimer = null;
  function toast(msg, ms) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, ms || 3200);
  }

  function clock(ms) {
    return new Date(ms).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
  }

  function fetchJSON(url, ms) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, ms || 15000);
    return fetch(url, { signal: ctl.signal }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error("http " + r.status);
      return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  }

  // ---------- Konum (GPS) ----------
  var target = null;   // en son gerçek GPS konumu
  var cur = null;      // ekranda gösterilen (akıcı hareket eden) konum
  var marker = null, vehEl = null;
  var hasHead = false, lastHeadPt = null, prevFix = null;
  var watchId = null;
  var speedKmh = 0;

  var vehIcon = L.divIcon({
    className: "",
    html: '<div class="veh nohead"><div class="veh-ring"></div>' +
          '<svg viewBox="0 0 48 48"><path d="M24 5 L38 40 L24 32 L10 40 Z"/></svg>' +
          '<div class="veh-dot"></div></div>',
    iconSize: [48, 48],
    iconAnchor: [24, 24]
  });

  function setStart(cls, text, acc) {
    $("startField").className = "field start " + cls;
    $("startText").textContent = text;
    $("gpsAcc").textContent = acc || "";
  }

  function startGPS() {
    if (!navigator.geolocation) {
      setStart("err", "Bu cihaz konumu desteklemiyor", "");
      return;
    }
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    setStart("wait", "Konum aranıyor", "");
    watchId = navigator.geolocation.watchPosition(onFix, onGpsError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 20000
    });
  }

  function onGpsError(err) {
    if (target) return; // konum zaten var, geçici hataları yok say
    if (err.code === 1) {
      setStart("err", "Konum izni gerekli. Dokun ve tekrar dene", "");
      toast("Safari'de Ayarlar > Gizlilik > Konum Servisleri bölümünden izin ver", 5000);
    } else {
      setStart("err", "Konum alınamadı. Dokun ve tekrar dene", "");
    }
  }

  function onFix(pos) {
    var c = pos.coords;
    var ll = [c.latitude, c.longitude];
    var now = Date.now();

    // Hız (m/sn): GPS vermezse iki konumdan hesapla
    var sp = (c.speed !== null && c.speed >= 0) ? c.speed : null;
    if (sp === null && prevFix) {
      var dt = (now - prevFix.t) / 1000;
      if (dt > 0.5) sp = Geo.haversine([prevFix.lat, prevFix.lng], ll) / dt;
    }
    speedKmh = sp === null ? 0 : Math.round(sp * 3.6);
    prevFix = { lat: ll[0], lng: ll[1], t: now };

    var firstFix = !target;
    if (firstFix) {
      target = { lat: ll[0], lng: ll[1], h: 0 };
      cur = { lat: ll[0], lng: ll[1], h: 0 };
      marker = L.marker(ll, { icon: vehIcon, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
      vehEl = marker.getElement().querySelector(".veh");
      map.flyTo(ll, 16, { duration: 2.4 });
    } else {
      target.lat = ll[0];
      target.lng = ll[1];
    }

    // Yön: hareket halindeyken GPS yönü, değilse son hareketten hesapla
    var h = null;
    if (c.heading !== null && !isNaN(c.heading) && sp !== null && sp > 1.2) {
      h = c.heading;
    } else if (lastHeadPt && Geo.haversine(lastHeadPt, ll) > 6) {
      h = Geo.bearing(lastHeadPt, ll);
    }
    if (!lastHeadPt || Geo.haversine(lastHeadPt, ll) > 6) lastHeadPt = ll;
    if (h !== null) {
      target.h = h;
      if (!hasHead) {
        hasHead = true;
        cur.h = h;
        vehEl.classList.remove("nohead");
      }
    }

    setStart("", "Konumun", "±" + Math.round(c.accuracy) + " m");

    if (firstFix && dest) planRoute();
    if (state === "drive") driveUpdate();
  }

  $("startField").addEventListener("click", function () {
    if (this.classList.contains("err")) startGPS();
  });

  // ---------- Akıcı hareket döngüsü ----------
  var lastTs = 0;
  var tiltOn = false; // sürüş eğimi uygulanıyor mu
  var entering = false;

  function tiltTransform(h) {
    return "perspective(900px) rotateX(58deg) rotate(" + (-h) + "deg)";
  }

  function loop(ts) {
    var dt = Math.min(0.12, lastTs ? (ts - lastTs) / 1000 : 0.016);
    lastTs = ts;

    if (cur && target && marker) {
      var k = 1 - Math.exp(-dt / 0.3);
      cur.lat += (target.lat - cur.lat) * k;
      cur.lng += (target.lng - cur.lng) * k;
      cur.h = Geo.lerpAngle(cur.h, target.h, 1 - Math.exp(-dt / 0.25));

      marker.setLatLng([cur.lat, cur.lng]);
      vehEl.style.transform = "rotate(" + cur.h.toFixed(1) + "deg)";

      if (state === "drive" && tiltOn) {
        // Araç hep ekranın alt-ortasında kalır, harita altından akar
        var off = map.latLngToContainerPoint([cur.lat, cur.lng]).subtract(map.getSize().divideBy(2));
        if (Math.abs(off.x) + Math.abs(off.y) > 0.4) map.panBy(off, { animate: false });
        if (!entering) $("map").style.transform = tiltTransform(cur.h);
      }
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---------- Arama (Photon, OpenStreetMap verisi) ----------
  var dest = null;
  var sTimer = null, sCtl = null, suggestions = [];
  var input = $("destInput");
  var endField = input.parentNode;
  var list = $("suggest");

  function closeSuggest() {
    list.classList.remove("open");
  }

  function renderSuggest(items, emptyMsg) {
    suggestions = items;
    list.innerHTML = "";
    if (!items.length) {
      var li0 = document.createElement("li");
      li0.innerHTML = '<span class="msg"></span>';
      li0.firstChild.textContent = emptyMsg;
      list.appendChild(li0);
    }
    items.forEach(function (it, i) {
      var li = document.createElement("li");
      li.innerHTML = '<i class="pin"></i><div><div class="t"></div><div class="s"></div></div>';
      li.querySelector(".t").textContent = it.title;
      li.querySelector(".s").textContent = it.sub;
      li.addEventListener("click", function () { pick(i); });
      list.appendChild(li);
    });
    list.classList.add("open");
  }

  function search(q) {
    if (sCtl) sCtl.abort();
    sCtl = new AbortController();
    var bias = target ? [target.lat, target.lng] : ISTANBUL;
    var url = "https://photon.komoot.io/api/?q=" + encodeURIComponent(q) +
      "&limit=6&lat=" + bias[0] + "&lon=" + bias[1] + "&bbox=25.6,35.8,44.9,42.2";
    fetch(url, { signal: sCtl.signal })
      .then(function (r) { if (!r.ok) throw new Error("http"); return r.json(); })
      .then(function (j) {
        var items = (j.features || []).map(function (f) {
          var lb = Geo.placeLabel(f.properties);
          return { title: lb.title, sub: lb.sub, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
        });
        renderSuggest(items, "Sonuç bulunamadı. Mahalle veya ilçe adını da ekleyip dene.");
      })
      .catch(function (e) {
        if (e.name === "AbortError") return;
        renderSuggest([], "Arama şu an çalışmıyor. İnterneti kontrol edip tekrar dene.");
      });
  }

  input.addEventListener("input", function () {
    endField.classList.toggle("has-text", input.value.length > 0);
    clearTimeout(sTimer);
    var q = input.value.trim();
    if (q.length < 3) { closeSuggest(); return; }
    sTimer = setTimeout(function () { search(q); }, 380);
  });

  input.addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (suggestions.length) pick(0);
    else if (input.value.trim().length >= 3) search(input.value.trim());
  });

  $("clearBtn").addEventListener("click", function () {
    input.value = "";
    endField.classList.remove("has-text");
    closeSuggest();
    if (state === "preview" || state === "routing") cancelRoute();
    input.focus();
  });

  function pick(i) {
    var it = suggestions[i];
    if (!it) return;
    dest = { lat: it.lat, lng: it.lng, title: it.title };
    input.value = it.title;
    endField.classList.add("has-text");
    closeSuggest();
    input.blur();
    planRoute();
  }

  map.on("click", function () { closeSuggest(); input.blur(); });

  // ---------- Rota (OSRM, OpenStreetMap yol verisi) ----------
  var routeInfo = null, rt = null, steps = [], starts = [];
  var routeToken = 0;
  var layers = { glow: null, core: null, hi: null, flow: null, dest: null };
  var drawTimer = null;

  var destIcon = L.divIcon({
    className: "",
    html: '<div class="dest"><b></b><i></i></div>',
    iconSize: [44, 44],
    iconAnchor: [22, 22]
  });

  function fetchRoute(from, to) {
    var url = "https://router.project-osrm.org/route/v1/driving/" +
      from[1] + "," + from[0] + ";" + to[1] + "," + to[0] +
      "?overview=full&geometries=geojson&steps=true";
    return fetchJSON(url, 20000).then(function (j) {
      if (j.code !== "Ok" || !j.routes || !j.routes.length) throw new Error("noroute");
      return j.routes[0];
    });
  }

  function clearRouteLayers() {
    clearTimeout(drawTimer);
    ["glow", "core", "hi", "flow", "dest"].forEach(function (k) {
      if (layers[k]) { map.removeLayer(layers[k]); layers[k] = null; }
    });
  }

  function drawRoute(coords, animate) {
    clearRouteLayers();
    var base = { pane: "route", lineJoin: "round", lineCap: "round", interactive: false };
    function line(extra) { return L.polyline(coords, Object.assign({}, base, extra)).addTo(map); }

    layers.glow = line({ color: "#ff2d95", weight: 18, opacity: 0.22, className: "route-draw" });
    layers.core = line({ color: "#ff2d95", weight: 7, opacity: 1, className: "route-draw" });
    layers.hi = line({ color: "#ffd2ea", weight: 2, opacity: 0.9, className: "route-draw" });
    layers.flow = line({ color: "#b6fff9", weight: 3, opacity: 1, dashArray: "2 32", className: "route-flow" });
    layers.dest = L.marker(coords[coords.length - 1], { icon: destIcon, interactive: false, keyboard: false }).addTo(map);

    if (!animate) {
      layers.flow.getElement().classList.add("on");
      return;
    }
    var drawn = [layers.glow, layers.core, layers.hi].map(function (l) { return l.getElement(); });
    drawn.forEach(function (p) {
      var len = p.getTotalLength();
      p.style.strokeDasharray = len + " " + len;
      p.style.strokeDashoffset = len;
    });
    drawn[0].getBoundingClientRect(); // geçişin başlaması için
    drawn.forEach(function (p) { p.style.strokeDashoffset = 0; });
    drawTimer = setTimeout(function () {
      drawn.forEach(function (p) { p.style.strokeDasharray = ""; p.style.strokeDashoffset = ""; });
      if (layers.flow) layers.flow.getElement().classList.add("on");
    }, 1700);
  }

  function useRoute(r) {
    routeInfo = r;
    var coords = r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; });
    rt = Geo.buildRoute(coords);
    steps = [];
    r.legs.forEach(function (l) { steps = steps.concat(l.steps); });
    var scale = rt.total / (r.distance || rt.total);
    starts = Geo.stepStarts(steps).map(function (s) { return s * scale; });
    return coords;
  }

  function planRoute() {
    if (!dest) return;
    if (!target) {
      toast("Önce konumun bulunuyor, birkaç saniye bekle");
      return;
    }
    var token = ++routeToken;
    clearRouteLayers();
    $("sheetTime").textContent = "...";
    $("sheetDist").textContent = "Rota hesaplanıyor";
    $("sheetEta").textContent = "";
    setState("routing");

    fetchRoute([target.lat, target.lng], [dest.lat, dest.lng]).then(function (r) {
      if (token !== routeToken) return;
      var coords = useRoute(r);
      $("sheetTime").textContent = Geo.formatDuration(r.duration);
      $("sheetDist").textContent = Geo.formatDist(r.distance);
      $("sheetEta").textContent = "Varış " + clock(Date.now() + r.duration * 1000);
      setState("preview");

      var topPad = $("routeCard").offsetHeight + 36;
      var done = false;
      function go() {
        if (done || token !== routeToken) return;
        done = true;
        drawRoute(coords, true);
      }
      map.once("moveend", go);
      setTimeout(go, 2200);
      map.flyToBounds(L.latLngBounds(coords), {
        paddingTopLeft: L.point(28, topPad),
        paddingBottomRight: L.point(28, 190),
        duration: 1.3,
        maxZoom: 17
      });
    }).catch(function (e) {
      if (token !== routeToken) return;
      setState("idle");
      toast(e.message === "noroute"
        ? "Bu iki nokta arasında yol bağlantısı bulunamadı"
        : "Rota sunucusuna ulaşılamadı. İnterneti kontrol edip tekrar dene", 4500);
    });
  }

  function cancelRoute() {
    routeToken++;
    clearRouteLayers();
    dest = null; routeInfo = null; rt = null;
    setState("idle");
  }

  $("cancelBtn").addEventListener("click", function () {
    cancelRoute();
    input.value = "";
    endField.classList.remove("has-text");
    if (target) map.flyTo([target.lat, target.lng], 16, { duration: 1.2 });
  });

  // ---------- Sürüş ----------
  var wake = null;
  var offCount = 0, lastReroute = 0;

  function lockScreen() {
    try {
      if ("wakeLock" in navigator) {
        navigator.wakeLock.request("screen").then(function (w) { wake = w; }, function () {});
      }
    } catch (e) {}
  }
  function unlockScreen() {
    try { if (wake) wake.release(); } catch (e) {}
    wake = null;
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && state === "drive") lockScreen();
  });

  $("startDriveBtn").addEventListener("click", function () {
    if (!rt || !target) { toast("Konum ya da rota hazır değil"); return; }
    setState("drive");
    offCount = 0;
    lockScreen();

    var stage = $("stage"), mapEl = $("map");
    map.stop();
    stage.classList.add("drive");
    map.invalidateSize({ animate: false });
    map.dragging.disable();
    map.touchZoom.disable();
    map.doubleClickZoom.disable();
    map.setView([cur.lat, cur.lng], 17, { animate: false });

    entering = true;
    tiltOn = true;
    mapEl.classList.add("entering");
    mapEl.style.transform = tiltTransform(cur.h);
    setTimeout(function () { entering = false; mapEl.classList.remove("entering"); }, 1100);

    driveUpdate();
  });

  function driveUpdate() {
    if (!rt || !target) return;
    var p = Geo.project(rt, [target.lat, target.lng]);
    var remain = Math.max(0, rt.total - p.along);

    // Rotadan çıkıldıysa yeniden hesapla
    offCount = p.dist > 45 ? offCount + 1 : 0;
    if (offCount >= 3 && Date.now() - lastReroute > 20000) reroute();

    var remainSec = routeInfo.duration * (remain / rt.total);
    $("hudRemain").textContent = Geo.formatDist(remain);
    $("hudEta").textContent = clock(Date.now() + remainSec * 1000);
    $("hudBar").style.width = Math.min(100, Math.max(0, (1 - remain / rt.total) * 100)) + "%";
    $("hudSpeed").textContent = speedKmh;

    var ns = Geo.nextStep(steps, starts, p.along);
    if (ns) {
      var info = Geo.maneuverInfo(ns.step);
      $("turnDist").textContent = Geo.formatDist(ns.dist);
      $("turnText").textContent = info.text;
      $("turnStreet").textContent = info.name;
      $("turnArrow").style.transform = "rotate(" + info.angle + "deg)";
    }

    if (remain < 35) {
      toast("Varış noktasına ulaştın");
      endDrive();
    }
  }

  function reroute() {
    lastReroute = Date.now();
    offCount = 0;
    toast("Rotadan çıktın, yeni rota hesaplanıyor");
    var token = ++routeToken;
    fetchRoute([target.lat, target.lng], [dest.lat, dest.lng]).then(function (r) {
      if (token !== routeToken || state !== "drive") return;
      drawRoute(useRoute(r), false);
    }).catch(function () {
      toast("Yeni rota alınamadı, eski rota gösteriliyor");
    });
  }

  function endDrive() {
    if (state !== "drive") return;
    routeToken++;
    unlockScreen();
    setState("idle");
    clearRouteLayers();
    dest = null; routeInfo = null; rt = null;
    input.value = "";
    endField.classList.remove("has-text");

    // Eğimi yumuşakça kaldır, sonra normal harita boyutuna dön
    var mapEl = $("map");
    entering = true;
    mapEl.classList.add("entering");
    mapEl.style.transform = "perspective(900px) rotateX(0deg) rotate(0deg)";
    setTimeout(function () {
      tiltOn = false;
      mapEl.classList.remove("entering");
      mapEl.style.transform = "";
      $("stage").classList.remove("drive");
      entering = false;
      map.invalidateSize({ animate: false });
      map.dragging.enable();
      map.touchZoom.enable();
      map.doubleClickZoom.enable();
      if (target) map.flyTo([target.lat, target.lng], 16, { duration: 1.2 });
    }, 1050);
  }
  $("endDriveBtn").addEventListener("click", endDrive);

  // ---------- Konuma dön ----------
  $("recenterBtn").addEventListener("click", function () {
    if (!target) { toast("Konum henüz bulunamadı"); return; }
    map.flyTo([target.lat, target.lng], Math.max(map.getZoom(), 16), { duration: 1.1 });
  });

  // ---------- Şehir / Arazi modu ----------
  var STY = {
    track: { color: "#1ff2e0", weight: 2.8, opacity: 0.95, dashArray: "8 5" },
    path: { color: "#a855ff", weight: 2.4, opacity: 0.95, dashArray: "2 5" },
    road: { color: "#1ff2e0", weight: 2, opacity: 0.65 }
  };
  var OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  var lastTBounds = null, tBusy = false, tLast = 0, tTimer = null, zoomHinted = false;

  function terrainWanted() {
    if (state === "drive" && target) {
      return L.latLngBounds([target.lat - 0.012, target.lng - 0.017], [target.lat + 0.012, target.lng + 0.017]);
    }
    return map.getBounds().pad(0.25);
  }

  function overpassQuery(b) {
    var bb = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(function (v) { return v.toFixed(5); }).join(",");
    return "[out:json][timeout:20];(" +
      'way["highway"="track"](' + bb + ");" +
      'way["highway"~"^(path|bridleway)$"](' + bb + ");" +
      'way["highway"~"^(unclassified|residential|service|tertiary)$"]["surface"~"^(unpaved|gravel|dirt|ground|sand|fine_gravel|compacted|earth|mud|grass)$"](' + bb + ");" +
      ");out tags geom 3000;";
  }

  function fetchOverpass(q, i) {
    i = i || 0;
    return fetchJSON(OVERPASS[i] + "?data=" + encodeURIComponent(q), 25000).catch(function (e) {
      if (i + 1 < OVERPASS.length) return fetchOverpass(q, i + 1);
      throw e;
    });
  }

  function loadTerrain() {
    if (mode !== "terrain" || tBusy) return;
    if (map.getZoom() < 13) {
      if (!zoomHinted) { toast("Arazi yollarını görmek için biraz yakınlaş"); zoomHinted = true; }
      return;
    }
    var need = terrainWanted();
    if (lastTBounds && lastTBounds.contains(need)) return;
    var fetchB = need.pad(0.3);
    var area = (fetchB.getNorth() - fetchB.getSouth()) * (fetchB.getEast() - fetchB.getWest());
    if (area > 0.08) { if (!zoomHinted) { toast("Biraz daha yakınlaş"); zoomHinted = true; } return; }

    tBusy = true;
    tLast = Date.now();
    fetchOverpass(overpassQuery(fetchB)).then(function (j) {
      if (mode !== "terrain") return;
      terrainGroup.clearLayers();
      (j.elements || []).forEach(function (el) {
        if (!el.geometry || el.geometry.length < 2) return;
        var pts = el.geometry.map(function (g) { return [g.lat, g.lon]; });
        var hw = el.tags && el.tags.highway;
        var st = hw === "track" ? STY.track : (hw === "path" || hw === "bridleway") ? STY.path : STY.road;
        L.polyline(pts, Object.assign({ renderer: terrainRenderer, interactive: false }, st)).addTo(terrainGroup);
      });
      lastTBounds = fetchB;
    }).catch(function () {
      toast("Arazi yolları şu an yüklenemedi, biraz sonra tekrar dene");
    }).then(function () { tBusy = false; });
  }

  map.on("moveend", function () {
    if (mode !== "terrain") return;
    if (Date.now() - tLast > 3500) loadTerrain();
    else { clearTimeout(tTimer); tTimer = setTimeout(loadTerrain, 800); }
  });

  function setMode(m) {
    if (m === mode) return;
    mode = m;
    body.dataset.mode = m;
    Array.prototype.forEach.call($("modeSeg").children, function (b) {
      b.classList.toggle("on", b.dataset.mode === m);
    });
    if (m === "terrain") {
      zoomHinted = false;
      toast("Arazi: turkuaz çizgi stabilize ve orman yolu, mor noktalı çizgi patika", 4200);
      loadTerrain();
    } else {
      terrainGroup.clearLayers();
      lastTBounds = null;
    }
  }

  Array.prototype.forEach.call($("modeSeg").children, function (b) {
    b.addEventListener("click", function () { setMode(b.dataset.mode); });
  });

  // ---------- Başlat ----------
  startGPS();
})();
