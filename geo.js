// RIDER MAP - hesaplama yardımcıları (mesafe, rota üzerindeki konum, yön tarifi metinleri)
(function (root) {
  "use strict";

  var R = 6371000;
  function rad(d) { return (d * Math.PI) / 180; }
  function deg(r) { return (r * 180) / Math.PI; }

  // İki nokta arası metre. Noktalar [enlem, boylam]
  function haversine(a, b) {
    var dLat = rad(b[0] - a[0]);
    var dLng = rad(b[1] - a[1]);
    var s =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  // a noktasından b noktasına yön (0-360 derece, 0 = kuzey)
  function bearing(a, b) {
    var p1 = rad(a[0]), p2 = rad(b[0]), dl = rad(b[1] - a[1]);
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }

  // Rota çizgisini hazırlar: noktalar + her noktaya kadar toplam mesafe
  function buildRoute(pts) {
    var cum = [0];
    for (var i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
    }
    return { pts: pts, cum: cum, total: cum[cum.length - 1] };
  }

  // Konumun rota üzerindeki karşılığını bulur.
  // along: rotanın başından kaç metre ilerlendi, dist: rotadan kaç metre uzaktasın
  function project(route, p) {
    var best = { along: 0, dist: Infinity, idx: 0 };
    var mLat = 111320;
    var mLng = 111320 * Math.cos(rad(p[0]));
    for (var i = 0; i < route.pts.length - 1; i++) {
      var a = route.pts[i], b = route.pts[i + 1];
      var ax = (a[1] - p[1]) * mLng, ay = (a[0] - p[0]) * mLat;
      var bx = (b[1] - p[1]) * mLng, by = (b[0] - p[0]) * mLat;
      var dx = bx - ax, dy = by - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
      if (t < 0) t = 0;
      if (t > 1) t = 1;
      var cx = ax + t * dx, cy = ay + t * dy;
      var d = Math.sqrt(cx * cx + cy * cy);
      if (d < best.dist) {
        best = { along: route.cum[i] + t * (route.cum[i + 1] - route.cum[i]), dist: d, idx: i };
      }
    }
    return best;
  }

  // Her adımın rota üzerinde kaçıncı metrede başladığını hesaplar
  function stepStarts(steps) {
    var out = [], c = 0;
    for (var i = 0; i < steps.length; i++) {
      out.push(c);
      c += steps[i].distance || 0;
    }
    return out;
  }

  // Bir sonraki dönüş/manevra
  function nextStep(steps, starts, along) {
    for (var i = 1; i < steps.length; i++) {
      if (starts[i] > along + 8) {
        return { step: steps[i], dist: starts[i] - along, index: i };
      }
    }
    return null;
  }

  var ANGLES = {
    "uturn": 180, "sharp right": 135, "right": 90, "slight right": 45,
    "straight": 0, "slight left": -45, "left": -90, "sharp left": -135
  };
  var WORDS = {
    "uturn": "U dönüşü yap", "sharp right": "Keskin sağa dön", "right": "Sağa dön",
    "slight right": "Hafif sağa dön", "straight": "Düz devam et",
    "slight left": "Hafif sola dön", "left": "Sola dön", "sharp left": "Keskin sola dön"
  };

  // OSRM manevrasını Türkçe metne ve ok açısına çevirir
  function maneuverInfo(step) {
    var m = (step && step.maneuver) || {};
    var type = m.type;
    var mod = m.modifier || "straight";
    var angle = ANGLES[mod];
    if (angle === undefined) angle = 0;
    var text = WORDS[mod] || "Devam et";
    var isLeft = mod.indexOf("left") >= 0;
    var isRight = mod.indexOf("right") >= 0;

    if (type === "arrive") {
      text = "Varış noktası"; angle = 0;
    } else if (type === "depart") {
      text = "Yola çık"; angle = 0;
    } else if (type === "roundabout" || type === "rotary" || type === "roundabout turn") {
      text = m.exit ? "Kavşakta " + m.exit + ". çıkıştan çık" : "Kavşağa gir";
    } else if (type === "merge") {
      text = "Yola katıl";
    } else if (type === "fork") {
      text = isLeft ? "Çatalda sola gir" : isRight ? "Çatalda sağa gir" : "Çatalda devam et";
    } else if (type === "end of road") {
      text = "Yol sonunda " + (isLeft ? "sola" : "sağa") + " dön";
    } else if (type === "on ramp") {
      text = "Bağlantı yoluna gir";
    } else if (type === "off ramp") {
      text = "Çıkışa gir";
    } else if ((type === "new name" || type === "continue") && mod === "straight") {
      text = "Düz devam et";
    }
    return { text: text, angle: angle, name: (step && step.name) || "" };
  }

  function formatDist(m) {
    if (m < 1000) {
      var r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50;
      return r + " m";
    }
    return (m / 1000).toFixed(1).replace(".", ",") + " km";
  }

  function formatDuration(s) {
    var min = Math.max(1, Math.round(s / 60));
    if (min < 60) return min + " dk";
    var h = Math.floor(min / 60);
    var rest = min % 60;
    return h + " sa" + (rest ? " " + rest + " dk" : "");
  }

  // Photon arama sonucunu okunur başlık + alt satıra çevirir
  function placeLabel(props) {
    props = props || {};
    var title = props.name;
    if (!title && props.street) {
      title = props.street + (props.housenumber ? " " + props.housenumber : "");
    }
    if (!title) title = props.city || props.county || props.state || "Konum";
    var parts = [];
    if (props.name && props.street) {
      parts.push(props.street + (props.housenumber ? " " + props.housenumber : ""));
    }
    [props.district, props.city || props.county, props.state].forEach(function (x) {
      if (x && x !== title && parts.indexOf(x) < 0) parts.push(x);
    });
    return { title: title, sub: parts.join(", ") };
  }

  function lerpAngle(a, b, k) {
    var d = ((b - a + 540) % 360) - 180;
    return (a + d * k + 360) % 360;
  }

  var api = {
    haversine: haversine, bearing: bearing, buildRoute: buildRoute, project: project,
    stepStarts: stepStarts, nextStep: nextStep, maneuverInfo: maneuverInfo,
    formatDist: formatDist, formatDuration: formatDuration, placeLabel: placeLabel,
    lerpAngle: lerpAngle
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Geo = api;
})(typeof window !== "undefined" ? window : this);
