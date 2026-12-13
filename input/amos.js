// 全自動卓（AMOS REXX 系）の点数表示を写真から読み取る。
// 赤い7セグメントLEDの数字4組（左=上家・上=対面・右=下家・中央の大きい数字=自分）を探して読む。
// 外部サービスは使わず、スマホのブラウザ内だけで処理する。点数は100点単位（0250 = 25,000点）。
(function () {
  'use strict';

  // 7セグの点灯パターン（a,b,c,d,e,f,g の順）→ 数字。表示器による違いも含めて複数の形を登録
  const PATTERNS = {
    '1111110': '0', '0110000': '1', '1101101': '2', '1111001': '3', '0110011': '4',
    '1011011': '5', '1011111': '6', '0011111': '6', '1110000': '7', '1110010': '7',
    '1111111': '8', '1111011': '9', '1110011': '9',
  };
  // 各セグメントの中心（桁の枠を 0..1 に正規化）と向き（h=横棒, v=縦棒）
  const SEGS = [
    [0.50, 0.06, 'h'], [0.88, 0.27, 'v'], [0.88, 0.73, 'v'], [0.50, 0.94, 'h'],
    [0.12, 0.73, 'v'], [0.12, 0.27, 'v'], [0.50, 0.50, 'h'],
  ];
  const TOTAL = 1000; // 4人の合計（100点単位）。読み間違いの補正に使う

  // LEDの色：赤〜マゼンタ（緑がほぼ0で青が少しある）。赤い点棒（青が少ない）とは区別できる
  function ledMask(d, n) {
    const m = new Uint8Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      if (r > 90 && g < 80 && b - g > 22 && r - b > 30 && r > g * 2.2) m[i] = 1;
    }
    return m;
  }

  // 横 rx・縦 ry の長方形での膨張（積分画像）
  function dilate(m, W, H, rx, ry) {
    const W1 = W + 1, I = new Int32Array(W1 * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) { row += m[y * W + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; }
    }
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - ry), y1 = Math.min(H, y + ry + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - rx), x1 = Math.min(W, x + rx + 1);
        out[y * W + x] = (I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]) > 0 ? 1 : 0;
      }
    }
    return out;
  }

  // 連結成分。膨張後の塊ごとに、元のLED画素だけを集める
  function blobs(dil, raw, W, H) {
    const lab = new Int32Array(W * H), out = [], stack = [];
    let id = 0;
    for (let s = 0; s < W * H; s++) {
      if (!dil[s] || lab[s]) continue;
      id++;
      const px = [];
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      stack.push(s); lab[s] = id;
      while (stack.length) {
        const q = stack.pop(), x = q % W, y = (q - x) / W;
        if (raw[q]) { px.push(q); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x > 0 && dil[q - 1] && !lab[q - 1]) { lab[q - 1] = id; stack.push(q - 1); }
        if (x < W - 1 && dil[q + 1] && !lab[q + 1]) { lab[q + 1] = id; stack.push(q + 1); }
        if (y > 0 && dil[q - W] && !lab[q - W]) { lab[q - W] = id; stack.push(q - W); }
        if (y < H - 1 && dil[q + W] && !lab[q + W]) { lab[q + W] = id; stack.push(q + W); }
      }
      if (px.length < 15) continue;
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      out.push({px, x0, y0, x1, y1, w, h, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, n: px.length});
    }
    return out;
  }

  // 1組の数字を読む：斜体の傾きを推定 → 傾きを戻して列ごとに区切る → 各桁の7セグを判定
  function readGroup(g, W) {
    const h = g.h, pts = g.px.map(q => [q % W, (q - q % W) / W]);
    const unshear = s => pts.map(([x, y]) => [Math.round(x - s * (g.y1 - y)), y]);
    // 傾き：戻したときに「LEDの無い列」がいちばん多くなる値（桁と桁の間がはっきり空く）
    let best = 0, bestEmpty = -1;
    for (let s = -0.1; s <= 0.36; s += 0.02) {
      const u = unshear(s), xs = u.map(p => p[0]);
      const lo = Math.min(...xs), hi = Math.max(...xs), col = new Uint16Array(hi - lo + 1);
      u.forEach(([x]) => col[x - lo]++);
      let empty = 0; for (let i = 0; i < col.length; i++) if (col[i] === 0) empty++;
      const score = empty / col.length;
      if (score > bestEmpty + 0.004) { bestEmpty = score; best = s; }
    }
    const u = unshear(best), xs = u.map(p => p[0]);
    const lo = Math.min(...xs), hi = Math.max(...xs), GW = hi - lo + 1;
    const bmp = new Uint8Array(GW * h), col = new Uint16Array(GW);
    u.forEach(([x, y]) => { bmp[(y - g.y0) * GW + x - lo] = 1; });
    for (let x = 0; x < GW; x++) for (let y = 0; y < h; y++) col[x] += bmp[y * GW + x];

    // 列のかたまり（＝桁）を見つける
    const minCol = Math.max(1, Math.round(h * 0.04)), runs = [];
    let st = -1;
    for (let x = 0; x <= GW; x++) {
      const lit = x < GW && col[x] >= minCol;
      if (lit && st < 0) st = x;
      if (!lit && st >= 0) { runs.push([st, x - 1]); st = -1; }
    }
    // 1画素だけのすき間はつなぐ（ぼけで途切れた同じ桁）
    const merged = [];
    runs.forEach(r => {
      const p = merged[merged.length - 1];
      if (p && r[0] - p[1] - 1 <= 1) p[1] = r[1]; else merged.push(r.slice());
    });
    // 桁の幅（「1」や記号以外の普通の桁の幅の中央値）。ぼけて2桁がくっついた塊はこの幅で割る
    const wide = merged.map(([a, b]) => b - a + 1).filter(w => w >= h * 0.4 && w <= h * 0.85).sort((x, y) => x - y);
    const dw = wide.length ? wide[Math.floor(wide.length / 2)] : h * 0.6;
    const cells = [];
    merged.forEach(([a, b]) => {
      const w = b - a + 1;
      if (w <= dw * 1.6) { cells.push([a, b]); return; }
      const n = Math.max(2, Math.round((w + dw * 0.3) / (dw * 1.6)));
      const gap = n > 1 ? Math.max(0, (w - n * dw) / (n - 1)) : 0;
      for (let k = 0; k < n; k++) { const s = Math.round(a + k * (dw + gap)); cells.push([s, Math.min(b, Math.round(s + dw - 1))]); }
    });
    while (cells.length > 4) { // 余分な塊（反射など）は画素の少ないものから除く
      let k = 0, kn = 1e9;
      cells.forEach(([a, b], i) => { let n = 0; for (let x = a; x <= b; x++) n += col[x]; if (n < kn) { kn = n; k = i; } });
      cells.splice(k, 1);
    }
    const chars = cells.map(([a, b]) => {
      const w = b - a + 1;
      // 縦の広がり
      let top = h, bot = -1;
      for (let x = a; x <= b; x++) for (let y = 0; y < h; y++) if (bmp[y * GW + x]) { if (y < top) top = y; if (y > bot) bot = y; }
      const vext = (bot - top + 1) / h;
      if (vext < 0.35 && (top + bot) / 2 > h * 0.3 && (top + bot) / 2 < h * 0.7) return {ch: '-', alt: [], dist: 0};
      if (vext < 0.35) return null; // 点などのノイズ
      if (w < Math.max(h * 0.3, dw * 0.55)) return {ch: '1', alt: ['7'], dist: 0};
      // 各セグメントの位置で、点灯している画素の割合を測る。
      // 横棒は棒の長さ方向に並べて縦に±1画素、縦棒は長さ方向に並べて横に±1画素だけ広げて見る（内側の空白を拾わない）
      const fill = SEGS.map(([cu, cv, dir]) => {
        let on = 0, all = 0;
        for (let i = -2; i <= 2; i++) {
          const uu = dir === 'h' ? cu + i * 0.06 : cu, vv = dir === 'h' ? cv : cv + i * 0.05;
          const x = Math.round(a + uu * (w - 1)), y = Math.round(vv * (h - 1));
          if (x < 0 || y < 0 || x >= GW || y >= h) continue;
          let v = bmp[y * GW + x];
          if (dir === 'h') { if (!v && y > 0) v = bmp[(y - 1) * GW + x]; if (!v && y < h - 1) v = bmp[(y + 1) * GW + x]; }
          else { if (!v && x > 0) v = bmp[y * GW + x - 1]; if (!v && x < GW - 1) v = bmp[y * GW + x + 1]; }
          all++; on += v;
        }
        return all ? on / all : 0;
      });
      const bits = fill.map(v => v >= 0.5 ? '1' : '0').join('');
      // 近いパターン順に候補を並べる（合計チェックで使う）
      const cand = Object.entries(PATTERNS).map(([p, ch]) => {
        let d = 0; for (let k = 0; k < 7; k++) d += Math.abs((p[k] === '1' ? 1 : 0) - fill[k]);
        return [d, ch];
      }).sort((x, y) => x[0] - y[0]);
      const seen = new Set(), alt = [];
      cand.forEach(([, ch]) => { if (!seen.has(ch)) { seen.add(ch); alt.push(ch); } });
      return {ch: PATTERNS[bits] || alt[0], alt: alt.slice(1, 5), dist: PATTERNS[bits] ? 0 : 1, conf: cand[1][0] - cand[0][0],
        dbg: {a, b, w, h, bits, fill: fill.map(v => +v.toFixed(2))}};
    }).filter(Boolean);
    // 4桁表示の先頭は 0・1（10万点以上）・マイナスのどれか。それ以外に読めたら 0 とみなす
    if (chars.length === 4 && !['0', '1', '-'].includes(chars[0].ch)) chars[0] = Object.assign({}, chars[0], {ch: '0', alt: ['1']});
    return {chars, shear: best};
  }

  function valueOf(chars) {
    const neg = chars[0] && chars[0].ch === '-';
    const t = chars.filter(c => c.ch !== '-').map(c => c.ch).join('');
    const v = parseInt(t, 10);
    return isNaN(v) ? null : (neg ? -v : v);
  }

  // 4組の配置（中央下の大きい数字＋その上に3組）を満たす組み合わせを探す
  const overlap = (a, b) => !(a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0);
  function pickLayout(cands) {
    const groups = cands.filter(c => c.w / c.h >= 2.2 && c.w / c.h <= 7.5 && c.h >= 7);
    if (groups.length < 4) return null;
    let best = null;
    for (const me of groups) {
      const others = groups.filter(g => g !== me && !overlap(g, me) && g.h < me.h * 0.92 && g.h > me.h * 0.4 && g.cy < me.cy && me.cy - g.cy < me.h * 2.2
        && Math.abs(g.cx - me.cx) < me.w * 1.8);
      const left = others.filter(g => g.x1 < me.cx), right = others.filter(g => g.x0 > me.cx), mid = others.filter(g => g.x0 < me.cx && g.x1 > me.cx);
      for (const l of left) for (const t of mid) for (const r of right) {
        if (overlap(l, t) || overlap(t, r) || overlap(l, r)) continue;
        if (!(t.cy < l.cy + l.h * 0.5 && t.cy < r.cy + r.h * 0.5)) continue;
        // 3組は同じ大きさのはず
        const hs = [l.h, t.h, r.h], hr = Math.max(...hs) / Math.min(...hs);
        if (hr > 1.35) continue;
        const score = me.n + l.n + t.n + r.n - (hr - 1) * 2000;
        if (!best || score > best.score) best = {me, l, t, r, score};
      }
    }
    return best;
  }

  // 読み間違いが1桁だけなら、合計が100,000点になる候補に直す
  function fixBySum(rows) {
    const sum = () => rows.reduce((s, r) => s + (valueOf(r.chars) ?? 0), 0);
    if (sum() === TOTAL) return true;
    const slots = [];
    rows.forEach((r, ri) => r.chars.forEach((c, ci) => { if (c.ch !== '-') slots.push([ri, ci]); }));
    // 自信の低い桁から試す
    slots.sort((a, b) => (rows[a[0]].chars[a[1]].conf ?? 9) - (rows[b[0]].chars[b[1]].conf ?? 9));
    for (const [ri, ci] of slots) {
      const c = rows[ri].chars[ci], orig = c.ch;
      for (const ch of c.alt) {
        c.ch = ch;
        if (sum() === TOTAL) { c.fixed = true; return true; }
      }
      c.ch = orig;
    }
    return false;
  }

  // 桁どうしをつなげて「4桁の組」を作る。写真の大きさも、大小の数字で桁の間隔も違うので、
  // つなげる幅を変えて作った塊を全部候補にして、配置に合う4組を選ぶ
  function detect(cv, W, H) {
    const raw = ledMask(cv.getContext('2d', {willReadFrequently: true}).getImageData(0, 0, W, H).data, W * H);
    const pool = [], seen = new Set();
    const add = b => { const key = b.x0 + ',' + b.y0 + ',' + b.x1 + ',' + b.y1; if (!seen.has(key)) { seen.add(key); pool.push(b); } };
    for (const rx of [2, 3, 4, 5, 6, 8, 10, 12, 14, 17, 20, 24, 29, 35]) {
      const bl = blobs(dilate(raw, W, H, rx, Math.max(1, Math.round(rx / 3))), raw, W, H);
      bl.forEach(add);
      if (rx <= 4) linkDigits(bl, W).forEach(add);
    }
    return pickLayout(pool);
  }

  // 1桁ずつの塊を、高さがそろって横に並ぶものどうしでつないで組にする
  // （大きい数字と小さい数字が近くても混ざらない）
  function linkDigits(bl, W) {
    const dg = bl.filter(b => b.h >= 7 && b.w / b.h >= 0.1 && b.w / b.h <= 1.1);
    const dash = bl.filter(b => b.w / b.h >= 1.5 && b.w >= 4);
    const par = dg.map((_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
    for (let i = 0; i < dg.length; i++) for (let j = 0; j < dg.length; j++) {
      if (i === j) continue;
      const p = dg[i], q = dg[j], hh = Math.max(p.h, q.h), ratio = p.h / q.h;
      if (ratio < 0.8 || ratio > 1.25 || Math.abs(p.cy - q.cy) > hh * 0.25) continue;
      const gap = q.x0 - p.x1;
      if (gap < -hh * 0.05 || gap > hh * 1.1) continue;
      par[find(i)] = find(j);
    }
    const gm = new Map();
    dg.forEach((d, i) => { const k = find(i); if (!gm.has(k)) gm.set(k, []); gm.get(k).push(d); });
    const out = [];
    gm.forEach(ds => {
      if (ds.length < 2) return;
      const h = Math.max(...ds.map(d => d.h)), x0 = Math.min(...ds.map(d => d.x0));
      const cy = ds.reduce((s, d) => s + d.cy, 0) / ds.length;
      // 左隣のマイナス記号も組に入れる
      const minus = dash.find(d => Math.abs(d.cy - cy) < h * 0.2 && d.x1 < x0 && x0 - d.x1 < h * 1.1 && d.w < h * 1.2);
      const parts = minus ? ds.concat([minus]) : ds;
      const px = [].concat(...parts.map(d => d.px));
      const g = {px, x0: Math.min(...parts.map(d => d.x0)), y0: Math.min(...parts.map(d => d.y0)), x1: Math.max(...parts.map(d => d.x1)), y1: Math.max(...parts.map(d => d.y1)), n: px.length};
      g.w = g.x1 - g.x0 + 1; g.h = g.y1 - g.y0 + 1; g.cx = (g.x0 + g.x1) / 2; g.cy = (g.y0 + g.y1) / 2;
      out.push(g);
    });
    return out;
  }

  // 写真（img / canvas）を読む。戻り値の点数は100点単位
  function readAmos(img, opts) {
    const quick = !!(opts && opts.quick); // カメラ映像を連続で読むときは、回して探し直す処理を省いて速くする
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const W = Math.min(1000, iw), sc = W / iw, H = Math.round(ih * sc);
    let cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    cv.getContext('2d', {willReadFrequently: true}).drawImage(img, 0, 0, W, H);
    const rotated = (src, ang, cx0, cy0) => {
      const rc = document.createElement('canvas'); rc.width = W; rc.height = H;
      const x = rc.getContext('2d', {willReadFrequently: true});
      x.translate(cx0, cy0); x.rotate(ang); x.translate(-cx0, -cy0);
      x.drawImage(src, 0, 0);
      return rc;
    };
    let lay = detect(cv, W, H);
    // 大きく傾いていて見つからないときは、少し回して探し直す
    for (const deg of quick ? [] : [5, -5, 10, -10]) {
      if (lay) break;
      const rc = rotated(cv, deg * Math.PI / 180, W / 2, H / 2), l2 = detect(rc, W, H);
      if (l2) { lay = l2; cv = rc; }
    }
    // 写真が傾いていたら水平に直して読み直す（左右の数字は実物では同じ高さにある）
    if (lay) {
      const ang = Math.atan2(lay.r.cy - lay.l.cy, lay.r.cx - lay.l.cx);
      if (Math.abs(ang) > 0.008) {
        const rc = rotated(cv, -ang, lay.me.cx, lay.me.cy), lay2 = detect(rc, W, H);
        if (lay2) { lay = lay2; cv = rc; }
      }
    }
    let bestRes = null;
    if (lay) {
      const rows = [lay.l, lay.t, lay.r, lay.me].map(g => Object.assign(readGroup(g, W), {g}));
      if (rows.every(r => r.chars.length >= 2 && valueOf(r.chars) !== null)) bestRes = {rows, sumOk: fixBySum(rows)};
    }
    if (!bestRes) return {ok: false, reason: '点数表示が見つかりませんでした。表示部全体が入るように、正面から撮ってください'};
    const out = bestRes.rows.map(r => ({
      value: valueOf(r.chars),
      text: r.chars.map(c => c.ch).join(''),
      unsure: r.chars.some(c => c.fixed || c.dist > 0),
      box: {x: r.g.x0 / sc, y: r.g.y0 / sc, w: r.g.w / sc, h: r.g.h / sc},
    }));
    const [left, top, right, self] = out;
    return {ok: true, left, top, right, self, sum: out.reduce((s, x) => s + (x.value || 0), 0), sumOk: bestRes.sumOk};
  }

  // 調査用：LEDと判定した画素と、指定幅でつないだ塊を描く
  function debugAmos(img, rx) {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const W = Math.min(1000, iw), H = Math.round(ih * W / iw);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', {willReadFrequently: true});
    cx.drawImage(img, 0, 0, W, H);
    const raw = ledMask(cx.getImageData(0, 0, W, H).data, W * H);
    const bl = blobs(dilate(raw, W, H, rx, Math.max(1, Math.round(rx / 3))), raw, W, H);
    const out = cx.createImageData(W, H);
    for (let i = 0; i < W * H; i++) { const v = raw[i] ? 255 : 0; out.data[i * 4] = v; out.data[i * 4 + 1] = v; out.data[i * 4 + 2] = v; out.data[i * 4 + 3] = 255; }
    cx.putImageData(out, 0, 0);
    cx.strokeStyle = '#0f0'; cx.lineWidth = 1;
    bl.forEach(b => cx.strokeRect(b.x0, b.y0, b.w, b.h));
    return {canvas: cv, blobs: bl.map(b => ({x0: b.x0, y0: b.y0, w: b.w, h: b.h, n: b.n, ar: +(b.w / b.h).toFixed(2)})), layout: pickLayout(bl)};
  }

  window.readAmos = readAmos;
  window.debugAmos = debugAmos;
  window.__amos = {ledMask, dilate, blobs, pickLayout, readGroup, valueOf};
})();
