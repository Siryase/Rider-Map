// RIDER MAP - çalışma mantığı (1. aşama: harita + konum)

// 1) Haritayı İstanbul üzerinde aç
const map = L.map("map", {
  center: [41.0082, 28.9784], // İstanbul
  zoom: 12,
  zoomControl: false
});

// 2) İki harita katmanı (ikisi de OpenStreetMap verisi kullanır)
const katmanlar = {
  Standart: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap"
  }),
  Arazi: L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "© OpenStreetMap, © OpenTopoMap"
  })
};

let aktifKatman = "Standart";
katmanlar[aktifKatman].addTo(map);

const layerBtn = document.getElementById("layerBtn");
layerBtn.addEventListener("click", () => {
  map.removeLayer(katmanlar[aktifKatman]);
  aktifKatman = aktifKatman === "Standart" ? "Arazi" : "Standart";
  katmanlar[aktifKatman].addTo(map);
  layerBtn.textContent = aktifKatman;
});

// 3) Konumumu göster
const locateBtn = document.getElementById("locateBtn");
const locateText = document.getElementById("locateText");
const statusText = document.getElementById("statusText");

let benimIsaretim = null;
let dogrulukDairesi = null;
let ilkKonum = true;

const meIcon = L.divIcon({
  className: "",
  html: '<div class="me-marker"></div>',
  iconSize: [22, 22],
  iconAnchor: [11, 11]
});

function konumGuncelle(pos) {
  const lat = pos.coords.latitude;
  const lng = pos.coords.longitude;
  const dogruluk = pos.coords.accuracy;

  if (!benimIsaretim) {
    benimIsaretim = L.marker([lat, lng], { icon: meIcon }).addTo(map);
    dogrulukDairesi = L.circle([lat, lng], {
      radius: dogruluk,
      color: "#9b5cff",
      weight: 1,
      fillColor: "#9b5cff",
      fillOpacity: 0.12
    }).addTo(map);
  } else {
    benimIsaretim.setLatLng([lat, lng]);
    dogrulukDairesi.setLatLng([lat, lng]).setRadius(dogruluk);
  }

  if (ilkKonum) {
    map.setView([lat, lng], 16);
    ilkKonum = false;
  }

  locateText.textContent = "Konum açık";
  statusText.textContent = "Doğruluk: ±" + Math.round(dogruluk) + " m";
}

function konumHatasi(err) {
  locateText.textContent = "Konumum";
  if (err.code === 1) {
    statusText.textContent = "Konum izni verilmedi";
  } else {
    statusText.textContent = "Konum alınamadı";
  }
}

let izleyici = null;

locateBtn.addEventListener("click", () => {
  if (!navigator.geolocation) {
    statusText.textContent = "Bu cihaz konumu desteklemiyor";
    return;
  }

  // Zaten açıksa: haritayı konuma geri getir
  if (izleyici !== null && benimIsaretim) {
    map.setView(benimIsaretim.getLatLng(), 16);
    return;
  }

  locateText.textContent = "Aranıyor...";
  statusText.textContent = "Konum bekleniyor";
  izleyici = navigator.geolocation.watchPosition(konumGuncelle, konumHatasi, {
    enableHighAccuracy: true,
    maximumAge: 2000,
    timeout: 15000
  });
});
