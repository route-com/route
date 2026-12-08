(function () {
  "use strict";

  var GATEWAY = "https://healthy-stork-d5gntl59wf7f8938d.api.tcloudbasegateway.com";
  var STORAGE_SESSION_KEY = "route_desk_mobile_session_v1";
  var STORAGE_DEVICE_KEY = "route_desk_mobile_device_v1";
  var STORAGE_CODEX_MODELS_KEY = "route_desk_mobile_codex_models_v1";
  var STORAGE_CURRENCY_KEY = "route_desk_mobile_currency_v1";

  var USD_TO_CNY = 7.25;

  var state = {
    session: loadStoredSession(),
    activeTab: "overview",
    snapshot: null,
    snapshotMissing: false,
    snapshotError: "",
    loadingSnapshot: false,
    rangePreset: "today",
    customStart: "",
    customEnd: "",
    currency: loadStoredCurrency(),
    codexModelFilter: loadStoredCodexModels(),
    quotaFilter: "all",
    proxyData: null,
    proxyYamlMobile: "",
    signedSubUrl: "",
    signedSubExpiresAt: 0,
    loadingProxy: false,
    proxyError: "",
  };

  var refreshInFlight = null;
  var pollTimer = null;
  var toastTimer = null;

  var loginGate = document.getElementById("login-gate");
  var appShell = document.getElementById("app-shell");
  var loginForm = document.getElementById("login-form");
  var loginUserInput = document.getElementById("login-username");
  var loginPassInput = document.getElementById("login-password");
  var loginSubmitBtn = document.getElementById("login-submit");
  var loginErrorEl = document.getElementById("login-error");

  var userDisplayEl = document.getElementById("user-display");
  var syncDotEl = document.getElementById("sync-dot");
  var syncStatusEl = document.getElementById("sync-status-text");
  var refreshAllBtn = document.getElementById("refresh-all-btn");
  var logoutBtn = document.getElementById("logout-btn");

  var tabOverview = document.getElementById("tab-overview");
  var tabQuotas = document.getElementById("tab-quotas");
  var tabProxy = document.getElementById("tab-proxy");
  var navButtons = Array.prototype.slice.call(document.querySelectorAll("[data-tab]"));

  var qrModal = document.getElementById("qr-modal");
  var qrTitle = document.getElementById("qr-title");
  var qrBox = document.getElementById("qr-box");
  var qrCaption = document.getElementById("qr-caption");
  var qrCloseBtn = document.getElementById("qr-close");
  var toastEl = document.getElementById("toast");
  var iosA2hsBanner = document.getElementById("ios-a2hs-banner");
  var iosA2hsClose = document.getElementById("ios-a2hs-close");

  function isIOS() {
    var ua = navigator.userAgent || "";
    var plat = navigator.platform || "";
    return (
      /iPhone|iPad|iPod/i.test(ua) ||
      (plat === "MacIntel" && navigator.maxTouchPoints > 1)
    );
  }

  function isStandalone() {
    return (
      Boolean(navigator.standalone) ||
      Boolean(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches)
    );
  }

  function updateIosBanner() {
    if (!iosA2hsBanner) return;
    var dismissed = false;
    try {
      dismissed = localStorage.getItem("route_desk_ios_a2hs_dismissed") === "1";
    } catch {}
    iosA2hsBanner.hidden = !state.session || !isIOS() || isStandalone() || dismissed;
  }

  function deviceId() {
    try {
      var existing = localStorage.getItem(STORAGE_DEVICE_KEY);
      if (existing && /^[\w-]{8,64}$/.test(existing)) return existing;
      var next =
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : "mob-" + Math.random().toString(36).slice(2) + Date.now().toString(36));
      localStorage.setItem(STORAGE_DEVICE_KEY, next);
      return next;
    } catch {
      return "route-mobile-web";
    }
  }

  function loadStoredSession() {
    try {
      var raw = localStorage.getItem(STORAGE_SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.owner && parsed.refresh && parsed.login) return parsed;
      return null;
    } catch {
      return null;
    }
  }

  function saveStoredSession(session) {
    state.session = session;
    try {
      if (session) localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(STORAGE_SESSION_KEY);
    } catch {}
  }

  function loadStoredCurrency() {
    try {
      return localStorage.getItem(STORAGE_CURRENCY_KEY) === "CNY" ? "CNY" : "USD";
    } catch {
      return "USD";
    }
  }

  function loadStoredCodexModels() {
    try {
      var raw = localStorage.getItem(STORAGE_CODEX_MODELS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch {}
    return ["sol", "astra"];
  }

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.hidden = true;
    }, 2400);
  }

  function ownerFromJwt(token) {
    try {
      var seg = String(token || "").split(".")[1];
      if (!seg) return null;
      var base = seg.replace(/-/g, "+").replace(/_/g, "/");
      while (base.length % 4) base += "=";
      var claims = JSON.parse(atob(base));
      if (
        typeof claims.sub !== "string" ||
        !/^[a-z\d_-]{1,128}$/i.test(claims.sub) ||
        claims.is_anonymous === true
      ) {
        return null;
      }
      return claims.sub;
    } catch {
      return null;
    }
  }

  async function apiFetch(path, init) {
    return fetch(GATEWAY + path, init);
  }

  async function authTokenCall(path, bodyObj) {
    var res = await apiFetch("/auth/v1/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-id": deviceId(),
      },
      body: JSON.stringify(bodyObj),
    });
    if (!res.ok) {
      var errBody = await res.json().catch(function () {
        return {};
      });
      var msg =
        errBody.error === "invalid_username_or_password"
          ? "Route 账号或密码不正确"
          : res.status === 429
            ? "尝试过于频繁，请稍后再试"
            : "Route 验证失败，请重新登录（" + res.status + "）";
      var err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    var tokens = await res.json();
    var owner = ownerFromJwt(tokens.access_token);
    if (!owner || !tokens.access_token || !tokens.refresh_token) {
      throw new Error("需要已注册的 Route 账号");
    }
    return {
      owner: owner,
      access: String(tokens.access_token),
      refresh: String(tokens.refresh_token),
      expires: Date.now() + Number(tokens.expires_in || 3600) * 1000,
    };
  }

  async function loginWithPassword(username, password) {
    var tokens = await authTokenCall("signin", {
      username: username.trim(),
      password: password,
    });
    var regRes = await apiFetch("/v1/rdb/rest/rpc/xingji_ensure_account_identity", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + tokens.access,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!regRes.ok) {
      throw new Error("Route 账号身份校验失败（" + regRes.status + "）");
    }
    var rows = await regRes.json().catch(function () {
      return [];
    });
    if (!Array.isArray(rows) || !rows[0] || rows[0].owner_id !== tokens.owner) {
      throw new Error("Route 注册身份校验失败");
    }
    var next = {
      owner: tokens.owner,
      login: username.trim(),
      access: tokens.access,
      refresh: tokens.refresh,
      expires: tokens.expires,
    };
    saveStoredSession(next);
    return next;
  }

  async function ensureAccess(forceRefresh) {
    var s = state.session;
    if (!s) throw new Error("请先登录 Route");
    if (!forceRefresh && s.access && s.expires > Date.now() + 60000) {
      return s.access;
    }
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async function () {
      try {
        var next = await authTokenCall("token", {
          grant_type: "refresh_token",
          refresh_token: s.refresh,
        });
        if (next.owner !== s.owner) {
          throw new Error("Route 会话身份不一致");
        }
        var updated = {
          owner: s.owner,
          login: s.login,
          access: next.access,
          refresh: next.refresh,
          expires: next.expires,
        };
        saveStoredSession(updated);
        return updated.access;
      } catch (err) {
        if (err && (err.status === 400 || err.status === 401 || err.status === 403)) {
          handleExpiredAuth("Route 登录已过期，请重新登录");
        }
        throw err;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }

  function handleExpiredAuth(reason) {
    stopPolling();
    saveStoredSession(null);
    state.snapshot = null;
    state.proxyData = null;
    state.signedSubUrl = "";
    renderAuthView(reason || "");
  }

  async function logout() {
    var access = state.session && state.session.access;
    stopPolling();
    saveStoredSession(null);
    state.snapshot = null;
    state.proxyData = null;
    state.signedSubUrl = "";
    renderAuthView("");
    if (access) {
      void apiFetch("/auth/v1/user/signout", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "application/json",
          "x-device-id": deviceId(),
        },
        body: "{}",
      }).catch(function () {});
    }
  }

  async function fetchSnapshot() {
    if (!state.session) return;
    state.loadingSnapshot = true;
    state.snapshotError = "";
    updateSyncStatusBar();
    try {
      var owner = encodeURIComponent(state.session.owner);
      var path =
        "/v1/storages/object/authenticated/xingji-private/" +
        owner +
        "/route-desk/mobile-snapshot.json?t=" +
        Date.now();
      var access = await ensureAccess(false);
      var res = await apiFetch(path, {
        headers: { Authorization: "Bearer " + access },
        cache: "no-store",
      });
      if (res.status === 401) {
        access = await ensureAccess(true);
        res = await apiFetch(path, {
          headers: { Authorization: "Bearer " + access },
          cache: "no-store",
        });
      }
      if (res.status === 404 || res.status === 400) {
        var text404 = await res.clone().text().catch(function () {
          return "";
        });
        if (res.status === 404 || /not[_\s-]?found|404/i.test(text404)) {
          state.snapshot = null;
          state.snapshotMissing = true;
          state.snapshotError = "";
          return;
        }
      }
      if (res.status === 401 || res.status === 403) {
        handleExpiredAuth("登录凭证已失效，请重新登录");
        return;
      }
      if (!res.ok) {
        throw new Error("读取同步数据失败（" + res.status + "）");
      }
      var data = await res.json();
      state.snapshot = data;
      state.snapshotMissing = false;
      state.snapshotError = "";
      if (!state.customStart && data && data.todayKey) {
        state.customEnd = data.todayKey;
        state.customStart = shiftDay(data.todayKey, -6);
      }
    } catch (err) {
      state.snapshotError = err && err.message ? err.message : "同步数据读取失败";
    } finally {
      state.loadingSnapshot = false;
      updateSyncStatusBar();
      renderActiveTab();
    }
  }

  function resolveSignedStorageUrl(rawSigned) {
    if (!rawSigned || typeof rawSigned !== "string") return "";
    if (/^https?:\/\//i.test(rawSigned)) return rawSigned;
    if (rawSigned.startsWith("/v1/storages/")) return GATEWAY + rawSigned;
    if (rawSigned.startsWith("/object/")) return GATEWAY + "/v1/storages" + rawSigned;
    if (rawSigned.startsWith("/")) return GATEWAY + "/v1/storages" + rawSigned;
    return GATEWAY + "/v1/storages/" + rawSigned;
  }

  async function tryMintSignedSubscription(mobileYaml, access) {
    if (!state.session || !mobileYaml) return "";
    var owner = encodeURIComponent(state.session.owner);
    var objectPath =
      "/v1/storages/object/xingji-private/" + owner + "/route-desk/mobile-proxy.yaml";

    var upload = await apiFetch(objectPath, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + access,
        "Content-Type": "text/yaml; charset=utf-8",
        "x-upsert": "true",
      },
      body: mobileYaml,
    }).catch(function () {
      return null;
    });
    if (upload && (upload.status === 400 || upload.status === 409)) {
      upload = await apiFetch(objectPath, {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "text/yaml; charset=utf-8",
        },
        body: mobileYaml,
      }).catch(function () {
        return null;
      });
    }
    if (!upload || !upload.ok) return "";

    var signRes = await apiFetch(
      "/v1/storages/object/sign/xingji-private/" + owner + "/route-desk/mobile-proxy.yaml",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expiresIn: 86400 }),
      },
    ).catch(function () {
      return null;
    });
    if (!signRes || !signRes.ok) return "";
    var signedData = await signRes.json().catch(function () {
      return null;
    });
    var rawUrl =
      signedData && (signedData.signedURL || signedData.signedUrl || signedData.url);
    return resolveSignedStorageUrl(rawUrl);
  }

  async function fetchProxySubscription() {
    if (!state.session) return;
    state.loadingProxy = true;
    state.proxyError = "";
    renderProxyTab();
    try {
      var access = await ensureAccess(false);
      var callSub = function (tok) {
        return apiFetch("/v1/functions/xingji_route_desk_subscription", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + tok,
            "Content-Type": "application/json",
            "X-Tcb-Webfn": "true",
            "x-device-id": deviceId(),
          },
          body: "{}",
          cache: "no-store",
        });
      };
      var res = await callSub(access);
      if (res.status === 401) {
        access = await ensureAccess(true);
        res = await callSub(access);
      }
      if (res.status === 401 || res.status === 403) {
        handleExpiredAuth("代理订阅授权失败，请重新登录");
        return;
      }
      if (!res.ok) {
        throw new Error("四地订阅服务暂不可用（" + res.status + "）");
      }
      var payload = await res.json();
      if (!payload || typeof payload.profile !== "string") {
        throw new Error("订阅配置格式无法解析");
      }
      var parsed = window.RouteProxyUri.parseSubscriptionYaml(payload.profile);
      var mobileYaml = window.RouteProxyUri.buildMobileClashYaml(payload.profile);
      state.proxyData = parsed;
      state.proxyYamlMobile = mobileYaml;
      state.signedSubUrl = await tryMintSignedSubscription(mobileYaml, access);
      state.signedSubExpiresAt = state.signedSubUrl ? Date.now() + 86400 * 1000 : 0;
    } catch (err) {
      state.proxyError = err && err.message ? err.message : "获取订阅失败";
    } finally {
      state.loadingProxy = false;
      renderProxyTab();
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(function () {
      if (document.visibilityState === "visible" && state.session) {
        void fetchSnapshot();
      }
    }, 60000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function renderAuthView(errorMsg) {
    var authed = Boolean(state.session);
    loginGate.hidden = authed;
    appShell.hidden = !authed;
    if (!authed) {
      if (errorMsg) {
        loginErrorEl.textContent = errorMsg;
        loginErrorEl.hidden = false;
      } else {
        loginErrorEl.hidden = true;
      }
      return;
    }
    userDisplayEl.textContent = state.session.login;
    updateIosBanner();
    updateSyncStatusBar();
    renderActiveTab();
  }

  function relativeTime(ts) {
    if (!ts) return "";
    var diff = Math.max(0, Date.now() - ts);
    if (diff < 60000) return "刚刚";
    var mins = Math.floor(diff / 60000);
    if (mins < 60) return mins + " 分钟前";
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + " 小时前";
    return Math.floor(hours / 24) + " 天前";
  }

  function updateSyncStatusBar() {
    if (!state.session) return;
    if (state.loadingSnapshot && !state.snapshot) {
      syncDotEl.className = "dot warn";
      syncStatusEl.textContent = "正在同步同账号数据…";
      return;
    }
    if (state.snapshotError) {
      syncDotEl.className = "dot err";
      syncStatusEl.textContent = state.snapshotError;
      return;
    }
    if (state.snapshotMissing || !state.snapshot) {
      syncDotEl.className = "dot warn";
      syncStatusEl.textContent = "等待桌面端 Route Desk 上传数据";
      return;
    }
    var age = Date.now() - Number(state.snapshot.syncedAt || 0);
    syncDotEl.className = age < 10 * 60000 ? "dot ok" : "dot warn";
    syncStatusEl.textContent =
      (state.snapshot.deviceName || "桌面端") +
      " · " +
      relativeTime(state.snapshot.syncedAt) +
      "同步";
  }

  function formatTokens(n) {
    var v = Number(n || 0);
    if (v >= 1e9) return (v / 1e9).toFixed(2).replace(/\.00$/, "") + "B";
    if (v >= 1e6) return (v / 1e6).toFixed(2).replace(/\.00$/, "") + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return String(Math.round(v));
  }

  function formatMoney(usd, priced) {
    var val = state.currency === "CNY" ? usd * USD_TO_CNY : usd;
    var sym = state.currency === "CNY" ? "¥" : "$";
    var text = val >= 100 ? sym + val.toFixed(1) : sym + val.toFixed(2);
    return priced === false ? text + "+" : text;
  }

  function shiftDay(dayStr, deltaDays) {
    var parts = String(dayStr || "").split("-").map(Number);
    if (parts.length !== 3) return dayStr;
    var d = new Date(parts[0], parts[1] - 1, parts[2] + deltaDays);
    var pad = function (n) {
      return String(n).padStart(2, "0");
    };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function clearAndAppend(parent, nodes) {
    parent.textContent = "";
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i]) parent.appendChild(nodes[i]);
    }
  }

  function filterDaysForOverview(snap) {
    var daily = Array.isArray(snap.daily) ? snap.daily : [];
    var todayKey = snap.todayKey || (daily.length ? daily[daily.length - 1].day : "");
    var start = "";
    var end = todayKey;

    if (state.rangePreset === "today") {
      start = todayKey;
      end = todayKey;
    } else if (state.rangePreset === "7d") {
      start = shiftDay(todayKey, -6);
    } else if (state.rangePreset === "30d") {
      start = shiftDay(todayKey, -29);
    } else if (state.rangePreset === "custom") {
      start = state.customStart || shiftDay(todayKey, -6);
      end = state.customEnd || todayKey;
      if (start > end) {
        var tmp = start;
        start = end;
        end = tmp;
      }
    }

    var matched = daily.filter(function (row) {
      if (start && row.day < start) return false;
      if (end && row.day > end) return false;
      return true;
    });
    return { matched: matched, start: start, end: end, todayKey: todayKey };
  }

  function renderOverviewTab() {
    if (!state.snapshot) {
      var card = el("section", "card empty-state");
      card.appendChild(
        el(
          "p",
          "",
          state.snapshotMissing
            ? "当前 Route 账号下暂无桌面端同步记录。请在电脑打开 Route Desk v1.0.28+ 并登录同一 Route 账号，数据会每 3 分钟自动同步到这里。"
            : state.loadingSnapshot
              ? "正在加载同账号桌面端数据…"
              : state.snapshotError || "等待同步数据",
        ),
      );
      var btn = el("button", "btn-secondary", "立即检查同步");
      btn.type = "button";
      btn.onclick = function () {
        void fetchSnapshot();
      };
      card.appendChild(btn);
      clearAndAppend(tabOverview, [card]);
      return;
    }

    var snap = state.snapshot;
    var range = filterDaysForOverview(snap);
    var totalTokens = 0;
    var totalUsd = 0;
    var allPriced = true;
    var totalCalls = 0;

    var provTotals = {
      codex: { label: "Codex", tokens: 0, usd: 0, priced: true, calls: 0 },
      antigravity: { label: "Antigravity", tokens: 0, usd: 0, priced: true, calls: 0 },
      deepseek: { label: "DeepSeek", tokens: 0, usd: 0, priced: true, calls: 0 },
    };
    var modelMap = {};

    range.matched.forEach(function (d) {
      totalTokens += d.totalTokens || 0;
      totalUsd += d.totalUsd || 0;
      if (d.priced === false) allPriced = false;
      totalCalls += d.calls || 0;

      ["codex", "antigravity", "deepseek"].forEach(function (key) {
        var src = d.providers && d.providers[key];
        if (!src) return;
        provTotals[key].tokens += src.tokens || 0;
        provTotals[key].usd += src.usd || 0;
        provTotals[key].calls += src.calls || 0;
        if (src.priced === false) provTotals[key].priced = false;
        if (src.models) {
          Object.keys(src.models).forEach(function (mName) {
            var m = src.models[mName];
            var cur = modelMap[mName] || { name: mName, tokens: 0, usd: 0, priced: true, calls: 0 };
            cur.tokens += m.tokens || 0;
            cur.usd += m.usd || 0;
            cur.calls += m.calls || 0;
            if (m.priced === false) cur.priced = false;
            modelMap[mName] = cur;
          });
        }
      });
    });

    var nodes = [];

    // Range & Currency Bar
    var filterCard = el("section", "card");
    var filterHead = el("div", "card-head");
    filterHead.appendChild(el("h2", "card-title", "统计周期"));
    var currBtn = el(
      "button",
      "pill active",
      state.currency === "CNY" ? "CNY ¥" : "USD $",
    );
    currBtn.type = "button";
    currBtn.onclick = function () {
      state.currency = state.currency === "CNY" ? "USD" : "CNY";
      try {
        localStorage.setItem(STORAGE_CURRENCY_KEY, state.currency);
      } catch {}
      renderOverviewTab();
    };
    filterHead.appendChild(currBtn);
    filterCard.appendChild(filterHead);

    var pillRow = el("div", "pill-row");
    [
      ["today", "今日"],
      ["7d", "近 7 天"],
      ["30d", "近 30 天"],
      ["all", "全部 90 天"],
      ["custom", "自定义"],
    ].forEach(function (item) {
      var b = el("button", "pill" + (state.rangePreset === item[0] ? " active" : ""), item[1]);
      b.type = "button";
      b.onclick = function () {
        state.rangePreset = item[0];
        if (item[0] === "custom" && (!state.customStart || !state.customEnd)) {
          state.customEnd = range.todayKey;
          state.customStart = shiftDay(range.todayKey, -6);
        }
        renderOverviewTab();
      };
      pillRow.appendChild(b);
    });
    filterCard.appendChild(pillRow);

    if (state.rangePreset === "custom") {
      var customBox = el("div", "date-custom");
      var sIn = document.createElement("input");
      sIn.type = "date";
      sIn.value = state.customStart;
      sIn.onchange = function () {
        state.customStart = sIn.value;
        renderOverviewTab();
      };
      var toSpan = el("span", "card-sub", "至");
      var eIn = document.createElement("input");
      eIn.type = "date";
      eIn.value = state.customEnd;
      eIn.onchange = function () {
        state.customEnd = eIn.value;
        renderOverviewTab();
      };
      customBox.append(sIn, toSpan, eIn);
      filterCard.appendChild(customBox);
    }
    nodes.push(filterCard);

    // KPI Grid
    var avgPer1M = totalTokens > 0 ? (totalUsd / totalTokens) * 1e6 : 0;
    var kpiGrid = el("div", "kpi-grid");
    [
      ["总用量 Tokens", formatTokens(totalTokens), totalCalls + " 次请求"],
      [
        "估算费用",
        formatMoney(totalUsd, allPriced),
        state.currency === "CNY" ? "按 1 USD ≈ ¥" + USD_TO_CNY : "美元口径",
      ],
      [
        "Token 均价",
        formatMoney(avgPer1M, allPriced) + "/1M",
        totalTokens > 0 ? "综合输入输出缓存" : "暂无用量",
      ],
      [
        "桌面端与代理",
        snap.proxy && snap.proxy.status === "connected" ? "已连代理" : "未连接",
        "v" + (snap.appVersion || "-") + " · " + (snap.proxy && snap.proxy.selected ? snap.proxy.selected : "未选节点"),
      ],
    ].forEach(function (kpi) {
      var kc = el("div", "kpi-card");
      kc.append(el("div", "kpi-label", kpi[0]), el("div", "kpi-value", kpi[1]), el("div", "kpi-foot", kpi[2]));
      kpiGrid.appendChild(kc);
    });
    nodes.push(kpiGrid);

    // Provider Breakdown
    var provCard = el("section", "card");
    var ph = el("div", "card-head");
    ph.append(el("h2", "card-title", "平台构成"), el("span", "card-sub", range.matched.length + " 个活跃日"));
    provCard.appendChild(ph);
    var barList = el("div", "bar-list");
    ["codex", "antigravity", "deepseek"].forEach(function (k) {
      var p = provTotals[k];
      var pct = totalTokens > 0 ? Math.round((p.tokens / totalTokens) * 100) : 0;
      var row = el("div");
      var top = el("div", "bar-row-top");
      top.append(
        el("span", "", p.label + " · " + pct + "%"),
        el("span", "card-sub", formatTokens(p.tokens) + " · " + formatMoney(p.usd, p.priced)),
      );
      var track = el("div", "track");
      var fill = el("div", "fill " + k);
      fill.style.width = Math.max(pct, p.tokens > 0 ? 3 : 0) + "%";
      track.appendChild(fill);
      row.append(top, track);
      barList.appendChild(row);
    });
    provCard.appendChild(barList);
    nodes.push(provCard);

    // 14-day Trend Chart
    var trendSource = (snap.daily || []).slice(-14);
    if (trendSource.length) {
      var trendCard = el("section", "card");
      var th = el("div", "card-head");
      th.append(el("h2", "card-title", "近期每日趋势"), el("span", "card-sub", "近 " + trendSource.length + " 个活跃日"));
      trendCard.appendChild(th);
      var maxTok = Math.max.apply(
        null,
        trendSource.map(function (d) {
          return d.totalTokens || 0;
        }).concat([1]),
      );
      var bars = el("div", "trend-bars");
      trendSource.forEach(function (d) {
        var col = el("div", "trend-col");
        var b = el("div", "trend-bar");
        var hPct = Math.max(4, Math.round(((d.totalTokens || 0) / maxTok) * 100));
        b.style.height = hPct + "%";
        b.title = d.day + ": " + formatTokens(d.totalTokens);
        col.append(b, el("span", "trend-lbl", d.day.slice(5)));
        bars.appendChild(col);
      });
      trendCard.appendChild(bars);
      nodes.push(trendCard);
    }

    // Top Models
    var topModels = Object.keys(modelMap)
      .map(function (k) {
        return modelMap[k];
      })
      .sort(function (a, b) {
        return b.tokens - a.tokens;
      })
      .slice(0, 8);
    if (topModels.length) {
      var modelCard = el("section", "card");
      var mh = el("div", "card-head");
      mh.append(el("h2", "card-title", "热门模型"), el("span", "card-sub", "按 Token 排序"));
      modelCard.appendChild(mh);
      topModels.forEach(function (m) {
        var mr = el("div", "model-row");
        mr.append(
          el("div", "model-name", m.name),
          el("div", "model-meta", formatTokens(m.tokens) + " · " + formatMoney(m.usd, m.priced)),
        );
        modelCard.appendChild(mr);
      });
      nodes.push(modelCard);
    }

    // Desktop Live Status
    if (snap.desktop) {
      var footCard = el("section", "card");
      var ds = el("div", "desktop-status-row");
      ["codex", "antigravity"].forEach(function (key) {
        var dInfo = snap.desktop[key] || { open: false, proxyMatched: false };
        var chip = el("span", "status-chip");
        var dot = el("span", "dot " + (dInfo.open && dInfo.proxyMatched ? "ok" : dInfo.open ? "warn" : ""));
        var label = key === "codex" ? "Codex 桌面" : "Antigravity 桌面";
        var stateTxt = !dInfo.open
          ? "未打开"
          : dInfo.proxyMatched
            ? "已打开 · 已接入代理"
            : "已打开 · 未走代理";
        chip.append(dot, document.createTextNode(label + "：" + stateTxt));
        ds.appendChild(chip);
      });
      footCard.appendChild(ds);
      nodes.push(footCard);
    }

    clearAndAppend(tabOverview, nodes);
  }

  function renderBudgetHeroCard(provider, budget) {
    if (!budget) return null;
    var card = el("section", "card");
    var head = el("div", "pool-head");
    var titleText = provider === "codex" ? "Codex 7 天累积池" : "Antigravity 自有模型池";
    head.append(el("h2", "card-title", titleText), el("span", "pool-pct", "周余 " + budget.avgPctText));
    card.appendChild(head);

    var sub = el(
      "div",
      "card-sub",
      budget.validCount +
        " 个有效账号均分 · 累计余量 " +
        Math.round(budget.totalRemainingPct) +
        "% · 预计等值 " +
        formatMoney(budget.remainingUsd, true),
    );
    card.appendChild(sub);

    if (provider === "codex") {
      var toggles = el("div", "pill-row");
      toggles.style.marginTop = "10px";
      budget.models.forEach(function (m) {
        var active = state.codexModelFilter.indexOf(m.id) !== -1;
        var p = el("button", "pill" + (active ? " active" : ""), m.label);
        p.type = "button";
        p.onclick = function () {
          var next = state.codexModelFilter.slice();
          var idx = next.indexOf(m.id);
          if (idx !== -1) {
            if (next.length > 1) next.splice(idx, 1);
          } else {
            next.push(m.id);
          }
          state.codexModelFilter = next;
          try {
            localStorage.setItem(STORAGE_CODEX_MODELS_KEY, JSON.stringify(next));
          } catch {}
          renderQuotasTab();
        };
        toggles.appendChild(p);
      });
      card.appendChild(toggles);
    }

    var modelsBox = el("div", "pool-models");
    budget.models.forEach(function (m) {
      if (provider === "codex" && state.codexModelFilter.indexOf(m.id) === -1) return;
      var chip = el("span", "budget-chip");
      chip.append(document.createTextNode(m.label + " 约 "), el("strong", "", m.formatted));
      modelsBox.appendChild(chip);
    });
    card.appendChild(modelsBox);
    return card;
  }

  function formatResetTime(resetSecOrMs) {
    if (!resetSecOrMs) return "";
    var ms = resetSecOrMs < 1e12 ? resetSecOrMs * 1000 : resetSecOrMs;
    var diff = ms - Date.now();
    if (diff <= 0) return "即将重置";
    var hours = Math.floor(diff / 3600000);
    var mins = Math.floor((diff % 3600000) / 60000);
    if (hours >= 24) {
      var days = Math.floor(hours / 24);
      return days + " 天 " + (hours % 24) + " 小时后重置";
    }
    return (hours > 0 ? hours + " 小时 " : "") + mins + " 分钟后重置";
  }

  function renderQuotasTab() {
    if (!state.snapshot) {
      var empty = el("section", "card empty-state");
      empty.appendChild(
        el(
          "p",
          "",
          state.snapshotMissing
            ? "等待电脑端 Route Desk 上传账号与 3 分钟自动刷新额度快照。"
            : "正在加载账号与额度…",
        ),
      );
      clearAndAppend(tabQuotas, [empty]);
      return;
    }

    var snap = state.snapshot;
    var nodes = [];

    // Weekly Cumulative Pool Cards
    var poolGrid = el("div", "pool-grid");
    if (snap.budgets) {
      var cCard = renderBudgetHeroCard("codex", snap.budgets.codex);
      var aCard = renderBudgetHeroCard("antigravity", snap.budgets.antigravity);
      if (cCard) poolGrid.appendChild(cCard);
      if (aCard) poolGrid.appendChild(aCard);
    }
    if (poolGrid.children.length) nodes.push(poolGrid);

    // Filter Bar
    var filterBar = el("div", "pill-row");
    [
      ["all", "全部账号"],
      ["codex", "Codex"],
      ["antigravity", "Antigravity"],
      ["problem", "登录异常"],
    ].forEach(function (f) {
      var btn = el("button", "pill" + (state.quotaFilter === f[0] ? " active" : ""), f[1]);
      btn.type = "button";
      btn.onclick = function () {
        state.quotaFilter = f[0];
        renderQuotasTab();
      };
      filterBar.appendChild(btn);
    });
    nodes.push(filterBar);

    var accounts = Array.isArray(snap.accounts) ? snap.accounts : [];
    var filtered = accounts.filter(function (acc) {
      if (state.quotaFilter === "codex" || state.quotaFilter === "antigravity") {
        return acc.provider === state.quotaFilter;
      }
      if (state.quotaFilter === "problem") {
        return (acc.variants || []).some(function (v) {
          return Boolean(v.problem);
        });
      }
      return true;
    });

    if (!filtered.length) {
      nodes.push(el("section", "card empty-state", "当前筛选条件下没有账号。"));
      clearAndAppend(tabQuotas, nodes);
      return;
    }

    filtered.forEach(function (acc) {
      var variants = acc.variants || [];
      var hasProblem = variants.some(function (v) {
        return Boolean(v.problem);
      });
      var card = el(
        "article",
        "account-card" + (acc.open ? " is-open" : "") + (hasProblem ? " has-problem" : ""),
      );
      var top = el("div", "account-top");
      top.appendChild(el("div", "account-name", acc.name));

      var badges = el("div", "badge-row");
      badges.appendChild(
        el(
          "span",
          "badge " + acc.provider,
          acc.provider === "codex" ? "Codex" : "Antigravity",
        ),
      );
      if (acc.open) badges.appendChild(el("span", "badge open", "当前运行"));
      if (hasProblem) badges.appendChild(el("span", "badge err", "需重登"));
      top.appendChild(badges);
      card.appendChild(top);

      variants.forEach(function (v, idx) {
        if (variants.length > 1 || (v.accountLabel && v.accountLabel !== v.label)) {
          var vSub = el(
            "div",
            "card-sub",
            (v.accountLabel || v.label) +
              (v.checkedAt ? " · 检查于 " + relativeTime(v.checkedAt) : ""),
          );
          if (idx > 0) vSub.style.marginTop = "10px";
          card.appendChild(vSub);
        } else if (v.checkedAt) {
          card.appendChild(el("div", "card-sub", "上次巡检：" + relativeTime(v.checkedAt)));
        }

        if (v.problem) {
          card.appendChild(el("div", "problem-msg", v.problem));
        }

        (v.windows || []).forEach(function (win) {
          var wrap = el("div", "quota-win");
          var row = el("div", "quota-win-row");
          var rem = Math.max(0, Math.min(100, Number(win.remaining || 0)));
          var resetTxt = formatResetTime(win.reset);
          row.append(
            el("span", "", win.title + (resetTxt ? " · " + resetTxt : "")),
            el("strong", "", rem.toFixed(rem % 1 === 0 ? 0 : 1) + "%"),
          );
          var track = el("div", "track");
          var tone = rem <= 15 ? "danger" : rem <= 40 ? "warn" : "ok";
          var fill = el("div", "fill " + tone);
          fill.style.width = rem + "%";
          track.appendChild(fill);
          wrap.append(row, track);
          card.appendChild(wrap);
        });
      });

      nodes.push(card);
    });

    clearAndAppend(tabQuotas, nodes);
  }

  function openQrModal(title, payload, caption) {
    try {
      qrTitle.textContent = title;
      qrBox.innerHTML = window.RouteQR.toSvg(payload, 3);
      qrCaption.textContent = caption || "";
      qrModal.hidden = false;
    } catch (err) {
      showToast(err && err.message ? err.message : "内容过长，请使用复制按钮导入");
    }
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(successMsg);
        return;
      }
      throw new Error("no clipboard api");
    } catch {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.contentEditable = "true";
      ta.readOnly = false;
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.left = "0";
      ta.style.opacity = "0.01";
      ta.style.fontSize = "16px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        ta.setSelectionRange(0, text.length);
        document.execCommand("copy");
        showToast(successMsg);
      } catch {
        showToast("复制失败，请手动复制");
      }
      ta.remove();
    }
  }

  async function downloadYamlFile(content) {
    try {
      if (typeof File === "function" && navigator.share && navigator.canShare) {
        var file = new File([content], "route-desk-mobile.yaml", {
          type: "text/yaml;charset=utf-8",
        });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: "Route Desk 代理配置",
          });
          showToast("已打开系统分享，可直接导入 Stash / 小火箭 / 文件");
          return;
        }
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }

    var blob = new Blob([content], { type: "text/yaml;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "route-desk-mobile.yaml";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
    showToast("已开始下载 Clash/Mihomo 配置文件");
  }

  function renderProxyTab() {
    var nodes = [];

    // Status Card
    var statusCard = el("section", "card");
    var sh = el("div", "card-head");
    sh.appendChild(el("h2", "card-title", "Route 四地代理网络"));
    var reloadBtn = el("button", "btn-secondary", state.loadingProxy ? "拉取中…" : "刷新节点");
    reloadBtn.type = "button";
    reloadBtn.disabled = state.loadingProxy;
    reloadBtn.onclick = function () {
      void fetchProxySubscription();
    };
    sh.appendChild(reloadBtn);
    statusCard.appendChild(sh);

    if (state.snapshot && state.snapshot.proxy) {
      var p = state.snapshot.proxy;
      var pTxt =
        p.status === "connected"
          ? "桌面端已连接 · 当前线路：" + (p.selected || "自动") + (p.notice ? " (" + p.notice + ")" : "")
          : p.status === "error"
            ? "桌面端代理状态：" + (p.message || "异常")
            : "桌面端代理未开启";
      statusCard.appendChild(el("div", "card-sub", pTxt));
    }

    if (state.proxyError) {
      var errP = el("p", "alert alert-error", state.proxyError);
      errP.style.marginTop = "10px";
      errP.style.marginBottom = "0";
      statusCard.appendChild(errP);
    } else if (state.proxyData) {
      statusCard.appendChild(
        el(
          "p",
          "alert alert-info",
          "已通过同一 Route 账号获取 " + state.proxyData.nodes.length + " 条高速线路，可直接导入手机代理客户端。",
        ),
      );
      statusCard.lastChild.style.marginTop = "10px";
      statusCard.lastChild.style.marginBottom = "0";
    }
    nodes.push(statusCard);

    if (state.loadingProxy && !state.proxyData) {
      nodes.push(el("section", "card empty-state", "正在向 Route 鉴权拉取您的四地代理节点…"));
      clearAndAppend(tabProxy, nodes);
      return;
    }

    if (!state.proxyData) {
      clearAndAppend(tabProxy, nodes);
      return;
    }

    var links = window.RouteProxyUri.buildDeepLinks({
      signedUrl: state.signedSubUrl,
    });
    var allUris = state.proxyData.nodes
      .map(function (n) {
        return n.uri;
      })
      .filter(Boolean);

    // One-tap Subscription & Import Card
    var subCard = el("section", "card");
    subCard.appendChild(el("h2", "card-title", "一键接入手机客户端"));
    subCard.appendChild(
      el(
        "p",
        "card-sub",
        state.signedSubUrl
          ? "已生成 24 小时临时加密订阅链接，支持 Shadowrocket / Stash / Clash / FlClash 一键导入。"
          : "支持导出通用 Clash/Mihomo 配置文件或批量复制节点分享链接导入。",
      ),
    );

    var grid = el("div", "action-grid");
    if (state.signedSubUrl && links.shadowrocketSub) {
      var srLink = el("a", "btn-secondary", "Shadowrocket 订阅");
      srLink.href = links.shadowrocketSub;
      grid.appendChild(srLink);

      var stashLink = el("a", "btn-secondary", "Stash 一键导入");
      stashLink.href = links.stash;
      grid.appendChild(stashLink);

      if (links.loon) {
        var loonLink = el("a", "btn-secondary", "Loon 一键导入");
        loonLink.href = links.loon;
        grid.appendChild(loonLink);
      }

      var clashLink = el("a", "btn-secondary", "Clash / FlClash");
      clashLink.href = links.clash;
      grid.appendChild(clashLink);

      var copySubBtn = el("button", "btn-secondary", "复制 HTTPS 订阅");
      copySubBtn.type = "button";
      copySubBtn.onclick = function () {
        void copyText(state.signedSubUrl, "已复制 24 小时临时订阅链接");
      };
      grid.appendChild(copySubBtn);
    }

    var dlYamlBtn = el(
      "button",
      "btn-secondary",
      isIOS() ? "分享 / 保存 YAML" : "下载 Clash YAML",
    );
    dlYamlBtn.type = "button";
    dlYamlBtn.onclick = function () {
      void downloadYamlFile(state.proxyYamlMobile);
    };
    grid.appendChild(dlYamlBtn);

    var copyYamlBtn = el("button", "btn-secondary", "复制完整配置 YAML");
    copyYamlBtn.type = "button";
    copyYamlBtn.onclick = function () {
      void copyText(state.proxyYamlMobile, "已复制完整 Clash/Mihomo 配置");
    };
    grid.appendChild(copyYamlBtn);

    if (allUris.length) {
      var copyAllBtn = el("button", "btn-secondary", "复制全部节点链接");
      copyAllBtn.type = "button";
      copyAllBtn.onclick = function () {
        void copyText(allUris.join("\n"), "已复制全部 " + allUris.length + " 条节点链接");
      };
      grid.appendChild(copyAllBtn);

      var copyB64Btn = el("button", "btn-secondary", "复制 Base64 订阅");
      copyB64Btn.type = "button";
      copyB64Btn.onclick = function () {
        var b64 = window.RouteProxyUri.encodeBase64Utf8(allUris.join("\n"));
        void copyText(b64, "已复制 Base64 通用订阅内容");
      };
      grid.appendChild(copyB64Btn);
    }

    subCard.appendChild(grid);

    var guide = document.createElement("details");
    guide.className = "ios-guide";
    var guideSum = document.createElement("summary");
    guideSum.textContent = "iPhone / iPad 快速接入说明";
    var guideList = document.createElement("ol");
    [
      "若已安装 Shadowrocket / Stash / Loon，且上方出现一键导入按钮，直接轻点即可拉起客户端订阅；",
      "使用 Stash 也可点击「分享 / 保存 YAML」，直接在系统分享面板中发送到 Stash 使用；",
      "在 Shadowrocket 中也可点击下方任意节点的「导入小火箭」或「二维码」扫码添加单条节点，或点击「复制 Base64 订阅」后在软件内从剪贴板导入。",
    ].forEach(function (stepTxt) {
      var li = document.createElement("li");
      li.textContent = stepTxt;
      guideList.appendChild(li);
    });
    guide.append(guideSum, guideList);
    subCard.appendChild(guide);

    nodes.push(subCard);

    // Individual Nodes Card
    var listCard = el("section", "card");
    var lh = el("div", "card-head");
    lh.append(
      el("h2", "card-title", "节点列表"),
      el("span", "card-sub", "共 " + state.proxyData.nodes.length + " 个节点"),
    );
    listCard.appendChild(lh);

    var nWrap = el("div", "bar-list");
    state.proxyData.nodes.forEach(function (node) {
      var nc = el("div", "node-card");
      var nt = el("div", "node-top");
      nt.append(
        el("span", "node-name", node.name),
        el("span", "badge", node.type.toUpperCase()),
      );
      nc.appendChild(nt);
      nc.appendChild(el("div", "node-sub", node.server + ":" + node.port));

      if (node.uri) {
        var na = el("div", "node-actions");
        var cBtn = el("button", "btn-secondary", "复制链接");
        cBtn.type = "button";
        cBtn.onclick = function () {
          void copyText(node.uri, "已复制节点：" + node.name);
        };
        var qBtn = el("button", "btn-secondary", "二维码");
        qBtn.type = "button";
        qBtn.onclick = function () {
          openQrModal(node.name, node.uri, "使用 Shadowrocket / Clash / v2rayNG 扫码添加");
        };
        var srNodeUri = links.shadowrocketNode(node.uri);
        na.append(cBtn, qBtn);
        if (srNodeUri) {
          var srBtn = el("a", "btn-secondary", "导入小火箭");
          srBtn.href = srNodeUri;
          na.appendChild(srBtn);
        }
        nc.appendChild(na);
      }
      nWrap.appendChild(nc);
    });
    listCard.appendChild(nWrap);
    nodes.push(listCard);

    clearAndAppend(tabProxy, nodes);
  }

  function renderActiveTab() {
    tabOverview.hidden = state.activeTab !== "overview";
    tabQuotas.hidden = state.activeTab !== "quotas";
    tabProxy.hidden = state.activeTab !== "proxy";
    navButtons.forEach(function (btn) {
      btn.classList.toggle("active", btn.dataset.tab === state.activeTab);
    });
    if (state.activeTab === "overview") renderOverviewTab();
    else if (state.activeTab === "quotas") renderQuotasTab();
    else if (state.activeTab === "proxy") {
      if (!state.proxyData && !state.loadingProxy && !state.proxyError) {
        void fetchProxySubscription();
      } else {
        renderProxyTab();
      }
    }
  }

  // Event wiring
  loginForm.addEventListener("submit", async function (e) {
    e.preventDefault();
    var username = loginUserInput.value.trim();
    var password = loginPassInput.value;
    if (!username || !password) return;
    loginErrorEl.hidden = true;
    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = "正在登录…";
    try {
      await loginWithPassword(username, password);
      loginPassInput.value = "";
      renderAuthView("");
      startPolling();
      void fetchSnapshot();
      void fetchProxySubscription();
    } catch (err) {
      loginErrorEl.textContent = err && err.message ? err.message : "登录失败，请重试";
      loginErrorEl.hidden = false;
    } finally {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = "登录并同步数据";
    }
  });

  navButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.activeTab = btn.dataset.tab || "overview";
      renderActiveTab();
    });
  });

  refreshAllBtn.addEventListener("click", function () {
    void fetchSnapshot();
    if (state.activeTab === "proxy") void fetchProxySubscription();
  });

  logoutBtn.addEventListener("click", function () {
    void logout();
  });

  qrCloseBtn.addEventListener("click", function () {
    qrModal.hidden = true;
  });

  qrModal.addEventListener("click", function (e) {
    if (e.target === qrModal) qrModal.hidden = true;
  });

  if (iosA2hsClose) {
    iosA2hsClose.addEventListener("click", function () {
      try {
        localStorage.setItem("route_desk_ios_a2hs_dismissed", "1");
      } catch {}
      updateIosBanner();
    });
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && state.session) {
      void fetchSnapshot();
    }
  });

  // Boot: strictly require Route login on startup
  if (state.session) {
    renderAuthView("");
    startPolling();
    void fetchSnapshot();
  } else {
    renderAuthView("");
  }
})();
