(function () {
  "use strict";

  var STORE_KEY = "vocab-flash-v1";
  var BASE_RATE = 0.9;

  var state = {
    catalog: null,
    units: {},
    mode: "study",
    unitId: 1,
    deck: [],
    pos: 0,
    flipped: false,
    baseCount: 20,
    answers: [],
    finished: false,
    audioReady: false,
    showFallback: false,
    speed: 1,
    store: { favorites: [], stats: {}, speed: 1, lastUnit: 1, hideInstall: false },
    lastSpokenId: 0,
    loading: true,
    error: ""
  };

  var el = {};
  var suppressClick = false;

  function $(id) { return document.getElementById(id); }

  function loadStore() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || typeof data !== "object") return;
      state.store.favorites = Array.isArray(data.favorites) ? data.favorites.filter(function (n) { return typeof n === "number"; }) : [];
      state.store.stats = data.stats && typeof data.stats === "object" ? data.stats : {};
      state.store.speed = data.speed === 0.75 ? 0.75 : 1;
      state.store.lastUnit = data.lastUnit || 1;
      state.store.hideInstall = !!data.hideInstall;
      state.speed = state.store.speed;
      state.unitId = state.store.lastUnit || 1;
    } catch (err) { /* keep defaults */ }
  }

  function saveStore() {
    state.store.speed = state.speed;
    state.store.lastUnit = state.unitId;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state.store));
    } catch (err) { /* private mode */ }
  }

  function esc(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function wordFont(word) {
    var n = String(word || "").length;
    if (n >= 16) return 28;
    if (n >= 13) return 34;
    if (n >= 10) return 40;
    return 46;
  }

  function currentItem() {
    if (state.finished) return null;
    if (state.pos < 0 || state.pos >= state.deck.length) return null;
    return state.deck[state.pos];
  }

  function currentWord() {
    var item = currentItem();
    return item ? item.word : null;
  }

  function isFav(id) {
    return state.store.favorites.indexOf(id) !== -1;
  }

  function statOf(id) {
    return state.store.stats[id] || { know: 0, learning: 0, dont: 0 };
  }

  function weightOf(word) {
    var s = statOf(word.id);
    var w = 1 + (s.dont || 0) * 3 + (s.learning || 0) * 1.6;
    if ((s.know || 0) > 0 && !(s.dont || 0)) w = 0.35;
    return w;
  }

  function weightedSample(words, count) {
    var pool = words.slice();
    var picked = [];
    var target = Math.min(count, pool.length);
    for (var i = 0; i < target; i++) {
      var total = 0;
      for (var j = 0; j < pool.length; j++) total += weightOf(pool[j]);
      var r = Math.random() * total;
      var idx = pool.length - 1;
      for (var k = 0; k < pool.length; k++) {
        r -= weightOf(pool[k]);
        if (r <= 0) { idx = k; break; }
      }
      picked.push(pool[idx]);
      pool.splice(idx, 1);
    }
    return picked;
  }

  function unitOfId(id) {
    return Math.floor((id - 1) / 100) + 1;
  }

  function loadUnit(id) {
    if (state.units[id]) return Promise.resolve(state.units[id]);
    var name = String(id).padStart(2, "0");
    return fetch("./data/units/unit-" + name + ".json")
      .then(function (res) {
        if (!res.ok) throw new Error("unit " + id);
        return res.json();
      })
      .then(function (data) {
        state.units[id] = data;
        return data;
      });
  }

  function chooseVoice() {
    if (!window.speechSynthesis) return null;
    var voices = window.speechSynthesis.getVoices() || [];
    return (
      voices.filter(function (v) { return /en[-_]US/i.test(v.lang) && /samantha|aaron|nicky|siri/i.test(v.name); })[0] ||
      voices.filter(function (v) { return v.lang === "en-US"; })[0] ||
      voices.filter(function (v) { return /^en[-_]US/i.test(v.lang); })[0] ||
      voices.filter(function (v) { return /^en/i.test(v.lang); })[0] ||
      null
    );
  }

  var speakToken = 0;

  function speak(text, immediate) {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      state.showFallback = true;
      renderFallback();
      return;
    }
    var token = ++speakToken;
    var synth = window.speechSynthesis;
    var run = function () {
      if (token !== speakToken) return;
      var utter = new SpeechSynthesisUtterance(text);
      utter.lang = "en-US";
      utter.rate = state.speed === 0.75 ? BASE_RATE * 0.75 : BASE_RATE;
      utter.pitch = 1;
      var voice = chooseVoice();
      if (voice) utter.voice = voice;
      utter.onerror = function (ev) {
        var code = ev && ev.error ? ev.error : "";
        if (code === "interrupted" || code === "canceled" || code === "cancelled") return;
        state.showFallback = true;
        renderFallback();
      };
      try {
        synth.speak(utter);
      } catch (err) {
        state.showFallback = true;
        renderFallback();
      }
    };
    try { synth.resume(); } catch (err) { /* ignore */ }
    if (immediate) {
      run();
      return;
    }
    try { synth.cancel(); } catch (err) { /* ignore */ }
    setTimeout(run, 90);
  }

  function renderFallback() {
    el.fallback.classList.toggle("hidden", !state.showFallback);
  }

  function rateLabel() {
    var total = state.answers.length;
    if (!total) return "正確率 —";
    var know = state.answers.filter(function (a) { return a === "know"; }).length;
    return "正確率 " + Math.round((know / total) * 100) + "%";
  }

  function renderProgress() {
    var base = state.baseCount || 1;
    var label = "Card 1 / " + base;
    var pct = 0;
    if (state.finished) {
      label = "完成";
      pct = 100;
    } else if (state.pos < base) {
      label = "Card " + (state.pos + 1) + " / " + base;
      pct = (state.pos / base) * 100;
    } else {
      label = "Review " + (state.pos - base + 1);
      pct = 100;
    }
    el.cardCount.textContent = label;
    el.correctRate.textContent = rateLabel();
    el.barFill.style.width = pct + "%";
  }

  function renderCard() {
    var item = currentItem();
    var studying = state.mode === "study" || state.mode === "favorites";
    var showEmpty = state.mode === "favorites" && !state.loading && state.deck.length === 0;
    el.emptyFav.classList.toggle("hidden", !showEmpty);
    el.done.classList.toggle("hidden", !state.finished || showEmpty);
    var showCard = studying && !state.finished && !showEmpty && !state.loading && !state.error && item;
    el.progressWrap.classList.toggle("hidden", !studying || showEmpty);
    el.cardStage.classList.toggle("hidden", !showCard);
    el.tools.classList.toggle("hidden", !showCard);
    el.gestureHint.classList.toggle("hidden", !showCard);
    el.grades.classList.toggle("hidden", !showCard);
    if (!showCard) return;

    var word = item.word;
    el.faceFront.innerHTML =
      '<div class="face-body">' +
        '<div class="meta-row"><span class="chip">#' + esc(word.rank) + "</span><span class=\"pos\">" + esc(word.pos) + "</span></div>" +
        '<div class="word" style="font-size:' + wordFont(word.word) + 'px">' + esc(word.word) + "</div>" +
        (item.review ? '<p class="flip-cue">這張會再出現</p>' : '<p class="flip-cue">輕點翻面</p>') +
      "</div>";
    el.faceBack.innerHTML =
      '<div class="face-body">' +
        '<p class="zh">' + esc(word.zh) + "</p>" +
        '<p class="example">' + esc(word.ex) + "</p>" +
        '<p class="example-zh">' + esc(word.exZh) + "</p>" +
      "</div>";
    el.card.classList.toggle("flipped", state.flipped);
    el.card.setAttribute("aria-pressed", state.flipped ? "true" : "false");
    var on = isFav(word.id);
    el.starBtn.textContent = on ? "★" : "☆";
    el.starBtn.classList.toggle("on", on);
    el.starBtn.setAttribute("aria-pressed", on ? "true" : "false");
    el.starBtn.setAttribute("aria-label", on ? "取消收藏" : "收藏");

    if (state.audioReady && word.id !== state.lastSpokenId) {
      state.lastSpokenId = word.id;
      speak(word.word, false);
    }
  }

  function renderDone() {
    if (!state.finished) return;
    var know = state.answers.filter(function (a) { return a === "know"; }).length;
    var learning = state.answers.filter(function (a) { return a === "learning"; }).length;
    var dont = state.answers.filter(function (a) { return a === "dont"; }).length;
    var again = state.mode === "favorites" ? "再複習收藏" : "再練 20 張";
    el.done.innerHTML =
      "<h2>本回合完成</h2>" +
      "<p>" + rateLabel() + "</p>" +
      '<div class="stats">' +
        '<div class="stat"><b>' + know + '</b><span>I Know It</span></div>' +
        '<div class="stat"><b>' + learning + '</b><span>Still Learning</span></div>' +
        '<div class="stat"><b>' + dont + '</b><span>Don\'t Know</span></div>' +
      "</div>" +
      '<div class="done-actions">' +
        '<button class="primary" type="button" id="againBtn">' + again + "</button>" +
        '<button class="secondary" type="button" id="unitsBtn">選擇單元</button>' +
      "</div>";
    $("againBtn").addEventListener("click", function () {
      if (state.mode === "favorites") startFavorites();
      else startUnit(state.unitId);
    });
    $("unitsBtn").addEventListener("click", function () { setMode("units"); });
  }

  function renderEmpty() {
    el.emptyFav.innerHTML =
      "<h2>尚未收藏</h2>" +
      "<p>練習時點星星，單字會留在這裡。收藏存在這台 iPhone 上，重新整理也不會消失。</p>" +
      '<div class="empty-actions"><button class="primary" type="button" id="goStudy">開始學習</button></div>';
    var btn = $("goStudy");
    if (btn) btn.addEventListener("click", function () { setMode("study"); });
  }

  function renderHeader() {
    var unit = (state.catalog && state.catalog.units) ? state.catalog.units[state.unitId - 1] : null;
    if (state.mode === "units") {
      el.eyebrow.textContent = "50 個單元 · 5000 字";
      el.title.textContent = "選擇單元";
    } else if (state.mode === "favorites") {
      el.eyebrow.textContent = "收藏複習區";
      el.title.textContent = "My Favorites";
    } else if (unit) {
      el.eyebrow.textContent = unit.level + " · #" + unit.rankStart + "–#" + unit.rankEnd;
      el.title.textContent = "Unit " + unit.id;
    } else {
      el.eyebrow.textContent = "英文單字卡";
      el.title.textContent = state.loading ? "載入中" : "練習";
    }
    el.speedBtn.textContent = state.speed === 0.75 ? "0.75×" : "1×";
    el.speedBtn.setAttribute("aria-label", state.speed === 0.75 ? "語速 0.75 倍" : "語速 1 倍");
    el.favCount.textContent = String(state.store.favorites.length);
    document.querySelectorAll(".tab").forEach(function (tab) {
      var active = tab.id === (state.mode === "units" ? "tabUnits" : state.mode === "favorites" ? "tabFav" : "tabStudy");
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function knownCount(unitId) {
    var start = (unitId - 1) * 100 + 1;
    var n = 0;
    for (var id = start; id < start + 100; id++) {
      var s = state.store.stats[id];
      if (s && s.know > 0) n++;
    }
    return n;
  }

  function renderUnits() {
    if (!state.catalog) return;
    var html = state.catalog.units.map(function (unit) {
      var known = knownCount(unit.id);
      return (
        '<button class="unit" type="button" data-unit="' + unit.id + '">' +
          '<div class="unit-top"><span class="unit-name">Unit ' + unit.id + '</span><span class="badge">' + esc(unit.level) + "</span></div>" +
          '<div class="unit-bot"><span>#' + unit.rankStart + " – #" + unit.rankEnd + " · " + unit.count + ' 字</span><span>熟悉 ' + known + "</span></div>" +
        "</button>"
      );
    }).join("");
    el.unitList.innerHTML = html;
  }

  function render() {
    var onUnits = state.mode === "units";
    $("viewStudy").classList.toggle("hidden", onUnits);
    $("viewUnits").classList.toggle("hidden", !onUnits);
    renderHeader();
    renderFallback();
    if (state.error) {
      el.done.classList.remove("hidden");
      el.done.innerHTML = "<h2>無法載入</h2><p>" + esc(state.error) + "</p>";
      el.cardStage.classList.add("hidden");
      el.grades.classList.add("hidden");
      return;
    }
    renderEmpty();
    renderCard();
    renderProgress();
    renderDone();
    el.audioBanner.classList.toggle("hidden", state.audioReady || state.mode === "units" || state.loading);
  }

  function beginDeck(words, count) {
    var n = Math.min(count, words.length);
    state.deck = weightedSample(words, n).map(function (word) { return { word: word, review: false }; });
    state.pos = 0;
    state.flipped = false;
    state.baseCount = state.deck.length;
    state.answers = [];
    state.finished = state.deck.length === 0;
    state.lastSpokenId = 0;
    render();
  }

  function startUnit(id) {
    state.mode = "study";
    state.unitId = id;
    state.loading = true;
    state.error = "";
    saveStore();
    render();
    loadUnit(id).then(function (data) {
      state.loading = false;
      beginDeck(data.words, 20);
    }).catch(function () {
      state.loading = false;
      state.error = "這個單元沒有載入成功。請確認網路後重新整理。";
      render();
    });
  }

  function startFavorites() {
    state.mode = "favorites";
    state.loading = true;
    state.error = "";
    state.finished = false;
    render();
    var ids = state.store.favorites.slice().sort(function (a, b) { return a - b; });
    if (!ids.length) {
      state.loading = false;
      state.deck = [];
      state.baseCount = 0;
      state.answers = [];
      render();
      return;
    }
    var unitIds = [];
    ids.forEach(function (id) {
      var unit = unitOfId(id);
      if (unitIds.indexOf(unit) === -1) unitIds.push(unit);
    });
    Promise.all(unitIds.map(loadUnit)).then(function () {
      var words = [];
      ids.forEach(function (id) {
        var data = state.units[unitOfId(id)];
        if (!data) return;
        for (var i = 0; i < data.words.length; i++) {
          if (data.words[i].id === id) { words.push(data.words[i]); break; }
        }
      });
      state.loading = false;
      beginDeck(words, words.length || 0);
    }).catch(function () {
      state.loading = false;
      state.error = "收藏單字暫時讀不到。";
      render();
    });
  }

  function setMode(mode) {
    if (mode === "units") {
      state.mode = "units";
      state.finished = false;
      renderUnits();
      render();
      return;
    }
    if (mode === "favorites") {
      startFavorites();
      return;
    }
    startUnit(state.unitId || 1);
  }

  function grade(kind) {
    var item = currentItem();
    if (!item) return;
    var id = item.word.id;
    var stats = statOf(id);
    stats[kind] = (stats[kind] || 0) + 1;
    state.store.stats[id] = stats;
    state.answers.push(kind);
    if (kind === "dont") {
      var copies = state.deck.filter(function (card) { return card.word.id === id; }).length;
      if (copies < 3) {
        var at = Math.min(state.pos + 3, state.deck.length);
        state.deck.splice(at, 0, { word: item.word, review: true });
      }
    } else if (kind === "learning") {
      var later = state.deck.slice(state.pos + 1).some(function (card) { return card.word.id === id; });
      if (!later) state.deck.push({ word: item.word, review: true });
    }
    saveStore();
    state.pos += 1;
    state.flipped = false;
    if (state.pos >= state.deck.length) state.finished = true;
    render();
  }

  function move(delta) {
    if (state.finished) return;
    var next = state.pos + delta;
    if (next < 0 || next >= state.deck.length) return;
    state.pos = next;
    state.flipped = false;
    render();
  }

  function toggleStar() {
    var word = currentWord();
    if (!word) return;
    var idx = state.store.favorites.indexOf(word.id);
    if (idx >= 0) {
      state.store.favorites.splice(idx, 1);
      if (state.mode === "favorites") {
        state.deck = state.deck.filter(function (card) { return card.word.id !== word.id; });
        state.baseCount = state.deck.filter(function (card) { return !card.review; }).length || state.deck.length;
        if (state.pos >= state.deck.length) state.pos = Math.max(0, state.deck.length - 1);
        if (!state.deck.length) state.finished = false;
      }
    } else {
      state.store.favorites.push(word.id);
    }
    saveStore();
    render();
  }

  function bindSwipe() {
    var scene = el.cardScene;
    var pointerId = null;
    var startX = 0;
    var startY = 0;
    var dragging = false;

    scene.addEventListener("pointerdown", function (event) {
      if (event.button !== undefined && event.button !== 0) return;
      if (startX === 0 && event.clientX < 28 && event.clientX > 0) {
        /* leave the left edge for system gestures */
      }
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      dragging = false;
      if (scene.setPointerCapture) {
        try { scene.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
      }
    });

    scene.addEventListener("pointermove", function (event) {
      if (event.pointerId !== pointerId) return;
      var dx = event.clientX - startX;
      var dy = event.clientY - startY;
      if (!dragging && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2 && startX > 28) {
        dragging = true;
      }
      if (dragging) scene.style.transform = "translateX(" + dx + "px) rotate(" + (dx / 40) + "deg)";
    });

    function endPointer(event) {
      if (event.pointerId !== pointerId) return;
      var dx = event.clientX - startX;
      scene.style.transform = "";
      if (dragging && Math.abs(dx) >= 56) {
        suppressClick = true;
        move(dx < 0 ? 1 : -1);
      }
      pointerId = null;
      dragging = false;
    }

    scene.addEventListener("pointerup", endPointer);
    scene.addEventListener("pointercancel", endPointer);
    scene.addEventListener("click", function () {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      if (!currentWord()) return;
      state.flipped = !state.flipped;
      el.card.classList.toggle("flipped", state.flipped);
      el.card.setAttribute("aria-pressed", state.flipped ? "true" : "false");
    });
  }

  function bindEvents() {
    el.speedBtn.addEventListener("click", function () {
      state.speed = state.speed === 1 ? 0.75 : 1;
      saveStore();
      renderHeader();
    });
    el.speakWord.addEventListener("click", function () {
      var word = currentWord();
      if (word) speak(word.word, false);
    });
    el.speakSentence.addEventListener("click", function () {
      var word = currentWord();
      if (word) speak(word.ex, false);
    });
    el.fallbackBtn.addEventListener("click", function () {
      var word = currentWord();
      if (!word) return;
      speak(state.flipped ? word.ex : word.word, true);
    });
    el.starBtn.addEventListener("click", toggleStar);
    el.btnDont.addEventListener("click", function () { grade("dont"); });
    el.btnLearn.addEventListener("click", function () { grade("learning"); });
    el.btnKnow.addEventListener("click", function () { grade("know"); });
    el.tabStudy.addEventListener("click", function () { setMode("study"); });
    el.tabUnits.addEventListener("click", function () { setMode("units"); });
    el.tabFav.addEventListener("click", function () { setMode("favorites"); });
    el.unitList.addEventListener("click", function (event) {
      var btn = event.target.closest(".unit");
      if (!btn) return;
      startUnit(Number(btn.getAttribute("data-unit")));
    });
    el.installOk.addEventListener("click", function () {
      state.store.hideInstall = true;
      saveStore();
      el.installSheet.classList.add("hidden");
    });
    document.addEventListener("keydown", function (event) {
      if (state.mode === "units") return;
      if (event.key === "ArrowRight") move(1);
      else if (event.key === "ArrowLeft") move(-1);
      else if (event.key === " ") { event.preventDefault(); state.flipped = !state.flipped; renderCard(); }
      else if (event.key === "1") grade("dont");
      else if (event.key === "2") grade("learning");
      else if (event.key === "3") grade("know");
      else if (event.key === "s") toggleStar();
    });

    var swallow = false;
    document.addEventListener("pointerdown", function () {
      if (state.audioReady) return;
      state.audioReady = true;
      swallow = true;
      el.audioBanner.classList.add("hidden");
      var word = currentWord();
      if (word) {
        state.lastSpokenId = word.id;
        speak(word.word, true);
      } else if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
        try {
          var primer = new SpeechSynthesisUtterance(" ");
          primer.lang = "en-US";
          primer.volume = 0.2;
          window.speechSynthesis.speak(primer);
        } catch (err) {
          state.showFallback = true;
          renderFallback();
        }
      } else {
        state.showFallback = true;
        renderFallback();
      }
    }, true);
    document.addEventListener("click", function (event) {
      if (!swallow) return;
      swallow = false;
      if (event.target.closest && event.target.closest("#installSheet")) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    if (window.speechSynthesis) {
      chooseVoice();
      window.speechSynthesis.onvoiceschanged = chooseVoice;
      setInterval(function () {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      }, 5000);
    } else {
      state.showFallback = true;
    }
  }

  function showInstallHint() {
    var ua = navigator.userAgent || "";
    var ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    var standalone = navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
    if (ios && !standalone && !state.store.hideInstall) el.installSheet.classList.remove("hidden");
  }

  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol === "file:") return;
    navigator.serviceWorker.register("./sw.js").catch(function () {});
  }

  function init() {
    el.eyebrow = $("eyebrow");
    el.title = $("title");
    el.speedBtn = $("speedBtn");
    el.cardCount = $("cardCount");
    el.correctRate = $("correctRate");
    el.barFill = $("barFill");
    el.progressWrap = $("progressWrap");
    el.audioBanner = $("audioBanner");
    el.cardStage = $("cardStage");
    el.cardScene = $("cardScene");
    el.card = $("card");
    el.faceFront = $("faceFront");
    el.faceBack = $("faceBack");
    el.tools = $("tools");
    el.speakWord = $("speakWord");
    el.speakSentence = $("speakSentence");
    el.starBtn = $("starBtn");
    el.fallback = $("fallback");
    el.fallbackBtn = $("fallbackBtn");
    el.gestureHint = $("gestureHint");
    el.grades = $("grades");
    el.btnDont = $("btnDont");
    el.btnLearn = $("btnLearn");
    el.btnKnow = $("btnKnow");
    el.done = $("done");
    el.emptyFav = $("emptyFav");
    el.unitList = $("unitList");
    el.tabStudy = $("tabStudy");
    el.tabUnits = $("tabUnits");
    el.tabFav = $("tabFav");
    el.favCount = $("favCount");
    el.installSheet = $("installSheet");
    el.installOk = $("installOk");

    loadStore();
    bindEvents();
    bindSwipe();
    showInstallHint();
    registerSW();
    render();

    fetch("./data/catalog.json")
      .then(function (res) {
        if (!res.ok) throw new Error("catalog");
        return res.json();
      })
      .then(function (catalog) {
        state.catalog = catalog;
        var maxUnit = catalog.units.length;
        if (state.unitId < 1 || state.unitId > maxUnit) state.unitId = 1;
        startUnit(state.unitId);
      })
      .catch(function () {
        state.loading = false;
        state.error = "找不到單字資料。";
        render();
      });
  }

  init();
})();
