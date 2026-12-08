(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RouteQR = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ISO/IEC 18004 QR Code Generator (Byte mode, ECC Level L, Versions 1..14)
  // Zero external dependencies for offline mainland mobile browser rendering.

  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function initGalois() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      EXP[i + 255] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1).fill(0);
      var factor = EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    var gen = rsGenerator(ecCount);
    var res = new Array(data.length + ecCount).fill(0);
    for (var i = 0; i < data.length; i++) res[i] = data[i];
    for (var i = 0; i < data.length; i++) {
      var factor = res[i];
      if (factor !== 0) {
        for (var j = 0; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], factor);
        }
      }
    }
    return res.slice(data.length);
  }

  // [version]: [totalDataCodewordsL, ecPerBlockL, group1Blocks, group1Data, group2Blocks, group2Data, alignmentCoords]
  var VERSIONS = {
    1: [19, 7, 1, 19, 0, 0, []],
    2: [34, 10, 1, 34, 0, 0, [6, 18]],
    3: [55, 15, 1, 55, 0, 0, [6, 22]],
    4: [80, 20, 1, 80, 0, 0, [6, 26]],
    5: [108, 26, 1, 108, 0, 0, [6, 30]],
    6: [136, 18, 2, 68, 0, 0, [6, 34]],
    7: [156, 20, 2, 78, 0, 0, [6, 22, 38]],
    8: [194, 24, 2, 97, 0, 0, [6, 24, 42]],
    9: [232, 30, 2, 116, 0, 0, [6, 26, 46]],
    10: [274, 18, 2, 68, 2, 69, [6, 28, 50]],
    11: [324, 20, 4, 81, 0, 0, [6, 30, 54]],
    12: [370, 24, 2, 92, 2, 93, [6, 32, 58]],
    13: [428, 26, 4, 107, 0, 0, [6, 34, 62]],
    14: [461, 30, 3, 115, 1, 116, [6, 26, 46, 66]],
  };

  function encodeBytes(text) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(String(text || "")));
    }
    var utf8 = unescape(encodeURIComponent(String(text || "")));
    var arr = [];
    for (var i = 0; i < utf8.length; i++) arr.push(utf8.charCodeAt(i));
    return arr;
  }

  function pickVersion(byteLen) {
    for (var v = 1; v <= 14; v++) {
      var capBits = VERSIONS[v][0] * 8;
      var headerBits = 4 + (v >= 10 ? 16 : 8);
      if (headerBits + byteLen * 8 <= capBits) return v;
    }
    throw new Error("QR payload too long (" + byteLen + " bytes)");
  }

  function buildCodewords(bytes, version) {
    var spec = VERSIONS[version];
    var totalData = spec[0];
    var bits = [];

    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    // Mode: Byte (0100)
    pushBits(4, 4);
    pushBits(bytes.length, version >= 10 ? 16 : 8);
    for (var i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    // Terminator + byte alignment
    var maxBits = totalData * 8;
    var term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    var data = [];
    for (var b = 0; b < bits.length; b += 8) {
      var byte = 0;
      for (var k = 0; k < 8; k++) byte = (byte << 1) | bits[b + k];
      data.push(byte);
    }

    var padBytes = [0xec, 0x11];
    var padIdx = 0;
    while (data.length < totalData) {
      data.push(padBytes[padIdx % 2]);
      padIdx++;
    }

    var ecPerBlock = spec[1];
    var g1Count = spec[2];
    var g1Size = spec[3];
    var g2Count = spec[4];
    var g2Size = spec[5];

    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;
    for (var g1 = 0; g1 < g1Count; g1++) {
      var blk1 = data.slice(offset, offset + g1Size);
      offset += g1Size;
      dataBlocks.push(blk1);
      ecBlocks.push(rsEncode(blk1, ecPerBlock));
    }
    for (var g2 = 0; g2 < g2Count; g2++) {
      var blk2 = data.slice(offset, offset + g2Size);
      offset += g2Size;
      dataBlocks.push(blk2);
      ecBlocks.push(rsEncode(blk2, ecPerBlock));
    }

    var maxDataLen = Math.max(g1Size, g2Size);
    var out = [];
    for (var c = 0; c < maxDataLen; c++) {
      for (var d = 0; d < dataBlocks.length; d++) {
        if (c < dataBlocks[d].length) out.push(dataBlocks[d][c]);
      }
    }
    for (var e = 0; e < ecPerBlock; e++) {
      for (var eb = 0; eb < ecBlocks.length; eb++) {
        out.push(ecBlocks[eb][e]);
      }
    }
    return out;
  }

  function formatInfoBits(mask) {
    // ECC Level L = 01
    var data = (1 << 3) | mask;
    var rem = data << 10;
    var gen = 0x537;
    for (var i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= gen << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function versionInfoBits(version) {
    var rem = version << 12;
    var gen = 0x1f25;
    for (var i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) rem ^= gen << (i - 12);
    }
    return (version << 12) | rem;
  }

  function createMatrix(version) {
    var size = version * 4 + 17;
    var modules = [];
    var isFunction = [];
    for (var r = 0; r < size; r++) {
      modules.push(new Uint8Array(size));
      isFunction.push(new Uint8Array(size));
    }

    function setFunc(r, c, dark) {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunction[r][c] = 1;
    }

    function drawFinder(top, left) {
      for (var dy = -1; dy <= 7; dy++) {
        for (var dx = -1; dx <= 7; dx++) {
          var rr = top + dy;
          var cc = left + dx;
          if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
          var dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
          setFunc(rr, cc, dist !== 2 && dist !== 4);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    var align = VERSIONS[version][6];
    for (var i = 0; i < align.length; i++) {
      for (var j = 0; j < align.length; j++) {
        if (
          (i === 0 && j === 0) ||
          (i === 0 && j === align.length - 1) ||
          (i === align.length - 1 && j === 0)
        ) {
          continue;
        }
        var cr = align[i];
        var cc = align[j];
        for (var dy = -2; dy <= 2; dy++) {
          for (var dx = -2; dx <= 2; dx++) {
            setFunc(cr + dy, cc + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1);
          }
        }
      }
    }

    // Timing patterns
    for (var k = 8; k < size - 8; k++) {
      var dark = k % 2 === 0;
      if (!isFunction[6][k]) setFunc(6, k, dark);
      if (!isFunction[k][6]) setFunc(k, 6, dark);
    }

    // Dark module + reserve format areas
    setFunc(size - 8, 8, true);
    for (var f = 0; f < 9; f++) {
      if (f !== 6) {
        isFunction[8][f] = 1;
        isFunction[f][8] = 1;
      }
    }
    for (var f2 = 0; f2 < 8; f2++) {
      isFunction[8][size - 1 - f2] = 1;
      isFunction[size - 1 - f2][8] = 1;
    }

    // Version info reserve (version >= 7)
    if (version >= 7) {
      var vbits = versionInfoBits(version);
      for (var p = 0; p < 18; p++) {
        var bit = ((vbits >>> p) & 1) === 1;
        var a = Math.floor(p / 3);
        var b = size - 11 + (p % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    return { size: size, modules: modules, isFunction: isFunction };
  }

  function placeData(matrix, codewords) {
    var size = matrix.size;
    var bitIdx = 0;
    var totalBits = codewords.length * 8;
    var upward = true;

    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var step = 0; step < size; step++) {
        var r = upward ? size - 1 - step : step;
        for (var dx = 0; dx < 2; dx++) {
          var c = right - dx;
          if (!matrix.isFunction[r][c]) {
            var dark = false;
            if (bitIdx < totalBits) {
              dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
              bitIdx++;
            }
            matrix.modules[r][c] = dark ? 1 : 0;
          }
        }
      }
      upward = !upward;
    }
  }

  function applyMask(modules, isFunction, size, mask) {
    var copy = modules.map(function (row) {
      return new Uint8Array(row);
    });
    for (var r = 0; r < size; r++) {
      for (var c = 0; c < size; c++) {
        if (isFunction[r][c]) continue;
        var inv = false;
        switch (mask) {
          case 0: inv = (r + c) % 2 === 0; break;
          case 1: inv = r % 2 === 0; break;
          case 2: inv = c % 3 === 0; break;
          case 3: inv = (r + c) % 3 === 0; break;
          case 4: inv = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
          case 5: inv = ((r * c) % 2) + ((r * c) % 3) === 0; break;
          case 6: inv = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; break;
          case 7: inv = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; break;
        }
        if (inv) copy[r][c] ^= 1;
      }
    }

    // Write format info
    var fbits = formatInfoBits(mask);
    for (var i = 0; i <= 5; i++) copy[8][i] = (fbits >>> i) & 1;
    copy[8][7] = (fbits >>> 6) & 1;
    copy[8][8] = (fbits >>> 7) & 1;
    copy[7][8] = (fbits >>> 8) & 1;
    for (var i2 = 9; i2 < 15; i2++) copy[14 - i2][8] = (fbits >>> i2) & 1;
    for (var j = 0; j < 8; j++) copy[size - 1 - j][8] = (fbits >>> j) & 1;
    for (var j2 = 8; j2 < 15; j2++) copy[8][size - 15 + j2] = (fbits >>> j2) & 1;

    return copy;
  }

  function penaltyScore(grid, size) {
    var score = 0;
    for (var r = 0; r < size; r++) {
      var runColor = grid[r][0];
      var runLen = 1;
      for (var c = 1; c < size; c++) {
        if (grid[r][c] === runColor) {
          runLen++;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = grid[r][c];
          runLen = 1;
        }
      }
    }
    for (var c2 = 0; c2 < size; c2++) {
      var runColor2 = grid[0][c2];
      var runLen2 = 1;
      for (var r2 = 1; r2 < size; r2++) {
        if (grid[r2][c2] === runColor2) {
          runLen2++;
          if (runLen2 === 5) score += 3;
          else if (runLen2 > 5) score += 1;
        } else {
          runColor2 = grid[r2][c2];
          runLen2 = 1;
        }
      }
    }
    for (var r3 = 0; r3 < size - 1; r3++) {
      for (var c3 = 0; c3 < size - 1; c3++) {
        var v = grid[r3][c3];
        if (v === grid[r3][c3 + 1] && v === grid[r3 + 1][c3] && v === grid[r3 + 1][c3 + 1]) {
          score += 3;
        }
      }
    }
    return score;
  }

  function encodeMatrix(text) {
    var bytes = encodeBytes(text);
    var version = pickVersion(bytes.length);
    var codewords = buildCodewords(bytes, version);
    var matrix = createMatrix(version);
    placeData(matrix, codewords);

    var bestGrid = null;
    var bestScore = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var candidate = applyMask(matrix.modules, matrix.isFunction, matrix.size, mask);
      var score = penaltyScore(candidate, matrix.size);
      if (score < bestScore) {
        bestScore = score;
        bestGrid = candidate;
      }
    }
    return { size: matrix.size, modules: bestGrid, version: version };
  }

  function toSvg(text, quietZone) {
    var q = typeof quietZone === "number" ? quietZone : 3;
    var res = encodeMatrix(text);
    var total = res.size + q * 2;
    var d = [];
    for (var r = 0; r < res.size; r++) {
      for (var c = 0; c < res.size; c++) {
        if (res.modules[r][c]) {
          d.push("M" + (c + q) + "," + (r + q) + "h1v1h-1z");
        }
      }
    }
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      total +
      " " +
      total +
      '" shape-rendering="crispEdges" role="img" aria-label="QR Code">' +
      '<rect width="100%" height="100%" fill="#ffffff"/>' +
      '<path fill="#0b1020" d="' +
      d.join("") +
      '"/></svg>'
    );
  }

  return {
    encodeMatrix: encodeMatrix,
    toSvg: toSvg,
  };
});
