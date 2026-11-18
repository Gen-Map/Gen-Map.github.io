/* Page logic: teaser loops, interactive 3D comparison, depth tiles, regression-vs-generation demo, VAE comparison, tables. */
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
    const n = pos.length / 3, step = Math.max(1, Math.floor(n / 20000)), xs = [[], [], []], idx = [];
    for (let i = 0; i < n; i += step) if (!ok || ok[i]) { idx.push(i); for (let c = 0; c < 3; c++) xs[c].push(pos[i * 3 + c]); }
    const t = xs.map((a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] || 0);
    const ds = idx.map((i) => Math.hypot(pos[i * 3] - t[0], pos[i * 3 + 1] - t[1], pos[i * 3 + 2] - t[2])).sort((x, y) => x - y);
    const ext = ds[Math.floor(ds.length * 0.85)] || 1, e = 40 * Math.PI / 180, r = 1.25 * 2.2 * ext;
    return { target: t, eye: [0, 1, 2].map((c) => t[c] + r * (-Math.cos(e) * fh[c] + Math.sin(e) * up[c])), up, fov: 38 };
  }

  const OURS_RGB = [0.81, 0.27, 0.37], BASE_RGB = [0.22, 0.44, 0.73], GT_RGB = [0.45, 0.47, 0.5];
  const VIEW_HEX = ["#e8590c", "#1c7ed6", "#2f9e44", "#ae3ec9"];
  const VIEW_RGB = VIEW_HEX.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255));

  // =====================================================================================
  // Teaser: looping reconstructions (the scenes of the paper's teaser)
  // =====================================================================================
  function initLoops() {
    $$(".loop").forEach(async (fig) => {
      const id = fig.dataset.id, orbit = new GM.OrbitState();
      let d;
      try { d = await loadData("loop/" + id, `data/loops/${id}.js`); } catch (e) { return; }
      const canvas = $("canvas", fig), viewer = new GM.PointViewer(canvas, orbit, { fov: d.cam.fov });
      const grid = GM.decodeGrid({ views: d.views, rgb: d.rgb }, d.q), m = GM.decodeMesh({ b64: d.b64, quad: d.quad }, grid);
      const size = 0.075 * d.ext;
      viewer.setLayers([{ pos: m.pos, col: m.rgb, idx: m.idx, pts: m.pts }, GM.imagePlanes(d.poses, size, d.rays, grid, 3),
        { ...GM.frustums(d.poses, size, VIEW_RGB, d.rays), mode: "lines" }]);
      orbit.setHome(d.cam.target, d.cam.eye, d.cam.up);
      GM.swing(orbit, canvas, 0.38, 10000, 5000);
      const th = $(".thumbs", fig);
      d.views.forEach((_, k) => th.appendChild(el("img", { src: `img/loops/${id}_in${k}.webp`, alt: `input ${k + 1}`, style: `border-color:${VIEW_HEX[k]}` })));
      $(".loading", fig).style.display = "none";
    });
  }

  // =====================================================================================
  // 3D comparison
  // =====================================================================================
  const METHODS = [["wan_14b", "GenMap (ours)"], ["mapa_nc", "MapAnything (CC BY-NC)"], ["mapa_apache", "MapAnything (Apache)"],
    ["vggt_omega", "VGGT-Ω"], ["da3", "Depth Anything 3"], ["vggt", "VGGT"], ["gt", "Ground truth"]];

  const scenes = window.GM_SCENES || [];
  const S = { scene: null, left: "mapa_nc", right: "wan_14b", color: "rgb", cams: true, ceil: true, depth: "depth", view: 0 };
  const orbit = new GM.OrbitState();
  const viewers = {};
  const decoded = {};

  function initScenes() {
    if (!scenes.length) return;
    [2, 4].forEach((nv) => {
      const box = $(`#scene-chips-${nv}`);
      scenes.filter((sc) => sc.views === nv).forEach((sc, k) => {
        const b = el("button", { className: "chip", textContent: String(k + 1) });
        b.dataset.id = sc.id; b.onclick = () => selectScene(sc.id); box.appendChild(b);
      });
    });
    ["left", "right"].forEach((side) => {
      const box = document.getElementById(side === "left" ? "v-left" : "v-right");
      viewers[side] = { box, viewer: new GM.PointViewer($("canvas", box), orbit, { fov: 38 }) };
      const sel = $("select", box);
      METHODS.forEach(([k, n]) => sel.appendChild(el("option", { value: k, textContent: n })));
      sel.value = S[side];
      sel.onchange = () => { S[side] = sel.value; box.classList.toggle("ours", sel.value === "wan_14b"); render(); };
    });
    seg("color-mode", (v) => { S.color = v; $("#err-bar").hidden = v !== "err"; render(); });
    seg("cam-mode", (v) => { S.cams = v === "1"; render(); });
    seg("ceil-mode", (v) => { S.ceil = v === "1"; render(); });
    seg("depth-mode", (v) => { S.depth = v; depthGrid(); });
    $("#reset-view").onclick = () => orbit.reset();
    errBar($("#err-bar"), "point error");
    selectScene(scenes[0].id);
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
    if (key === "gt") return (decoded[k] = gridOf(sid, d.gt_grid));
    const rec = await loadData(`scene/${sid}/${key}`, `data/scenes/${sid}/${key}.js`);
    return (decoded[k] = GM.decodeMesh(rec, gridOf(sid, rec.grid)));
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
    $("#ceil-group").style.display = h.clip ? "" : "none";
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
    const fsz = d.q.scale * 0.035, clip = S.ceil && d.home.clip ? d.home.clip : null;
    for (const side of ["left", "right"]) {
      const key = S[side], V = viewers[side];
      $(".loading", V.box).style.display = "flex";
      const cl = await cloudOf(id, key);
      if (seq !== renderSeq) return;
      const layers = [{ pos: cl.pos, col: S.color === "err" && key !== "gt" ? cl.err : cl.rgb, idx: cl.idx, pts: cl.pts }];
      if (S.cams) {
        layers.push({ ...GM.frustums(d.poses.gt, fsz, GT_RGB), mode: "lines" });
        if (key !== "gt") layers.push({ ...GM.frustums(d.poses[key], fsz, key === "wan_14b" ? OURS_RGB : BASE_RGB), mode: "lines" });
      }
      V.viewer.clip = clip;
      V.viewer.setLayers(layers);
      $(".loading", V.box).style.display = "none";
      const m = sc.m[key];
      $(".stats", V.box).innerHTML = key === "gt" ? "" :
        `points <b>${fmt(m.pm)}</b> · depth <b>${fmt(m.depth)}</b> · rot. <b>${fmt(m.rot, 1)}°</b>`;
    }
  }

  // one view at a time: input, ground truth and every method side by side
  function depthGrid() {
    const sc = scenes.find((s) => s.id === S.scene), g = $("#depth-grid");
    const vt = $("#depth-view");
    vt.innerHTML = "";
    for (let v = 0; v < sc.views; v++) {
      const b = el("button", { className: v === S.view ? "on" : "", textContent: String(v + 1) });
      b.onclick = () => { S.view = v; depthGrid(); };
      vt.appendChild(b);
    }
    const v = S.view, base = `img/scenes/${S.scene}/`;
    const tiles = [["input", "Input image", `input_${v}`], ["gt", "Ground truth", `depth_gt_${v}`]].concat(
      METHODS.filter(([k]) => k !== "gt").map(([k, n]) => [k, n, `${S.depth === "depth" ? "depth" : "err"}_${k}_${v}`]));
    g.innerHTML = "";
    tiles.forEach(([k, name, src]) => {
      const m = sc.m[k];
      const f = el("figure", { className: "tile" + (k === "wan_14b" ? " ours" : "") });
      f.appendChild(el("img", { src: base + src + ".webp", alt: `${name}, view ${v + 1}`, loading: "lazy" }));
      f.appendChild(el("figcaption", {}, `<span>${name}</span>` + (m ? `<span class="num">${fmt(m.dv[v])}</span>` : "")));
      g.appendChild(f);
    });
    const bar = $("#depth-bar");
    if (S.depth === "depth") depthBar(bar); else errBar(bar);
  }

  // =====================================================================================
  // Regression vs generation
  // =====================================================================================
  const GEN_PAIRS = ["pair1", "pair2", "pair3", "pair4"];
  const G = { pair: "pair1", model: "both", N: 10, k: 0, view: 0, color: "rgb", ref: "gt", timer: null, refKey: "" };
  const gorbit = new GM.OrbitState();
  let gview = null, gref = null;
  const gdec = {}, gsteps = new Map();     // decoded meshes; the per-step ones in a small LRU
  const MET = "z_depth_abs_rel";
  // columns: generative | ground truth | regression
  const GTILES = [["x0", "Generative estimate"], ["gt_zd", "Ground truth"], ["reg_depth", "Regression (one pass)"],
    ["err", "Generative error"], ["input", "Input image"], ["reg_err", "Regression error"]];

  function curTraj() { const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; return d && d.models[G.model][G.N]; }
  function lastK() { const c = curTraj(); return c ? c.snap.length - 1 : 0; }
  const trajKey = () => `gen/${G.pair}/${G.model}/${G.N}`;

  function initGen() {
    const chips = $("#gen-pairs");
    GEN_PAIRS.forEach((p, i) => {
      const b = el("button", { className: "chip" }, i === 0 ? "1 <small>paper figure</small>" : String(i + 1));
      b.dataset.id = p; b.onclick = () => selectPair(p); chips.appendChild(b);
    });
    seg("gen-model", (v) => { G.model = v; stopPlay(); G.k = lastK(); updateGen(); });
    seg("gen-n", (v) => { G.N = +v; stopPlay(); G.k = lastK(); updateGen(); });
    seg("gen-view", (v) => { G.view = +v; updateGen(); });
    seg("gen-color", (v) => { G.color = v; $("#gen-err-bar").hidden = v !== "err"; genCloud(); });
    seg("gen-ref", (v) => { G.ref = v; genCloud(); });
    $("#gen-reset").onclick = () => gorbit.reset();
    errBar($("#gen-err-bar"), "point error");
    $("#gen-step").oninput = (e) => { G.k = +e.target.value; stopPlay(); updateGen(); };
    $("#gen-play").onclick = () => (G.timer ? stopPlay() : startPlay());
    gview = new GM.PointViewer($("#v-gen canvas"), gorbit, { fov: 38 });
    gref = new GM.PointViewer($("#v-gref canvas"), gorbit, { fov: 38 });
    const g = $("#gen-grid");
    GTILES.forEach(([k, name]) => {
      const f = el("figure", { className: "tile" + (k === "x0" || k === "err" ? " ours" : "") });
      f.dataset.k = k;
      f.appendChild(el("img", { alt: name }));
      f.appendChild(el("figcaption", {}, `<span>${name}</span>`));
      g.appendChild(f);
    });
    selectPair("pair1");
  }

  function stopPlay() { if (G.timer) { clearInterval(G.timer); G.timer = null; $("#gen-play").textContent = "▶ Play"; } }
  function startPlay() {
    G.k = 0; updateGen();
    $("#gen-play").textContent = "❚❚ Pause";
    G.timer = setInterval(() => { if (G.k >= lastK()) { stopPlay(); return; } G.k++; updateGen(); }, 700);
  }

  function genGrid(d) { if (!gdec[d.id]) gdec[d.id] = GM.decodeGrid(d.grid, d.q); return gdec[d.id]; }
  function genReg(d) { const k = d.id + "/reg"; if (!gdec[k]) gdec[k] = GM.decodeMesh(d.reg, genGrid(d)); return gdec[k]; }
  function genCams(d, which, poses, rgb) {
    const k = d.id + "/cams/" + which;
    if (!gdec[k]) gdec[k] = { ...GM.frustums(poses, d.q.scale * 0.05, rgb), mode: "lines" };
    return gdec[k];
  }
  function genStep(d, tr, key, k) {
    const id = key + "#" + k;
    let m = gsteps.get(id);
    if (m) { gsteps.delete(id); gsteps.set(id, m); return m; }
    m = GM.decodeDepthMesh(tr.steps[k], genGrid(d), tr.zq, tr.px);
    m.cams = { ...GM.frustums(tr.steps[k].poses, d.q.scale * 0.05, OURS_RGB), mode: "lines" };
    gsteps.set(id, m);
    if (gsteps.size > 24) gsteps.delete(gsteps.keys().next().value);
    return m;
  }

  async function selectPair(p) {
    G.pair = p; stopPlay();
    $$("#gen-pairs .chip").forEach((c) => c.classList.toggle("on", c.dataset.id === p));
    $$("#v-gen .loading, #v-gref .loading").forEach((e) => (e.style.display = "flex"));
    const d = await loadData("gen/" + p, `data/gen3/${p}.js`);
    if (G.pair !== p) return;
    const gr = genGrid(d), h = d.home || overview(gr.pos, gr.ok, d.gt_poses);
    [gview, gref].forEach((w) => { w.fov = h.fov || 38; w.clip = h.clip || null; });   // ceiling cut, as section 02
    gorbit.setHome(h.target, h.eye, h.up);
    G.k = lastK(); G.refKey = "";
    updateGen();
  }

  function updateGen() {
    const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; if (!d) return;
    const st = d.models[G.model][G.N], K = st.snap.length, k = Math.min(G.k, K - 1), step = st.snap[k], v = G.view;
    const sl = $("#gen-step"); sl.max = K - 1; sl.value = k; sl.disabled = K === 1;
    $("#gen-tval").innerHTML = `step <b>${step + 1}</b> of ${G.N} · <i>t</i> = ${st.t[step].toFixed(3)}`;
    const base = `img/gen3/${G.pair}/`, pre = `${G.model}_n${G.N}_s${k}_`;
    $$("#gen-grid .tile").forEach((f) => {
      const t = f.dataset.k, im = $("img", f);
      const src = base + (t === "x0" || t === "err" ? `${pre}${t}_${v}` : `${t}_${v}`) + ".webp";
      if (!im.src.endsWith(src)) im.src = src;
    });
    for (let kk = 0; kk < K; kk++) ["x0", "err"].forEach((t) => { const i = new Image(); i.src = `${base}${G.model}_n${G.N}_s${kk}_${t}_${v}.webp`; });
    chart(d);
    genCloud();
  }

  // 3D: the estimate at the current step (left) next to the ground truth or the regression (right), one camera
  let gseq = 0;
  async function genCloud() {
    const d = window.GM_DATA && GM_DATA["gen/" + G.pair]; if (!d) return;
    const seq = ++gseq, key = trajKey(), st = d.models[G.model][G.N], k = Math.min(G.k, st.snap.length - 1);
    const gr = genGrid(d), gtCams = genCams(d, "gt", d.gt_poses, GT_RGB);
    const col = (m) => (G.color === "err" && m.err ? m.err : gr.rgb);
    const rk = [G.pair, G.ref, G.color].join("|");
    if (rk !== G.refKey) {
      G.refKey = rk;
      const r = G.ref === "reg" ? genReg(d) : gr, L = [{ pos: r.pos, col: col(r), idx: r.idx, pts: r.pts }, gtCams];
      if (G.ref === "reg") L.push(genCams(d, "reg", d.reg.poses, BASE_RGB));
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
    gview.setLayers([{ pos: m.pos, col: col(m), idx: m.idx, pts: m.pts }, gtCams, m.cams]);
    $("#v-gen .loading").style.display = "none";
  }

  // left: depth error of the estimate at every step of this trajectory; right: final depth error against N
  function chart(d) {
    const st = d.models[G.model][G.N], k = Math.min(G.k, st.snap.length - 1);
    const ys = st.m.map((m) => m[MET]), reg = d.reg.m[MET];
    const NS = [1, 4, 10, 30, 100];
    const fins = {}; Object.keys(d.models).forEach((mo) => (fins[mo] = NS.map((n) => d.models[mo][n].m[d.models[mo][n].m.length - 1][MET])));
    const all = ys.concat([reg], fins[G.model]);
    let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo) * 0.18 || 0.002; lo -= pad; hi += pad;
    const W = 520, H = 215, T = 30, B = 36, P1 = [48, 262], P2 = [312, 508];
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const x1 = (i) => P1[0] + (G.N === 1 ? (P1[1] - P1[0]) / 2 : i / (G.N - 1) * (P1[1] - P1[0]));
    const x2 = (n) => P2[0] + Math.log(n) / Math.log(100) * (P2[1] - P2[0]);
    const ticks = []; const step = niceStep((hi - lo) / 4);
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-12; t += step) ticks.push(t);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Depth error per sampling step and against the number of steps">`;
    s += `<text x="${P1[0]}" y="14" font-size="12" fill="#3d444d" font-weight="600">Depth error at each step</text>`;
    s += `<text x="${P2[0]}" y="14" font-size="12" fill="#3d444d" font-weight="600">Final depth error against N</text>`;
    [P1, P2].forEach((P) => {
      ticks.forEach((t) => { s += `<line x1="${P[0]}" x2="${P[1]}" y1="${y(t)}" y2="${y(t)}" stroke="#eceff2"/>`; });
      s += `<line x1="${P[0]}" x2="${P[1]}" y1="${y(reg)}" y2="${y(reg)}" stroke="#376fba" stroke-dasharray="5 4" stroke-width="1.4"/>`;
    });
    ticks.forEach((t) => { s += `<text x="${P1[0] - 6}" y="${y(t) + 4}" font-size="10.5" text-anchor="end" fill="#6a737d">${t.toFixed(3)}</text>`; });
    s += `<text x="${P2[1]}" y="${y(reg) - 5}" font-size="11" text-anchor="end" fill="#376fba">regression</text>`;
    if (G.N > 1) s += `<polyline fill="none" stroke="#cf465e" stroke-width="1.8" points="${ys.map((v, i) => `${x1(i)},${y(v)}`).join(" ")}"/>`;
    st.snap.forEach((i, j) => { const on = j === k; s += `<circle cx="${x1(i)}" cy="${y(ys[i])}" r="${on ? 5.5 : 2.8}" fill="${on ? "#cf465e" : "#fff"}" stroke="#cf465e" stroke-width="1.6"/>`; });
    const lt = G.N === 1 ? [0] : [0, G.N - 1];
    lt.forEach((i) => { s += `<text x="${x1(i)}" y="${H - B + 15}" font-size="10.5" text-anchor="middle" fill="#6a737d">${i + 1}</text>`; });
    s += `<text x="${(P1[0] + P1[1]) / 2}" y="${H - 5}" font-size="11" text-anchor="middle" fill="#6a737d">sampling step</text>`;
    Object.keys(fins).forEach((mo) => {
      const cur = mo === G.model, c = cur ? "#cf465e" : "#b9bfc6";
      s += `<polyline fill="none" stroke="${c}" stroke-width="${cur ? 1.8 : 1.2}" points="${NS.map((n, i) => `${x2(n)},${y(fins[mo][i])}`).join(" ")}"/>`;
      NS.forEach((n, i) => { const on = cur && n === G.N; s += `<circle cx="${x2(n)}" cy="${y(fins[mo][i])}" r="${on ? 5.5 : cur ? 3 : 2.2}" fill="${on ? c : "#fff"}" stroke="${c}" stroke-width="1.5"/>`; });
    });
    NS.forEach((n) => { s += `<text x="${x2(n)}" y="${H - B + 15}" font-size="10.5" text-anchor="middle" fill="#6a737d">${n}</text>`; });
    s += `<text x="${(P2[0] + P2[1]) / 2}" y="${H - 5}" font-size="11" text-anchor="middle" fill="#6a737d">steps N (gray: other model)</text>`;
    s += "</svg>";
    $("#gen-chart").innerHTML = s;
  }
  function niceStep(r) { const p = Math.pow(10, Math.floor(Math.log10(r))), f = r / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }

  // =====================================================================================
  // Direct geometric decoding vs VAE decoding
  // =====================================================================================
  const VA = { pair: null, view: 0, mode: "fly", color: "fly" };
  const vorbit = new GM.OrbitState();
  const vview = {};
  const vdec = {};

  function initVae() {
    const info = window.GM_VAE; if (!info) return;
    const chips = $("#vae-pairs");
    info.pairs.forEach((p, i) => { const b = el("button", { className: "chip" }, String(i + 1)); b.dataset.id = p.id; b.onclick = () => selectVae(p.id); chips.appendChild(b); });
    seg("vae-view", (v) => { VA.view = +v; vaeTiles(); });
    seg("vae-mode", (v) => { VA.mode = v; vaeTiles(); });
    seg("vae-color", (v) => { VA.color = v; vaeRender(); });
    $("#vae-reset").onclick = () => vorbit.reset();
    vview.vae = { box: $("#v-vae"), viewer: new GM.PointViewer($("#v-vae canvas"), vorbit, { fov: 38 }) };
    vview.ours = { box: $("#v-dir"), viewer: new GM.PointViewer($("#v-dir canvas"), vorbit, { fov: 38 }) };
    const sm = info.summary, pc = (x) => (x * 100).toFixed(0) + "%";
    $("#vae-caption").innerHTML = `Pixels next to a ground-truth depth jump count as smeared if their depth lies between
      the local foreground and background. Over all ${sm.views} views of the evaluation batch saved for both models,
      ${pc(sm.frac.vae)} of these pixels are smeared with VAE decoding and ${pc(sm.frac.ours)} with ours (VAE worse in
      ${sm.vae_more_smeared_views} of ${sm.views} views). Numbers: depth error · smeared fraction of the view.`;
    const rows = [["VAE depth decoding", 0.060, 60.8, "<b>0.007</b>", "<b>69.4</b>", 0.062, 52.4, 0.38, 0.038],
      ["Direct geometric decoding (ours)", "<b>0.054</b>", "<b>69.0</b>", "<b>0.007</b>", 69.0, "<b>0.054</b>", "<b>62.1</b>", "<b>0.35</b>", "<b>0.036</b>", "ours"]];
    let h = `<thead><tr><th></th><th colspan="2">Points</th><th colspan="2">Pose</th><th colspan="2">Depth</th><th>Rays</th><th>Scale</th></tr>
      <tr><th>Wan 1.3B, 2 views (paper's ablation)</th><th>rel↓</th><th>τ↑</th><th>ATE↓</th><th>AUC@5↑</th><th>rel↓</th><th>τ↑</th><th>err°↓</th><th>rel↓</th></tr></thead><tbody>`;
    const dg = [3, 1, 3, 1, 3, 1, 2, 3];
    rows.forEach((r) => { h += `<tr class="${r[9] || ""}"><td>${r[0]}</td>` + r.slice(1, 9).map((v, j) => `<td>${typeof v === "number" ? v.toFixed(dg[j]) : v}</td>`).join("") + "</tr>"; });
    $("#tab-vae").innerHTML = h + "</tbody>";
    selectVae(info.pairs[0].id);
  }

  function vaeTiles() {
    const p = GM_VAE.pairs.find((x) => x.id === VA.pair), v = VA.view, base = `img/vae/${VA.pair}/`;
    const kind = VA.mode;
    const st = (r) => `${fmt(r.rel)} · ${(r.frac * 100).toFixed(0)}%`;
    const tiles = [["Input image", `input_${v}`, null, ""], ["Ground truth", `gt_${v}`, null, ""],
      ["VAE depth decoding", `vae_${kind}_${v}`, p.views[v].vae, ""], ["Direct decoding (ours)", `ours_${kind}_${v}`, p.views[v].ours, " ours"]];
    const g = $("#vae-tiles"); g.innerHTML = "";
    tiles.forEach(([name, src, r, cls]) => {
      const f = el("figure", { className: "tile" + cls });
      f.appendChild(el("img", { src: base + src + ".webp", alt: `${name}, view ${v + 1}`, loading: "lazy" }));
      f.appendChild(el("figcaption", {}, `<span>${name}</span>` + (r ? `<span class="num">${st(r)}</span>` : "")));
      g.appendChild(f);
    });
  }

  async function selectVae(id) {
    VA.pair = id;
    $$("#vae-pairs .chip").forEach((c) => c.classList.toggle("on", c.dataset.id === id));
    vaeTiles();
    Object.values(vview).forEach((x) => ($(".loading", x.box).style.display = "flex"));
    const d = await loadData("vae/" + id, `data/vae/${id}.js`);
    if (VA.pair !== id) return;
    const gr = vaeGrid(d), h = overview(gr.pos, gr.ok, d.poses.gt);
    vorbit.setHome(h.target, h.eye, h.up);
    vaeRender();
    Object.values(vview).forEach((x) => ($(".loading", x.box).style.display = "none"));
  }
  function vaeGrid(d) { if (!vdec[d.id]) vdec[d.id] = GM.decodeGrid(d.grid, d.q); return vdec[d.id]; }
  function vaeRender() {
    const d = window.GM_DATA && GM_DATA["vae/" + VA.pair]; if (!d) return;
    const p = GM_VAE.pairs.find((x) => x.id === VA.pair), fsz = d.q.scale * 0.04;
    ["vae", "ours"].forEach((key) => {
      const k = d.id + "/" + key;
      if (!vdec[k]) vdec[k] = GM.decodeMesh(d.methods[key], vaeGrid(d));
      const c = vdec[k], col = VA.color === "fly" ? c.hl : VA.color === "err" ? c.err : c.rgb;
      vview[key].viewer.setLayers([{ pos: c.pos, col, idx: c.idx, pts: c.pts },
        { ...GM.frustums(d.poses.gt, fsz, GT_RGB), mode: "lines" },
        { ...GM.frustums(d.poses[key], fsz, key === "ours" ? OURS_RGB : BASE_RGB), mode: "lines" }]);
      $(".stats", vview[key].box).innerHTML = `points <b>${fmt(p.pm[key])}</b>`;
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

  let started = false;
  const start = () => { if (started) return; started = true; initLoops(); initScenes(); initGen(); initVae(); initTables(); };
  document.addEventListener("DOMContentLoaded", start);
  if (document.readyState !== "loading") start();
})();
