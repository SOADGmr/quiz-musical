"use strict";

/* Quiz Musical — aplicativo web progressivo.
   As perguntas são geradas a partir da fonte escolhida pelo jogador:
   playlists e artistas mais ouvidos do Spotify, ou um artista buscado
   manualmente. Nenhum catálogo de músicas é embutido no aplicativo. */

var CONFIG = window.QUIZ_CONFIG || {};
var BASE_POINTS = 100;
var SPEED_WINDOW_SECONDS = 60;
var ROUND_TIME_LIMIT_SECONDS = 60;
var SPEED_BONUS_MAX = 40;
var PREVIEW_CACHE_KEY = "quiz-musical-preview-cache-v1";
var SPOTIFY_TOKEN_KEY = "quiz-musical-spotify-token";
var SPOTIFY_SCOPES = "playlist-read-private playlist-read-collaborative user-top-read user-library-read";

var MODES = [
  {
    id: "track-audio",
    label: "Nome da música, ouvindo o trecho",
    description: "Ouça o trecho e identifique o nome da música.",
    answerField: "title",
    needsAudio: true
  },
  {
    id: "album-audio",
    label: "Nome do álbum, ouvindo o trecho",
    description: "Ouça o trecho e identifique o nome do álbum.",
    answerField: "album",
    needsAudio: true
  },
  {
    id: "album-cover",
    label: "Nome do álbum, pela capa",
    description: "Observe a capa com desfoque e identifique o nome do álbum. Comprar dicas reduz o desfoque.",
    answerField: "album",
    needsAudio: false
  },
  {
    id: "artist-audio",
    label: "Nome do artista, ouvindo o trecho",
    description: "Ouça o trecho e identifique o artista responsável.",
    answerField: "artist",
    needsAudio: true
  },
  {
    id: "audio-choice",
    label: "Qual trecho corresponde à música indicada",
    description: "O nome da música é apresentado e quatro trechos são oferecidos para audição. Selecione o trecho correspondente.",
    answerField: "title",
    needsAudio: true
  }
];

var state = {
  source: null,
  spotifyToken: null,
  spotifyTokenExpiresAt: 0,
  game: null,
  installPrompt: null,
  lastPreparationNote: ""
};

function $(id) {
  return document.getElementById(id);
}

function showView(name) {
  ["home", "config", "game", "result"].forEach(function (view) {
    $("view-" + view).hidden = view !== name;
  });
  window.scrollTo(0, 0);
}

function showLoading(title, detail) {
  $("loading-title").textContent = title;
  $("loading-detail").textContent = detail || "";
  $("loading-overlay").hidden = false;
  document.body.classList.add("is-loading");
}
function updateLoading(detail) {
  $("loading-detail").textContent = detail || "";
}
function hideLoading() {
  $("loading-overlay").hidden = true;
  document.body.classList.remove("is-loading");
}

function setStatus(id, message) {
  $(id).textContent = message || "";
}

function shuffle(items) {
  var copy = items.slice();
  for (var i = copy.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var temp = copy[i];
    copy[i] = copy[j];
    copy[j] = temp;
  }
  return copy;
}

function sample(items, count) {
  return shuffle(items).slice(0, count);
}

/* ---------- Normalização e semelhança de textos ---------- */

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTitleForMatch(value) {
  return normalizeText(String(value || "").replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  var previous = [];
  var current = [];
  var i, j;
  for (j = 0; j <= b.length; j++) previous[j] = j;
  for (i = 1; i <= a.length; i++) {
    current[0] = i;
    for (j = 1; j <= b.length; j++) {
      var cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    var swap = previous;
    previous = current;
    current = swap;
  }
  return previous[b.length];
}

function textSimilarity(a, b) {
  var left = normalizeText(a);
  var right = normalizeText(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  var ratio = 1 - levenshtein(left, right) / Math.max(left.length, right.length);
  return Math.max(0, ratio);
}

function multisetOverlapScore(leftItems, rightItems) {
  if (!leftItems.length || !rightItems.length) return 0;
  var counts = {};
  rightItems.forEach(function (item) {
    counts[item] = (counts[item] || 0) + 1;
  });
  var matches = 0;
  leftItems.forEach(function (item) {
    if (counts[item] > 0) {
      matches++;
      counts[item]--;
    }
  });
  return (2 * matches) / (leftItems.length + rightItems.length);
}

var STOPWORDS = {
  o: 1, a: 1, os: 1, as: 1, de: 1, do: 1, da: 1, dos: 1, das: 1,
  que: 1, e: 1, um: 1, uma: 1, uns: 1, umas: 1, em: 1, no: 1, na: 1,
  nos: 1, nas: 1, por: 1, pelo: 1, pela: 1, pelos: 1, pelas: 1,
  para: 1, com: 1, sem: 1, se: 1, ao: 1, aos: 1, the: 1, and: 1,
  of: 1, to: 1, in: 1, on: 1, for: 1, with: 1
};

/* Nível médio: quatro verificações de 0 a 10, somando de 0 a 40.
   A soma é convertida em porcentagem da pontuação base. */
function scoreMediumAnswer(guess, answer) {
  var guessNorm = normalizeText(guess);
  var answerNorm = normalizeText(answer);

  // 1) Quantidade de cada letra, sem caracteres especiais.
  var guessLetters = guessNorm.replace(/\s/g, "").split("");
  var answerLetters = answerNorm.replace(/\s/g, "").split("");
  var level1 = multisetOverlapScore(guessLetters, answerLetters) * 10;

  // 2) Palavras iguais.
  var guessWords = guessNorm ? guessNorm.split(" ") : [];
  var answerWords = answerNorm ? answerNorm.split(" ") : [];
  var level2 = multisetOverlapScore(guessWords, answerWords) * 10;

  // 3) Ordem e semelhança de digitação.
  var level3 = textSimilarity(guessNorm, answerNorm) * 10;

  // 4) Palavras-chave, ignorando palavras de ligação.
  var guessKeywords = guessWords.filter(function (word) { return !STOPWORDS[word]; });
  var answerKeywords = answerWords.filter(function (word) { return !STOPWORDS[word]; });
  if (!answerKeywords.length) answerKeywords = answerWords;
  if (!guessKeywords.length) guessKeywords = guessWords;
  var level4 = multisetOverlapScore(guessKeywords, answerKeywords) * 10;

  var levels = [level1, level2, level3, level4];
  var total = levels.reduce(function (sum, value) { return sum + value; }, 0);

  // Porteira do erro grave: letras parecidas não salvam uma resposta
  // cujas palavras, ordem e palavras-chave estejam distantes.
  var gated = (level2 + level3 + level4) / 3 < 2.5;
  if (gated) total = 0;

  return {
    levels: levels,
    total: total,
    factor: total / 40,
    gated: gated
  };
}

function distinctValues(tracks, field) {
  var seen = {};
  var values = [];
  tracks.forEach(function (track) {
    var value = track[field];
    var key = normalizeText(value);
    if (value && key && !seen[key]) {
      seen[key] = true;
      values.push(value);
    }
  });
  return values;
}

function formatSeconds(totalSeconds) {
  var seconds = Math.max(0, Math.floor(totalSeconds));
  var minutes = Math.floor(seconds / 60);
  var rest = seconds % 60;
  return minutes + ":" + (rest < 10 ? "0" : "") + rest;
}

/* ---------- Fonte manual: busca de artista (iTunes Search) ---------- */

function itunesUrl(path, params) {
  var query = new URLSearchParams(params);
  return "https://itunes.apple.com/" + path + "?" + query.toString();
}

var jsonpCounter = 0;
function itunesFetch(url) {
  return fetchJson(url).catch(function () {
    // Alguns navegadores, em especial o Safari, bloqueiam a leitura
    // direta da resposta do catálogo. A alternativa oficial é JSONP.
    return new Promise(function (resolve, reject) {
      var callbackName = "quizMusicalJsonp" + (++jsonpCounter);
      var script = document.createElement("script");
      var timer = setTimeout(function () { cleanup(); reject(new Error("Tempo esgotado.")); }, 15000);
      function cleanup() {
        clearTimeout(timer);
        delete window[callbackName];
        if (script.parentNode) script.parentNode.removeChild(script);
      }
      window[callbackName] = function (data) { cleanup(); resolve(data); };
      script.onerror = function () { cleanup(); reject(new Error("Falha na solicitação.")); };
      script.src = url + (url.indexOf("?") === -1 ? "?" : "&") + "callback=" + callbackName;
      document.head.appendChild(script);
    });
  });
}

function fetchJson(url, options) {
  return fetch(url, options).then(function (response) {
    if (!response.ok) {
      throw new Error("A solicitação retornou o código " + response.status + ".");
    }
    return response.json();
  });
}

function upgradeArtwork(url) {
  if (!url) return "";
  return url.replace(/\/\d+x\d+bb\./, "/600x600bb.");
}

function normalizeItunesTrack(item) {
  return {
    title: item.trackName || "",
    artist: item.artistName || "",
    album: item.collectionName || "",
    year: item.releaseDate ? String(item.releaseDate).slice(0, 4) : "",
    cover: upgradeArtwork(item.artworkUrl100 || item.artworkUrl60 || ""),
    previewUrl: item.previewUrl || "",
    sourceId: "itunes-" + (item.trackId || ""),
    url: item.trackViewUrl || ""
  };
}

function searchArtists(name) {
  return itunesFetch(itunesUrl("search", {
    term: name,
    media: "music",
    entity: "musicArtist",
    country: "BR",
    limit: "12"
  })).then(function (data) {
    return (data.results || []).filter(function (item) {
      return item.wrapperType === "artist" && item.artistId;
    });
  });
}

function loadArtistTracks(artist) {
  return itunesFetch(itunesUrl("lookup", {
    id: String(artist.artistId),
    entity: "song",
    limit: "200",
    country: "BR"
  })).then(function (data) {
    var seen = {};
    var tracks = [];
    (data.results || []).forEach(function (item) {
      if (item.wrapperType !== "track" || !item.previewUrl) return;
      var track = normalizeItunesTrack(item);
      var key = normalizeText(track.title) + "|" + normalizeText(track.album);
      if (!track.title || seen[key]) return;
      seen[key] = true;
      tracks.push(track);
    });
    return tracks;
  });
}

/* ---------- Casamento de preview para faixas do Spotify ---------- */

function readPreviewCache() {
  try {
    return JSON.parse(localStorage.getItem(PREVIEW_CACHE_KEY) || "{}");
  } catch (error) {
    return {};
  }
}

function writePreviewCache(cache) {
  try {
    localStorage.setItem(PREVIEW_CACHE_KEY, JSON.stringify(cache));
  } catch (error) {
    /* Cache indisponível: o jogo continua sem ele. */
  }
}

function matchPreview(track) {
  var cache = readPreviewCache();
  var key = normalizeText(track.title) + "|" + normalizeText(track.artist);
  var cached = cache[key];
  var thirtyDays = 30 * 24 * 60 * 60 * 1000;
  if (cached && Date.now() - cached.checkedAt < thirtyDays) {
    return Promise.resolve(cached.previewUrl || "");
  }

  return itunesFetch(itunesUrl("search", {
    term: track.title + " " + track.artist,
    media: "music",
    entity: "song",
    country: "BR",
    limit: "6"
  })).then(function (data) {
    var best = null;
    var bestScore = 0;
    (data.results || []).forEach(function (item) {
      if (!item.previewUrl) return;
      var titleScore = textSimilarity(cleanTitleForMatch(track.title), cleanTitleForMatch(item.trackName));
      var artistScore = Math.max(
        textSimilarity(track.artist, item.artistName),
        multisetOverlapScore(
          normalizeText(track.artist).split(" "),
          normalizeText(item.artistName).split(" ")
        )
      );
      var accepted = (titleScore >= 0.75 && artistScore >= 0.5) || titleScore >= 0.95;
      var score = titleScore * 0.7 + artistScore * 0.3;
      if (accepted && score > bestScore) {
        bestScore = score;
        best = item;
      }
    });

    var previewUrl = best ? best.previewUrl : "";
    cache[key] = { previewUrl: previewUrl, checkedAt: Date.now() };
    writePreviewCache(cache);

    if (best) {
      if (!track.cover) track.cover = upgradeArtwork(best.artworkUrl100 || "");
      if (!track.url) track.url = best.trackViewUrl || "";
    }
    return previewUrl;
  }).catch(function () {
    return "";
  });
}

/* ---------- Spotify: autorização (Authorization Code com PKCE) ---------- */

function spotifyConfigured() {
  return Boolean(CONFIG.spotifyClientId);
}

function redirectUri() {
  return window.location.origin + window.location.pathname;
}

function randomString(length) {
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  var values = new Uint8Array(length);
  window.crypto.getRandomValues(values);
  var result = "";
  for (var i = 0; i < length; i++) {
    result += alphabet[values[i] % alphabet.length];
  }
  return result;
}

function sha256Base64Url(text) {
  var data = new TextEncoder().encode(text);
  return window.crypto.subtle.digest("SHA-256", data).then(function (hash) {
    var bytes = new Uint8Array(hash);
    var binary = "";
    bytes.forEach(function (byte) { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  });
}

function connectSpotify() {
  if (!spotifyConfigured()) {
    setStatus("spotify-status",
      "A integração com o Spotify aguarda configuração: é necessário registrar o aplicativo no Spotify for Developers e informar o Client ID no arquivo de configuração. Enquanto isso, utilize a busca manual de artista abaixo.");
    return;
  }
  var verifier = randomString(64);
  var oauthState = randomString(24);
  sessionStorage.setItem("quiz-musical-pkce-verifier", verifier);
  sessionStorage.setItem("quiz-musical-pkce-state", oauthState);

  sha256Base64Url(verifier).then(function (challenge) {
    var params = new URLSearchParams({
      client_id: CONFIG.spotifyClientId,
      response_type: "code",
      redirect_uri: redirectUri(),
      scope: SPOTIFY_SCOPES,
      code_challenge_method: "S256",
      code_challenge: challenge,
      state: oauthState
    });
    window.location.href = "https://accounts.spotify.com/authorize?" + params.toString();
  });
}

function storeSpotifyToken(token, expiresInSeconds) {
  state.spotifyToken = token;
  state.spotifyTokenExpiresAt = Date.now() + expiresInSeconds * 1000;
  sessionStorage.setItem(SPOTIFY_TOKEN_KEY, JSON.stringify({
    token: token,
    expiresAt: state.spotifyTokenExpiresAt
  }));
}

function restoreSpotifyToken() {
  try {
    var saved = JSON.parse(sessionStorage.getItem(SPOTIFY_TOKEN_KEY) || "null");
    if (saved && saved.token && saved.expiresAt > Date.now()) {
      state.spotifyToken = saved.token;
      state.spotifyTokenExpiresAt = saved.expiresAt;
      return true;
    }
  } catch (error) {
    /* Sessão sem token válido. */
  }
  return false;
}

function disconnectSpotify() {
  state.spotifyToken = null;
  state.spotifyTokenExpiresAt = 0;
  sessionStorage.removeItem(SPOTIFY_TOKEN_KEY);
  $("spotify-library").hidden = true;
  $("spotify-connect").hidden = false;
  $("spotify-disconnect").hidden = true;
  setStatus("spotify-status", "Conta do Spotify desconectada nesta sessão.");
}

function handleSpotifyRedirect() {
  var params = new URLSearchParams(window.location.search);
  var code = params.get("code");
  var returnedState = params.get("state");
  var error = params.get("error");
  if (!code && !error) return Promise.resolve(false);

  window.history.replaceState({}, document.title, window.location.pathname);

  if (error) {
    setStatus("spotify-status", "A autorização no Spotify não foi concluída. Nenhum dado foi acessado.");
    return Promise.resolve(false);
  }
  if (!returnedState || returnedState !== sessionStorage.getItem("quiz-musical-pkce-state")) {
    setStatus("spotify-status", "A resposta de autorização não pôde ser validada. Tente conectar novamente.");
    return Promise.resolve(false);
  }
  var verifier = sessionStorage.getItem("quiz-musical-pkce-verifier");
  sessionStorage.removeItem("quiz-musical-pkce-verifier");
  sessionStorage.removeItem("quiz-musical-pkce-state");

  var body = new URLSearchParams({
    grant_type: "authorization_code",
    code: code,
    redirect_uri: redirectUri(),
    client_id: CONFIG.spotifyClientId,
    code_verifier: verifier || ""
  });

  return fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  }).then(function (response) {
    if (!response.ok) throw new Error("token");
    return response.json();
  }).then(function (data) {
    storeSpotifyToken(data.access_token, data.expires_in || 3600);
    return true;
  }).catch(function () {
    setStatus("spotify-status", "Não foi possível concluir a conexão com o Spotify. Tente novamente.");
    return false;
  });
}

function spotifyApi(path, attempt) {
  attempt = attempt || 0;
  if (!state.spotifyToken || Date.now() > state.spotifyTokenExpiresAt) {
    disconnectSpotify();
    return Promise.reject(new Error("Sessão do Spotify expirada. Conecte novamente."));
  }
  return fetch("https://api.spotify.com/v1" + path, {
    headers: { Authorization: "Bearer " + state.spotifyToken }
  }).then(function (response) {
    if (response.status === 401) {
      disconnectSpotify();
      throw new Error("Sessão do Spotify expirada. Conecte novamente.");
    }
    if (!response.ok) {
      var transient = [429, 500, 502, 503, 504].indexOf(response.status) !== -1;
      if (transient && attempt < 3) {
        var retryAfter = parseInt(response.headers.get("Retry-After"), 10);
        var delay = isNaN(retryAfter) ? 1200 * (attempt + 1) : Math.min(retryAfter * 1000, 8000);
        return new Promise(function (resolve) { setTimeout(resolve, delay); })
          .then(function () { return spotifyApi(path, attempt + 1); });
      }
      throw new Error(transient
        ? "O Spotify está temporariamente indisponível. Aguarde alguns instantes e tente novamente."
        : "O Spotify retornou o código " + response.status + ".");
    }
    return response.json();
  });
}

function normalizeSpotifyTrack(item) {
  if (!item || !item.name || !item.artists || !item.artists.length) return null;
  var album = item.album || {};
  var images = album.images || [];
  return {
    title: item.name,
    artist: item.artists[0].name || "",
    album: album.name || "",
    year: album.release_date ? String(album.release_date).slice(0, 4) : "",
    cover: images.length ? images[0].url : "",
    previewUrl: item.preview_url || "",
    sourceId: "spotify-" + (item.id || ""),
    url: item.external_urls ? (item.external_urls.spotify || "") : ""
  };
}

function normalizeSpotifyTracks(items) {
  var seen = {};
  var tracks = [];
  items.forEach(function (item) {
    var track = normalizeSpotifyTrack(item);
    if (!track) return;
    var key = normalizeText(track.title) + "|" + normalizeText(track.artist) + "|" + normalizeText(track.album);
    if (seen[key]) return;
    seen[key] = true;
    tracks.push(track);
  });
  return tracks;
}

function loadAllPages(firstPath, maxItems) {
  var collected = [];
  function next(path) {
    return spotifyApi(path).then(function (data) {
      collected = collected.concat(data.items || []);
      if (data.next && collected.length < maxItems) {
        var url = new URL(data.next);
        return next(url.pathname.replace("/v1", "") + url.search);
      }
      return collected.slice(0, maxItems);
    });
  }
  return next(firstPath);
}

function renderSourceButton(listElement, title, meta, onSelect) {
  var li = document.createElement("li");
  var button = document.createElement("button");
  button.type = "button";
  button.className = "source-item";
  var titleSpan = document.createElement("span");
  titleSpan.textContent = title;
  var metaSpan = document.createElement("span");
  metaSpan.className = "source-meta";
  metaSpan.textContent = meta || "";
  button.appendChild(titleSpan);
  button.appendChild(metaSpan);
  button.addEventListener("click", onSelect);
  li.appendChild(button);
  listElement.appendChild(li);
  return button;
}

function loadSpotifyLibrary() {
  $("spotify-connect").hidden = true;
  $("spotify-disconnect").hidden = false;
  setStatus("spotify-status", "Conta conectada. Carregando suas playlists e os artistas mais ouvidos.");

  var playlistsPromise = loadAllPages("/me/playlists?limit=50", 200).then(function (playlists) {
    var list = $("playlist-list");
    list.innerHTML = "";
    if (!playlists.length) {
      var li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Nenhuma playlist foi encontrada nesta conta.";
      list.appendChild(li);
      return;
    }
    playlists.slice().sort(function (a, b) {
      var totalA = a.items && typeof a.items.total === "number" ? a.items.total : (a.tracks ? a.tracks.total : 0);
      var totalB = b.items && typeof b.items.total === "number" ? b.items.total : (b.tracks ? b.tracks.total : 0);
      return totalB - totalA;
    }).forEach(function (playlist) {
      var total = playlist.items && typeof playlist.items.total === "number" ? playlist.items.total
        : (playlist.tracks ? playlist.tracks.total : 0);
      renderSourceButton(list, playlist.name, total + " faixas", function () {
        selectSpotifyPlaylist(playlist);
      });
    });
  });

  var topArtistsPromise = spotifyApi("/me/top/artists?time_range=medium_term&limit=20").then(function (data) {
    var list = $("top-artists-list");
    list.innerHTML = "";
    var artists = data.items || [];
    if (!artists.length) {
      var li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Ainda não há histórico suficiente de audição nesta conta.";
      list.appendChild(li);
      return;
    }
    artists.forEach(function (artist) {
      var genre = artist.genres && artist.genres.length ? artist.genres[0] : "";
      renderSourceButton(list, artist.name, genre, function () {
        selectSpotifyArtist(artist);
      });
    });
  });

  return Promise.allSettled([playlistsPromise, topArtistsPromise]).then(function (results) {
    var failures = results.filter(function (r) { return r.status === "rejected"; });
    if (failures.length === results.length) {
      setStatus("spotify-status", "Não foi possível carregar os dados do Spotify. " + failures[0].reason.message);
      return;
    }
    $("spotify-library").hidden = false;
    setStatus("spotify-status", failures.length
      ? "Conta conectada, mas parte dos dados não pôde ser carregada agora. Selecione uma das opções disponíveis ou tente novamente."
      : "Conta conectada. Selecione uma playlist, um artista mais ouvido ou as faixas mais ouvidas.");
  });
}

function selectSpotifyPlaylist(playlist) {
  showLoading("Carregando a playlist", playlist.name);
  loadAllPages("/playlists/" + encodeURIComponent(playlist.id) + "/items?limit=100", 500)
    .catch(function () {
      return loadAllPages("/playlists/" + encodeURIComponent(playlist.id) + "/tracks?limit=100", 500);
    })
    .then(function (items) {
      var rawTracks = items.map(function (entry) {
        return entry ? (entry.item || entry.track) : null;
      }).filter(Boolean);
      var tracks = normalizeSpotifyTracks(rawTracks);
      if (!tracks.length) {
        hideLoading();
        setStatus("spotify-status", "A playlist selecionada não possui faixas utilizáveis.");
        return;
      }
      hideLoading();
      setSource({
        kind: "spotify-playlist",
        label: "Playlist: " + playlist.name,
        singleArtist: distinctValues(tracks, "artist").length <= 1,
        tracks: tracks
      });
    })
    .catch(function (error) {
      hideLoading();
      setStatus("spotify-status", "Não foi possível carregar a playlist. " + error.message);
    });
}

function selectSpotifyArtist(artist) {
  showLoading("Carregando o artista", artist.name);
  var query = encodeURIComponent('artist:"' + artist.name + '"');
  spotifyApi("/search?q=" + query + "&type=track&market=BR&limit=50")
    .then(function (data) {
      var items = data.tracks && data.tracks.items ? data.tracks.items : [];
      var tracks = normalizeSpotifyTracks(items).filter(function (track) {
        return normalizeText(track.artist) === normalizeText(artist.name);
      });
      if (!tracks.length) {
        hideLoading();
        setStatus("spotify-status", "Não foram encontradas faixas utilizáveis para este artista.");
        return;
      }
      hideLoading();
      setSource({
        kind: "spotify-artist",
        label: "Artista mais ouvido: " + artist.name,
        singleArtist: true,
        tracks: tracks
      });
    })
    .catch(function (error) {
      hideLoading();
      setStatus("spotify-status", "Não foi possível carregar as faixas do artista. " + error.message);
    });
}

function selectSpotifyTopTracks() {
  showLoading("Carregando suas músicas", "Faixas mais ouvidas");
  spotifyApi("/me/top/tracks?time_range=medium_term&limit=50")
    .then(function (data) {
      var tracks = normalizeSpotifyTracks(data.items || []);
      if (!tracks.length) {
        hideLoading();
        setStatus("spotify-status", "Ainda não há histórico suficiente de audição nesta conta.");
        return;
      }
      hideLoading();
      setSource({
        kind: "spotify-top-tracks",
        label: "Minhas faixas mais ouvidas",
        singleArtist: distinctValues(tracks, "artist").length <= 1,
        tracks: tracks
      });
    })
    .catch(function (error) {
      hideLoading();
      setStatus("spotify-status", "Não foi possível carregar as faixas mais ouvidas. " + error.message);
    });
}

/* ---------- Configuração da partida ---------- */

function modeAvailability(source) {
  var titles = distinctValues(source.tracks, "title").length;
  var albums = distinctValues(source.tracks, "album").length;
  var artists = distinctValues(source.tracks, "artist").length;
  var availability = {};

  availability["track-audio"] = titles >= 4
    ? { enabled: true, note: "" }
    : { enabled: false, note: "Indisponível: a fonte possui menos de quatro músicas distintas." };
  availability["album-audio"] = albums >= 4
    ? { enabled: true, note: "" }
    : { enabled: false, note: "Indisponível: a fonte possui menos de quatro álbuns distintos." };
  availability["album-cover"] = albums >= 4
    ? { enabled: true, note: "" }
    : { enabled: false, note: "Indisponível: a fonte possui menos de quatro álbuns distintos." };

  if (source.singleArtist || artists <= 1) {
    availability["artist-audio"] = {
      enabled: false,
      note: "Indisponível: a fonte selecionada contém um único artista, portanto a resposta seria sempre a mesma."
    };
  } else if (artists < 4) {
    availability["artist-audio"] = {
      enabled: false,
      note: "Indisponível: a fonte possui menos de quatro artistas distintos."
    };
  } else {
    availability["artist-audio"] = { enabled: true, note: "" };
  }

  availability["audio-choice"] = titles >= 4
    ? { enabled: true, note: "" }
    : { enabled: false, note: "Indisponível: a fonte possui menos de quatro músicas distintas." };

  return availability;
}

function setSource(source) {
  state.source = source;
  $("config-source-name").textContent = source.label;
  $("config-source-detail").textContent =
    source.tracks.length + " faixas, " +
    distinctValues(source.tracks, "album").length + " álbuns e " +
    distinctValues(source.tracks, "artist").length + " artistas identificados na fonte.";
  renderModeOptions();
  validateConfig();
  showView("config");
}

function renderModeOptions() {
  var container = $("mode-options");
  container.innerHTML = "";
  var availability = modeAvailability(state.source);

  MODES.forEach(function (mode) {
    var info = availability[mode.id];
    var wrapper = document.createElement("div");
    wrapper.className = "option" + (info.enabled ? "" : " is-disabled");

    var input = document.createElement("input");
    input.type = "checkbox";
    input.id = "mode-" + mode.id;
    input.value = mode.id;
    input.checked = info.enabled;
    input.disabled = !info.enabled;
    input.addEventListener("change", validateConfig);

    var label = document.createElement("label");
    label.htmlFor = input.id;
    var strong = document.createElement("strong");
    strong.textContent = mode.label;
    label.appendChild(strong);
    var description = document.createElement("span");
    description.className = "option-note";
    description.textContent = info.enabled ? mode.description : info.note;
    label.appendChild(description);

    wrapper.appendChild(input);
    wrapper.appendChild(label);
    container.appendChild(wrapper);
  });
}

function selectedModes() {
  return MODES.filter(function (mode) {
    var input = $("mode-" + mode.id);
    return input && input.checked && !input.disabled;
  });
}

function selectedRadioValue(name) {
  var input = document.querySelector('input[name="' + name + '"]:checked');
  return input ? input.value : "";
}

function validateConfig() {
  if (!state.source) return false;
  var modes = selectedModes();
  var rounds = parseInt(selectedRadioValue("rounds"), 10) || 10;
  var message = "";

  if (!modes.length) {
    message = "Selecione ao menos um tipo de pergunta para iniciar a partida.";
  } else if (rounds > state.source.tracks.length) {
    message = "A fonte selecionada possui " + state.source.tracks.length +
      " faixas, quantidade inferior às " + rounds + " rodadas solicitadas. Reduza o número de rodadas ou troque a fonte.";
  }

  setStatus("config-status", message);
  $("start-game").disabled = Boolean(message);
  return !message;
}

/* ---------- Preparação das faixas da partida ---------- */

function prepareTracks(source, roundsNeeded, onProgress) {
  var shuffled = shuffle(source.tracks);
  var seenTitles = {};
  var firstOccurrences = [];
  var repeats = [];
  shuffled.forEach(function (track) {
    var key = normalizeText(track.title);
    if (seenTitles[key]) {
      repeats.push(track);
    } else {
      seenTitles[key] = true;
      firstOccurrences.push(track);
    }
  });
  var candidates = firstOccurrences.concat(repeats);
  var maxAttempts = Math.min(candidates.length, Math.max(roundsNeeded * 3, roundsNeeded + 15));
  var selected = [];
  var unavailable = 0;
  var attempted = 0;

  function step(index) {
    if (selected.length >= roundsNeeded || index >= candidates.length || attempted >= maxAttempts) {
      return Promise.resolve({
        tracks: selected,
        unavailable: unavailable,
        attempted: attempted
      });
    }
    var track = candidates[index];
    attempted++;
    if (onProgress) onProgress(selected.length, roundsNeeded, attempted);

    var previewPromise = track.previewUrl
      ? Promise.resolve(track.previewUrl)
      : matchPreview(track);

    return previewPromise.then(function (previewUrl) {
      if (previewUrl) {
        track.previewUrl = previewUrl;
        selected.push(track);
      } else {
        unavailable++;
      }
      return step(index + 1);
    });
  }

  return step(0);
}

function buildModeSequence(modes, rounds) {
  var sequence = [];
  while (sequence.length < rounds) {
    sequence = sequence.concat(shuffle(modes));
  }
  return sequence.slice(0, rounds);
}

function startGame() {
  if (!validateConfig()) return;
  var modes = selectedModes();
  var difficulty = selectedRadioValue("difficulty") || "medium";
  var rounds = parseInt(selectedRadioValue("rounds"), 10) || 10;
  var source = state.source;

  $("start-game").disabled = true;
  showLoading("Preparando a partida", "Verificando os trechos de áudio disponíveis.");

  prepareTracks(source, rounds, function (ready, needed, attempted) {
    updateLoading(ready + " de " + needed + " trechos de áudio confirmados.");
  }).then(function (result) {
    hideLoading();
    $("start-game").disabled = false;
    if (result.tracks.length < rounds) {
      setStatus("config-status",
        "Foram localizados trechos de áudio para " + result.tracks.length + " de " + rounds +
        " rodadas. " + result.unavailable + " das " + result.attempted +
        " faixas verificadas não possuem preview correspondente e foram desconsideradas. " +
        "Reduza o número de rodadas ou selecione outra fonte.");
      return;
    }

    state.lastPreparationNote = "";

    var sequence = buildModeSequence(modes, rounds);
    state.game = {
      source: source,
      difficulty: difficulty,
      modes: modes,
      roundsTotal: rounds,
      rounds: result.tracks.map(function (track, index) {
        return { track: track, mode: sequence[index] };
      }),
      index: 0,
      score: 0,
      hits: 0,
      streak: 0,
      bestStreak: 0,
      current: null,
      timerInterval: null
    };

    showView("game");
    setStatus("game-status", state.lastPreparationNote);
    renderRound();
  }).catch(function () {
    $("start-game").disabled = false;
    setStatus("config-status", "Não foi possível preparar a partida. Verifique a conexão e tente novamente.");
  });
}

/* ---------- Rodadas ---------- */

function answerFieldLabel(field) {
  if (field === "title") return "nome da música";
  if (field === "album") return "nome do álbum";
  return "nome do artista";
}

function roundPrompt(round) {
  var mode = round.mode;
  if (mode.id === "track-audio") return "Ouça o trecho e identifique o nome da música.";
  if (mode.id === "album-audio") return "Ouça o trecho e identifique o nome do álbum.";
  if (mode.id === "album-cover") return "Observe a capa desfocada e identifique o nome do álbum.";
  if (mode.id === "artist-audio") return "Ouça o trecho e identifique o artista responsável.";
  return "Qual dos trechos corresponde à música indicada a seguir: " + round.track.title + "?";
}

function stopAudio() {
  var player = $("player");
  player.pause();
  player.removeAttribute("src");
  player.load();
  updateAudioToggle();
}

function renderRound() {
  var game = state.game;
  var round = game.rounds[game.index];
  var track = round.track;
  var mode = round.mode;

  game.current = {
    answered: false,
    hintCost: 0,
    usedHints: {},
    blur: mode.id === "album-cover" ? 26 : null,
    startedAt: null,
    playingOption: null
  };

  stopAudio();
  $("hud-round").textContent = "Rodada " + (game.index + 1) + "/" + game.roundsTotal;
  $("hud-score").textContent = game.score + " pontos";
  $("hud-timer").textContent = "1:00";
  $("skip-round").hidden = false;
  $("answer-form").hidden = false;
  $("progress-bar").style.width = (game.index / game.roundsTotal * 100) + "%";
  updateBonusBar(0);
  $("game-mode-label").textContent = mode.label;
  $("game-prompt").textContent = roundPrompt(round);
  $("reveal-panel").hidden = true;
  $("hints-revealed").innerHTML = "";
  setStatus("audio-state", "");

  // Capa: visível e desfocada apenas no modo pela capa. Nos demais
  // modos, permanece oculta até ser comprada como dica ou até a revelação.
  var figure = $("cover-figure");
  if (mode.id === "album-cover") {
    figure.hidden = false;
    $("cover-image").src = track.cover || "icons/icon-512.png";
    $("cover-caption").textContent = "";
    applyBlur();
  } else {
    figure.hidden = true;
  }

  // Controles de áudio conforme o modo.
  $("audio-controls").hidden = mode.id === "audio-choice" || mode.id === "album-cover";
  $("audio-options").hidden = mode.id !== "audio-choice";

  renderAnswerArea(round);
  renderHints(round);
  startTimerDisplay();

  if (mode.needsAudio && mode.id !== "audio-choice") {
    playPreview(track.previewUrl, null, true);
  }
  if (mode.id === "album-cover") {
    // Sem áudio neste modo: o cronômetro inicia com a exibição da capa.
    game.current.startedAt = Date.now();
  }
}

function renderAnswerArea(round) {
  var game = state.game;
  var mode = round.mode;
  var alternatives = $("alternatives");
  var form = $("answer-form");
  alternatives.innerHTML = "";
  $("answer-input").value = "";
  $("answer-input").disabled = false;

  if (mode.id === "audio-choice") {
    alternatives.hidden = true;
    form.hidden = true;
    renderAudioOptions(round);
    return;
  }
  $("audio-options").innerHTML = "";

  if (game.difficulty === "easy") {
    form.hidden = true;
    alternatives.hidden = false;
    var answer = round.track[mode.answerField];
    var others = distinctValues(game.source.tracks, mode.answerField).filter(function (value) {
      return normalizeText(value) !== normalizeText(answer);
    });
    var options = shuffle([answer].concat(sample(others, 3)));
    options.forEach(function (option) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "alternative";
      button.textContent = option;
      button.addEventListener("click", function () {
        submitAnswer(option);
      });
      alternatives.appendChild(button);
    });
  } else {
    alternatives.hidden = true;
    form.hidden = false;
    $("answer-label").textContent =
      "Sua resposta (" + answerFieldLabel(mode.answerField) + ")";
    $("answer-input").placeholder = "Digite o " + answerFieldLabel(mode.answerField);
    window.setTimeout(function () { $("answer-input").focus(); }, 50);
  }
}

function renderAudioOptions(round) {
  var game = state.game;
  var container = $("audio-options");
  container.innerHTML = "";

  var pool = game.rounds.map(function (item) { return item.track; })
    .concat(game.source.tracks.filter(function (track) { return track.previewUrl; }));
  var seen = {};
  var distractors = [];
  shuffle(pool).forEach(function (track) {
    var key = normalizeText(track.title);
    if (key === normalizeText(round.track.title) || seen[key] || !track.previewUrl) return;
    seen[key] = true;
    distractors.push(track);
  });

  var options = shuffle([round.track].concat(distractors.slice(0, 3)));
  var letters = ["A", "B", "C", "D"];

  options.forEach(function (track, index) {
    var letter = letters[index];
    var row = document.createElement("div");
    row.className = "audio-option";

    var letterSpan = document.createElement("span");
    letterSpan.className = "option-letter";
    letterSpan.textContent = letter;

    var playButton = document.createElement("button");
    playButton.type = "button";
    playButton.className = "btn btn-secondary";
    playButton.textContent = "Ouvir trecho " + letter;
    playButton.setAttribute("aria-label", "Ouvir o trecho da alternativa " + letter);
    playButton.dataset.optionPlay = letter;
    playButton.addEventListener("click", function () {
      toggleOptionPreview(track, letter);
    });

    var spacer = document.createElement("span");
    spacer.className = "spacer";

    var chooseButton = document.createElement("button");
    chooseButton.type = "button";
    chooseButton.className = "btn btn-primary";
    chooseButton.textContent = "Selecionar " + letter;
    chooseButton.dataset.optionChoose = letter;
    chooseButton.addEventListener("click", function () {
      submitAudioChoice(track);
    });

    row.appendChild(letterSpan);
    row.appendChild(playButton);
    row.appendChild(spacer);
    row.appendChild(chooseButton);
    container.appendChild(row);
  });
}

/* ---------- Áudio e cronômetro ---------- */

var PREVIEW_SECONDS = { easy: 16, medium: 10, hard: 6 };
var previewLimitTimer = null;

function playPreview(url, optionLetter, isAutoplay) {
  var player = $("player");
  if (previewLimitTimer) { window.clearInterval(previewLimitTimer); previewLimitTimer = null; }
  var limit = state.game ? (PREVIEW_SECONDS[state.game.difficulty] || 10) : 30;
  previewLimitTimer = window.setInterval(function () {
    var current = state.game && state.game.current;
    if (!current || current.answered) return;
    if (!player.paused && player.currentTime >= limit) {
      player.pause();
      player.currentTime = 0;
      updateAudioToggle();
    }
  }, 100);
  if (player.getAttribute("src") !== url) {
    player.src = url;
  }
  if (state.game && state.game.current) {
    state.game.current.playingOption = optionLetter;
  }
  var promise = player.play();
  if (promise && promise.catch) {
    promise.catch(function () {
      if (isAutoplay) {
        setStatus("audio-state", "Toque em Reproduzir para ouvir o trecho.");
      } else {
        setStatus("audio-state", "Não foi possível reproduzir o trecho. Verifique a conexão e tente novamente.");
      }
      updateAudioToggle();
    });
  }
}

function toggleOptionPreview(track, letter) {
  var player = $("player");
  var current = state.game.current;
  if (current.playingOption === letter && !player.paused && player.getAttribute("src") === track.previewUrl) {
    player.pause();
    return;
  }
  if (player.getAttribute("src") === track.previewUrl && player.ended) {
    player.currentTime = 0;
  }
  playPreview(track.previewUrl, letter, false);
}

function updateAudioToggle() {
  var player = $("player");
  var label = $("audio-toggle-label");
  var icon = $("audio-toggle-icon");
  if (!label || !icon) return;
  if (!player.paused && !player.ended) {
    label.textContent = "Pausar";
    icon.innerHTML = '<rect x="6" y="5" width="4" height="14" fill="currentColor"/><rect x="14" y="5" width="4" height="14" fill="currentColor"/>';
    $("audio-toggle").setAttribute("aria-label", "Pausar trecho de áudio");
  } else {
    label.textContent = player.ended ? "Ouvir novamente" : "Reproduzir";
    icon.innerHTML = '<path d="M8 5v14l11-7z" fill="currentColor"/>';
    $("audio-toggle").setAttribute("aria-label", "Reproduzir trecho de áudio");
  }

  var stage = $("vinyl-stage");
  if (stage) stage.classList.toggle("is-playing", !player.paused && !player.ended);

  var playingLetter = state.game && state.game.current && !player.paused
    ? state.game.current.playingOption
    : null;
  document.querySelectorAll("[data-option-play]").forEach(function (button) {
    var letter = button.dataset.optionPlay;
    button.textContent = letter === playingLetter
      ? "Pausar trecho " + letter
      : "Ouvir trecho " + letter;
  });
}

function updateBonusBar(elapsed) {
  var remaining = Math.max(0, 1 - elapsed / SPEED_WINDOW_SECONDS);
  var bar = $("bonus-bar");
  var value = $("bonus-value");
  if (!bar || !value) return;
  bar.style.width = (remaining * 100) + "%";
  bar.classList.toggle("is-low", remaining <= 0.25);
  value.textContent = "+" + Math.round(SPEED_BONUS_MAX * remaining);
}

function startTimerDisplay() {
  var game = state.game;
  if (game.timerInterval) window.clearInterval(game.timerInterval);
  game.timerInterval = window.setInterval(function () {
    if (!state.game || !state.game.current) return;
    var current = state.game.current;
    if (current.startedAt && !current.answered) {
      var elapsed = (Date.now() - current.startedAt) / 1000;
      $("hud-timer").textContent =
        formatSeconds(Math.max(0, ROUND_TIME_LIMIT_SECONDS - elapsed));
      updateBonusBar(elapsed);
      if (elapsed >= ROUND_TIME_LIMIT_SECONDS) {
        finishRound({ factor: 0, isHit: false, mediumDetail: null, guessText: null, timeout: true });
      }
    }
  }, 100);
}

function elapsedSeconds() {
  var current = state.game.current;
  if (!current.startedAt) return null;
  return (Date.now() - current.startedAt) / 1000;
}

/* ---------- Dicas ---------- */

function applyBlur() {
  var current = state.game.current;
  var image = $("cover-image");
  if (current.blur === null) {
    image.style.filter = "";
    image.style.transform = "";
    return;
  }
  image.style.filter = "blur(" + current.blur + "px)";
  image.style.transform = "scale(1.08)";
}

function buildHints(round) {
  var track = round.track;
  var mode = round.mode;
  var answer = track[mode.answerField];
  var hints = [];
  var isAudioChoice = mode.id === "audio-choice";

  if (!isAudioChoice) hints.push({
    id: "first-letter",
    label: "Primeira letra",
    cost: 10,
    reveal: function () {
      var match = answer.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/);
      return "A resposta começa com a letra " + (match ? match[0].toUpperCase() : "?") + ".";
    }
  });

  if (!isAudioChoice) hints.push({
    id: "structure",
    label: "Formato da resposta",
    cost: 10,
    reveal: function () {
      var format = answer.trim().split(/\s+/).map(function (word) {
        return word.replace(/[A-Za-zÀ-ÖØ-öø-ÿ]/g, "_");
      }).join("  ");
      var words = answer.trim().split(/\s+/).length;
      return "Formato da resposta: " + format + " (" + words +
        (words === 1 ? " palavra" : " palavras") + ").";
    }
  });

  if (track.year) {
    hints.push({
      id: "year",
      label: "Ano de lançamento",
      cost: 10,
      reveal: function () {
        return "A faixa foi lançada em " + track.year + ".";
      }
    });
  }

  var contextField = mode.answerField === "artist" ? "album" : "artist";
  if (mode.answerField === "title" && track.album) {
    // Para o nome da música, o álbum também é uma referência válida;
    // o artista é a referência principal oferecida.
    contextField = "artist";
  }
  if (isAudioChoice && track.album) {
    hints.push({
      id: "context-album",
      label: "Nome do álbum",
      cost: 15,
      reveal: function () {
        return "Álbum: " + track.album + ".";
      }
    });
  }
  if (track[contextField]) {
    hints.push({
      id: "context",
      label: contextField === "artist" ? "Nome do artista" : "Nome do álbum",
      cost: 15,
      reveal: function () {
        return (contextField === "artist" ? "Artista: " : "Álbum: ") + track[contextField] + ".";
      }
    });
  }

  if (mode.id === "album-cover") {
    hints.push({
      id: "unblur",
      label: "Reduzir o desfoque da capa",
      cost: 10,
      repeatable: true,
      reveal: function () {
        var blur = state.game.current.blur;
        return blur <= 8
          ? "O desfoque da capa chegou ao mínimo permitido."
          : "O desfoque da capa foi reduzido. Comprar novamente reduz ainda mais, até o mínimo permitido.";
      },
      apply: function () {
        var current = state.game.current;
        current.blur = Math.max(8, (current.blur === null ? 26 : current.blur) - 6);
      }
    });
  }

  if (mode.id !== "album-cover" && mode.answerField !== "album" && track.cover) {
    hints.push({
      id: "cover",
      label: "Capa do álbum desfocada",
      cost: 10,
      reveal: function () {
        return "A capa do álbum foi exibida com desfoque.";
      },
      apply: function () {
        var current = state.game.current;
        $("cover-figure").hidden = false;
        $("cover-image").src = track.cover;
        $("cover-caption").textContent = "";
        if (current.blur === null) current.blur = 18;
      }
    });
  }

  if (!isAudioChoice) hints.push({
    id: "reveal-word",
    label: "Revelar uma palavra",
    cost: 25,
    reveal: function () {
      var words = answer.trim().split(/\s+/);
      if (words.length === 1) {
        return "Início da resposta: " + words[0].slice(0, 2) + "...";
      }
      var bestIndex = 0;
      var bestLength = 0;
      words.forEach(function (word, index) {
        var keywordLength = STOPWORDS[normalizeText(word)] ? 0 : word.length;
        if (keywordLength > bestLength) {
          bestLength = keywordLength;
          bestIndex = index;
        }
      });
      var masked = words.map(function (word, index) {
        return index === bestIndex ? word : word.replace(/./g, "_");
      });
      return "Uma palavra da resposta foi revelada: " + masked.join(" ") + ".";
    }
  });

  return hints;
}

function renderHints(round) {
  var container = $("hints-list");
  container.innerHTML = "";
  buildHints(round).forEach(function (hint) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "hint-button";
    button.textContent = hint.label + " (-" + hint.cost + " pontos)";
    button.addEventListener("click", function () {
      buyHint(hint, button);
    });
    container.appendChild(button);
  });
}

function buyHint(hint, button) {
  var game = state.game;
  var current = game.current;
  if (current.answered) return;
  if (!hint.repeatable && current.usedHints[hint.id]) return;
  if (hint.id === "unblur" && current.blur !== null && current.blur <= 8) return;
  current.usedHints[hint.id] = true;
  current.hintCost += hint.cost;

  if (hint.apply) hint.apply();

  if (hint.repeatable) {
    if (current.blur !== null && current.blur <= 8) {
      button.disabled = true;
      button.textContent = hint.label + " (mínimo atingido)";
    } else {
      button.textContent = hint.label + " (-" + hint.cost + " pontos)";
    }
  } else {
    button.disabled = true;
    button.textContent = hint.label + " (utilizada)";
  }

  // Cada dica comprada clareia a capa, quando ela está visível.
  if (current.blur !== null && hint.id !== "cover" && hint.id !== "unblur") {
    current.blur = Math.max(8, current.blur - 5);
  }
  applyBlur();

  var item = document.createElement("li");
  item.textContent = hint.reveal();
  $("hints-revealed").appendChild(item);
}

/* ---------- Respostas e pontuação ---------- */

function submitAudioChoice(track) {
  var round = state.game.rounds[state.game.index];
  var correct = normalizeText(track.title) === normalizeText(round.track.title);
  finishRound({
    factor: correct ? 1 : 0,
    isHit: correct,
    mediumDetail: null,
    guessText: null
  });
}

function submitAnswer(guess) {
  var game = state.game;
  if (game.current.answered) return;
  var round = game.rounds[game.index];
  var answer = round.track[round.mode.answerField];

  if (game.difficulty === "easy") {
    var correct = normalizeText(guess) === normalizeText(answer);
    finishRound({ factor: correct ? 1 : 0, isHit: correct, mediumDetail: null, guessText: guess });
    return;
  }

  if (game.difficulty === "hard") {
    var exact = normalizeText(guess) === normalizeText(answer);
    finishRound({ factor: exact ? 1 : 0, isHit: exact, mediumDetail: null, guessText: guess });
    return;
  }

  var detail = scoreMediumAnswer(guess, answer);
  finishRound({
    factor: detail.factor,
    isHit: detail.factor >= 0.7,
    mediumDetail: detail,
    guessText: guess
  });
}

function finishRound(result) {
  var game = state.game;
  var current = game.current;
  if (current.answered) return;
  current.answered = true;
  $("skip-round").hidden = true;
  $("answer-form").hidden = true;
  if (result.timeout) {
    $("hud-timer").textContent = "0:00";
    updateBonusBar(ROUND_TIME_LIMIT_SECONDS);
  }

  var round = game.rounds[game.index];
  var track = round.track;
  var answer = track[round.mode.answerField];

  var elapsed = elapsedSeconds();
  var baseEarned = Math.round(BASE_POINTS * result.factor);
  var speedBonus = 0;
  if (elapsed !== null && result.factor > 0) {
    speedBonus = Math.round(
      SPEED_BONUS_MAX * result.factor * Math.max(0, 1 - elapsed / SPEED_WINDOW_SECONDS)
    );
  }
  var total = Math.max(0, baseEarned + speedBonus - current.hintCost);

  game.score += total;
  if (result.isHit) {
    game.hits++;
    game.streak++;
    game.bestStreak = Math.max(game.bestStreak, game.streak);
  } else {
    game.streak = 0;
  }

  $("hud-score").textContent = game.score + " pontos";
  $("progress-bar").style.width = ((game.index + 1) / game.roundsTotal * 100) + "%";

  // Encerra a entrada de respostas, mantendo a audição disponível.
  $("answer-input").disabled = true;
  document.querySelectorAll(".alternative").forEach(function (button) {
    button.disabled = true;
  });
  document.querySelectorAll("[data-option-choose]").forEach(function (button) {
    button.disabled = true;
  });
  document.querySelectorAll(".hint-button").forEach(function (button) {
    button.disabled = true;
  });

  // Revela a capa sem desfoque.
  if (track.cover) {
    $("cover-figure").hidden = false;
    $("cover-image").src = track.cover;
    current.blur = 0;
    applyBlur();
    $("cover-caption").textContent = "Capa do álbum: " + track.album + ".";
  }

  var title = $("reveal-title");
  if (result.timeout) {
    title.textContent = "Tempo esgotado.";
    title.className = "is-wrong";
  } else if (result.skipped) {
    title.textContent = "Rodada pulada.";
    title.className = "is-wrong";
  } else if (result.factor >= 1) {
    title.textContent = "Resposta correta.";
    title.className = "is-correct";
  } else if (result.factor > 0) {
    title.textContent = "Resposta parcialmente correta.";
    title.className = "is-correct";
  } else {
    title.textContent = "Resposta incorreta.";
    title.className = "is-wrong";
  }

  $("reveal-answer").textContent =
    "Resposta correta (" + answerFieldLabel(round.mode.answerField) + "): " + answer + "." +
    (result.guessText && result.factor < 1 ? " Sua resposta: " + result.guessText + "." : "");

  var trackLine = $("reveal-track");
  trackLine.textContent =
    "Faixa: " + track.title + " — " + track.artist +
    (track.album ? " | Álbum: " + track.album : "") +
    (track.year ? " | Ano: " + track.year : "") + ". ";
  if (track.url) {
    var link = document.createElement("a");
    link.href = track.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Abrir na fonte oficial";
    trackLine.appendChild(link);
  }

  renderMediumDetail(result.mediumDetail);

  var pointsText = "Pontuação da rodada: " + total + " pontos " +
    "(base " + baseEarned + " + bônus de velocidade " + speedBonus +
    " - dicas " + current.hintCost + ").";
  if (elapsed === null) {
    pointsText += " O bônus de velocidade não foi aplicado porque o trecho não foi reproduzido antes da resposta.";
  }
  $("reveal-points").textContent = pointsText;

  $("next-round").textContent =
    game.index + 1 >= game.roundsTotal ? "Ver resultado final" : "Próxima rodada";
  $("reveal-panel").hidden = false;
  $("next-round").focus();
}

function renderMediumDetail(detail) {
  var container = $("reveal-medium");
  container.innerHTML = "";
  if (!detail) return;

  var labels = [
    "Quantidade de cada letra",
    "Palavras iguais",
    "Ordem e semelhança de digitação",
    "Palavras-chave"
  ];

  var wrapper = document.createElement("div");
  wrapper.className = "medium-detail";
  var heading = document.createElement("p");
  heading.textContent = "Detalhamento da verificação (nível médio):";
  wrapper.appendChild(heading);

  var table = document.createElement("table");
  var headRow = document.createElement("tr");
  ["Critério", "Pontos"].forEach(function (text) {
    var th = document.createElement("th");
    th.scope = "col";
    th.textContent = text;
    headRow.appendChild(th);
  });
  table.appendChild(headRow);

  detail.levels.forEach(function (value, index) {
    var row = document.createElement("tr");
    var name = document.createElement("td");
    name.textContent = (index + 1) + ". " + labels[index];
    var points = document.createElement("td");
    points.textContent = value.toFixed(1).replace(".", ",") + " de 10";
    row.appendChild(name);
    row.appendChild(points);
    table.appendChild(row);
  });

  var totalRow = document.createElement("tr");
  var totalName = document.createElement("td");
  totalName.textContent = "Total convertido em porcentagem da base";
  var totalPoints = document.createElement("td");
  totalPoints.textContent =
    detail.total.toFixed(1).replace(".", ",") + " de 40 (" +
    Math.round(detail.factor * 100) + "%)";
  totalRow.appendChild(totalName);
  totalRow.appendChild(totalPoints);
  table.appendChild(totalRow);

  wrapper.appendChild(table);

  if (detail.gated) {
    var note = document.createElement("p");
    note.className = "muted";
    note.textContent =
      "A pontuação foi zerada porque as palavras, a ordem e as palavras-chave da resposta estavam distantes do nome correto, ainda que algumas letras coincidissem.";
    wrapper.appendChild(note);
  }

  container.appendChild(wrapper);
}

function nextRound() {
  var game = state.game;
  stopAudio();
  if (game.index + 1 >= game.roundsTotal) {
    showResult();
    return;
  }
  game.index++;
  setStatus("game-status", "");
  renderRound();
}

/* ---------- Resultado final ---------- */

function classification(score, roundsTotal) {
  var maximum = roundsTotal * (BASE_POINTS + SPEED_BONUS_MAX);
  var ratio = maximum ? score / maximum : 0;
  if (ratio >= 0.85) return "Classificação: excelente conhecimento musical.";
  if (ratio >= 0.7) return "Classificação: conhecimento musical muito bom.";
  if (ratio >= 0.5) return "Classificação: bom conhecimento musical.";
  if (ratio >= 0.3) return "Classificação: conhecimento musical regular.";
  return "Classificação: conhecimento musical em desenvolvimento.";
}

function showResult() {
  var game = state.game;
  if (game.timerInterval) window.clearInterval(game.timerInterval);
  $("result-classification").textContent = classification(game.score, game.roundsTotal);
  $("result-score").textContent = game.score + " pontos";
  $("result-hits").textContent = game.hits + " de " + game.roundsTotal;
  $("result-streak").textContent = String(game.bestStreak);
  $("result-source").textContent = game.source.label;
  setStatus("result-status", "");
  showView("result");
}

function shareResult() {
  var game = state.game;
  var text = "Quiz Musical — resultado da partida: " + game.score + " pontos, " +
    game.hits + " acertos em " + game.roundsTotal + " rodadas. Fonte: " +
    game.source.label + ".";

  if (navigator.share) {
    navigator.share({ title: "Quiz Musical", text: text }).catch(function () {
      /* Compartilhamento cancelado pelo usuário. */
    });
    return;
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      setStatus("result-status", "Resultado copiado para a área de transferência.");
    }).catch(function () {
      setStatus("result-status", text);
    });
    return;
  }
  setStatus("result-status", text);
}

function changeSource() {
  stopAudio();
  if (state.game && state.game.timerInterval) {
    window.clearInterval(state.game.timerInterval);
  }
  state.game = null;
  showView("home");
}

/* ---------- Inicialização ---------- */

function updateOfflineNotice() {
  $("offline-notice").hidden = navigator.onLine;
}

function init() {
  $("spotify-connect").addEventListener("click", connectSpotify);
  $("spotify-disconnect").addEventListener("click", disconnectSpotify);
  $("top-tracks-button").addEventListener("click", selectSpotifyTopTracks);

  $("artist-search-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var name = $("artist-search-input").value.trim();
    if (!name) return;
    setStatus("artist-search-status", "Buscando artistas. Aguarde.");
    $("artist-results").innerHTML = "";

    searchArtists(name).then(function (artists) {
      if (!artists.length) {
        setStatus("artist-search-status",
          "Nenhum artista foi encontrado para o nome informado. Verifique a grafia e tente novamente.");
        return;
      }
      setStatus("artist-search-status",
        "Selecione o artista desejado entre os resultados encontrados.");
      var list = $("artist-results");
      artists.forEach(function (artist) {
        renderSourceButton(list, artist.artistName, artist.primaryGenreName || "", function () {
          showLoading("Carregando o artista", artist.artistName);
          loadArtistTracks(artist).then(function (tracks) {
            hideLoading();
            if (tracks.length < 4) {
              setStatus("artist-search-status",
                "Foram encontradas apenas " + tracks.length +
                " faixas com trecho de áudio disponível para este artista, quantidade insuficiente para uma partida.");
              return;
            }
            setSource({
              kind: "manual-artist",
              label: "Artista: " + artist.artistName,
              singleArtist: true,
              tracks: tracks
            });
          }).catch(function () {
            hideLoading();
            setStatus("artist-search-status",
              "Não foi possível carregar as faixas deste artista. Verifique a conexão e tente novamente.");
          });
        });
      });
    }).catch(function () {
      setStatus("artist-search-status",
        "Não foi possível concluir a busca. Verifique a conexão e tente novamente.");
    });
  });

  $("config-change-source").addEventListener("click", changeSource);
  $("config-form").addEventListener("submit", function (event) {
    event.preventDefault();
    startGame();
  });
  document.querySelectorAll('input[name="rounds"], input[name="difficulty"]').forEach(function (input) {
    input.addEventListener("change", validateConfig);
  });

  $("answer-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var guess = $("answer-input").value.trim();
    if (!guess) {
      setStatus("game-status", "Informe uma resposta antes de confirmar.");
      return;
    }
    setStatus("game-status", "");
    submitAnswer(guess);
  });

  $("audio-toggle").addEventListener("click", function () {
    var game = state.game;
    if (!game) return;
    var round = game.rounds[game.index];
    var player = $("player");
    if (!player.paused && !player.ended) {
      player.pause();
      return;
    }
    if (player.ended) player.currentTime = 0;
    playPreview(round.track.previewUrl, null, false);
  });


  $("next-round").addEventListener("click", nextRound);
  $("skip-round").addEventListener("click", function () {
    if (!state.game || state.game.current.answered) return;
    finishRound({ factor: 0, isHit: false, mediumDetail: null, guessText: null, skipped: true });
  });
  $("result-again").addEventListener("click", function () {
    showView("config");
    startGame();
  });
  $("result-change-source").addEventListener("click", changeSource);
  $("result-share").addEventListener("click", shareResult);

  var player = $("player");
  player.addEventListener("playing", function () {
    setStatus("audio-state", "Reproduzindo trecho de áudio.");
    if (state.game && state.game.current && !state.game.current.answered &&
        !state.game.current.startedAt) {
      state.game.current.startedAt = Date.now();
    }
    updateAudioToggle();
  });
  player.addEventListener("pause", function () {
    if (!player.ended) setStatus("audio-state", "Trecho pausado.");
    updateAudioToggle();
  });
  player.addEventListener("ended", function () {
    setStatus("audio-state", "Trecho concluído. Utilize o botão Ouvir novamente, se necessário.");
    updateAudioToggle();
  });

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    state.installPrompt = event;
    $("install-button").hidden = false;
  });
  var isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var isStandalone = window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
  if (isIos && !isStandalone) $("install-button").hidden = false;

  $("install-button").addEventListener("click", function () {
    if (!state.installPrompt) {
      var help = $("install-help");
      if (help) help.hidden = !help.hidden;
      return;
    }
    state.installPrompt.prompt();
    state.installPrompt.userChoice.then(function () {
      state.installPrompt = null;
      $("install-button").hidden = true;
    });
  });
  window.addEventListener("appinstalled", function () {
    state.installPrompt = null;
    $("install-button").hidden = true;
  });

  window.addEventListener("online", updateOfflineNotice);
  window.addEventListener("offline", updateOfflineNotice);
  updateOfflineNotice();

  if ("serviceWorker" in navigator &&
      (window.location.protocol === "https:" ||
       window.location.hostname === "localhost" ||
       window.location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("sw.js").catch(function () {
      /* Sem service worker, o aplicativo continua utilizável no navegador. */
    });
  }

  handleSpotifyRedirect().then(function (connected) {
    if (connected || restoreSpotifyToken()) {
      loadSpotifyLibrary();
    }
  });
}

document.addEventListener("DOMContentLoaded", init);
