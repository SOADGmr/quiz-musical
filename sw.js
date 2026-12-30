// Service worker do Quiz Musical.
//
// Responsabilidade única: manter a interface do aplicativo disponível
// offline. Somente os arquivos da interface (HTML, CSS, JavaScript,
// manifesto e ícones) são armazenados em cache. Trechos de áudio e
// respostas de APIs de música nunca são armazenados.

var CACHE_NAME = "quiz-musical-interface-v4";

var INTERFACE_FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./config.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(INTERFACE_FILES);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE_NAME) {
          return caches.delete(key);
        }
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("fetch", function (event) {
  var request = event.request;

  // Apenas requisições GET da própria origem são tratadas. Qualquer
  // requisição externa (Spotify, iTunes, áudio) segue direto para a rede.
  if (request.method !== "GET") {
    return;
  }
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Navegação: rede primeiro, com a interface em cache como alternativa
  // quando não houver conexão.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(function () {
        return caches.match("./index.html");
      })
    );
    return;
  }

  // Arquivos da interface: cache primeiro, atualizando em segundo plano.
  event.respondWith(
    caches.match(request).then(function (cached) {
      var network = fetch(request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(request, copy);
          });
        }
        return response;
      }).catch(function () {
        return cached;
      });
      return cached || network;
    })
  );
});
