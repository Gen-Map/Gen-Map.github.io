/* Page logic: teaser charts, gallery, method animation, interactive 3D comparison, scaling, convergence and compute
   charts, VAE and generation comparisons, token grid, tables. */
(function () {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (tag, attrs = {}, html = "") => { const e = document.createElement(tag); Object.assign(e, attrs); if (html) e.innerHTML = html; return e; };
  const fmt = (x, d = 3) => (x == null || !isFinite(x) ? "–" : x.toFixed(d));
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const onVisible = (node, fn, threshold = 0.35) => {
    if (!window.IntersectionObserver) { fn(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); fn(); } }, { threshold });
    io.observe(node);
  };

  // ---------- page contents ----------
  function initContents() {
    const nav = $(".contents"), toggle = $(".contents-toggle", nav);
    const links = $$("#section-links a", nav);
    const targets = links.map(link => document.getElementById(link.hash.slice(1)));
    let active = links[0];
    function highlight() {
      // A group heading and its first subsection can both be visible.
      const line = toggle.offsetHeight + 84;
      let i = targets.length - 1;
      if (scrollY + innerHeight < document.documentElement.scrollHeight - 2) {
        while (i > 0 && targets[i].getBoundingClientRect().top > line) i--;
      } else if (location.hash === "#acknowledgments" && $("#acknowledgments").getBoundingClientRect().top >= toggle.offsetHeight) {
        i = targets.indexOf($("#acknowledgments"));
      }
      const current = links[i];
      const group = current.parentElement;
      const visible = group.hidden ? $("a", group.previousElementSibling) : current;
      if (visible === active && $("span", toggle).textContent === current.textContent) return;
      active.removeAttribute("aria-current");
      active = visible;
      active.setAttribute("aria-current", "location");
      $("span", toggle).textContent = current.textContent;
    }
    $$(".contents-row button", nav).forEach(button => {
      const group = document.getElementById(button.getAttribute("aria-controls"));
      button.onclick = () => {
        group.hidden = !group.hidden;
        button.setAttribute("aria-expanded", String(!group.hidden));
        highlight();
      };
    });
    const close = () => toggle.setAttribute("aria-expanded", "false");
    toggle.onclick = () => toggle.setAttribute("aria-expanded", toggle.getAttribute("aria-expanded") !== "true");
    nav.addEventListener("click", e => { if (e.target.closest("a")) close(); });
    nav.addEventListener("keydown", e => {
      if (e.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
        close();
        toggle.focus();
      }
    });
    const closeOutside = e => { if (!nav.contains(e.target)) close(); };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    window.addEventListener("scroll", highlight, { passive: true });
    window.addEventListener("hashchange", highlight);
    window.addEventListener("resize", highlight);
    window.addEventListener("load", highlight);
    highlight();
  }

  function initCitation() {
    const button = $("#copy-bibtex"), code = $("#bibtex");
    let timer;
    button.onclick = async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = "Copied!";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = "Selected";
      }
      timer = setTimeout(() => { button.textContent = "Copy"; }, 2000);
    };
  }

  // ---------- data loading through <script> tags (works from file://) ----------
  const pending = {};
  function loadData(key, src) {
    window.GM_DATA = window.GM_DATA || {};
    if (GM_DATA[key]) return Promise.resolve(GM_DATA[key]);
    if (!pending[key]) pending[key] = new Promise((res, rej) => {
      const s = el("script", { src, async: true });
      s.onload = () => (GM_DATA[key] ? res(GM_DATA[key]) : rej(new Error("no data in " + src)));
      s.onerror = () => rej(new Error("failed to load " + src));
      document.body.appendChild(s);
    });
    return pending[key];
  }

  // ---------- segmented controls ----------
  function seg(id, onChange) {
    const root = document.getElementById(id);
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      $$("button", root).forEach((x) => x.classList.toggle("on", x === b));
      onChange(b.dataset.v);
    });
    return { set: (v) => $$("button", root).forEach((x) => x.classList.toggle("on", x.dataset.v === String(v))) };
  }

  // ---------- thumbnail pickers: a row of small image previews (scenes, pairs, views) ----------
  function thumbStrip(box, items, onPick) {
    box.innerHTML = "";
    const bs = items.map((it) => {
      const b = el("button", { className: "thumb", type: "button" });
      b.setAttribute("aria-label", it.title || String(it.id));
      if (it.title) b.title = it.title;
      b.appendChild(el("img", { src: it.src, alt: "", loading: "lazy", decoding: "async" }));
      b.onclick = () => onPick(it.id);
      box.appendChild(b);
      return b;
    });
    return {
      set(id) {
        bs.forEach((b, i) => {
          const on = items[i].id === id;
          b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false");
          if (on && box.scrollWidth > box.clientWidth + 2) {
            const rb = b.getBoundingClientRect(), rx = box.getBoundingClientRect();
            box.scrollTo({ left: box.scrollLeft + rb.left - rx.left - (rx.width - rb.width) / 2, behavior: "smooth" });
          }
        });
      },
    };
  }

  // ---------- swipe comparison of two images (left: a, right: b), as the Atlas paper page ----------
  function swipe(box) {
    box.innerHTML = `<img class="b" alt=""><img class="a" alt=""><div class="divider"></div><div class="knob">‹›</div>` +
      `<span class="tag l"></span><span class="tag r"></span>`;
    const A = $("img.a", box), B = $("img.b", box), tl = $(".tag.l", box), tr = $(".tag.r", box);
    let drag = false, touched = false;
    const setX = (p) => box.style.setProperty("--x", `${Math.max(0, Math.min(100, p))}%`);
    const fromEv = (e) => { const r = box.getBoundingClientRect(); setX((e.clientX - r.left) / r.width * 100); };
    box.addEventListener("pointerdown", (e) => { drag = true; touched = true; box.setPointerCapture(e.pointerId); fromEv(e); });
    box.addEventListener("pointermove", (e) => { if (drag) fromEv(e); });
    const up = () => { drag = false; };
    box.addEventListener("pointerup", up); box.addEventListener("pointercancel", up);
    setX(50);
    // once, when it first comes into view: a short sweep that shows the divider can be moved
    onVisible(box, () => {
      const t0 = performance.now(), dur = 1900;
      const key = [[0, 50], [0.3, 24], [0.7, 76], [1, 50]];
      const tick = (now) => {
        if (touched) return;
        const u = Math.min(1, (now - t0) / dur);
        let k = 0; while (k < key.length - 2 && u > key[k + 1][0]) k++;
        const [u0, x0] = key[k], [u1, x1] = key[k + 1], w = (u - u0) / (u1 - u0), e = w * w * (3 - 2 * w);
        setX(x0 + (x1 - x0) * e);
        if (u < 1) requestAnimationFrame(tick);
      };
      setTimeout(() => requestAnimationFrame(tick), 300);
    }, 0.6);
    return {
      set(srcA, srcB, tagA, tagB, oursRight = true) {
        if (!A.src.endsWith(srcA)) A.src = srcA;
        if (!B.src.endsWith(srcB)) B.src = srcB;
        tl.innerHTML = tagA; tr.innerHTML = tagB;
        tr.classList.toggle("ours", oursRight); tl.classList.toggle("ours", !oursRight);
      },
    };
  }

  // error colour scale of the paper's figures: log(1 + e / 0.02) / log(1 + 0.3 / 0.02)
  const etone = (e) => Math.log1p(e / 0.02) / Math.log1p(0.3 / 0.02);
  function lutGradient(lut) {
    const st = []; for (let i = 0; i <= 8; i++) { const k = Math.round(i / 8 * 255) * 3; st.push(`rgb(${lut[k]},${lut[k + 1]},${lut[k + 2]}) ${i * 12.5}%`); }
    return `linear-gradient(90deg, ${st.join(",")})`;
  }
  const TURBO = "linear-gradient(90deg,#30123b 0%,#4662d7 12%,#36aaf9 25%,#1ae4b6 37%,#72fe5e 50%,#c8ef34 62%,#faba39 75%,#f66b19 87%,#7a0403 100%)";
  function errBar(node, label = "relative error") {
    node.innerHTML = `${label} <span><span class="bar" style="display:block;background:${lutGradient(GM.MAGMA_LUT)}"></span>
      <span class="ticks">${[0, 0.02, 0.1, 0.3].map((t) => `<span style="left:${etone(t) * 100}%">${t}</span>`).join("")}</span></span>`;
  }
  function depthBar(node) {
    node.innerHTML = `near <span class="bar" style="background:${TURBO}"></span> far`;
  }

  // ---------- start views ----------
  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const flatPose = (p) => (Array.isArray(p[0]) ? p.flat() : p);
  /* As the paper's teaser: from behind the cameras, 40 deg above the scene centre (median point), far enough
     to frame 85% of the points; up = mean camera up (OpenCV cameras: -y). */
  function overview(pos, ok, poses) {
    const P = poses.map(flatPose);
    const mean = (f) => norm3(P.reduce((a, p) => add3(a, f(p)), [0, 0, 0]));
    const up = mean((p) => [-p[1], -p[5], -p[9]]), fwd = mean((p) => [p[2], p[6], p[10]]);
    const d = dot3(fwd, up), fh = norm3([fwd[0] - d * up[0], fwd[1] - d * up[1], fwd[2] - d * up[2]]);
    const { t, ext } = extentOf(pos, ok), e = 40 * Math.PI / 180, r = 1.25 * 2.2 * ext;
    return { target: t, eye: [0, 1, 2].map((c) => t[c] + r * (-Math.cos(e) * fh[c] + Math.sin(e) * up[c])), up, fov: 38 };
  }
  /* the scene's centre (median point) and extent (85th-percentile distance from it) from its valid points */
  function extentOf(pos, ok) {
    const n = pos.length / 3, step = Math.max(1, Math.floor(n / 20000)), xs = [[], [], []], idx = [];
    for (let i = 0; i < n; i += step) if (!ok || ok[i]) { idx.push(i); for (let c = 0; c < 3; c++) xs[c].push(pos[i * 3 + c]); }
    const t = xs.map((a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] || 0);
    const ds = idx.map((i) => Math.hypot(pos[i * 3] - t[0], pos[i * 3 + 1] - t[1], pos[i * 3 + 2] - t[2])).sort((x, y) => x - y);
    return { t, ext: ds[Math.floor(ds.length * 0.85)] || 1 };
  }

  const OURS_RGB = [0.81, 0.27, 0.37], BASE_RGB = [0.22, 0.44, 0.73], GT_RGB = [0.45, 0.47, 0.5];
  const VIEW_HEX = ["#e8590c", "#1c7ed6", "#2f9e44", "#ae3ec9"];
  const VIEW_RGB = VIEW_HEX.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255));

  // ---------- cameras, drawn as in VGGT's viewer: a frustum per view with the input image on its image plane ----------
  // Frustum depth: 7.5% of the scene extent. Wide cameras (ScanNet++: 124 deg) get a shallower frustum, so that no
  // image plane is wider than 20% of it.
  const FRUSTUM = 0.075, FRUSTUM_W = 0.2;
  const DEF_CORNERS = [[-0.71, -0.4, 1], [0.71, -0.4, 1], [0.71, 0.4, 1], [-0.71, 0.4, 1]];
  const capCorners = (c) => { const k = Math.min(1, FRUSTUM_W / FRUSTUM / (c[1][0] - c[0][0])); return c.map((r) => r.map((x) => x * k)); };
  // robust line fit r = a t + b: least squares, then again without the samples more than 3 median deviations off
  function fitLine(S) {
    const fit = (T) => { let n = 0, st = 0, sr = 0, stt = 0, str = 0;
      T.forEach(([t, r]) => { n++; st += t; sr += r; stt += t * t; str += t * r; });
      const a = (n * str - st * sr) / (n * stt - st * st || 1); return [a, (sr - a * st) / n]; };
    let [a, b] = fit(S);
    const res = S.map(([t, r]) => Math.abs(r - a * t - b)), med = res.slice().sort((x, y) => x - y)[res.length >> 1];
    const keep = S.filter((_, i) => res[i] <= 3 * med + 1e-9);
    if (keep.length > 20) [a, b] = fit(keep);
    return (t) => a * t + b;
  }
  /* The corner rays at z = 1 (TL, TR, BR, BL, at the first and last grid column and row) of view v's camera
     P (camera-to-world), fitted to the view's own points: in a pinhole camera x/z is linear in the column and
     y/z in the row. So each frustum has the field of view of its camera (the predicted one for a method). */
  function fitCorners(pos, ok, G, v, P0) {
    const P = flatPose(P0), [h, w] = G.views[v], o = G.off[v], n = h * w;
    const step = Math.max(1, Math.floor(n / 6000)), A = [], B = [];
    for (let i = 0; i < n; i += step) {
      const k = o + i; if (!ok[k]) continue;
      const dx = pos[k * 3] - P[3], dy = pos[k * 3 + 1] - P[7], dz = pos[k * 3 + 2] - P[11];
      const z = P[2] * dx + P[6] * dy + P[10] * dz; if (!(z > 1e-6)) continue;
      const col = i % w;
      A.push([col, (P[0] * dx + P[4] * dy + P[8] * dz) / z]);
      B.push([(i - col) / w, (P[1] * dx + P[5] * dy + P[9] * dz) / z]);
    }
    if (A.length < 50) return DEF_CORNERS;
    const fx = fitLine(A), fy = fitLine(B), X = [fx(0), fx(w - 1)], Y = [fy(0), fy(h - 1)];
    const ww = X[1] - X[0], hh = Y[1] - Y[0];
    if (!(ww > 0.1 && ww < 8 && hh > 0.05 && hh < 8)) return DEF_CORNERS;     // implausible field of view
    return [[X[0], Y[0], 1], [X[1], Y[0], 1], [X[1], Y[1], 1], [X[0], Y[1], 1]];
  }
  /* layers for the cameras `poses` of a decoded mesh {pos, ok} on `grid`: frustum lines in `rgb` and, with
     `image`, each view's input image on the frustum's image plane */
  function camLayers(poses, mesh, grid, size, rgb, image) {
    const C = poses.map((P, v) => capCorners(fitCorners(mesh.pos, mesh.ok, grid.G, v, P)));
    const L = [{ ...GM.frustums(poses, size, rgb, C), mode: "lines" }];
    if (image) L.push({ ...GM.imagePlanes(poses, size, C, grid, Math.max(1, Math.round(grid.G.views[0][1] / 128))), noClip: true });
    return L;
  }

  // =====================================================================================
  // Charts: SVG line charts drawn at the container's pixel width (text keeps its size on phones), with a tooltip
  // on hover or tap. Used by the teaser, the convergence and the compute charts.
  // =====================================================================================
  function niceStep(r) { const p = Math.pow(10, Math.floor(Math.log10(r))), f = r / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }
  function mkShape(kind, x, y, r, col) {
    const st = `fill="${col}" stroke="#fff" stroke-width="1.6"`;
    if (kind === "circle") return `<circle class="mk" cx="${x}" cy="${y}" r="${r}" ${st}/>`;
    if (kind === "square") return `<rect class="mk" x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" ${st}/>`;
    if (kind === "triangle") { const h = r * 1.3; return `<polygon class="mk" points="${x},${y - h} ${x + h},${y + h * 0.8} ${x - h},${y + h * 0.8}" ${st}/>`; }
    const d = r * 1.3; return `<polygon class="mk" points="${x},${y - d} ${x + d},${y} ${x},${y + d} ${x - d},${y}" ${st}/>`;
  }
  function legendHTML(items) {
    return items.map((f) => `<span style="color:${f.col}"><svg width="${f.line ? 30 : 18}" height="16" viewBox="0 0 ${f.line ? 30 : 18} 16">` +
      (f.line ? `<line x1="1" x2="29" y1="8" y2="8" stroke="${f.col}" stroke-width="2.6"/>` : "") +
      mkShape(f.mk, f.line ? 15 : 9, 8, 5, f.col) + `</svg>${f.name}</span>`).join("");
  }
  /* Labels next to points where they cover no marker, line or earlier label (as the paper's figures). */
  const LAB_CANDS = [[0, -12, "middle"], [0, 21, "middle"], [10, 4, "start"], [-10, 4, "end"],
    [9, -9, "start"], [-9, -9, "end"], [9, 16, "start"], [-9, 16, "end"]];
  // the name at the end of a line: to its right if free, else above or below
  const END_CANDS = [[9, 4, "start"], [9, -8, "start"], [9, 16, "start"], [0, -12, "middle"], [0, 21, "middle"],
    [-9, -10, "end"], [-9, 18, "end"]];
  function placeLabels(items, obst, bounds, opt = {}) {
    const placed = opt.placed || [], cands = opt.cands || LAB_CANDS; let s = "";
    items.forEach((p) => {
      const w = p.txt.length * (p.fw ? 7.4 : 6.9), h = 13;
      let best = null;
      cands.forEach(([dx, dy, an]) => {
        const x0 = an === "middle" ? p.px + dx - w / 2 : an === "start" ? p.px + dx : p.px + dx - w, y0 = p.py + dy - h + 3;
        const bx = [x0 - 2, y0 - 1, x0 + w + 2, y0 + h + 1];
        let hit = obst.filter(([ox, oy]) => ox > bx[0] - 5 && ox < bx[2] + 5 && oy > bx[1] - 5 && oy < bx[3] + 5).length;
        hit += 50 * placed.filter((q) => !(q[2] < bx[0] || q[0] > bx[2] || q[3] < bx[1] || q[1] > bx[3])).length;
        hit += 100 * (bx[0] < bounds[0] || bx[2] > bounds[2] || bx[1] < bounds[1] || bx[3] > bounds[3]);
        if (!best || hit < best.hit) best = { hit, bx, dx, dy, an };
      });
      if (opt.onlyFree && best.hit > 0) return;
      placed.push(best.bx);
      s += `<text x="${p.px + best.dx}" y="${p.py + best.dy}" font-size="12"${p.fw ? ` font-weight="${p.fw}"` : ""} text-anchor="${best.an}" fill="${p.col}">${p.txt}</text>`;
    });
    return s;
  }
  /* One chart panel. cfg: {title, up, aspect, maxH, padL, padR, x: {log, min, max, ticks, fmt, label},
     y: {log, min, max, ticks, fmt}, series: [{key, name, col, mk, r, w, pts: [{x, y, tip, lab}], end}],
     refs: [{y, name, dash, dy}], prog: {key: 0..1}, sizeLabels} */
  function drawPanel(box, cfg) {
    const W = Math.max(260, Math.round(box.clientWidth || 320));
    const narrow = W < 600;     // phones: a taller panel, and the reference lines without their names (the text says them)
    const H = Math.round(Math.min(cfg.maxH || 1e9, Math.max(cfg.minH || 0, W * ((narrow && cfg.aspectNarrow) || cfg.aspect || 0.8))));
    const L = cfg.padL || (W < 400 ? 46 : 54), R = cfg.padR || 14, T = cfg.title ? 46 : 12, B = 46;
    const X = cfg.x, Y = cfg.y;
    const tx = X.log ? Math.log10 : (v) => v, ty = Y.log ? Math.log10 : (v) => v;
    const x = (v) => L + (tx(v) - tx(X.min)) / (tx(X.max) - tx(X.min)) * (W - L - R);
    const y = (v) => T + (1 - (ty(v) - ty(Y.min)) / (ty(Y.max) - ty(Y.min))) * (H - T - B);
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${cfg.title || ""}">`;
    if (cfg.title) {
      s += `<text x="${L}" y="17" font-size="14.5" font-weight="600" fill="#1b1f24">${cfg.title} ${cfg.up ? "↑" : "↓"}</text>`;
      s += `<text x="${L}" y="34" font-size="12" fill="#69727c">${cfg.up ? "higher is better" : "lower is better"}</text>`;
    }
    const yt = Y.ticks || (() => { const st = niceStep((Y.max - Y.min) / 5), o = []; for (let t = Math.ceil(Y.min / st) * st; t <= Y.max + 1e-12; t += st) o.push(t); return o; })();
    yt.forEach((t) => {
      s += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="#eceff2"/>`;
      s += `<text x="${L - 7}" y="${y(t) + 4}" font-size="11.5" text-anchor="end" fill="#69727c">${Y.fmt(t)}</text>`;
    });
    s += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="#9aa2ab"/>`;
    X.ticks.forEach((t) => {
      s += `<line x1="${x(t)}" x2="${x(t)}" y1="${H - B}" y2="${H - B + 5}" stroke="#9aa2ab"/>`;
      s += `<text x="${x(t)}" y="${H - B + 18}" font-size="11.5" text-anchor="middle" fill="#69727c">${X.fmt(t)}</text>`;
    });
    s += `<text x="${(L + W - R) / 2}" y="${H - 8}" font-size="12.5" text-anchor="middle" fill="#3b424b">${X.label}</text>`;
    (cfg.refs || []).forEach((r) => {
      s += `<line x1="${L}" x2="${W - R}" y1="${y(r.y)}" y2="${y(r.y)}" stroke="#9aa2ab" stroke-width="1.2" stroke-dasharray="${r.dash}"/>`;
      if (!narrow) s += `<text x="${L + 6}" y="${y(r.y) + (r.dy || -5)}" font-size="11" fill="#7b838c">${r.name}</text>`;
    });
    const pts = [], obst = [], labs = [], ends = [];
    (cfg.refs || []).forEach((r) => { for (let px = L; px <= W - R; px += 6) obst.push([px, y(r.y)]); });   // labels keep off them
    cfg.series.forEach((sr) => {
      const p = cfg.prog && sr.key in cfg.prog ? cfg.prog[sr.key] : 1;
      if (p <= 0) return;
      const P = sr.pts.map((q) => ({ ...q, px: x(q.x), py: y(q.y), sr }));
      const f = p * (P.length - 1), k = Math.floor(f + 1e-9), vis = P.slice(0, k + 1);
      let line = vis.map((q) => [q.px, q.py]);
      if (k < P.length - 1) { const u = f - k, a = P[k], b = P[k + 1]; line.push([a.px + (b.px - a.px) * u, a.py + (b.py - a.py) * u]); }
      if (line.length > 1) {
        s += `<polyline fill="none" stroke="${sr.col}" stroke-width="${sr.w || 2.4}" stroke-linejoin="round" stroke-linecap="round" points="${line.map((q) => q.join(",")).join(" ")}"/>`;
        for (let i = 0; i + 1 < line.length; i++) for (let u = 0; u <= 1; u += 0.05)
          obst.push([line[i][0] + (line[i + 1][0] - line[i][0]) * u, line[i][1] + (line[i + 1][1] - line[i][1]) * u]);
      }
      vis.forEach((q) => { pts.push(q); obst.push([q.px, q.py]); if (q.lab) labs.push({ px: q.px, py: q.py, txt: q.lab, col: sr.col }); });
      if (sr.end) { const e = line[line.length - 1]; ends.push({ px: e[0], py: e[1], txt: sr.end, col: sr.col, fw: 600 }); }
    });
    const placed = [];
    if (ends.length) s += placeLabels(ends, obst, [L, T - 4, W + 2, H - B + 4], { placed, cands: END_CANDS, onlyFree: cfg.endsOnlyFree });
    if (labs.length) s += placeLabels(labs, obst, [L, T - 4, W - R, H - B], { placed });
    pts.forEach((q, i) => {
      s += `<g class="pt" data-i="${i}">${mkShape(q.sr.mk, q.px, q.py, q.sr.r || 5, q.sr.col)}<circle cx="${q.px}" cy="${q.py}" r="14" fill="transparent"/></g>`;
    });
    s += "</svg>";
    $$("svg", box).forEach((e) => e.remove());
    box.insertAdjacentHTML("afterbegin", s);
    box._pts = pts; box._W = W;
    if (!box._tip) {
      const tip = el("div", { className: "ctip", hidden: true }); box.appendChild(tip); box._tip = tip;
      const show = (e) => {
        const g = e.target.closest(".pt"); if (!g || !box._pts) { tip.hidden = true; return; }
        const q = box._pts[+g.dataset.i], k = $("svg", box).getBoundingClientRect().width / box._W;
        tip.innerHTML = q.tip; tip.style.left = `${q.px * k}px`; tip.style.top = `${q.py * k}px`; tip.hidden = false;
      };
      box.addEventListener("pointerover", show); box.addEventListener("pointerdown", show);
      box.addEventListener("pointerleave", () => { tip.hidden = true; });
    }
  }
  const resizers = [];
  let rsT = 0;
  window.addEventListener("resize", () => { clearTimeout(rsT); rsT = setTimeout(() => resizers.forEach((f) => f()), 120); });

  const FAM_STYLE = {
    wan: { name: "Video diffusion (Wan)", col: "#cf465e", mk: "circle", line: true },
    dino: { name: "Image SSL (DINO)", col: "#2f66b3", mk: "square", line: true },
    vjepa: { name: "Video SSL (V-JEPA 2.1)", col: "#c07f12", mk: "diamond", line: false },
    flux: { name: "Image diffusion (FLUX.2 [klein] 4B)", col: "#8a4fb5", mk: "triangle", line: false },
  };
  const SHORT = { wan1: "Wan 1.3B", wan5: "Wan 5B", wan14: "Wan 14B", vitl: "DINOv2 ViT-L", vitg: "DINOv2 ViT-G", v3_7b: "DINOv3 7B", vjepa: "V-JEPA 2.1" };

  // ---------- teaser: the paper's three scaling panels, with hover ----------
  function initTeaserCurves() {
    const box = $("#teaser-curves"), D = window.GM_SCALING, C = window.GM_CURVES;
    if (!box || !D || !C) return;
    box.insertAdjacentElement("beforebegin", el("div", { className: "slegend center" }, legendHTML([FAM_STYLE.wan, FAM_STYLE.dino, FAM_STYLE.vjepa])));
    const panels = [0, 1, 2].map(() => { const p = el("div", { className: "cpanel" }); box.appendChild(p); return p; });
    const arms = D.arms.filter((a) => a.fam !== "flux");
    const xs = { log: true, min: 0.2, max: 24, ticks: [0.3, 1, 3, 10], fmt: (t) => `${t}B`, label: "Backbone parameters" };
    const bySize = (m, digits, label) => ["wan", "dino", "vjepa"].map((fam) => {
      const f = FAM_STYLE[fam], A = arms.filter((a) => a.fam === fam).sort((a, b) => a.size - b.size);
      return { key: fam, col: f.col, mk: f.mk, r: 5.5, w: f.line ? 2.6 : 0,
        pts: A.map((a) => ({ x: a.size, y: a.v[m], lab: `${a.size}B`, tip: `<b style="color:${f.col}">${a.name}</b><br>${label}: <b>${a.v[m].toFixed(digits)}</b>` })) };
    });
    const M = "pointmaps_abs_rel";
    const conv = ["wan14", "v3_7b"].map((k) => {
      const c = C.curves.find((q) => q.key === k), f = FAM_STYLE[c.fam];
      return { key: k, col: f.col, mk: f.mk, r: 4, w: 2.4, end: SHORT[k],
        pts: c.ep.map((e, i) => ({ x: e, y: c.v[M][i], tip: `<b style="color:${f.col}">${c.name}</b>, epoch ${e}<br>Pointmap error: <b>${c.v[M][i].toFixed(4)}</b>` })) };
    });
    const cfgs = [
      { title: "Pose AUC@5", up: true, x: xs, y: { min: 64.5, max: 85.5, ticks: [65, 70, 75, 80, 85], fmt: (t) => t }, series: bySize("pose_auc_5", 1, "Pose AUC@5") },
      { title: "Pointmap error", up: false, x: xs, y: { min: 0.0425, max: 0.0590, ticks: [0.045, 0.05, 0.055], fmt: (t) => t.toFixed(3) }, series: bySize(M, 4, "Pointmap error") },
      { title: "Pointmap error over training", up: false, padR: 70, x: { min: 3, max: 52, ticks: [10, 20, 30, 40, 50], fmt: (t) => t, label: "Training epoch (ScanNet++ v2)" },
        y: { log: true, min: 0.042, max: 0.1, ticks: [0.05, 0.06, 0.08, 0.1], fmt: (t) => t.toFixed(2) }, series: conv },
    ];
    const draw = () => panels.forEach((p, i) => drawPanel(p, { aspect: 0.86, ...cfgs[i] }));
    draw(); resizers.push(draw);
  }

  // ---------- convergence (03): DINOv3 7B first, then the two video models, drawn over time ----------
  function initConvergence() {
    const box = $("#conv-charts"), C = window.GM_CURVES; if (!box || !C) return;
    const ST = { v3_7b: { col: "#2f66b3", mk: "square" }, wan5: { col: "#e58a9c", mk: "circle" }, wan14: { col: "#cf465e", mk: "circle" } };
    const keys = ["v3_7b", "wan5", "wan14"];
    $("#conv-legend").innerHTML = legendHTML(keys.map((k) => ({ name: C.curves.find((c) => c.key === k).name, col: ST[k].col, mk: ST[k].mk, line: true })));
    const panels = [0, 1].map(() => { const p = el("div", { className: "cpanel" }); box.appendChild(p); return p; });
    const xs = { min: 3, max: 52, ticks: [10, 20, 30, 40, 50], fmt: (t) => t, label: "Training epoch" };
    const series = (m, digits, label) => keys.map((k) => {
      const c = C.curves.find((q) => q.key === k);
      return { key: k, col: ST[k].col, mk: ST[k].mk, r: 4.2, w: 2.5, end: SHORT[k],
        pts: c.ep.map((e, i) => ({ x: e, y: c.v[m][i], tip: `<b style="color:${ST[k].col}">${c.name}</b>, epoch ${e}<br>${label}: <b>${c.v[m][i].toFixed(digits)}</b>` })) };
    });
    const cfgs = [
      { title: "Pointmap error", up: false, padR: 74, x: xs, y: { log: true, min: 0.042, max: 0.1, ticks: [0.05, 0.06, 0.08, 0.1], fmt: (t) => t.toFixed(2) }, series: series("pointmaps_abs_rel", 4, "Pointmap error") },
      { title: "Pose AUC@5", up: true, padR: 74, x: xs, y: { min: 14, max: 88, ticks: [20, 40, 60, 80], fmt: (t) => t }, series: series("pose_auc_5", 1, "Pose AUC@5") },
    ];
    let prog = { v3_7b: 0, wan5: 0, wan14: 0 }, raf = 0;
    const draw = () => panels.forEach((p, i) => drawPanel(p, { aspect: 0.62, maxH: 380, prog, ...cfgs[i] }));
    const T1 = 2400, GAP = 350, T2 = 2400;
    function play() {
      cancelAnimationFrame(raf);
      const t0 = performance.now();
      const tick = (now) => {
        const t = now - t0;
        prog = { v3_7b: clamp01(t / T1), wan5: clamp01((t - T1 - GAP) / T2), wan14: clamp01((t - T1 - GAP) / T2) };
        draw();
        if (t < T1 + GAP + T2) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    draw(); resizers.push(draw);
    onVisible(box, play, 0.5);
    $("#conv-replay").onclick = play;
  }

  // ---------- compute (03): pointmap error against training compute ----------
  function initCompute() {
    const box = $("#compute-chart"), C = window.GM_CURVES; if (!box || !C) return;
    const ST = { wan5: "#e58a9c", wan14: "#cf465e", v3_7b: "#2f66b3" };
    const p = el("div", { className: "cpanel" }); box.appendChild(p);
    const M = "pointmaps_abs_rel";
    const series = ["v3_7b", "wan5", "wan14"].map((k) => {
      const c = C.curves.find((q) => q.key === k);
      return { key: k, col: ST[k], mk: c.fam === "wan" ? "circle" : "square", r: 4.5, w: 2.4,
        pts: c.ep.map((e, i) => ({ x: c.eflop[i], y: c.v[M][i],
          tip: `<b style="color:${ST[k]}">${c.name}</b>, epoch ${e}<br>Pointmap error: <b>${c.v[M][i].toFixed(4)}</b><br>${Math.round(c.eflop[i])} EFLOP` })) };
    });
    const refs = C.refs.map((r, i) => ({ y: r.v[M], name: r.name, dash: i === 0 ? "6 4" : "2 3", dy: i === 0 ? -6 : 14 }));
    const cfg = { title: "Pointmap error", up: false, padR: 46, aspect: 0.5, aspectNarrow: 1.0, maxH: 440, minH: 300, endsOnlyFree: true,
      x: { log: true, min: 18, max: 700, ticks: [20, 50, 100, 200, 500], fmt: (t) => t, label: "Training compute (EFLOP)" },
      y: { log: true, min: 0.042, max: 0.1, ticks: [0.05, 0.06, 0.08, 0.1], fmt: (t) => t.toFixed(2) }, series, refs };
    box.insertAdjacentElement("beforebegin", el("div", { className: "slegend" },
      legendHTML(series.map((sr) => ({ name: C.curves.find((c) => c.key === sr.key).name, col: sr.col, mk: sr.mk, line: true })))));
    const draw = () => drawPanel(p, cfg);
    draw(); resizers.push(draw);
  }

  // =====================================================================================
  // Gallery: a carousel as on the NeRF project page (one large scene in the middle, its neighbours at the
  // sides, auto-advancing, arrows and thumbnails). The scenes swing on their own and are not interactive.
  // One off-screen WebGL context draws every slide (browsers allow only a few contexts per page).
  // =====================================================================================
  function initGallery() {
    const items = window.GM_GALLERY || [], box = $("#gallery");
    if (!items.length || !box) return;
    const shared = new GM.PointViewer(document.createElement("canvas"), null, { shared: true });
    if (!shared.gl) return;
    const N = items.length, track = $(".ctrack", box), H = Math.floor(N / 2);
    let active = 0;
    const slides = items.map((it, n) => {
      const fig = el("figure", { className: "slide" }), canvas = el("canvas");
      const th = el("div", { className: "thumbs" });
      for (let k = 0; k < it.views; k++) th.appendChild(el("img", { src: `img/${it.dir}/${it.id}_in${k}.webp`, alt: `input ${k + 1}`, style: `border-color:${VIEW_HEX[k]}` }));
      fig.append(canvas, th, el("div", { className: "loading" }, "Loading…"));
      fig.addEventListener("click", () => go(n));
      track.appendChild(fig);
      return { it, fig, canvas, d: null, scene: null, loading: false, phase: n * 1.7 };
    });
    const thumbs = thumbStrip($("#gallery-thumbs"), items.map((it, n) => ({ id: n, src: `img/${it.dir}/${it.id}_in0.webp`, title: it.title || `Scene ${n + 1}` })), (n) => go(n));
    async function load(s) {
      s.loading = true;
      const key = (s.it.dir === "loops" ? "loop/" : "gal/") + s.it.id;
      let d;
      try { d = await loadData(key, `data/${s.it.dir}/${s.it.id}.js`); } catch (e) { return; }
      const grid = GM.decodeGrid({ views: d.views, rgb: d.rgb }, d.q), m = GM.decodeMesh({ b64: d.b64, quad: d.quad }, grid);
      const size = FRUSTUM * d.ext, rays = d.rays.map(capCorners), orbit = new GM.OrbitState();
      orbit.setHome(d.cam.target, d.cam.eye, d.cam.up);
      orbit.dist *= s.it.distanceScale ?? 1;
      // Match the in-the-wild viewer's mesh-only rendering for Smith Hall.
      const surface = { pos: m.pos, col: m.rgb, idx: m.idx };
      if (!s.it.meshOnly) surface.pts = m.pts;
      s.scene = { orbit, fov: d.cam.fov, clip: d.cam.clip || null, base: orbit.yaw,
        layers: shared.prepare([surface, { ...GM.imagePlanes(d.poses, size, rays, grid, 3), noClip: true },
          { ...GM.frustums(d.poses, size, VIEW_RGB, rays), mode: "lines" }]) };
      $(".loading", s.fig).style.display = "none";
    }
    // place every slide by its circular offset d from the active one (-1, 0, 1 on screen); a slide that wraps
    // around the ends jumps without animation
    function layout() {
      slides.forEach((s, n) => {
        const d = ((n - active + N + H) % N) - H;
        const jump = s.d === null || Math.abs(d - s.d) > 1;
        s.fig.style.transition = jump ? "none" : "";
        s.fig.style.transform = `translateX(calc(${d} * (100% + 16px)))`;
        s.fig.style.opacity = d === 0 ? 1 : Math.abs(d) === 1 ? 0.5 : 0;
        s.fig.style.zIndex = d === 0 ? 2 : 1;
        s.fig.classList.toggle("on", d === 0);
        s.fig.setAttribute("aria-hidden", d === 0 ? "false" : "true");
        s.d = d;
        if (Math.abs(d) <= 2 && !s.loading) load(s);
      });
      thumbs.set(active);
    }
    let timer = null, hover = false, seen = !window.IntersectionObserver, autoPlay = seen;
    const restart = () => {
      clearInterval(timer);
      if (autoPlay) timer = setInterval(() => { if (!hover && !document.hidden) go(active + 1, true); }, 8000);
    };
    function go(n, auto) { active = ((n % N) + N) % N; layout(); if (!auto) restart(); }
    $(".carr.prev", box).onclick = () => go(active - 1);
    $(".carr.next", box).onclick = () => go(active + 1);
    box.addEventListener("pointerenter", () => { hover = true; });
    box.addEventListener("pointerleave", () => { hover = false; });
    if (window.IntersectionObserver) new IntersectionObserver(([entry]) => {
      seen = entry.isIntersecting;
      autoPlay = entry.intersectionRatio >= 0.5;
      restart();
    }, { threshold: [0, 0.5] }).observe(box);
    layout(); restart();
    // a slow back-and-forth swing of the three slides on screen, about 20 deg each way, at most 30 frames per second
    let last = 0;
    const tick = (now) => {
      requestAnimationFrame(tick);
      if (!seen || document.hidden || now - last < 33) return;
      last = now;
      slides.forEach((s) => {
        if (Math.abs(s.d) > 1 || !s.scene) return;
        s.scene.orbit.yaw = s.scene.base + 0.36 * Math.sin(now / 12000 * 2 * Math.PI + s.phase);
        shared.renderTo(s.canvas, s.scene);
      });
    };
    requestAnimationFrame(tick);
  }

  // =====================================================================================
  // In the wild (02): our 14B model on phone photos and video frames we took (data/wild, build_itw.py: meshes on every
  // 2nd pixel). One interactive viewer in the gallery's format (meshes, frustums with their images); it swings until
  // it is touched.
  // The first scene loads when the section comes into view.
  // =====================================================================================
  function initWild() {
    const items = window.GM_WILD || [], box = $("#v-wild");
    if (!items.length || !box) return;
    const orbit = new GM.OrbitState(), viewer = new GM.PointViewer($("canvas", box), orbit, { fov: 38 });
    const layers = {};
    let cur = null;
    const strip = thumbStrip($("#wild-thumbs"), items.map((it) => ({ id: it.id, src: `img/wild/${it.id}_in0.webp`, title: it.title })), (id) => select(id));
    async function select(id) {
      cur = id; strip.set(id);
      const it = items.find((x) => x.id === id), inp = $("#wild-inputs");
      inp.innerHTML = "<span class='lab'>Input views</span>";
      for (let k = 0; k < it.views; k++) inp.appendChild(el("img", { src: `img/wild/${id}_in${k}.webp`, alt: `input view ${k + 1}`, style: `border-color:${VIEW_HEX[k]}` }));
      $(".vname", box).textContent = it.title; $(".stats", box).textContent = it.note || "";
      $(".loading", box).style.display = "flex";
      let d;
      try { d = await loadData("gal/" + id, `data/wild/${id}.js`); } catch (e) { return; }
      if (cur !== id) return;
      if (!layers[id]) {
        const grid = GM.decodeGrid({ views: d.views, rgb: d.rgb }, d.q), m = GM.decodeMesh({ b64: d.b64, quad: d.quad }, grid);
        const size = FRUSTUM * d.ext, rays = d.rays.map(capCorners);
        // no loose vertices (those without a triangle) as points: on these scenes they read as dotted stripes
        layers[id] = [{ pos: m.pos, col: m.rgb, idx: m.idx }, { ...GM.imagePlanes(d.poses, size, rays, grid, 3), noClip: true },
          { ...GM.frustums(d.poses, size, VIEW_RGB, rays), mode: "lines" }];
      }
      viewer.fov = d.cam.fov; viewer.clip = d.cam.clip || null;
      orbit.setHome(d.cam.target, d.cam.eye, d.cam.up);
      viewer.setLayers(layers[id]);
      $(".loading", box).style.display = "none";
    }
    $("#wild-reset").onclick = () => orbit.reset();
    GM.swing(orbit, $("canvas", box));
    strip.set(items[0].id);
    onVisible(box, () => { if (!cur) select(items[0].id); }, 0.05);
  }

  // =====================================================================================
  // Method animation (01): plays once when it comes into view and stops on its last frame; the three steps above
  // it follow the video and jump to their part when clicked.
  // =====================================================================================
  function initMethod() {
    const v = $("#method-video"), box = $("#method-steps"); if (!v || !box) return;
    const STEPS = [
      [0, "Per-view VAE encoding", "VAE encoding"],
      [2.8, "One pass: DiT + decoders", "DiT + decoders"],
      [6.2, "Metric 3D reconstruction", "3D output"]
    ];
    const replay = $("#method-replay");
    const bs = STEPS.map(([t, name, short]) => {
      const b = el("button", { className: "mstep", type: "button" },
        `<span class="full">${name}</span><span class="short">${short}</span><i class="bar"></i>`);
      b.setAttribute("aria-controls", v.id);
      b.onclick = () => seekTo(t);
      box.appendChild(b);
      return b;
    });
    let raf = 0;
    function seekTo(t) {
      v.currentTime = t + 0.02; start();
      setTimeout(() => {
        if (Math.abs(v.currentTime - t) < 1.5 || v.dataset.whole) return;
        v.dataset.whole = "1";
        fetch(v.currentSrc).then((r) => r.blob()).then((bl) => {
          v.addEventListener("loadedmetadata", () => { v.currentTime = t + 0.02; start(); }, { once: true });
          v.src = URL.createObjectURL(bl);
        }).catch(() => {});
      }, 300);
    }
    function paint() {
      const t = v.currentTime, dur = v.duration || 11.8, ended = v.ended || t >= dur - 0.05;
      let k = 0; while (k < STEPS.length - 1 && t >= STEPS[k + 1][0]) k++;
      bs.forEach((b, i) => {
        const t0 = STEPS[i][0], t1 = i + 1 < STEPS.length ? STEPS[i + 1][0] : dur;
        const current = i === k && !ended;
        if (current !== b.hasAttribute("aria-current")) {
          if (current) b.setAttribute("aria-current", "step");
          else b.removeAttribute("aria-current");
        }
        b.classList.toggle("done", i < k || ended);
        $(".bar", b).style.width = `${(i < k || ended ? 1 : i > k ? 0 : clamp01((t - t0) / (t1 - t0))) * 100}%`;
      });
      if (!v.paused && !v.ended) raf = requestAnimationFrame(paint);
    }
    function start() {
      replay.hidden = true;
      const p = v.play();
      if (p && p.catch) p.catch(() => { replay.hidden = false; replay.textContent = "▶ Play"; });
      cancelAnimationFrame(raf); raf = requestAnimationFrame(paint);
    }
    v.addEventListener("ended", () => { paint(); replay.textContent = "↻ Replay"; replay.hidden = false; });
    v.addEventListener("seeked", paint);
    replay.onclick = () => { v.currentTime = 0; start(); };
    onVisible(v, start, 0.45);
  }

  // =====================================================================================
  // 3D comparison
  // =====================================================================================
  const METHODS = [["wan_14b", "GenMap (ours)"], ["mapa_nc", "MapAnything (CC BY-NC)"], ["mapa_apache", "MapAnything (Apache)"],
    ["vggt_omega", "VGGT-Ω"], ["da3", "Depth Anything 3"], ["vggt", "VGGT"], ["gt", "Ground truth"]];

  const scenes = window.GM_SCENES || [];
  // first shown: the first 4-view scene (ETH3D), against VGGT-Ω; the right viewer is always ours
  const S = { scene: null, left: "vggt_omega", right: "wan_14b", view: 0 };
  const orbit = new GM.OrbitState();
  const viewers = {};
  const decoded = {};
  let sceneStrip = null;

  function initScenes() {
    if (!scenes.length) return;
    // one row for all scenes: 4- and 2-view scenes alternate, starting with the first 4-view scene
    const four = scenes.filter((s) => s.views === 4), two = scenes.filter((s) => s.views === 2), order = [];
    for (let i = 0; i < Math.max(four.length, two.length); i++) { if (four[i]) order.push(four[i]); if (two[i]) order.push(two[i]); }
    const THUMB_VIEW = { eth3d_4v_72: 3 };     // the view that shows the scene best, where it isn't the first
    sceneStrip = thumbStrip($("#scene-thumbs"), order.map((sc, k) => ({ id: sc.id, src: `img/scenes/${sc.id}/input_${THUMB_VIEW[sc.id] || 0}.webp`, title: `Scene ${k + 1}` })), selectScene);
    ["left", "right"].forEach((side) => {
      const box = document.getElementById(side === "left" ? "v-left" : "v-right");
      viewers[side] = { box, viewer: new GM.PointViewer($("canvas", box), orbit, { fov: 38 }) };
    });
    // the left viewer: a baseline or the ground truth, from its menu
    const sel = $("#v-left select");
    METHODS.filter(([k]) => k !== S.right).forEach(([k, n]) => sel.appendChild(el("option", { value: k, textContent: n })));
    sel.value = S.left;
    sel.onchange = () => { S.left = sel.value; render(); depthGrid(); };
    depthBar($("#depth-bar")); errBar($("#depth-err-bar"));
    $("#reset-view").onclick = () => orbit.reset();
    GM.swing(orbit, $("#v-right canvas"));
    selectScene(order[0].id);
  }

  // decoded meshes: the GT of a grid ({G, pos, ok, rgb, idx, pts}) or a method on its grid ({pos, rgb, err, idx, pts})
  function gridOf(sid, gid) {
    const k = sid + "#" + gid, d = GM_DATA["scene/" + sid];
    if (!decoded[k]) decoded[k] = GM.decodeGrid(d.grids[gid], d.q);
    return decoded[k];
  }
  async function cloudOf(sid, key) {
    const k = sid + "/" + key, d = GM_DATA["scene/" + sid];
    if (decoded[k]) return decoded[k];
    if (key === "gt") { const g = gridOf(sid, d.gt_grid); g.grid = g; return (decoded[k] = g); }
    const rec = await loadData(`scene/${sid}/${key}`, `data/scenes/${sid}/${key}.js`);
    const g = gridOf(sid, rec.grid), m = GM.decodeMesh(rec, g);
    m.grid = g;
    return (decoded[k] = m);
  }
  // a method's cameras (with its images) or the ground truth's (lines only, or with images when it is shown alone)
  function camsOf(sid, key, cl, image) {
    const k = `${sid}/cams/${key}/${image ? 1 : 0}`, d = GM_DATA["scene/" + sid];
    if (!decoded[k]) {
      const sk = sid + "/size";
      if (!decoded[sk]) { const g = gridOf(sid, d.gt_grid); decoded[sk] = FRUSTUM * extentOf(g.pos, g.ok).ext; }
      decoded[k] = camLayers(d.poses[key], cl, cl.grid, decoded[sk], key === "gt" ? GT_RGB : key === "wan_14b" ? OURS_RGB : BASE_RGB, image);
    }
    return decoded[k];
  }

  async function selectScene(id) {
    S.scene = id; S.view = 0;
    sceneStrip.set(id);
    const sc = scenes.find((s) => s.id === id);
    const inp = $("#scene-inputs"); inp.innerHTML = "<span class='lab'>Input views</span>";
    for (let v = 0; v < sc.views; v++) inp.appendChild(el("img", { src: `img/scenes/${id}/input_${v}.webp`, alt: `input view ${v + 1}` }));
    depthGrid();
    Object.values(viewers).forEach((v) => ($(".loading", v.box).style.display = "flex"));
    const d = await loadData("scene/" + id, `data/scenes/${id}/base.js`);
    if (S.scene !== id) return;
    const h = d.home;
    Object.values(viewers).forEach((v) => { v.viewer.fov = h.fov; });
    orbit.setHome(h.target, h.eye, h.up);
    await render();
  }

  let renderSeq = 0;
  async function render() {
    const id = S.scene, d = window.GM_DATA && GM_DATA["scene/" + id];
    if (!d) return;
    const seq = ++renderSeq;
    const sc = scenes.find((s) => s.id === id);
    const clip = d.home.clip || null;      // indoor scenes: the ceiling is cut so the room is visible from above
    for (const side of ["left", "right"]) {
      const key = S[side], V = viewers[side];
      $(".loading", V.box).style.display = "flex";
      const cl = await cloudOf(id, key), gt = await cloudOf(id, "gt");
      if (seq !== renderSeq) return;
      const layers = [{ pos: cl.pos, col: cl.rgb, idx: cl.idx, pts: cl.pts }];
      if (key === "gt") layers.push(...camsOf(id, "gt", gt, true));
      else layers.push(...camsOf(id, "gt", gt, false), ...camsOf(id, key, cl, true));
      V.viewer.clip = clip;
      V.viewer.setLayers(layers);
      $(".loading", V.box).style.display = "none";
      const m = sc.m[key];
      $(".stats", V.box).innerHTML = key === "gt" ? "" :
        `points <b>${fmt(m.pm)}</b> · depth <b>${fmt(m.depth)}</b> · rot. <b>${fmt(m.rot, 1)}°</b>`;
    }
  }

  // One view at a time, depth and relative error side by side, in a 3 x 2 grid filled column by column: the
  // input and the ground truth, then the depth of the left viewer's method and ours, then their errors. (Narrow
  // screens: 2 columns filled row by row, so each row is one kind: input and GT, depths, errors.)
  function depthGrid() {
    const sc = scenes.find((s) => s.id === S.scene), g = $("#depth-grid");
    const vs = thumbStrip($("#depth-view"), Array.from({ length: sc.views }, (_, v) => ({ id: v, src: `img/scenes/${S.scene}/input_${v}.webp`, title: `View ${v + 1}` })),
      (v) => { S.view = v; depthGrid(); });
    vs.set(S.view);
    const v = S.view, base = `img/scenes/${S.scene}/`, name = (k) => METHODS.find(([m]) => m === k)[1];
    const ks = [S.left, S.right].filter((k) => k !== "gt");
    const tiles = [["input", "Input image", `input_${v}`, null], ["gt", "Ground truth", `depth_gt_${v}`, null]]
      .concat(ks.map((k) => [k, `${name(k)} depth`, `depth_${k}_${v}`, null]))
      .concat(ks.map((k) => [k, `${name(k)} error`, `err_${k}_${v}`, sc.m[k].dv[v]]));
    g.innerHTML = "";
    tiles.forEach(([k, name, src, num]) => {
      const f = el("figure", { className: "tile" + (k === "wan_14b" ? " ours" : "") });
      f.appendChild(el("img", { src: base + src + ".webp", alt: `${name}, view ${v + 1}`, loading: "lazy" }));
      f.appendChild(el("figcaption", {}, `<span>${name}</span>` + (num != null ? `<span class="num">${fmt(num)}</span>` : "")));
      g.appendChild(f);
    });
  }

  // =====================================================================================
  // VAE decoding vs direct decoding (05): the input views and the ground truth at the side, the two models in a
  // swipe comparison, the point clouds in a fold (loaded when it is opened)
  // =====================================================================================
  function initVae() {
    const info = window.GM_VAE; if (!info || !$("#vae-swipe")) return;
    const st = { pair: info.pairs[0].id, view: 0, mode: "depth" };
    const sw = swipe($("#vae-swipe"));
    const pairs = thumbStrip($("#vae-pairs"), info.pairs.map((p, i) => ({ id: p.id, src: `img/vae/${p.id}/input_0.webp`, title: `Pair ${i + 1}` })), (id) => { st.pair = id; st.view = 0; show(); load3d(); });
    seg("vae-mode", (m) => { st.mode = m; show(); });
    function show() {
      const p = info.pairs.find((x) => x.id === st.pair), v = st.view, base = `img/vae/${st.pair}/`;
      pairs.set(st.pair);
      thumbStrip($("#vae-view"), [0, 1].map((k) => ({ id: k, src: `${base}input_${k}.webp`, title: `View ${k + 1}` })), (k) => { st.view = k; show(); }).set(v);
      $("#vae-gt").src = `${base}gt_${v}.webp`;
      sw.set(`${base}vae_${st.mode}_${v}.webp`, `${base}ours_${st.mode}_${v}.webp`, "VAE depth decoding", "Direct decoding (ours)");
      const r = p.views[v];
      $("#vae-scores").innerHTML = `<span>VAE decoding <b>${fmt(r.vae.rel)}</b></span><span class="mid">depth relative error of this view</span>` +
        `<span class="ours">Ours <b>${fmt(r.ours.rel)}</b></span>`;
      if (st.mode === "depth") depthBar($("#vae-bar")); else errBar($("#vae-bar"), "error");
    }
    // 3D
    const fold = $("#vae-fold"), orb = new GM.OrbitState(), vw = {}, dec = {}, keys = ["vae", "ours"];
    keys.forEach((k, i) => { const box = $(`#vae-v${i}`); vw[k] = { box, viewer: new GM.PointViewer($("canvas", box), orb, { fov: 38 }) }; });
    const grid = (d) => { if (!dec[d.id]) dec[d.id] = GM.decodeGrid(d.grid, d.q); return dec[d.id]; };
    async function load3d() {
      if (!fold.open) return;
      const id = st.pair;
      Object.values(vw).forEach((x) => ($(".loading", x.box).style.display = "flex"));
      const d = await loadData(`vae/${id}`, `data/vae/${id}.js`);
      if (st.pair !== id) return;
      const p = info.pairs.find((x) => x.id === id), gr = grid(d), hm = overview(gr.pos, gr.ok, d.poses.gt), sk = d.id + "/size", gk = d.id + "/cams/gt";
      orb.setHome(hm.target, hm.eye, hm.up);
      if (!dec[sk]) dec[sk] = FRUSTUM * extentOf(gr.pos, gr.ok).ext;
      if (!dec[gk]) dec[gk] = camLayers(d.poses.gt, gr, gr, dec[sk], GT_RGB, false);
      keys.forEach((key, i) => {
        const k = d.id + "/" + key;
        if (!dec[k]) { dec[k] = GM.decodeMesh(d.methods[key], gr); dec[k].cams = camLayers(d.poses[key], dec[k], gr, dec[sk], i === 1 ? OURS_RGB : BASE_RGB, true); }
        const c = dec[k];
        vw[key].viewer.setLayers([{ pos: c.pos, col: c.rgb, idx: c.idx, pts: c.pts }, ...dec[gk], ...c.cams]);
        $(".stats", vw[key].box).innerHTML = `points <b>${fmt(p.pm[key])}</b>`;
        $(".loading", vw[key].box).style.display = "none";
      });
    }
    fold.addEventListener("toggle", load3d);
    show();
    compareTable("vae", { head: "Wan 1.3B, 2 views",
      rows: [["VAE depth decoding", 0.060, 60.8, "<b>0.007</b>", "<b>69.4</b>", 0.062, 52.4, 0.38, 0.038],
        ["Direct geometric decoding (ours)", "<b>0.054</b>", "<b>69.0</b>", "<b>0.007</b>", 69.0, "<b>0.054</b>", "<b>62.1</b>", "<b>0.35</b>", "<b>0.036</b>", "ours"]] });
  }
  /* an ablation table: t = {head, rows}; row = [name, 8 numbers or html, class] */
  function compareTable(p, t) {
    let h = `<thead><tr><th></th><th colspan="2">Points</th><th colspan="2">Pose</th><th colspan="2">Depth</th><th>Rays</th><th>Scale</th></tr>
      <tr><th>${t.head}</th><th>rel↓</th><th>τ↑</th><th>ATE↓</th><th>AUC@5↑</th><th>rel↓</th><th>τ↑</th><th>err°↓</th><th>rel↓</th></tr></thead><tbody>`;
    const dg = [3, 1, 3, 1, 3, 1, 2, 3];
    t.rows.forEach((r) => { h += `<tr class="${r[9] || ""}"><td>${r[0]}</td>` + r.slice(1, 9).map((v, j) => `<td>${typeof v === "number" ? v.toFixed(dg[j]) : v}</td>`).join("") + "</tr>"; });
    $(`#tab-${p}`).innerHTML = h + "</tbody>";
  }

  // =====================================================================================
  // Regression vs generation (05): the generative estimate along its 10-step trajectory and the regression model
  // in a swipe comparison; the input views and the ground truth at the side; point clouds in a fold
  // =====================================================================================
  const GEN_PAIRS = ["pair1", "pair2", "pair3", "pair4"];
  // N = 10 sampling steps; the variant that generates depth and cameras (the table), except pair 1, the example of
  // the paper's sampling-steps figure, which shows that figure's variant (depth generated, cameras predicted directly)
  const GEN_MODEL = { pair1: "depth" };
  const G = { pair: "pair1", model: "depth", N: 10, k: 0, view: 0, timer: null, refKey: "" };
  let genSeen = !window.IntersectionObserver;
  const gorbit = new GM.OrbitState();
  let gview = null, gref = null, gswipe = null, gpairs = null;
  const gdec = {}, gsteps = new Map();     // decoded meshes; the per-step ones in a small LRU
  const MET = "z_depth_abs_rel";

  function curTraj() { const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; return d && d.models[G.model][G.N]; }
  function lastK() { const c = curTraj(); return c ? c.snap.length - 1 : 0; }
  const trajKey = () => `gen/${G.pair}/${G.model}/${G.N}`;

  function initGen() {
    if (!$("#gen-swipe")) return;
    gswipe = swipe($("#gen-swipe"));
    gpairs = thumbStrip($("#gen-pairs"), GEN_PAIRS.map((p, i) => ({ id: p, src: `img/gen3/${p}/input_0.webp`, title: `Pair ${i + 1}` })), (p) => selectPair(p));
    $("#gen-step").oninput = (e) => { G.k = +e.target.value; stopPlay(); updateGen(); };
    $("#gen-play").onclick = () => (G.timer ? stopPlay() : startPlay());
    if (window.IntersectionObserver) new IntersectionObserver((es) => { genSeen = es[0].isIntersecting; }).observe($("#gen-cmp"));
    gview = new GM.PointViewer($("#v-gen canvas"), gorbit, { fov: 38 });
    gref = new GM.PointViewer($("#v-gref canvas"), gorbit, { fov: 38 });
    $("#gen-fold").addEventListener("toggle", () => { G.refKey = ""; genCloud(); });
    startPlay();
    selectPair("pair1");
    staticGenTable();
  }

  // The trajectory plays by itself: one step every 0.7 s while it is on screen, a 2 s hold on the last step, then
  // again from step 1. Dragging the slider or Pause stops it; Play starts it again.
  function stopPlay() { if (G.timer) { clearInterval(G.timer); G.timer = null; $("#gen-play").textContent = "▶ Play"; } }
  function startPlay() {
    stopPlay();
    G.k = 0; updateGen();
    $("#gen-play").textContent = "❚❚ Pause";
    let hold = 0;
    G.timer = setInterval(() => {
      if (!genSeen || document.hidden || !curTraj()) return;
      if (G.k >= lastK()) { if (++hold < 3) return; hold = 0; G.k = 0; } else G.k++;
      updateGen();
    }, 700);
  }

  function genGrid(d) { if (!gdec[d.id]) gdec[d.id] = GM.decodeGrid(d.grid, d.q); return gdec[d.id]; }
  function genReg(d) { const k = d.id + "/reg"; if (!gdec[k]) gdec[k] = GM.decodeMesh(d.reg, genGrid(d)); return gdec[k]; }
  function genSize(d) { const k = d.id + "/size", g = genGrid(d); if (!gdec[k]) gdec[k] = FRUSTUM * extentOf(g.pos, g.ok).ext; return gdec[k]; }
  // cameras: "gt" (lines only), "reg" (with the images)
  function genCams(d, which) {
    const k = d.id + "/cams/" + which;
    if (!gdec[k]) gdec[k] = which === "reg" ? camLayers(d.reg.poses, genReg(d), genGrid(d), genSize(d), BASE_RGB, true)
      : camLayers(d.gt_poses, genGrid(d), genGrid(d), genSize(d), GT_RGB, false);
    return gdec[k];
  }
  function genStep(d, tr, key, k) {
    const id = key + "#" + k;
    let m = gsteps.get(id);
    if (m) { gsteps.delete(id); gsteps.set(id, m); return m; }
    m = GM.decodeDepthMesh(tr.steps[k], genGrid(d), tr.zq, tr.px);
    m.cams = camLayers(tr.steps[k].poses, m, genGrid(d), genSize(d), OURS_RGB, true);
    gsteps.set(id, m);
    if (gsteps.size > 24) gsteps.delete(gsteps.keys().next().value);
    return m;
  }

  async function selectPair(p) {
    G.pair = p; G.model = GEN_MODEL[p] || "both"; G.view = 0;
    gpairs.set(p);
    $$("#v-gen .loading, #v-gref .loading").forEach((e) => (e.style.display = "flex"));
    viewStrip();
    const d = await loadData("gen/" + p, `data/gen3/${p}.js`);
    if (G.pair !== p) return;
    const gr = genGrid(d), h = d.home || overview(gr.pos, gr.ok, d.gt_poses);
    [gview, gref].forEach((w) => { w.fov = h.fov || 38; w.clip = h.clip || null; });   // ceiling cut, as section 02
    gorbit.setHome(h.target, h.eye, h.up);
    G.k = G.timer ? 0 : lastK(); G.refKey = "";
    updateGen();
  }
  function viewStrip() {
    thumbStrip($("#gen-view"), [0, 1].map((k) => ({ id: k, src: `img/gen3/${G.pair}/input_${k}.webp`, title: `View ${k + 1}` })),
      (k) => { G.view = k; viewStrip(); updateGen(); }).set(G.view);
    $("#gen-gt").src = `img/gen3/${G.pair}/gt_zd_${G.view}.webp`;
  }

  function updateGen() {
    const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; if (!d) return;
    const st = d.models[G.model][G.N], K = st.snap.length, k = Math.min(G.k, K - 1), step = st.snap[k], v = G.view;
    const sl = $("#gen-step"); sl.max = K - 1; sl.value = k; sl.disabled = K === 1;
    $("#gen-tval").innerHTML = `step <b>${step + 1}</b> of ${G.N} · <i>t</i> = ${st.t[step].toFixed(3)}`;
    const base = `img/gen3/${G.pair}/`, pre = `${G.model}_n${G.N}_s${k}_`;
    gswipe.set(`${base}${pre}x0_${v}.webp`, `${base}reg_depth_${v}.webp`, `Generative · step ${step + 1} of ${G.N}`, "Regression (ours)");
    $("#gen-scores").innerHTML = `<span>Generative <b>${fmt(st.m[step][MET])}</b></span><span class="mid">depth relative error of the pair</span>` +
      `<span class="ours">Regression <b>${fmt(d.reg.m[MET])}</b></span>`;
    for (let kk = 0; kk < K; kk++) { const i = new Image(); i.src = `${base}${G.model}_n${G.N}_s${kk}_x0_${v}.webp`; }
    genCloud();
  }

  // 3D (when the fold is open): the estimate at the current step (left) next to the regression (right), one camera
  let gseq = 0;
  async function genCloud() {
    if (!$("#gen-fold").open) return;
    const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; if (!d) return;
    const seq = ++gseq, key = trajKey(), st = d.models[G.model][G.N], k = Math.min(G.k, st.snap.length - 1);
    const gr = genGrid(d), gtCams = genCams(d, "gt");
    if (G.pair !== G.refKey) {
      G.refKey = G.pair;
      const r = genReg(d);
      gref.setLayers([{ pos: r.pos, col: gr.rgb, idx: r.idx, pts: r.pts }, ...gtCams, ...genCams(d, "reg")]);
      $("#v-gref .loading").style.display = "none";
    }
    $("#gen-3dlab").textContent = `Generative estimate, step ${st.snap[k] + 1} of ${G.N}`;
    let tr = GM_DATA[key];
    if (!tr) {
      $("#v-gen .loading").style.display = "flex";
      try { tr = await loadData(key, `data/gen3/${G.pair}_${G.model}_n${G.N}.js`); } catch (e) { return; }
      if (seq !== gseq) return;
    }
    const m = genStep(d, tr, key, k);
    gview.setLayers([{ pos: m.pos, col: gr.rgb, idx: m.idx, pts: m.pts }, ...gtCams, ...m.cams]);
    $("#v-gen .loading").style.display = "none";
  }
  function staticGenTable() {
    compareTable("gen", { head: "Wan 1.3B, 2 views",
      rows: [["Generative, 1 step", 0.058, 65.6, "<b>0.007</b>", 68.8, 0.058, 58.1, 0.37, 0.038], ["Generative, 4 steps", 0.059, 64.3, 0.009, 68.0, 0.060, 56.9, 0.36, 0.038],
        ["Generative, 10 steps", 0.061, 63.3, 0.009, 66.5, 0.061, 55.9, 0.37, 0.038],
        ["GenMap (regression)", "<b>0.054</b>", "<b>69.0</b>", "<b>0.007</b>", "<b>69.0</b>", "<b>0.054</b>", "<b>62.1</b>", "<b>0.35</b>", "<b>0.036</b>", "ours"]] });
  }

  // =====================================================================================
  // Tokens (05): one 512x288 view with its token grid for each row of the table; the rows play in turn while the
  // section is on screen, and a click on a row shows it
  // =====================================================================================
  function initTokens() {
    const box = $("#tokviz"); if (!box) return;
    // the two grids (32x32 and 16x16 pixels of the 512x288 view)
    const figs = $$("figure.tok-img", box);
    figs.forEach((f) => {
      const st = +f.dataset.n === 144 ? 32 : 16;
      let g = "";
      for (let x = st; x < 512; x += st) g += `<line x1="${x}" x2="${x}" y1="0" y2="288"/>`;
      for (let y = st; y < 288; y += st) g += `<line x1="0" x2="512" y1="${y}" y2="${y}"/>`;
      $("svg", f).innerHTML = g + `<rect class="blk" width="32" height="32"/><g class="badge"><rect rx="4" height="17"/><text font-size="11.5" text-anchor="middle"></text></g>`;
    });
    // the same 32x32 block in both: one token on the left, four on the right
    function mark(cx, cy) {
      figs.forEach((f) => {
        const sv = $("svg", f), blk = $("rect.blk", sv), txt = +f.dataset.n === 144 ? "1 token" : "4 tokens", w = txt.length * 6.4 + 14;
        blk.setAttribute("x", cx); blk.setAttribute("y", cy);
        const bx = Math.min(510 - w, Math.max(2, cx + 16 - w / 2)), by = cy >= 24 ? cy - 22 : cy + 37;
        const br = $(".badge rect", sv), bt = $(".badge text", sv);
        br.setAttribute("x", bx); br.setAttribute("y", by); br.setAttribute("width", w);
        bt.setAttribute("x", bx + w / 2); bt.setAttribute("y", by + 12.5); bt.textContent = txt;
      });
    }
    figs.forEach((f) => {
      const fr = $(".tok-frame", f);
      const at = (e) => {
        const r = fr.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 512, y = (e.clientY - r.top) / r.height * 288;
        mark(Math.max(0, Math.min(15, Math.floor(x / 32))) * 32, Math.max(0, Math.min(8, Math.floor(y / 32))) * 32);
      };
      fr.addEventListener("pointermove", at); fr.addEventListener("pointerdown", at);
    });
    mark(352, 96);
    // the lab meeting's table, the token column next to the accuracy; a row points at its grid
    const ROWS = [["Wan 1.3B (for reference)", 576, [0.054, 69.0, 0.054], "ref"], ["Wan 5B, pretrained 2×2 patch", 144, [0.060, 68.3, 0.060], ""],
      ["Wan 5B, patch folded to 1×1", 576, [0.051, 76.3, 0.052], ""], ["Wan 5B, input upsampled 2× (ours)", 576, [0.049, 77.5, 0.050], "ours"]];
    const best = [0.049, 77.5, 0.050];
    let h = `<thead><tr><th>Variant</th><th>Tokens / view</th><th>Points rel↓</th><th>Pose AUC@5↑</th><th>Depth rel↓</th></tr></thead><tbody>`;
    ROWS.forEach(([name, n, m, cls]) => {
      h += `<tr class="${cls}" data-n="${n}"><td>${name}</td><td class="tok">${n}</td>` +
        m.map((v, j) => { const t = v.toFixed(j === 1 ? 1 : 3); return `<td>${v === best[j] ? `<b>${t}</b>` : t}</td>`; }).join("") + "</tr>";
    });
    $("#tab-tok").innerHTML = h + "</tbody>";
    $$("#tab-tok tbody tr").forEach((tr) => {
      tr.addEventListener("pointerenter", () => figs.forEach((f) => f.classList.toggle("hl", f.dataset.n === tr.dataset.n)));
      tr.addEventListener("pointerleave", () => figs.forEach((f) => f.classList.remove("hl")));
    });
  }

  // =====================================================================================
  // Tables
  // =====================================================================================
  const HEAD8 = `<tr><th></th><th></th><th colspan="2">Points</th><th colspan="2">Pose</th><th colspan="2">Depth</th><th>Rays</th><th>Scale</th></tr>
    <tr><th>Method</th><th>#Data</th><th>rel↓</th><th>τ↑</th><th>ATE↓</th><th>AUC@5↑</th><th>rel↓</th><th>τ↑</th><th>err°↓</th><th>rel↓</th></tr>`;
  const DIG = [3, 1, 3, 1, 3, 1, 2, 3];
  const T = { nv: "2", ds: "Average" };
  function sotaTable() {
    const rows = (window.GM_TABLES || {})[`${T.nv}v/${T.ds}`]; if (!rows) return;
    let h = `<thead>${HEAD8}</thead><tbody>`;
    rows.forEach((r) => {
      h += `<tr class="${r.ours ? "ours" : ""}"><td>${r.name}</td><td>${r.data}</td>`;
      r.v.forEach((v, j) => { const rk = r.r[j]; h += `<td class="${rk && rk <= 3 ? "r" + rk : ""}">${v == null ? "–" : v.toFixed(DIG[j])}</td>`; });
      h += "</tr>";
    });
    $("#tab-sota").innerHTML = h + "</tbody>";
  }

  function backboneTable() {
    // backbone study (from the paper)
    const bb = [["g", "Image SSL (MapAnything architecture)"], ["DINOv2 ViT-L", "0.3B", 0.057, 66.6, 70.1, 0.007, 0.056, 0.22, 0.036],
      ["DINOv2 ViT-G", "1.1B", 0.050, 71.7, 75.3, 0.006, 0.050, "<b>0.21</b>", "<b>0.031</b>"], ["DINOv3 ViT-7B", "6.7B", 0.047, 73.6, 77.0, 0.006, 0.048, 0.34, 0.033],
      ["g", "Video SSL (our architecture)"], ["V-JEPA 2.1", "1B", 0.055, 66.6, 67.4, 0.008, 0.053, 0.28, 0.032],
      ["g", "Video diffusion (ours)"], ["Wan2.1-T2V-1.3B", "1.3B", 0.054, 69.0, 69.0, 0.007, 0.054, 0.35, 0.036],
      ["Wan2.2-TI2V-5B", "5B", 0.049, 72.1, 77.5, 0.006, 0.050, 0.23, 0.034],
      ["Wan2.1-T2V-14B", "14B", "<b>0.044</b>", "<b>77.8</b>", "<b>82.5</b>", "<b>0.005</b>", "<b>0.045</b>", 0.26, 0.033, "ours"],
      ["g", "Reference: released MapAnything checkpoints trained on more data"],
      ["Apache, 6 datasets", "1.1B", 0.047, 73.8, 76.2, 0.006, 0.048, 0.28, 0.027, "ref"],
      ["CC BY-NC, 13 datasets", "1.1B", 0.048, 73.4, 76.9, 0.006, 0.048, 0.32, 0.030, "ref"]];
    const dg = [3, 1, 1, 3, 3, 2, 3];
    let h = `<thead><tr><th></th><th></th><th colspan="2">Points</th><th colspan="2">Pose</th><th>Depth</th><th>Rays</th><th>Scale</th></tr>
      <tr><th>Backbone</th><th>Params</th><th>rel↓</th><th>τ↑</th><th>AUC@5↑</th><th>ATE↓</th><th>rel↓</th><th>err°↓</th><th>rel↓</th></tr></thead><tbody>`;
    bb.forEach((r) => {
      if (r[0] === "g") { h += `<tr class="group"><td colspan="9">${r[1]}</td></tr>`; return; }
      const cls = r[9] === "ours" ? "ours" : r[9] === "ref" ? "ref" : "";
      h += `<tr class="${cls}"><td>${r[0]}</td><td>${r[1]}</td>` + r.slice(2, 9).map((v, j) => `<td>${typeof v === "number" ? v.toFixed(dg[j]) : v}</td>`).join("") + "</tr>";
    });
    $("#tab-backbones").innerHTML = h + "</tbody>";
  }

  function initTables() {
    seg("tab-nv", (v) => { T.nv = v; sotaTable(); });
    seg("tab-ds", (v) => { T.ds = v; sotaTable(); });
    sotaTable(); backboneTable();
  }

  // =====================================================================================
  // Scaling (03): one of the eight metrics of the paper's backbone figure against backbone size, for every backbone
  // of the study and the FLUX.2 [klein] 4B image-diffusion arm (data/scaling.js). Eases between metrics; hover (or
  // tap) a point for its value.
  // =====================================================================================
  const FAMS = FAM_STYLE;
  const SC = { m: "pose_auc_5", shown: null, raf: 0 };
  function scalingTarget(m) {
    const D = window.GM_SCALING, vals = {};
    D.arms.forEach((a) => { vals[a.key] = a.v[m]; });
    const vs = Object.values(vals); let lo = Math.min(...vs), hi = Math.max(...vs); const pad = (hi - lo) * 0.12;
    return { vals, lo: lo - pad, hi: hi + pad };
  }
  function scalingDraw(st) {
    const D = window.GM_SCALING, met = D.metrics.find((x) => x.key === SC.m), box = $("#scal-chart");
    const W = Math.max(340, Math.round(box.clientWidth)), H = Math.round(Math.min(460, Math.max(330, W * 0.46)));
    const L = W < 560 ? 54 : 68, R = 22, Tp = 40, B = 50;
    const lx0 = Math.log10(0.2), lx1 = Math.log10(24);
    const x = (s) => L + (Math.log10(s) - lx0) / (lx1 - lx0) * (W - L - R);
    const y = (v) => Tp + (1 - (v - st.lo) / (st.hi - st.lo)) * (H - Tp - B);
    const step = niceStep((st.hi - st.lo) / 5), dec = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${met.label} against backbone size">`;
    s += `<text x="${L}" y="18" font-size="14.5" font-weight="600" fill="#1b1f24">${met.label} ${met.up ? "↑" : "↓"}</text>`;
    s += `<text x="${L}" y="34" font-size="12" fill="#69727c">${met.up ? "higher is better" : "lower is better"}</text>`;
    for (let t = Math.ceil(st.lo / step) * step; t <= st.hi + 1e-12; t += step) {
      s += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="#eceff2"/>`;
      s += `<text x="${L - 8}" y="${y(t) + 4}" font-size="12" text-anchor="end" fill="#69727c">${t.toFixed(dec)}</text>`;
    }
    s += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="#9aa2ab"/>`;
    [0.3, 1, 3, 10].forEach((t) => {
      s += `<line x1="${x(t)}" x2="${x(t)}" y1="${H - B}" y2="${H - B + 5}" stroke="#9aa2ab"/>`;
      s += `<text x="${x(t)}" y="${H - B + 19}" font-size="12" text-anchor="middle" fill="#69727c">${t}B</text>`;
    });
    s += `<text x="${(L + W - R) / 2}" y="${H - 8}" font-size="12.5" text-anchor="middle" fill="#3b424b">Backbone parameters</text>`;
    const pts = D.arms.map((a) => ({ a, f: FAMS[a.fam], px: x(a.size), py: y(st.vals[a.key]) }));
    const obst = [];                                         // marker and line samples, for the size labels
    Object.keys(FAMS).forEach((fk) => {
      const fp = pts.filter((p) => p.a.fam === fk).sort((p, q) => p.a.size - q.a.size);
      if (FAMS[fk].line && fp.length > 1) {
        s += `<polyline fill="none" stroke="${FAMS[fk].col}" stroke-width="2.6" stroke-linejoin="round" points="${fp.map((p) => `${p.px},${p.py}`).join(" ")}"/>`;
        for (let i = 0; i + 1 < fp.length; i++) for (let u = 0; u <= 1; u += 0.04)
          obst.push([fp[i].px + (fp[i + 1].px - fp[i].px) * u, fp[i].py + (fp[i + 1].py - fp[i].py) * u]);
      }
    });
    pts.forEach((p) => obst.push([p.px, p.py]));
    s += placeLabels(pts.map((p) => ({ px: p.px, py: p.py, txt: `${p.a.size}B`, col: p.f.col })), obst, [L, Tp - 4, W - R, H - B]);
    pts.forEach((p) => {
      s += `<g class="pt" data-k="${p.a.key}">${mkShape(p.f.mk, p.px, p.py, p.f.line ? 6 : 7, p.f.col)}` +
        `<circle cx="${p.px}" cy="${p.py}" r="16" fill="transparent"/></g>`;
    });
    s += "</svg>";
    const tip = $(".stip", box);
    $$("svg", box).forEach((e) => e.remove());
    box.insertAdjacentHTML("afterbegin", s);
    SC.pts = pts; SC.shown = st;
    tip.hidden = true;
  }
  function scalingShow(m) {
    SC.m = m;
    const to = scalingTarget(m), from = SC.shown;
    cancelAnimationFrame(SC.raf);
    if (!from) { scalingDraw(to); return; }
    const t0 = performance.now(), dur = 450;
    const tick = (now) => {
      const u = Math.min(1, (now - t0) / dur), e = u * u * (3 - 2 * u), vals = {};
      // each metric is shown in its own axis range: interpolate positions through the normalised range
      Object.keys(to.vals).forEach((k) => {
        const a = (from.vals[k] - from.lo) / (from.hi - from.lo), b = (to.vals[k] - to.lo) / (to.hi - to.lo);
        vals[k] = to.lo + (a + (b - a) * e) * (to.hi - to.lo);
      });
      scalingDraw(u < 1 ? { vals, lo: to.lo, hi: to.hi } : to);
      if (u < 1) SC.raf = requestAnimationFrame(tick);
    };
    SC.raf = requestAnimationFrame(tick);
  }
  function initScaling() {
    const D = window.GM_SCALING; if (!D || !$("#scal-chart")) return;
    const groups = { "scal-pose": D.metrics.slice(0, 4), "scal-geo": D.metrics.slice(4) };
    const short = { "Pose AUC@5": "AUC@5", "Pose AUC@30": "AUC@30", "Rotation error (°)": "Rotation err.",
      "Translation error (°)": "Translation err.", "Pointmap inliers τ (%)": "Pointmap τ", "Depth inliers τ (%)": "Depth τ" };
    Object.entries(groups).forEach(([id, ms]) => {
      $("#" + id).innerHTML = ms.map((m) => `<button data-v="${m.key}" class="${m.key === SC.m ? "on" : ""}">${short[m.label] || m.label}</button>`).join("");
    });
    document.addEventListener("click", (e) => {
      const b = e.target.closest("#scal-pose button, #scal-geo button"); if (!b) return;
      $$("#scal-pose button, #scal-geo button").forEach((x) => x.classList.toggle("on", x === b));
      scalingShow(b.dataset.v);
    });
    $("#scal-legend").innerHTML = legendHTML(Object.values(FAMS));
    const box = $("#scal-chart"), tip = $(".stip", box);
    const showTip = (e) => {
      const g = e.target.closest(".pt"); if (!g) { tip.hidden = true; return; }
      const p = SC.pts.find((q) => q.a.key === g.dataset.k), met = D.metrics.find((x) => x.key === SC.m);
      const sv = box.querySelector("svg"), k = sv.getBoundingClientRect().width / sv.viewBox.baseVal.width;
      tip.innerHTML = `<b style="color:${p.f.col}">${p.a.name}</b><br>${met.label}: <b>${p.a.v[SC.m].toFixed(met.digits)}</b>`;
      tip.style.left = `${p.px * k}px`; tip.style.top = `${p.py * k}px`; tip.hidden = false;
    };
    box.addEventListener("pointerover", showTip);
    box.addEventListener("pointerdown", showTip);
    box.addEventListener("pointerleave", () => { tip.hidden = true; });
    resizers.push(() => SC.shown && scalingDraw(scalingTarget(SC.m)));
    scalingShow(SC.m);
  }

  let started = false;
  const start = () => { if (started) return; started = true;
    const run = (f) => { try { f(); } catch (e) { console.error(e); } };
    [initContents, initCitation, initTeaserCurves, initGallery, initMethod, initScenes, initWild, initScaling, initConvergence, initCompute, initTables, initVae, initGen, initTokens].forEach(run); };
  document.addEventListener("DOMContentLoaded", start);
  if (document.readyState !== "loading") start();
})();
