/* Minimal WebGL mesh / point viewer (no dependencies).
   Reconstructions are drawn like MapAnything's project page and the paper's figures: every input view is a
   triangle mesh on its pixel grid (vertex colours, unlit), with the faces that span a depth discontinuity
   removed. Vertices that belong to no face (e.g. sparse ground truth) are drawn as small points.
   Several viewers can share one OrbitState so that they move together. */
(function () {
  "use strict";

  // ---------- small matrix helpers (column-major, like WebGL) ----------
  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function lookAt(eye, target, up) {
    const z = norm(sub(eye, target)), x = norm(cross(up, z)), y = cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
      -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  }
  function matmul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s;
    }
    return o;
  }

  // ---------- colour maps (256-entry LUTs, sampled from matplotlib) ----------
  const MAGMA = [[0,0,4],[28,16,68],[79,18,123],[129,37,129],[181,54,122],[229,80,100],[251,135,97],[254,194,135],[252,253,191]];
  function lut(stops) {
    const out = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const x = i / 255 * (stops.length - 1), k = Math.min(Math.floor(x), stops.length - 2), t = x - k;
      for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(stops[k][c] * (1 - t) + stops[k + 1][c] * t);
    }
    return out;
  }
  const MAGMA_LUT = lut(MAGMA);

  // ---------- shared camera state ----------
  class OrbitState {
    constructor() { this.listeners = new Set(); this.home = null; this.lastUser = -1e9; }
    setHome(target, eye, up) {
      this.up = norm(up);
      const d = sub(eye, target), dist = Math.hypot(d[0], d[1], d[2]) || 1;
      let h = sub(d, mul(this.up, dot(d, this.up)));
      if (Math.hypot(h[0], h[1], h[2]) < 1e-6 * dist) h = Math.abs(this.up[0]) < 0.9 ? cross(this.up, [1, 0, 0]) : cross(this.up, [0, 1, 0]);
      this.e1 = norm(h); this.e2 = cross(this.up, this.e1);
      this.home = { target: target.slice(), dist, yaw: 0,
        pitch: Math.asin(Math.max(-1, Math.min(1, dot(d, this.up) / dist))) };
      this.reset();
    }
    /* back to the start view; also restarts an automatic swing (swing()) that the reader stopped */
    reset() {
      Object.assign(this, JSON.parse(JSON.stringify(this.home)));
      this.swingBase = null; this.swingT = 0; this.lastUser = -1e9; this.changed();
    }
    eye() {
      const cp = Math.cos(this.pitch), h = add(mul(this.e1, cp * Math.cos(this.yaw)), mul(this.e2, cp * Math.sin(this.yaw)));
      return add(this.target, mul(add(h, mul(this.up, Math.sin(this.pitch))), this.dist));
    }
    user() { this.lastUser = performance.now(); this.swingBase = null; }
    rotate(dx, dy) {
      this.user(); this.yaw -= dx * 0.008; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy * 0.008)); this.changed();
    }
    zoom(f) { this.user(); this.dist = Math.max(this.home.dist * 0.05, Math.min(this.home.dist * 8, this.dist * f)); this.changed(); }
    pan(dx, dy, h) {
      this.user();
      const eye = this.eye(), z = norm(sub(eye, this.target)), x = norm(cross(this.up, z)), y = cross(z, x);
      const s = this.dist * 1.0 / h;
      this.target = add(this.target, add(mul(x, -dx * s), mul(y, dy * s))); this.changed();
    }
    changed() { this.listeners.forEach((f) => f()); }
  }

  /* Swing an orbit back and forth around its start yaw (a looping turntable, as the page's gallery: about
     20 deg each way, 12 s per period, at most 30 frames per second) while its canvas is on screen. Dragging,
     panning or zooming stops it; reset() (double-click, a Reset button, a new scene) starts it again. */
  function swing(orbit, canvas, amp = 0.36, period = 12000) {
    let visible = true, last = null;
    if (window.IntersectionObserver) new IntersectionObserver((es) => { visible = es[0].isIntersecting; }).observe(canvas);
    const tick = (now) => {
      requestAnimationFrame(tick);
      if (last !== null && now - last < 33) return;
      const dt = last === null ? 0 : Math.min(now - last, 100); last = now;
      if (!visible || !orbit.home || orbit.lastUser >= 0 || document.hidden) return;
      if (orbit.swingBase == null) orbit.swingBase = orbit.yaw - amp * Math.sin(orbit.swingT || 0);
      orbit.swingT = (orbit.swingT || 0) + dt / period * 2 * Math.PI;
      orbit.yaw = orbit.swingBase + amp * Math.sin(orbit.swingT);
      orbit.changed();
    };
    requestAnimationFrame(tick);
  }

  // ---------- viewer ----------
  /* uClip: optional clip plane (n, d): geometry with dot(n, p) > d is not drawn (e.g. a room's ceiling) */
  const VS = `attribute vec3 aPos; attribute vec3 aCol; uniform mat4 uMVP; uniform float uSize; uniform vec4 uClip;
    varying vec3 vCol; varying float vH; void main(){ gl_Position = uMVP * vec4(aPos,1.0); gl_PointSize = uSize; vCol = aCol;
    vH = dot(uClip.xyz, aPos) - uClip.w; }`;
  const FS = `precision highp float; varying vec3 vCol; varying float vH; uniform vec4 uTint; uniform float uClipOn;
    void main(){ if (uClipOn > 0.5 && vH > 0.0) discard; gl_FragColor = vec4(mix(vCol, uTint.rgb, uTint.a), 1.0); }`;

  function compile(gl, type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  /* opts.shared: an off-screen viewer that draws for other canvases (renderTo); no input, no automatic redraws,
     no buffer eviction (every gallery scene keeps its buffers) */
  class PointViewer {
    constructor(canvas, orbit, opts = {}) {
      this.canvas = canvas; this.orbit = orbit; this.bg = opts.bg || [1, 1, 1]; this.fov = opts.fov || 50;
      this.ptSize = opts.ptSize || 2.5; this.shared = !!opts.shared;
      const gl = canvas.getContext("webgl", { antialias: true, alpha: false, preserveDrawingBuffer: this.shared });
      this.gl = gl;
      if (!gl) { canvas.insertAdjacentHTML("afterend", "<p class='note'>WebGL is not available in this browser.</p>"); return; }
      this.u32 = !!gl.getExtension("OES_element_index_uint");
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS)); gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(p); this.prog = p;
      this.loc = { pos: gl.getAttribLocation(p, "aPos"), col: gl.getAttribLocation(p, "aCol"),
        mvp: gl.getUniformLocation(p, "uMVP"), size: gl.getUniformLocation(p, "uSize"), tint: gl.getUniformLocation(p, "uTint"),
        clip: gl.getUniformLocation(p, "uClip"), clipOn: gl.getUniformLocation(p, "uClipOn") };
      this.clip = null;      // [nx, ny, nz, d] or null
      this.layers = [];
      if (this.shared) return;
      orbit.listeners.add(() => this.request());
      this.bind();
      new ResizeObserver(() => this.request()).observe(canvas);
    }
    request() { if (!this.shared && !this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
    /* shared viewer: draw a scene ({orbit, layers, fov, clip}; layers prepared by prepare()) into a 2D canvas */
    renderTo(target, scene) {
      if (!this.gl) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(target.clientWidth * dpr), h = Math.round(target.clientHeight * dpr);
      if (!w || !h) return;
      if (target.width !== w || target.height !== h) { target.width = w; target.height = h; }
      Object.assign(this, { orbit: scene.orbit, layers: scene.layers, fov: scene.fov, clip: scene.clip || null });
      this.draw(w, h);
      const ctx = target.getContext("2d");
      ctx.drawImage(this.canvas, 0, 0, w, h, 0, 0, w, h);
    }
    /* buffers for a layer list without making it current (shared viewer) */
    prepare(layers) { const keep = this.layers; this.setLayers(layers); const out = this.layers; this.layers = keep; return out; }
    buffer(data, target) { const gl = this.gl, b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b; }
    /* layers: [{pos: Float32Array, col: Float32Array (0..1), idx: Uint32Array (triangles; else points),
       pts: Uint32Array (vertices drawn as points besides the triangles), mode: "lines", tint: [r,g,b,a]}].
       Buffers are cached per typed array, so switching between layers already shown is cheap. */
    setLayers(layers) {
      if (!this.gl) return;
      const gl = this.gl;
      this.cache = this.cache || new Map();
      const used = new Set();
      const buf = (a, t) => { if (!a) return null; used.add(a); if (!this.cache.has(a)) this.cache.set(a, this.buffer(a, t)); return this.cache.get(a); };
      this.layers = layers.map((l) => {
        let idx = l.idx;
        if (idx && !this.u32 && l.pos.length / 3 > 65535) idx = null;     // no 32-bit indices: fall back to points
        return { ...l, idx, pb: buf(l.pos, gl.ARRAY_BUFFER), cb: buf(l.col, gl.ARRAY_BUFFER),
          ib: idx ? buf(this.u32 ? idx : new Uint16Array(idx), gl.ELEMENT_ARRAY_BUFFER) : null, ni: idx ? idx.length : 0,
          qb: l.pts && l.pts.length ? buf(this.u32 ? l.pts : new Uint16Array(l.pts), gl.ELEMENT_ARRAY_BUFFER) : null,
          nq: l.pts ? l.pts.length : 0, n: l.pos.length / 3 };
      });
      if (!this.shared) for (const [a, b] of this.cache) if (!used.has(a) && this.cache.size > 40) { gl.deleteBuffer(b); this.cache.delete(a); }
      this.request();
    }
    draw(W, H) {
      const gl = this.gl; if (!gl || !this.orbit || !this.orbit.home) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2), c = this.canvas;
      const w = W || Math.round(c.clientWidth * dpr), h = H || Math.round(c.clientHeight * dpr);
      if (!w || !h) return;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clearColor(this.bg[0], this.bg[1], this.bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      const o = this.orbit, eye = o.eye();
      const mv = lookAt(eye, o.target, o.up);
      const proj = perspective(this.fov * Math.PI / 180, w / h, o.dist * 0.01, o.dist * 50);
      gl.useProgram(this.prog);
      gl.uniformMatrix4fv(this.loc.mvp, false, matmul(proj, mv));
      const it = this.u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      for (const l of this.layers) {
        if (l.hidden) continue;
        gl.uniform4fv(this.loc.tint, l.tint || [0, 0, 0, 0]);
        const clip = this.clip && l.mode !== "lines" && !l.noClip;
        gl.uniform1f(this.loc.clipOn, clip ? 1 : 0); gl.uniform4fv(this.loc.clip, clip ? this.clip : [0, 0, 0, 0]);
        gl.bindBuffer(gl.ARRAY_BUFFER, l.pb); gl.enableVertexAttribArray(this.loc.pos);
        gl.vertexAttribPointer(this.loc.pos, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, l.cb); gl.enableVertexAttribArray(this.loc.col);
        gl.vertexAttribPointer(this.loc.col, 3, gl.FLOAT, false, 0, 0);
        if (l.mode === "lines") { gl.drawArrays(gl.LINES, 0, l.n); continue; }
        gl.uniform1f(this.loc.size, this.ptSize * dpr);
        if (l.ib) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, l.ib); gl.drawElements(gl.TRIANGLES, l.ni, it, 0); }
        else if (!l.idx) gl.drawArrays(gl.POINTS, 0, l.n);
        if (l.qb) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, l.qb); gl.drawElements(gl.POINTS, l.nq, it, 0); }
      }
    }
    bind() {
      const c = this.canvas, o = this.orbit, pts = new Map();
      let last = null, mode = null;
      c.addEventListener("contextmenu", (e) => e.preventDefault());
      c.addEventListener("pointerdown", (e) => {
        c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
        mode = (e.button === 2 || e.shiftKey || e.ctrlKey) ? "pan" : "rot"; last = [e.clientX, e.clientY]; o.user();
      });
      c.addEventListener("pointermove", (e) => {
        if (!pts.has(e.pointerId)) return;
        const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
        if (pts.size === 2) {           // pinch zoom + two-finger pan
          const [a, b] = [...pts.values()];
          const other = [...pts.entries()].find(([k]) => k !== e.pointerId)[1];
          const d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]), d1 = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (d0 > 0 && d1 > 0) o.zoom(d0 / d1);
          o.pan((e.clientX - prev[0]) / 2, (e.clientY - prev[1]) / 2, c.clientHeight);
          return;
        }
        const dx = e.clientX - last[0], dy = e.clientY - last[1]; last = [e.clientX, e.clientY];
        if (mode === "pan") o.pan(dx, dy, c.clientHeight); else o.rotate(dx, dy);
      });
      const up = (e) => { pts.delete(e.pointerId); if (pts.size === 1) last = [...pts.values()][0]; };
      c.addEventListener("pointerup", up); c.addEventListener("pointercancel", up);
      c.addEventListener("wheel", (e) => { e.preventDefault(); o.zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
      c.addEventListener("dblclick", () => o.reset());
    }
  }

  // ---------- data helpers ----------
  function b64(s) {
    const bin = atob(s), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  /* Mesh format (build_scenes3.py and friends): a vertex grid per view ([h, w] each, concatenated), int16
     positions in a quantization box (-32768 = no vertex) and one bit per grid quad (np.packbits order). */
  function gridInfo(views) {
    const off = [], qoff = []; let n = 0, nq = 0;
    views.forEach(([h, w]) => { off.push(n); qoff.push(nq); n += h * w; nq += (h - 1) * (w - 1); });
    return { views, off, qoff, n, nq };
  }
  function positions(s, n, q) {
    const xyz = new Int16Array(b64(s)), pos = new Float32Array(n * 3), ok = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (xyz[i * 3] === -32768) continue;
      ok[i] = 1;
      for (let c = 0; c < 3; c++) pos[i * 3 + c] = xyz[i * 3 + c] / 32767 * q.scale + q.center[c];
    }
    return { pos, ok };
  }
  /* triangles of the kept quads, and the valid vertices that belong to none (drawn as points) */
  function triangles(G, quadB64, ok) {
    const bits = new Uint8Array(b64(quadB64)), tri = [], used = new Uint8Array(G.n);
    G.views.forEach(([h, w], v) => {
      const o = G.off[v], qo = G.qoff[v];
      for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
        const qi = qo + y * (w - 1) + x;
        if (!(bits[qi >> 3] & (128 >> (qi & 7)))) continue;
        const a = o + y * w + x, b = a + 1, c = a + w, d = c + 1;
        tri.push(a, c, b, b, c, d); used[a] = used[b] = used[c] = used[d] = 1;
      }
    });
    const pts = [];
    for (let i = 0; i < G.n; i++) if (ok[i] && !used[i]) pts.push(i);
    return { idx: new Uint32Array(tri), pts: new Uint32Array(pts) };
  }
  /* grid record {views, rgb, gt, gq} -> {G, rgb, pos, ok, idx, pts} (the ground truth as a mesh) */
  function decodeGrid(g, q) {
    const G = gridInfo(g.views), raw = new Uint8Array(b64(g.rgb)), rgb = new Float32Array(G.n * 3);
    for (let i = 0; i < G.n * 3; i++) rgb[i] = raw[i] / 255;
    const P = g.gt ? positions(g.gt, G.n, q) : null;
    const T = P && g.gq ? triangles(G, g.gq, P.ok) : {};
    return { G, q, rgb, pos: P && P.pos, ok: P && P.ok, idx: T.idx, pts: T.pts, raw };
  }
  /* method record {b64, quad} on a decoded grid -> {pos, ok, rgb, idx, pts}; P0: decoded positions {pos, ok}
     instead of rec.b64 */
  function decodeMesh(rec, grid, P0) {
    const P = P0 || positions(rec.b64, grid.G.n, grid.q), T = triangles(grid.G, rec.quad, P.ok);
    return { pos: P.pos, ok: P.ok, rgb: grid.rgb, idx: T.idx, pts: T.pts };
  }
  /* one step of a generative trajectory (build_gen4.py): per vertex the log-quantised camera z (uint16 over
     zq = [lo, hi], 0 = none), per view the rays as an affine map of the pixel centre (x/z = a0 u + a1 v + a2,
     y/z = b0 u + b1 v + b2) and the camera-to-world pose; px = [first pixel, stride] of the vertex grid */
  function decodeDepthMesh(st, grid, zq, px) {
    const G = grid.G, code = new Uint16Array(b64(st.z)), pos = new Float32Array(G.n * 3), ok = new Uint8Array(G.n);
    const lo = zq[0], sc = (zq[1] - zq[0]) / 65534;
    G.views.forEach(([h, w], v) => {
      const P = Array.isArray(st.poses[v][0]) ? st.poses[v].flat() : st.poses[v], r = st.ray[v], o = G.off[v];
      for (let y = 0; y < h; y++) {
        const pv = px[0] + y * px[1] + 0.5;
        for (let x = 0; x < w; x++) {
          const i = o + y * w + x, c = code[i];
          if (!c) continue;
          const pu = px[0] + x * px[1] + 0.5, z = Math.exp(lo + (c - 1) * sc);
          const X = (r[0] * pu + r[1] * pv + r[2]) * z, Y = (r[3] * pu + r[4] * pv + r[5]) * z;
          for (let k = 0; k < 3; k++) pos[i * 3 + k] = P[k * 4] * X + P[k * 4 + 1] * Y + P[k * 4 + 2] * z + P[k * 4 + 3];
          ok[i] = 1;
        }
      }
    });
    return decodeMesh({ quad: st.quad }, grid, { pos, ok });
  }
  /* camera frustums from 4x4 camera-to-world poses (row-major); corners: per view, the image-corner rays at
     z = 1 (TL, TR, BR, BL; default 16:9). colors: one [r,g,b] or one per view. */
  function frustums(poses, size, colors, corners) {
    const pos = [], col = [];
    poses.forEach((P0, vi) => {
      const P = Array.isArray(P0[0]) ? P0.flat() : P0, color = Array.isArray(colors[0]) ? colors[vi % colors.length] : colors;
      const T = (p) => [0, 1, 2].map((r) => P[r * 4] * p[0] + P[r * 4 + 1] * p[1] + P[r * 4 + 2] * p[2] + P[r * 4 + 3]);
      const cr = corners ? corners[vi] : [[-0.71, -0.4, 1], [0.71, -0.4, 1], [0.71, 0.4, 1], [-0.71, 0.4, 1]];
      const w = [[0, 0, 0]].concat(cr.map((r) => mul(r, size))).map(T);
      const ed = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [2, 3], [3, 4], [4, 1]];
      ed.forEach(([a, b]) => { pos.push(...w[a], ...w[b]); col.push(...color, ...color); });
    });
    return { pos: new Float32Array(pos), col: new Float32Array(col) };
  }
  /* the input images on the frustums' image planes: a coarse vertex-coloured grid per view */
  function imagePlanes(poses, size, corners, grid, step = 2) {
    const pos = [], col = [], idx = [];
    poses.forEach((P0, v) => {
      const P = Array.isArray(P0[0]) ? P0.flat() : P0, [h, w] = grid.G.views[v], o = grid.G.off[v];
      const T = (p) => [0, 1, 2].map((r) => P[r * 4] * p[0] + P[r * 4 + 1] * p[1] + P[r * 4 + 2] * p[2] + P[r * 4 + 3]);
      const c = corners[v].map((r) => mul(r, size));
      const ys = [], xs = [];
      for (let y = 0; y < h; y += step) ys.push(y);
      for (let x = 0; x < w; x += step) xs.push(x);
      const base = pos.length / 3;
      ys.forEach((y) => xs.forEach((x) => {
        const u = x / (w - 1), t = y / (h - 1);
        const top = add(mul(c[0], 1 - u), mul(c[1], u)), bot = add(mul(c[3], 1 - u), mul(c[2], u));
        pos.push(...T(add(mul(top, 1 - t), mul(bot, t))));
        const i = o + y * w + x; col.push(grid.rgb[i * 3], grid.rgb[i * 3 + 1], grid.rgb[i * 3 + 2]);
      }));
      const nx = xs.length;
      for (let a = 0; a < ys.length - 1; a++) for (let b = 0; b < nx - 1; b++) {
        const i = base + a * nx + b; idx.push(i, i + nx, i + 1, i + 1, i + nx, i + nx + 1);
      }
    });
    return { pos: new Float32Array(pos), col: new Float32Array(col), idx: new Uint32Array(idx) };
  }

  window.GM = { OrbitState, PointViewer, swing, decodeGrid, decodeMesh, decodeDepthMesh, frustums, imagePlanes, MAGMA_LUT };
})();
