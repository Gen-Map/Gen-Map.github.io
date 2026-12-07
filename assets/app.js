/* Page logic: gallery, interactive 3D comparison, depth tiles, regression-vs-generation demo, VAE comparison, tables. */
(function () {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (tag, attrs = {}, html = "") => { const e = document.createElement(tag); Object.assign(e, attrs); if (html) e.innerHTML = html; return e; };
  const fmt = (x, d = 3) => (x == null || !isFinite(x) ? "–" : x.toFixed(d));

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
  // Frustum depth: 7.5% of the scene extent, as in the gallery. (It used to be a fraction of the data's
  // quantization box, which far stray points can make several times larger than the scene.)
  // Wide cameras (ScanNet++: 124 deg) get a shallower frustum, so that no image plane is wider than 20% of it.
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
  // Gallery: a carousel as on the NeRF project page (one large scene in the middle, its neighbours at the
  // sides, auto-advancing, arrows and dots). The scenes swing on their own and are not interactive.
  // One off-screen WebGL context draws every slide (browsers allow only a few contexts per page).
  // =====================================================================================
  function initGallery() {
    const items = window.GM_GALLERY || [], box = $("#gallery");
    if (!items.length || !box) return;
    const shared = new GM.PointViewer(document.createElement("canvas"), null, { shared: true });
    if (!shared.gl) return;
    const N = items.length, track = $(".ctrack", box), dots = $("#gallery-dots"), H = Math.floor(N / 2);
    let active = Math.min(1, N - 1);     // opens on the paper's teaser scenes, the ETH3D courtyard in the middle
    const slides = items.map((it, n) => {
      const fig = el("figure", { className: "slide" }), canvas = el("canvas");
      const th = el("div", { className: "thumbs" });
      for (let k = 0; k < it.views; k++) th.appendChild(el("img", { src: `img/${it.dir}/${it.id}_in${k}.webp`, alt: `input ${k + 1}`, style: `border-color:${VIEW_HEX[k]}` }));
      fig.append(canvas, th, el("div", { className: "loading" }, "Loading…"));
      fig.addEventListener("click", () => go(n));
      track.appendChild(fig);
      const dot = el("button", { className: "cdot" });
      dot.setAttribute("aria-label", `scene ${n + 1}`);
      dot.onclick = () => go(n);
      dots.appendChild(dot);
      return { it, fig, canvas, dot, d: null, scene: null, loading: false, phase: n * 1.7 };
    });
    async function load(s) {
      s.loading = true;
      const key = (s.it.dir === "loops" ? "loop/" : "gal/") + s.it.id;
      let d;
      try { d = await loadData(key, `data/${s.it.dir}/${s.it.id}.js`); } catch (e) { return; }
      const grid = GM.decodeGrid({ views: d.views, rgb: d.rgb }, d.q), m = GM.decodeMesh({ b64: d.b64, quad: d.quad }, grid);
      const size = FRUSTUM * d.ext, rays = d.rays.map(capCorners), orbit = new GM.OrbitState();
      orbit.setHome(d.cam.target, d.cam.eye, d.cam.up);
      s.scene = { orbit, fov: d.cam.fov, clip: d.cam.clip || null, base: orbit.yaw,
        layers: shared.prepare([{ pos: m.pos, col: m.rgb, idx: m.idx, pts: m.pts }, { ...GM.imagePlanes(d.poses, size, rays, grid, 3), noClip: true },
          { ...GM.frustums(d.poses, size, VIEW_RGB, rays), mode: "lines" }]) };
      $(".loading", s.fig).style.display = "none";
    }
    // place every slide by its circular offset d from the active one (-1, 0, 1 on screen); a slide that wraps
    // around the ends jumps without animation
    function layout() {
      slides.forEach((s, n) => {
        const d = ((n - active + N + H) % N) - H;
        const jump = s.d === null || Math.abs(d - s.d) > 1;   // no animation on the first layout either
        s.fig.style.transition = jump ? "none" : "";
        s.fig.style.transform = `translateX(calc(${d} * (100% + 16px)))`;
        s.fig.style.opacity = d === 0 ? 1 : Math.abs(d) === 1 ? 0.5 : 0;
        s.fig.style.zIndex = d === 0 ? 2 : 1;
        s.fig.classList.toggle("on", d === 0);
        s.fig.setAttribute("aria-hidden", d === 0 ? "false" : "true");
        s.dot.classList.toggle("on", d === 0);
        s.d = d;
        if (Math.abs(d) <= 2 && !s.loading) load(s);
      });
    }
    let timer = null, hover = false;
    const restart = () => { clearInterval(timer); timer = setInterval(() => { if (!hover && !document.hidden) go(active + 1, true); }, 8000); };
    function go(n, auto) { active = ((n % N) + N) % N; layout(); if (!auto) restart(); }
    $(".carr.prev", box).onclick = () => go(active - 1);
    $(".carr.next", box).onclick = () => go(active + 1);
    box.addEventListener("pointerenter", () => { hover = true; });
    box.addEventListener("pointerleave", () => { hover = false; });
    let seen = true;
    if (window.IntersectionObserver) new IntersectionObserver((es) => { seen = es[0].isIntersecting; }).observe(box);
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

  function initScenes() {
    if (!scenes.length) return;
    [2, 4].forEach((nv) => {
      const box = $(`#scene-chips-${nv}`);
      scenes.filter((sc) => sc.views === nv).forEach((sc, k) => {
        const b = el("button", { className: "chip", textContent: sc.label || String(k + 1) });
        b.dataset.id = sc.id; b.onclick = () => selectScene(sc.id); box.appendChild(b);
      });
    });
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
    selectScene((scenes.find((s) => s.views === 4) || scenes[0]).id);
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
    $$("#results3d .chips .chip").forEach((c) => c.classList.toggle("on", c.dataset.id === id));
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
    const vt = $("#depth-view");
    vt.innerHTML = "";
    for (let v = 0; v < sc.views; v++) {
      const b = el("button", { className: v === S.view ? "on" : "", textContent: String(v + 1) });
      b.onclick = () => { S.view = v; depthGrid(); };
      vt.appendChild(b);
    }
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
  // Regression vs generation
  // =====================================================================================
  const GEN_PAIRS = ["pair1", "pair2", "pair3", "pair4"];
  // N = 10 sampling steps; the variant that generates depth and cameras (the table), except pair 1, the example of
  // the paper's sampling-steps figure, which shows that figure's variant (depth generated, cameras predicted directly)
  const GEN_MODEL = { pair1: "depth" };
  const G = { pair: "pair1", model: "depth", N: 10, k: 0, view: 0, ref: "gt", timer: null, refKey: "" };
  let genSeen = !window.IntersectionObserver;
  const gorbit = new GM.OrbitState();
  let gview = null, gref = null;
  const gdec = {}, gsteps = new Map();     // decoded meshes; the per-step ones in a small LRU
  const MET = "z_depth_abs_rel";
  // 2 x 2 tiles: the generative estimate and its error (left column); the ground truth and the input image, or the
  // regression's depth and error (right column, "Compare with")
  const GTILES = [["x0", "Generative estimate"], ["r0", ""], ["err", "Generative error"], ["r1", ""]];
  const GREF = { gt: [["gt_zd", "Ground truth"], ["input", "Input image"]],
    reg: [["reg_depth", "Regression (one pass)"], ["reg_err", "Regression error"]] };

  function curTraj() { const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; return d && d.models[G.model][G.N]; }
  function lastK() { const c = curTraj(); return c ? c.snap.length - 1 : 0; }
  const trajKey = () => `gen/${G.pair}/${G.model}/${G.N}`;

  function initGen() {
    const chips = $("#gen-pairs");
    GEN_PAIRS.forEach((p, i) => {
      const b = el("button", { className: "chip" }, String(i + 1));
      b.dataset.id = p; b.onclick = () => selectPair(p); chips.appendChild(b);
    });
    seg("gen-view", (v) => { G.view = +v; updateGen(); });
    seg("gen-ref", (v) => { G.ref = v; updateGen(); });
    $("#gen-step").oninput = (e) => { G.k = +e.target.value; stopPlay(); updateGen(); };
    $("#gen-play").onclick = () => (G.timer ? stopPlay() : startPlay());
    if (window.IntersectionObserver) new IntersectionObserver((es) => { genSeen = es[0].isIntersecting; }).observe($("#generation .demo"));
    gview = new GM.PointViewer($("#v-gen canvas"), gorbit, { fov: 38 });
    gref = new GM.PointViewer($("#v-gref canvas"), gorbit, { fov: 38 });
    const g = $("#gen-grid");
    GTILES.forEach(([k, name]) => {
      const f = el("figure", { className: "tile" + (k === "x0" || k === "err" ? " ours" : "") });
      f.dataset.k = k;
      f.appendChild(el("img", { alt: name }));
      const cap = el("figcaption"); f.lab = el("span", { textContent: name }); cap.appendChild(f.lab); f.appendChild(cap);
      g.appendChild(f);
    });
    startPlay();
    selectPair("pair1");
  }

  // The trajectory plays by itself: one step every 0.7 s while the demo is on screen, a 2 s hold on the last
  // step, then again from step 1. Dragging the slider or Pause stops it; Play starts it again.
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
  // cameras: "gt" (lines only), "gtimg" (with the images), "reg" (with the images)
  function genCams(d, which) {
    const k = d.id + "/cams/" + which;
    if (!gdec[k]) gdec[k] = which === "reg" ? camLayers(d.reg.poses, genReg(d), genGrid(d), genSize(d), BASE_RGB, true)
      : camLayers(d.gt_poses, genGrid(d), genGrid(d), genSize(d), GT_RGB, which === "gtimg");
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
    G.pair = p; G.model = GEN_MODEL[p] || "both";
    $$("#gen-pairs .chip").forEach((c) => c.classList.toggle("on", c.dataset.id === p));
    $$("#v-gen .loading, #v-gref .loading").forEach((e) => (e.style.display = "flex"));
    const d = await loadData("gen/" + p, `data/gen3/${p}.js`);
    if (G.pair !== p) return;
    const gr = genGrid(d), h = d.home || overview(gr.pos, gr.ok, d.gt_poses);
    [gview, gref].forEach((w) => { w.fov = h.fov || 38; w.clip = h.clip || null; });   // ceiling cut, as section 02
    gorbit.setHome(h.target, h.eye, h.up);
    G.k = G.timer ? 0 : lastK(); G.refKey = "";
    updateGen();
  }

  function updateGen() {
    const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; if (!d) return;
    const st = d.models[G.model][G.N], K = st.snap.length, k = Math.min(G.k, K - 1), step = st.snap[k], v = G.view;
    const sl = $("#gen-step"); sl.max = K - 1; sl.value = k; sl.disabled = K === 1;
    $("#gen-tval").innerHTML = `step <b>${step + 1}</b> of ${G.N} · <i>t</i> = ${st.t[step].toFixed(3)}`;
    const base = `img/gen3/${G.pair}/`, pre = `${G.model}_n${G.N}_s${k}_`;
    $$("#gen-grid .tile").forEach((f) => {
      let t = f.dataset.k;
      if (t === "r0" || t === "r1") {
        const [k, name] = GREF[G.ref][+t[1]];
        t = k; f.lab.textContent = name; $("img", f).alt = name;
      }
      const im = $("img", f), src = base + (t === "x0" || t === "err" ? `${pre}${t}_${v}` : `${t}_${v}`) + ".webp";
      if (!im.src.endsWith(src)) im.src = src;
    });
    $("#gen-reflab").textContent = G.ref === "reg" ? "Regression (one pass)" : "Ground truth";
    for (let kk = 0; kk < K; kk++) ["x0", "err"].forEach((t) => { const i = new Image(); i.src = `${base}${G.model}_n${G.N}_s${kk}_${t}_${v}.webp`; });
    chart(d);
    genCloud();
  }

  // 3D: the estimate at the current step (left) next to the ground truth or the regression (right), one camera
  let gseq = 0;
  async function genCloud() {
    const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; if (!d) return;
    const seq = ++gseq, key = trajKey(), st = d.models[G.model][G.N], k = Math.min(G.k, st.snap.length - 1);
    const gr = genGrid(d), gtCams = genCams(d, "gt");
    const rk = [G.pair, G.ref].join("|");
    if (rk !== G.refKey) {
      G.refKey = rk;
      const r = G.ref === "reg" ? genReg(d) : gr, L = [{ pos: r.pos, col: gr.rgb, idx: r.idx, pts: r.pts }];
      if (G.ref === "reg") L.push(...gtCams, ...genCams(d, "reg")); else L.push(...genCams(d, "gtimg"));
      gref.setLayers(L);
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

  // depth error of the estimate at every step of the trajectory shown, against the regression model (dashed)
  function chart(d) {
    const st = d.models[G.model][G.N], k = Math.min(G.k, st.snap.length - 1);
    const ys = st.m.map((m) => m[MET]), reg = d.reg.m[MET];
    let lo = Math.min(...ys, reg), hi = Math.max(...ys, reg); const pad = (hi - lo) * 0.18 || 0.002; lo -= pad; hi += pad;
    const W = 640, H = 190, T = 30, B = 36, P = [56, 560];
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const x = (i) => P[0] + (G.N === 1 ? (P[1] - P[0]) / 2 : i / (G.N - 1) * (P[1] - P[0]));
    const ticks = []; const step = niceStep((hi - lo) / 4);
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-12; t += step) ticks.push(t);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Depth error at each sampling step">`;
    s += `<text x="${P[0]}" y="14" font-size="12" fill="#3d444d" font-weight="600">Depth error at each step</text>`;
    ticks.forEach((t) => {
      s += `<line x1="${P[0]}" x2="${P[1]}" y1="${y(t)}" y2="${y(t)}" stroke="#eceff2"/>`;
      s += `<text x="${P[0] - 6}" y="${y(t) + 4}" font-size="10.5" text-anchor="end" fill="#6a737d">${t.toFixed(3)}</text>`;
    });
    s += `<line x1="${P[0]}" x2="${P[1]}" y1="${y(reg)}" y2="${y(reg)}" stroke="#376fba" stroke-dasharray="5 4" stroke-width="1.4"/>`;
    let yr = y(reg), yg = y(ys[ys.length - 1]);                     // end labels, at least 13 px apart
    if (Math.abs(yr - yg) < 13) { const m = (yr + yg) / 2, sg = yr <= yg ? -1 : 1; yr = m + sg * 6.5; yg = m - sg * 6.5; }
    s += `<text x="${P[1] + 8}" y="${yr + 4}" font-size="11" fill="#376fba">regression</text>`;
    s += `<text x="${P[1] + 8}" y="${yg + 4}" font-size="11" fill="#cf465e">generative</text>`;
    if (G.N > 1) s += `<polyline fill="none" stroke="#cf465e" stroke-width="1.8" points="${ys.map((v, i) => `${x(i)},${y(v)}`).join(" ")}"/>`;
    st.snap.forEach((i, j) => { const on = j === k; s += `<circle cx="${x(i)}" cy="${y(ys[i])}" r="${on ? 5.5 : 2.8}" fill="${on ? "#cf465e" : "#fff"}" stroke="#cf465e" stroke-width="1.6"/>`; });
    ys.forEach((_, i) => { s += `<text x="${x(i)}" y="${H - B + 15}" font-size="10.5" text-anchor="middle" fill="#6a737d">${i + 1}</text>`; });
    s += `<text x="${(P[0] + P[1]) / 2}" y="${H - 5}" font-size="11" text-anchor="middle" fill="#6a737d">sampling step</text>`;
    s += "</svg>";
    $("#gen-chart").innerHTML = s;
  }
  function niceStep(r) { const p = Math.pow(10, Math.floor(Math.log10(r))), f = r / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }

  // =====================================================================================
  // Two-model comparison on the same pairs: VAE decoding vs direct decoding (04). (05, 144 vs 576 tokens, is a table only.)
  // Depth tiles: the two models (top row), the input and the ground truth (bottom row), depth or error (o.mode);
  // 3D: two viewers, one camera.
  // =====================================================================================
  /* the paper's ablation table under a two-model comparison: t = {head, rows}; row = [name, 8 numbers or html, class] */
  function compareTable(p, t) {
    let h = `<thead><tr><th></th><th colspan="2">Points</th><th colspan="2">Pose</th><th colspan="2">Depth</th><th>Rays</th><th>Scale</th></tr>
      <tr><th>${t.head}</th><th>rel↓</th><th>τ↑</th><th>ATE↓</th><th>AUC@5↑</th><th>rel↓</th><th>τ↑</th><th>err°↓</th><th>rel↓</th></tr></thead><tbody>`;
    const dg = [3, 1, 3, 1, 3, 1, 2, 3];
    t.rows.forEach((r) => { h += `<tr class="${r[9] || ""}"><td>${r[0]}</td>` + r.slice(1, 9).map((v, j) => `<td>${typeof v === "number" ? v.toFixed(dg[j]) : v}</td>`).join("") + "</tr>"; });
    $(`#tab-${p}`).innerHTML = h + "</tbody>";
  }
  function initCompare(o) {
    // o: {p: id prefix (= data and image folder), info: {pairs, summary}, keys: [model, ours], names: [..],
    //     mode ("depth" or "err"), num(view stats) -> text,
    //     caption(summary) -> html, table: {head, rows}}
    const info = o.info; if (!info || !$(`#${o.p}-tiles`)) return;
    const st = { pair: null, view: 0, mode: o.mode };
    const orb = new GM.OrbitState(), vw = {}, dec = {};
    const chips = $(`#${o.p}-pairs`);
    info.pairs.forEach((p, i) => { const b = el("button", { className: "chip" }, p.label || String(i + 1)); b.dataset.id = p.id; b.onclick = () => select(p.id); chips.appendChild(b); });
    seg(`${o.p}-view`, (v) => { st.view = +v; tiles(); });
    seg(`${o.p}-mode`, (v) => { st.mode = v; tiles(); });
    o.keys.forEach((k, i) => { const box = $(`#${o.p}-v${i}`); vw[k] = { box, viewer: new GM.PointViewer($("canvas", box), orb, { fov: 38 }) }; });
    $(`#${o.p}-caption`).innerHTML = o.caption(info.summary);
    compareTable(o.p, o.table);

    function tiles() {
      const p = info.pairs.find((x) => x.id === st.pair), v = st.view, base = `img/${o.p}/${st.pair}/`;
      const ours = (i) => (i === 1 ? " ours" : "");
      const T = o.keys.map((k, i) => [o.names[i], `${k}_${st.mode}_${v}`, p.views[v][k], ours(i)])
        .concat([["Input image", `input_${v}`, null, ""], ["Ground truth", `gt_${v}`, null, ""]]);
      const g = $(`#${o.p}-tiles`); g.innerHTML = "";
      T.forEach(([name, src, r, cls]) => {
        const f = el("figure", { className: "tile" + cls });
        f.appendChild(el("img", { src: base + src + ".webp", alt: `${name}, view ${v + 1}`, loading: "lazy" }));
        f.appendChild(el("figcaption", {}, `<span>${name}</span>` + (r ? `<span class="num">${o.num(r)}</span>` : "")));
        g.appendChild(f);
      });
      const bar = $(`#${o.p}-bar`);
      if (bar) { if (st.mode === "depth") depthBar(bar); else errBar(bar); }
    }
    async function select(id) {
      st.pair = id;
      $$(`#${o.p}-pairs .chip`).forEach((c) => c.classList.toggle("on", c.dataset.id === id));
      tiles();
      Object.values(vw).forEach((x) => ($(".loading", x.box).style.display = "flex"));
      const d = await loadData(`${o.p}/${id}`, `data/${o.p}/${id}.js`);
      if (st.pair !== id) return;
      const gr = grid(d), hm = overview(gr.pos, gr.ok, d.poses.gt);
      orb.setHome(hm.target, hm.eye, hm.up);
      render();
      Object.values(vw).forEach((x) => ($(".loading", x.box).style.display = "none"));
    }
    function grid(d) { if (!dec[d.id]) dec[d.id] = GM.decodeGrid(d.grid, d.q); return dec[d.id]; }
    function render() {
      const d = window.GM_DATA && GM_DATA[`${o.p}/${st.pair}`]; if (!d) return;
      const p = info.pairs.find((x) => x.id === st.pair), gr = grid(d), sk = d.id + "/size", gk = d.id + "/cams/gt";
      if (!dec[sk]) dec[sk] = FRUSTUM * extentOf(gr.pos, gr.ok).ext;
      if (!dec[gk]) dec[gk] = camLayers(d.poses.gt, gr, gr, dec[sk], GT_RGB, false);
      o.keys.forEach((key, i) => {
        const k = d.id + "/" + key;
        if (!dec[k]) {
          dec[k] = GM.decodeMesh(d.methods[key], gr);
          dec[k].cams = camLayers(d.poses[key], dec[k], gr, dec[sk], i === 1 ? OURS_RGB : BASE_RGB, true);
        }
        const c = dec[k], col = c.rgb;
        vw[key].viewer.setLayers([{ pos: c.pos, col, idx: c.idx, pts: c.pts }, ...dec[gk], ...c.cams]);
        $(".stats", vw[key].box).innerHTML = `points <b>${fmt(p.pm[key])}</b>`;
      });
    }
    select(info.pairs[0].id);
  }

  function initVae() {
    initCompare({ p: "vae", info: window.GM_VAE, keys: ["vae", "ours"], names: ["VAE depth decoding", "Direct decoding (ours)"],
      mode: "depth", num: (r) => fmt(r.rel),
      caption: () => `Numbers: depth relative error of the view.`,
      table: { head: "Wan 1.3B, 2 views (paper's ablation)",
        rows: [["VAE depth decoding", 0.060, 60.8, "<b>0.007</b>", "<b>69.4</b>", 0.062, 52.4, 0.38, 0.038],
          ["Direct geometric decoding (ours)", "<b>0.054</b>", "<b>69.0</b>", "<b>0.007</b>", 69.0, "<b>0.054</b>", "<b>62.1</b>", "<b>0.35</b>", "<b>0.036</b>", "ours"]] } });
  }

  function initTok() {
    compareTable("tok", { head: "Wan 5B, 2 views (paper's ablation)",
      rows: [["144 tokens (2×2 patch)", 0.060, 63.5, 0.008, 68.3, 0.060, 56.3, 0.35, 0.040],
        ["576 tokens (1×1 patch)", 0.051, 70.6, "<b>0.006</b>", 76.3, 0.052, 63.5, 0.33, "<b>0.034</b>"],
        ["576 tokens, upsampled input (ours)", "<b>0.049</b>", "<b>72.1</b>", "<b>0.006</b>", "<b>77.5</b>", "<b>0.050</b>", "<b>66.2</b>", "<b>0.23</b>", "<b>0.034</b>", "ours"]] });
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

  function staticTables() {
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
    // regression vs generation (from the paper)
    const gen = [["Generative, 1 step", 0.058, 65.6, "<b>0.007</b>", 68.8, 0.058, 58.1, 0.37, 0.038], ["Generative, 4 steps", 0.059, 64.3, 0.009, 68.0, 0.060, 56.9, 0.36, 0.038],
      ["Generative, 10 steps", 0.061, 63.3, 0.009, 66.5, 0.061, 55.9, 0.37, 0.038],
      ["GenMap (regression)", "<b>0.054</b>", "<b>69.0</b>", "<b>0.007</b>", "<b>69.0</b>", "<b>0.054</b>", "<b>62.1</b>", "<b>0.35</b>", "<b>0.036</b>", "ours"]];
    const dg2 = [3, 1, 3, 1, 3, 1, 2, 3];
    h = `<thead><tr><th></th><th colspan="2">Points</th><th colspan="2">Pose</th><th colspan="2">Depth</th><th>Rays</th><th>Scale</th></tr>
      <tr><th>Wan 1.3B, 2 views</th><th>rel↓</th><th>τ↑</th><th>ATE↓</th><th>AUC@5↑</th><th>rel↓</th><th>τ↑</th><th>err°↓</th><th>rel↓</th></tr></thead><tbody>`;
    gen.forEach((r) => { h += `<tr class="${r[9] || ""}"><td>${r[0]}</td>` + r.slice(1, 9).map((v, j) => `<td>${typeof v === "number" ? v.toFixed(dg2[j]) : v}</td>`).join("") + "</tr>"; });
    $("#tab-gen").innerHTML = h + "</tbody>";
  }

  function initTables() {
    seg("tab-nv", (v) => { T.nv = v; sotaTable(); });
    seg("tab-ds", (v) => { T.ds = v; sotaTable(); });
    sotaTable(); staticTables();
  }

  // =====================================================================================
  // Scaling (03): one of the eight metrics of the paper's backbone figure against backbone size, for every backbone
  // of the study and the FLUX.2 [klein] 4B image-diffusion arm (data/scaling.js). Drawn at the container's pixel
  // width so text keeps its size on phones; eases between metrics; hover (or tap) a point for its value.
  // =====================================================================================
  const FAMS = {
    wan: { name: "Video diffusion (Wan)", col: "#cf465e", mk: "circle", line: true },
    dino: { name: "Image SSL (DINO)", col: "#376fba", mk: "square", line: true },
    flux: { name: "Image diffusion (FLUX.2 [klein] 4B)", col: "#8a4fb5", mk: "triangle", line: false },
    vjepa: { name: "Video SSL (V-JEPA 2.1)", col: "#c07f12", mk: "diamond", line: false },
  };
  const SC = { m: "pose_auc_5", shown: null, raf: 0 };
  function mkShape(kind, x, y, r, col) {
    const st = `fill="${col}" stroke="#fff" stroke-width="1.6"`;
    if (kind === "circle") return `<circle class="mk" cx="${x}" cy="${y}" r="${r}" ${st}/>`;
    if (kind === "square") return `<rect class="mk" x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" ${st}/>`;
    if (kind === "triangle") { const h = r * 1.3; return `<polygon class="mk" points="${x},${y - h} ${x + h},${y + h * 0.8} ${x - h},${y + h * 0.8}" ${st}/>`; }
    const d = r * 1.3; return `<polygon class="mk" points="${x},${y - d} ${x + d},${y} ${x},${y + d} ${x - d},${y}" ${st}/>`;
  }
  function scalingTarget(m) {
    const D = window.GM_SCALING, vals = {};
    D.arms.forEach((a) => { vals[a.key] = a.v[m]; });
    const vs = Object.values(vals); let lo = Math.min(...vs), hi = Math.max(...vs); const pad = (hi - lo) * 0.12;
    return { vals, lo: lo - pad, hi: hi + pad };
  }
  function scalingDraw(st) {
    const D = window.GM_SCALING, met = D.metrics.find((x) => x.key === SC.m), box = $("#scal-chart");
    const W = Math.max(340, Math.round(box.clientWidth)), H = Math.round(Math.min(480, Math.max(330, W * 0.5)));
    const L = W < 560 ? 54 : 68, R = 22, Tp = 40, B = 50;
    const lx0 = Math.log10(0.2), lx1 = Math.log10(24);
    const x = (s) => L + (Math.log10(s) - lx0) / (lx1 - lx0) * (W - L - R);
    const y = (v) => Tp + (1 - (v - st.lo) / (st.hi - st.lo)) * (H - Tp - B);
    const step = niceStep((st.hi - st.lo) / 5), dec = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${met.label} against backbone size">`;
    s += `<text x="${L}" y="18" font-size="14.5" font-weight="600" fill="#1d2127">${met.label} ${met.up ? "↑" : "↓"}</text>`;
    s += `<text x="${L}" y="34" font-size="12" fill="#6a737d">${met.up ? "higher is better" : "lower is better"}</text>`;
    for (let t = Math.ceil(st.lo / step) * step; t <= st.hi + 1e-12; t += step) {
      s += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="#eceff2"/>`;
      s += `<text x="${L - 8}" y="${y(t) + 4}" font-size="12" text-anchor="end" fill="#6a737d">${t.toFixed(dec)}</text>`;
    }
    s += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="#9aa2ab"/>`;
    [0.3, 1, 3, 10].forEach((t) => {
      s += `<line x1="${x(t)}" x2="${x(t)}" y1="${H - B}" y2="${H - B + 5}" stroke="#9aa2ab"/>`;
      s += `<text x="${x(t)}" y="${H - B + 19}" font-size="12" text-anchor="middle" fill="#6a737d">${t}B</text>`;
    });
    s += `<text x="${(L + W - R) / 2}" y="${H - 8}" font-size="12.5" text-anchor="middle" fill="#3d444d">Backbone parameters</text>`;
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
    const placed = [];
    const cands = [[0, -13, "middle"], [0, 21, "middle"], [11, 4, "start"], [-11, 4, "end"],
      [10, -9, "start"], [-10, -9, "end"], [10, 17, "start"], [-10, 17, "end"]];
    pts.forEach((p) => {
      const txt = `${p.a.size}B`, w = txt.length * 7.0, h = 13;
      let best = null;
      cands.forEach(([dx, dy, an], i) => {
        const x0 = an === "middle" ? p.px + dx - w / 2 : an === "start" ? p.px + dx : p.px + dx - w, y0 = p.py + dy - h + 3;
        const bx = [x0 - 2, y0 - 1, x0 + w + 2, y0 + h + 1];
        let hit = obst.filter(([ox, oy]) => ox > bx[0] - 5 && ox < bx[2] + 5 && oy > bx[1] - 5 && oy < bx[3] + 5).length;
        hit += 50 * placed.filter((q) => !(q[2] < bx[0] || q[0] > bx[2] || q[3] < bx[1] || q[1] > bx[3])).length;
        hit += 100 * (bx[0] < L || bx[2] > W - R || bx[1] < Tp - 4 || bx[3] > H - B);
        if (!best || hit < best.hit) best = { hit, i, bx, dx, dy, an };
      });
      placed.push(best.bx);
      s += `<text x="${p.px + best.dx}" y="${p.py + best.dy}" font-size="12" text-anchor="${best.an}" fill="${p.f.col}">${txt}</text>`;
    });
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
    $("#scal-legend").innerHTML = Object.values(FAMS).map((f) =>
      `<span style="color:${f.col}"><svg width="${f.line ? 30 : 18}" height="16" viewBox="0 0 ${f.line ? 30 : 18} 16">` +
      (f.line ? `<line x1="1" x2="29" y1="8" y2="8" stroke="${f.col}" stroke-width="2.6"/>` : "") +
      mkShape(f.mk, f.line ? 15 : 9, 8, 5, f.col) + `</svg>${f.name}</span>`).join("");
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
    let rt = 0;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => SC.shown && scalingDraw(scalingTarget(SC.m)), 120); });
    scalingShow(SC.m);
  }

  let started = false;
  const start = () => { if (started) return; started = true;
    initGallery(); initScenes(); initGen(); initVae(); initTok(); initTables(); initScaling(); };
  document.addEventListener("DOMContentLoaded", start);
  if (document.readyState !== "loading") start();
})();
