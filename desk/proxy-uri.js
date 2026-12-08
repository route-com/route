(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RouteProxyUri = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function encodeBase64Utf8(str) {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(str, "utf8").toString("base64");
    }
    var bytes = new TextEncoder().encode(str);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function stripComment(line) {
    var quote = null;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (quote) {
        if (ch === "\\" && quote === '"') {
          i++;
          continue;
        }
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
          return line.slice(0, i);
        }
      }
    }
    return line;
  }

  function unquote(val) {
    var s = val.trim();
    if (
      (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
      (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
    ) {
      if (s[0] === '"') {
        try {
          return JSON.parse(s);
        } catch {
          return s.slice(1, -1);
        }
      }
      return s.slice(1, -1).replace(/''/g, "'");
    }
    return s;
  }

  function splitTopLevel(str, sep) {
    var out = [];
    var cur = "";
    var depthBrace = 0;
    var depthBracket = 0;
    var quote = null;
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (quote) {
        cur += ch;
        if (ch === "\\" && quote === '"' && i + 1 < str.length) {
          cur += str[++i];
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === "{") {
        depthBrace++;
        cur += ch;
      } else if (ch === "}") {
        depthBrace--;
        cur += ch;
      } else if (ch === "[") {
        depthBracket++;
        cur += ch;
      } else if (ch === "]") {
        depthBracket--;
        cur += ch;
      } else if (ch === sep && depthBrace === 0 && depthBracket === 0) {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim() !== "") out.push(cur);
    return out;
  }

  function findColonIndex(str) {
    var quote = null;
    var depth = 0;
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (quote) {
        if (ch === "\\" && quote === '"') i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      else if (ch === ":" && depth === 0 && (i + 1 === str.length || /\s/.test(str[i + 1]))) {
        return i;
      }
    }
    return -1;
  }

  function parseScalar(raw) {
    var s = raw.trim();
    if (!s) return "";
    if (s.startsWith("{") && s.endsWith("}")) {
      return parseFlowMap(s);
    }
    if (s.startsWith("[") && s.endsWith("]")) {
      var inner = s.slice(1, -1).trim();
      if (!inner) return [];
      return splitTopLevel(inner, ",").map(parseScalar);
    }
    if (
      (s.startsWith('"') && s.endsWith('"')) ||
      (s.startsWith("'") && s.endsWith("'"))
    ) {
      return unquote(s);
    }
    if (s === "true" || s === "True" || s === "TRUE") return true;
    if (s === "false" || s === "False" || s === "FALSE") return false;
    if (s === "null" || s === "~") return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  }

  function parseFlowMap(text) {
    var inner = text.trim();
    if (inner.startsWith("{") && inner.endsWith("}")) {
      inner = inner.slice(1, -1);
    }
    var obj = {};
    var parts = splitTopLevel(inner, ",");
    for (var i = 0; i < parts.length; i++) {
      var colon = findColonIndex(parts[i]);
      if (colon === -1) {
        var rawColon = parts[i].indexOf(":");
        if (rawColon === -1) continue;
        colon = rawColon;
      }
      var k = unquote(parts[i].slice(0, colon));
      var v = parts[i].slice(colon + 1);
      if (k) obj[k] = parseScalar(v);
    }
    return obj;
  }

  function extractTopSection(yamlText, sectionName) {
    var lines = String(yamlText || "").split(/\r?\n/);
    var inSection = false;
    var captured = [];
    for (var i = 0; i < lines.length; i++) {
      var cleaned = stripComment(lines[i]);
      if (!cleaned.trim()) continue;
      if (!inSection) {
        if (new RegExp("^" + sectionName + ":\\s*$").test(cleaned.trimEnd())) {
          inSection = true;
        }
        continue;
      }
      if (/^[^\s-]/.test(cleaned)) break;
      captured.push(cleaned);
    }
    return captured;
  }

  function parseBlockObjectList(sectionLines) {
    var items = [];
    var current = null;
    var currentNestedKey = null;
    var itemIndent = -1;

    for (var i = 0; i < sectionLines.length; i++) {
      var raw = sectionLines[i];
      var matchLead = raw.match(/^(\s*)/);
      var indent = matchLead ? matchLead[1].length : 0;
      var trimmed = raw.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("- ") || trimmed === "-") {
        if (itemIndent === -1 || indent <= itemIndent) {
          itemIndent = indent;
          var afterDash = trimmed.slice(1).trim();
          currentNestedKey = null;
          if (afterDash.startsWith("{") && afterDash.endsWith("}")) {
            current = parseFlowMap(afterDash);
            items.push(current);
            continue;
          }
          current = {};
          items.push(current);
          if (afterDash) {
            var ci = findColonIndex(afterDash);
            if (ci !== -1) {
              var key = unquote(afterDash.slice(0, ci));
              var val = afterDash.slice(ci + 1).trim();
              if (val === "") currentNestedKey = key;
              else current[key] = parseScalar(val);
            }
          }
          continue;
        }
      }

      if (!current) continue;

      if (currentNestedKey && indent > itemIndent + 2) {
        if (trimmed.startsWith("- ")) {
          if (!Array.isArray(current[currentNestedKey])) {
            current[currentNestedKey] = [];
          }
          current[currentNestedKey].push(parseScalar(trimmed.slice(2)));
          continue;
        }
        var nci = findColonIndex(trimmed);
        if (nci !== -1) {
          if (
            typeof current[currentNestedKey] !== "object" ||
            current[currentNestedKey] === null ||
            Array.isArray(current[currentNestedKey])
          ) {
            current[currentNestedKey] = {};
          }
          var nk = unquote(trimmed.slice(0, nci));
          var nv = trimmed.slice(nci + 1).trim();
          current[currentNestedKey][nk] = parseScalar(nv);
          continue;
        }
      }

      var fci = findColonIndex(trimmed);
      if (fci !== -1) {
        var fk = unquote(trimmed.slice(0, fci));
        var fv = trimmed.slice(fci + 1).trim();
        if (fv === "") {
          currentNestedKey = fk;
          if (!(fk in current)) current[fk] = {};
        } else {
          currentNestedKey = null;
          current[fk] = parseScalar(fv);
        }
      }
    }

    return items;
  }

  function hostForUri(server) {
    var s = String(server || "").trim();
    if (s.includes(":") && !s.startsWith("[")) return "[" + s + "]";
    return s;
  }

  function queryString(params) {
    var parts = [];
    for (var i = 0; i < params.length; i++) {
      var k = params[i][0];
      var v = params[i][1];
      if (v === undefined || v === null || v === "") continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
    }
    return parts.length ? "?" + parts.join("&") : "";
  }

  function proxyToUri(p) {
    if (!p || !p.type || !p.server || !p.port) return null;
    var type = String(p.type).toLowerCase();
    var name = p.name ? "#" + encodeURIComponent(String(p.name)) : "";
    var host = hostForUri(p.server);
    var port = String(p.port);
    var sni = p.servername || p.sni || "";
    var fp = p["client-fingerprint"] || "";
    var insecure = p["skip-cert-verify"] ? "1" : "";
    var alpn = Array.isArray(p.alpn) ? p.alpn.join(",") : p.alpn || "";
    var network = p.network || "tcp";
    var wsOpts = p["ws-opts"] || {};
    var grpcOpts = p["grpc-opts"] || {};
    var realityOpts = p["reality-opts"] || {};

    if (type === "vless") {
      var hasReality = Boolean(realityOpts && realityOpts["public-key"]);
      var security = hasReality ? "reality" : p.tls ? "tls" : "none";
      var params = [
        ["encryption", "none"],
        ["security", security],
        ["type", network],
        ["sni", sni],
        ["fp", fp],
        ["flow", p.flow || ""],
        ["alpn", alpn],
      ];
      if (hasReality) {
        params.push(["pbk", realityOpts["public-key"]]);
        params.push(["sid", realityOpts["short-id"] || ""]);
      }
      if (insecure && security === "tls") params.push(["allowInsecure", "1"]);
      if (network === "ws") {
        params.push(["path", wsOpts.path || "/"]);
        if (wsOpts.headers && wsOpts.headers.Host) {
          params.push(["host", wsOpts.headers.Host]);
        }
      } else if (network === "grpc" && grpcOpts["grpc-service-name"]) {
        params.push(["serviceName", grpcOpts["grpc-service-name"]]);
      }
      return (
        "vless://" +
        encodeURIComponent(String(p.uuid || "")) +
        "@" +
        host +
        ":" +
        port +
        queryString(params) +
        name
      );
    }

    if (type === "vmess") {
      var payload = {
        v: "2",
        ps: String(p.name || p.server),
        add: String(p.server),
        port: String(p.port),
        id: String(p.uuid || ""),
        aid: String(p.alterId || 0),
        scy: String(p.cipher || "auto"),
        net: String(network),
        type: "none",
        host: (wsOpts.headers && wsOpts.headers.Host) || sni || "",
        path: wsOpts.path || grpcOpts["grpc-service-name"] || "",
        tls: p.tls ? "tls" : "",
        sni: sni,
      };
      return "vmess://" + encodeBase64Utf8(JSON.stringify(payload));
    }

    if (type === "trojan") {
      var trojanParams = [
        ["security", "tls"],
        ["sni", sni],
        ["fp", fp],
        ["alpn", alpn],
        ["allowInsecure", insecure],
        ["type", network === "tcp" ? "" : network],
      ];
      if (network === "ws") {
        trojanParams.push(["path", wsOpts.path || "/"]);
        if (wsOpts.headers && wsOpts.headers.Host) {
          trojanParams.push(["host", wsOpts.headers.Host]);
        }
      } else if (network === "grpc" && grpcOpts["grpc-service-name"]) {
        trojanParams.push(["serviceName", grpcOpts["grpc-service-name"]]);
      }
      return (
        "trojan://" +
        encodeURIComponent(String(p.password || "")) +
        "@" +
        host +
        ":" +
        port +
        queryString(trojanParams) +
        name
      );
    }

    if (type === "ss" || type === "shadowsocks") {
      var userinfo = encodeBase64Utf8(
        String(p.cipher || "") + ":" + String(p.password || ""),
      );
      return "ss://" + userinfo + "@" + host + ":" + port + name;
    }

    if (type === "hysteria2" || type === "hy2") {
      var hyParams = [
        ["sni", p.sni || p.servername || ""],
        ["obfs", p.obfs || ""],
        ["obfs-password", p["obfs-password"] || ""],
        ["insecure", insecure],
        ["alpn", alpn],
      ];
      return (
        "hysteria2://" +
        encodeURIComponent(String(p.password || "")) +
        "@" +
        host +
        ":" +
        port +
        queryString(hyParams) +
        name
      );
    }

    if (type === "tuic") {
      var tuicParams = [
        ["sni", p.sni || p.servername || ""],
        ["congestion_control", p["congestion-controller"] || "bbr"],
        ["alpn", alpn],
        ["allow_insecure", insecure],
      ];
      return (
        "tuic://" +
        encodeURIComponent(String(p.uuid || "")) +
        ":" +
        encodeURIComponent(String(p.password || "")) +
        "@" +
        host +
        ":" +
        port +
        queryString(tuicParams) +
        name
      );
    }

    if (type === "anytls") {
      var anyParams = [
        ["sni", p.sni || p.servername || ""],
        ["fp", fp],
        ["insecure", insecure],
      ];
      return (
        "anytls://" +
        encodeURIComponent(String(p.password || "")) +
        "@" +
        host +
        ":" +
        port +
        queryString(anyParams) +
        name
      );
    }

    if (type === "socks5" || type === "http") {
      var auth = p.username
        ? encodeURIComponent(String(p.username)) +
          ":" +
          encodeURIComponent(String(p.password || "")) +
          "@"
        : "";
      return type + "://" + auth + host + ":" + port + name;
    }

    return null;
  }

  function parseSubscriptionYaml(yamlText) {
    var proxyLines = extractTopSection(yamlText, "proxies");
    var groupLines = extractTopSection(yamlText, "proxy-groups");
    var rawProxies = parseBlockObjectList(proxyLines);
    var groups = parseBlockObjectList(groupLines);
    var nodes = [];
    for (var i = 0; i < rawProxies.length; i++) {
      var raw = rawProxies[i];
      if (!raw || !raw.type || !raw.server || !raw.port) continue;
      nodes.push({
        name: String(raw.name || raw.server),
        type: String(raw.type).toLowerCase(),
        server: String(raw.server),
        port: Number(raw.port),
        uri: proxyToUri(raw),
        raw: raw,
      });
    }
    return {
      nodes: nodes,
      groups: groups,
      rawYaml: String(yamlText || ""),
    };
  }

  function buildMobileClashYaml(rawYaml) {
    var base = String(rawYaml || "").trim();
    var lines = base.split(/\r?\n/);
    var filtered = [];
    var skipTopKeys = {
      port: true,
      "socks-port": true,
      "mixed-port": true,
      "external-controller": true,
      secret: true,
      "allow-lan": true,
      "bind-address": true,
    };
    var skippingBlock = false;
    var hasRules = /^rules:\s*$/m.test(base);

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var m = line.match(/^([A-Za-z0-9_-]+):/);
      if (m) {
        if (skipTopKeys[m[1]]) {
          skippingBlock = true;
          continue;
        }
        skippingBlock = false;
      } else if (skippingBlock && /^\s/.test(line)) {
        continue;
      } else {
        skippingBlock = false;
      }
      filtered.push(line);
    }

    var prefix = [
      "mixed-port: 7890",
      "allow-lan: false",
      "mode: rule",
      "log-level: warning",
      "ipv6: false",
      "keep-alive-interval: 15",
      "",
    ].join("\n");

    var result = prefix + filtered.join("\n").trim();
    if (!hasRules) {
      var groupLines = extractTopSection(base, "proxy-groups");
      var groups = parseBlockObjectList(groupLines);
      var egress = groups.length && groups[0].name ? groups[0].name : "出口选择";
      result +=
        "\n\nrules:\n" +
        [
          "  - DOMAIN-SUFFIX,googleapis.com," + egress,
          "  - DOMAIN-SUFFIX,google.com," + egress,
          "  - DOMAIN-SUFFIX,googleusercontent.com," + egress,
          "  - DOMAIN-SUFFIX,gstatic.com," + egress,
          "  - DOMAIN-SUFFIX,openai.com," + egress,
          "  - DOMAIN-SUFFIX,chatgpt.com," + egress,
          "  - DOMAIN-SUFFIX,oaistatic.com," + egress,
          "  - DOMAIN-SUFFIX,oaiusercontent.com," + egress,
          "  - DOMAIN-SUFFIX,cn,DIRECT",
          "  - GEOIP,PRIVATE,DIRECT,no-resolve",
          "  - GEOIP,CN,DIRECT",
          "  - MATCH," + egress,
        ].join("\n");
    }
    return result + "\n";
  }

  function buildDeepLinks(input) {
    var signedUrl = input && input.signedUrl ? String(input.signedUrl) : "";
    var encodedUrl = signedUrl ? encodeURIComponent(signedUrl) : "";
    return {
      shadowrocketSub: signedUrl
        ? "shadowrocket://add/sub://" + encodeBase64Utf8(signedUrl) + "?remark=Route%20Desk"
        : null,
      stash: signedUrl ? "stash://install-config?url=" + encodedUrl : null,
      loon: signedUrl ? "loon://import?sub=" + encodedUrl : null,
      clash: signedUrl
        ? "clash://install-config?url=" + encodedUrl + "&name=Route%20Desk"
        : null,
      shadowrocketNode: function (nodeUri) {
        return nodeUri
          ? "shadowrocket://add/" + encodeBase64Utf8(nodeUri)
          : null;
      },
    };
  }

  return {
    encodeBase64Utf8: encodeBase64Utf8,
    proxyToUri: proxyToUri,
    parseSubscriptionYaml: parseSubscriptionYaml,
    buildMobileClashYaml: buildMobileClashYaml,
    buildDeepLinks: buildDeepLinks,
  };
});
