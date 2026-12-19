import { createHmac, timingSafeEqual } from "node:crypto";

const MEDIA_KINDS = new Map([
  ["image/png", "image"],
  ["image/jpeg", "image"],
  ["image/webp", "image"],
  ["model/gltf-binary", "model3d"],
  ["audio/mpeg", "audio"],
  ["audio/wav", "audio"],
  ["audio/x-wav", "audio"],
  ["audio/ogg", "audio"],
]);

export function inferMediaKind(contentType, assetType) {
  const clean = String(contentType ?? "").split(";")[0].trim().toLowerCase();
  if (MEDIA_KINDS.has(clean)) return MEDIA_KINDS.get(clean);
  if (assetType === "3d_model") return "model3d";
  if (assetType === "audio") return "audio";
  return "image";
}

function hmacHex(secret, scope) {
  return createHmac("sha256", secret).update("viewer:" + scope).digest("hex").slice(0, 32);
}

export function signViewerScope(env, scope) {
  const secret = String(env.STUDIO_API_TOKEN ?? "").trim();
  if (!secret) return "";
  return hmacHex(secret, scope);
}

export function verifyViewerSignature(env, scope, sig) {
  const secret = String(env.STUDIO_API_TOKEN ?? "").trim();
  if (!secret || typeof sig !== "string" || !/^[0-9a-f]{32}$/i.test(sig)) return false;
  const expected = Buffer.from(hmacHex(secret, scope), "hex");
  const received = Buffer.from(sig.toLowerCase(), "hex");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function buildViewerUrl(origin, env, assetId = null) {
  if (!origin) return null;
  const scope = assetId ? `asset:${assetId}` : "gallery";
  const sig = signViewerScope(env, scope);
  if (!sig) return null;
  return assetId
    ? `${origin}/viewer/${encodeURIComponent(assetId)}?sig=${sig}`
    : `${origin}/viewer?sig=${sig}`;
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonScript(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

const BASE_CSS = `
  :root {
    --bg: #0d1117;
    --panel: #161b22;
    --panel2: #1f2630;
    --border: #2d3748;
    --text: #f0f6fc;
    --muted: #8b949e;
    --accent: #5865f2;
    --green: #22c55e;
    --amber: #f59e0b;
    --red: #ef4444;
    --radius: 12px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    line-height: 1.45;
  }
  a { color: #79c0ff; text-decoration: none; }
  a:hover { text-decoration: underline; }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 20px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .brand { font-size: 16px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
  .wrap { max-width: 1180px; margin: 0 auto; padding: 20px; }
  .btn {
    border: 1px solid var(--border);
    background: var(--panel2);
    color: var(--text);
    padding: 8px 14px;
    border-radius: 8px;
    font-weight: 600;
    font-size: 13px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .btn:hover { filter: brightness(1.12); }
  .btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .btn-green { background: #16a34a; border-color: #16a34a; color: #fff; }
  .btn-red { background: #dc2626; border-color: #dc2626; color: #fff; }
  .btn.active { outline: 2px solid #79c0ff; background: #263449; }
  .badge {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px;
    background: var(--panel2); border: 1px solid var(--border);
  }
  .badge.pending { color: var(--amber); border-color: #92400e; background: rgba(245,158,11,0.12); }
  .badge.approved { color: var(--green); border-color: #166534; background: rgba(34,197,94,0.12); }
  .badge.changes_requested { color: var(--red); border-color: #991b1b; background: rgba(239,68,68,0.12); }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 14px;
    margin-top: 16px;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: transform 0.12s ease, border-color 0.12s ease;
  }
  .card:hover { transform: translateY(-2px); border-color: var(--accent); text-decoration: none; }
  .thumb {
    height: 165px;
    background: #090d12;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    font-size: 40px;
  }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .card-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
  .card-title { font-weight: 700; font-size: 14px; color: var(--text); }
  .card-meta { font-size: 12px; color: var(--muted); display: flex; justify-content: space-between; gap: 8px; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; }
  .viewer-layout {
    display: grid;
    grid-template-columns: minmax(0, 1.85fr) minmax(280px, 1fr);
    gap: 16px;
    align-items: start;
  }
  .stage {
    background: #090d12;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    min-height: 460px;
    display: flex;
    flex-direction: column;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 10px 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }
  .swatch {
    width: 24px; height: 24px; border-radius: 50%; border: 2px solid transparent; cursor: pointer;
  }
  .swatch.active { border-color: #fff; transform: scale(1.1); }
  .canvas-wrap {
    position: relative;
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    overflow: auto;
    min-height: 420px;
  }
  canvas#drawCanvas {
    max-width: 100%;
    max-height: 70vh;
    cursor: crosshair;
    touch-action: none;
    border-radius: 6px;
    background: #11161d;
  }
  model-viewer {
    width: 100%;
    height: 540px;
    background: radial-gradient(circle at 50% 35%, #1d2635 0%, #090d12 75%);
  }
  .audio-stage {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 18px;
    padding: 28px;
  }
  canvas#waveCanvas {
    width: 100%;
    max-width: 680px;
    height: 180px;
    background: #111822;
    border-radius: 10px;
    border: 1px solid var(--border);
  }
  .side {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .field-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-weight: 700; }
  textarea, input[type="text"] {
    width: 100%;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 9px 10px;
    font-family: inherit;
    font-size: 13px;
  }
  .toast {
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 600;
    display: none;
  }
  .toast.ok { display: block; background: rgba(34,197,94,0.16); border: 1px solid #166534; color: #86efac; }
  .toast.err { display: block; background: rgba(239,68,68,0.16); border: 1px solid #991b1b; color: #fca5a5; }
  @media (max-width: 860px) {
    .viewer-layout { grid-template-columns: 1fr; }
  }
`;

export function renderGalleryHtml(assets, origin, env) {
  const gallerySig = signViewerScope(env, "gallery");
  const items = assets.map(asset => {
    const assetSig = signViewerScope(env, `asset:${asset.assetId}`);
    const kind = asset.mediaKind ?? inferMediaKind(asset.contentType, asset.assetType);
    const mediaUrl = `${origin}/viewer/media/${encodeURIComponent(asset.assetId)}?sig=${assetSig}`;
    const thumbUrl = asset.previewImageUrl
      ? `${origin}/viewer/media/${encodeURIComponent(asset.assetId)}?sig=${assetSig}&variant=preview`
      : (kind === "image" ? mediaUrl : null);
    return { ...asset, kind, assetUrl: `${origin}/viewer/${encodeURIComponent(asset.assetId)}?sig=${assetSig}`, thumbUrl };
  });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Friend Slop — Interactive Asset Gallery</title>
<style>${BASE_CSS}</style>
</head>
<body>
  <header>
    <div class="brand">🎮 Friend Slop — Interactive Asset Gallery</div>
    <div style="font-size:12px;color:var(--muted)">Spin 3D models · Draw redline notes on art · Play audio</div>
  </header>
  <div class="wrap">
    <div class="filters" id="filters">
      <button class="btn active" data-filter="all">All (${items.length})</button>
      <button class="btn" data-filter="3d_model">🧊 3D Models</button>
      <button class="btn" data-filter="concept_art">🎨 Concept Art</button>
      <button class="btn" data-filter="screenshot">📸 Screenshots</button>
      <button class="btn" data-filter="texture">🖼️ Textures</button>
      <button class="btn" data-filter="audio">🔊 Audio</button>
      <button class="btn" data-filter="pending">👀 Needs Review</button>
      <button class="btn" data-filter="approved">✅ Approved</button>
    </div>
    <div class="grid" id="grid"></div>
  </div>
  <script>
    const ITEMS = ${safeJsonScript(items)};
    const ICONS = { model3d: "🧊", audio: "🔊", image: "🎨" };
    const STATUS_LABEL = { pending: "👀 Needs Review", approved: "✅ Approved", changes_requested: "✏️ Changes Requested" };
    const grid = document.getElementById("grid");
    let active = "all";

    function render() {
      const list = ITEMS.filter(a => {
        if (active === "all") return true;
        if (active === "pending" || active === "approved") return a.status === active;
        return a.assetType === active;
      });
      if (!list.length) {
        grid.innerHTML = '<div style="color:var(--muted);padding:32px 0">No matching assets yet. Ask your AI studio in Discord to generate a 3D model, room screenshot, concept art, or SFX!</div>';
        return;
      }
      grid.innerHTML = list.map(a => {
        const thumb = a.thumbUrl
          ? '<img src="' + a.thumbUrl + '" alt="" loading="lazy" />'
          : '<span>' + (ICONS[a.kind] || "📦") + '</span>';
        return '<a class="card" href="' + a.assetUrl + '">'
          + '<div class="thumb">' + thumb + '</div>'
          + '<div class="card-body">'
          + '<div class="card-title">' + a.assetId + ': ' + a.title.replace(/</g, "&lt;") + '</div>'
          + '<div class="card-meta"><span>' + a.author.replace(/</g, "&lt;") + '</span><span class="badge ' + a.status + '">' + (STATUS_LABEL[a.status] || a.status) + '</span></div>'
          + '</div></a>';
      }).join("");
    }
    document.getElementById("filters").addEventListener("click", e => {
      const btn = e.target.closest("button[data-filter]");
      if (!btn) return;
      active = btn.dataset.filter;
      document.querySelectorAll("#filters .btn").forEach(b => b.classList.toggle("active", b === btn));
      render();
    });
    render();
    void ${safeJsonScript(gallerySig)};
  </script>
</body>
</html>`;
}

export function renderAssetViewerHtml(asset, origin, env) {
  const assetSig = signViewerScope(env, `asset:${asset.assetId}`);
  const gallerySig = signViewerScope(env, "gallery");
  const kind = asset.mediaKind ?? inferMediaKind(asset.contentType, asset.assetType);
  const mediaUrl = `${origin}/viewer/media/${encodeURIComponent(asset.assetId)}?sig=${assetSig}`;
  const galleryUrl = `${origin}/viewer?sig=${gallerySig}`;
  const statusLabels = { pending: "👀 Needs Review", approved: "✅ Approved", changes_requested: "✏️ Changes Requested" };
  const modelViewerScript = kind === "model3d"
    ? '<script type="module" src="https://ajax.googleapis.com/ajax/libs/model-viewer/4.0.0/model-viewer.min.js"></script>'
    : "";

  let stageHtml = "";
  if (kind === "model3d") {
    stageHtml = `
      <div class="toolbar">
        <button class="btn active" id="btnRotate">🔄 Auto-Rotate</button>
        <button class="btn" id="btnResetCam">🎯 Reset View</button>
        <label style="font-size:12px;color:var(--muted);display:flex;align-items:center;gap:6px">
          ☀️ Lighting <input id="exposure" type="range" min="0.4" max="2.0" step="0.1" value="1.1" />
        </label>
        <a class="btn" href="${esc(mediaUrl)}" download="${esc(asset.fileName || (asset.assetId + '.glb'))}">⬇️ Download .GLB</a>
      </div>
      <model-viewer id="mv" src="${esc(mediaUrl)}" camera-controls auto-rotate shadow-intensity="1" exposure="1.1" ar-modes="" alt="${esc(asset.title)}"></model-viewer>
    `;
  } else if (kind === "audio") {
    stageHtml = `
      <div class="toolbar">
        <button class="btn" id="btnLoop">🔁 Loop: OFF</button>
        <button class="btn active" data-rate="1">1x</button>
        <button class="btn" data-rate="0.75">0.75x</button>
        <button class="btn" data-rate="1.25">1.25x</button>
        <a class="btn" href="${esc(mediaUrl)}" download="${esc(asset.fileName || (asset.assetId + '.wav'))}">⬇️ Download Audio</a>
      </div>
      <div class="audio-stage">
        <canvas id="waveCanvas" width="680" height="180"></canvas>
        <audio id="audioEl" controls crossorigin="anonymous" src="${esc(mediaUrl)}" style="width:100%;max-width:560px"></audio>
      </div>
    `;
  } else {
    stageHtml = `
      <div class="toolbar">
        <button class="btn active" data-tool="pen">✏️ Draw</button>
        <button class="btn" data-tool="arrow">➡️ Arrow</button>
        <button class="btn" data-tool="circle">⭕ Circle</button>
        <span style="width:1px;height:20px;background:var(--border)"></span>
        <button class="swatch active" data-color="#ef4444" style="background:#ef4444" title="Red"></button>
        <button class="swatch" data-color="#facc15" style="background:#facc15" title="Yellow"></button>
        <button class="swatch" data-color="#38bdf8" style="background:#38bdf8" title="Cyan"></button>
        <button class="swatch" data-color="#4ade80" style="background:#4ade80" title="Green"></button>
        <button class="swatch" data-color="#ffffff" style="background:#ffffff" title="White"></button>
        <label style="font-size:12px;color:var(--muted);display:flex;align-items:center;gap:4px">
          Size <input id="brushSize" type="range" min="2" max="18" value="5" style="width:70px" />
        </label>
        <button class="btn" id="btnUndo">↩️ Undo</button>
        <button class="btn" id="btnClear">🧹 Clear</button>
      </div>
      <div class="canvas-wrap">
        <canvas id="drawCanvas"></canvas>
      </div>
    `;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(asset.assetId)}: ${esc(asset.title)} — Friend Slop Viewer</title>
<style>${BASE_CSS}</style>
${modelViewerScript}
</head>
<body>
  <header>
    <div class="brand">🎮 ${esc(asset.assetId)}: ${esc(asset.title)}</div>
    <a class="btn" href="${esc(galleryUrl)}">← All Assets</a>
  </header>
  <div class="wrap">
    <div class="viewer-layout">
      <div class="stage">${stageHtml}</div>
      <aside class="side">
        <div>
          <span class="badge ${esc(asset.status)}" id="statusBadge">${esc(statusLabels[asset.status] ?? asset.status)}</span>
        </div>
        <div>
          <div class="field-label">Created By</div>
          <div>${esc(asset.author)}</div>
        </div>
        ${asset.repoPath ? `<div><div class="field-label">Game File</div><code>${esc(asset.repoPath)}</code></div>` : ""}
        ${asset.taskId ? `<div><div class="field-label">Linked Task</div><strong>${esc(asset.taskId)}</strong></div>` : ""}
        ${asset.description ? `<div><div class="field-label">Notes</div><div style="font-size:13px;color:var(--muted)">${esc(asset.description)}</div></div>` : ""}
        <hr style="border:none;border-top:1px solid var(--border);margin:4px 0" />
        <div>
          <div class="field-label" style="margin-bottom:4px">Your Name (Discord)</div>
          <input type="text" id="reviewerName" placeholder="e.g. Pasta" />
        </div>
        <div>
          <div class="field-label" style="margin-bottom:4px">${kind === "image" ? "Feedback / Notes for Your Drawing" : "Feedback / Change Notes"}</div>
          <textarea id="feedbackNotes" rows="4" placeholder="${kind === "image" ? "Draw on the image on the left, then explain what you want changed..." : "Describe what the AI should tweak..."}"></textarea>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-green" id="btnApprove" style="flex:1;justify-content:center">👍 Approve</button>
          <button class="btn btn-primary" id="btnSendChanges" style="flex:1;justify-content:center">${kind === "image" ? "🎨 Send Sketch to AI" : "✏️ Request Changes"}</button>
        </div>
        <div class="toast" id="toast"></div>
      </aside>
    </div>
  </div>
  <script>
    const ASSET = ${safeJsonScript({ assetId: asset.assetId, kind, mediaUrl, sig: assetSig })};
    const nameInput = document.getElementById("reviewerName");
    const notesInput = document.getElementById("feedbackNotes");
    const toast = document.getElementById("toast");
    const badge = document.getElementById("statusBadge");
    nameInput.value = localStorage.getItem("fs_reviewer_name") || "";
    nameInput.addEventListener("input", () => localStorage.setItem("fs_reviewer_name", nameInput.value));

    function showToast(msg, ok = true) {
      toast.textContent = msg;
      toast.className = "toast " + (ok ? "ok" : "err");
    }

    // --- 3D Model controls ---
    if (ASSET.kind === "model3d") {
      const mv = document.getElementById("mv");
      const btnRotate = document.getElementById("btnRotate");
      btnRotate.addEventListener("click", () => {
        const on = mv.hasAttribute("auto-rotate");
        if (on) mv.removeAttribute("auto-rotate");
        else mv.setAttribute("auto-rotate", "");
        btnRotate.classList.toggle("active", !on);
      });
      document.getElementById("btnResetCam").addEventListener("click", () => {
        mv.cameraOrbit = "auto auto auto";
        mv.fieldOfView = "auto";
      });
      document.getElementById("exposure").addEventListener("input", e => {
        mv.exposure = Number(e.target.value);
      });
    }

    // --- Audio player + live waveform visualizer ---
    if (ASSET.kind === "audio") {
      const audio = document.getElementById("audioEl");
      const wave = document.getElementById("waveCanvas");
      const wctx = wave.getContext("2d");
      const btnLoop = document.getElementById("btnLoop");
      btnLoop.addEventListener("click", () => {
        audio.loop = !audio.loop;
        btnLoop.textContent = "🔁 Loop: " + (audio.loop ? "ON" : "OFF");
        btnLoop.classList.toggle("active", audio.loop);
      });
      document.querySelectorAll("button[data-rate]").forEach(btn => {
        btn.addEventListener("click", () => {
          audio.playbackRate = Number(btn.dataset.rate);
          document.querySelectorAll("button[data-rate]").forEach(b => b.classList.toggle("active", b === btn));
        });
      });
      let audioCtx, analyser, dataArr;
      function drawWave() {
        requestAnimationFrame(drawWave);
        wctx.fillStyle = "#111822";
        wctx.fillRect(0, 0, wave.width, wave.height);
        if (!analyser) {
          wctx.strokeStyle = "#334155";
          wctx.beginPath();
          wctx.moveTo(0, wave.height / 2);
          wctx.lineTo(wave.width, wave.height / 2);
          wctx.stroke();
          return;
        }
        analyser.getByteTimeDomainData(dataArr);
        wctx.lineWidth = 2.5;
        wctx.strokeStyle = "#5865f2";
        wctx.beginPath();
        const slice = wave.width / dataArr.length;
        for (let i = 0; i < dataArr.length; i++) {
          const y = (dataArr[i] / 128.0) * (wave.height / 2);
          if (i === 0) wctx.moveTo(0, y);
          else wctx.lineTo(i * slice, y);
        }
        wctx.stroke();
      }
      audio.addEventListener("play", () => {
        if (!audioCtx) {
          audioCtx = new AudioContext();
          const src = audioCtx.createMediaElementSource(audio);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 1024;
          dataArr = new Uint8Array(analyser.frequencyBinCount);
          src.connect(analyser);
          analyser.connect(audioCtx.destination);
        }
        if (audioCtx.state === "suspended") audioCtx.resume();
      });
      drawWave();
    }

    // --- Interactive Redline Drawing Canvas for Images ---
    let strokes = [];
    let baseImg = null;
    let canvas = null;
    let ctx = null;
    if (ASSET.kind === "image") {
      canvas = document.getElementById("drawCanvas");
      ctx = canvas.getContext("2d");
      let tool = "pen";
      let color = "#ef4444";
      let size = 5;
      let drawing = false;
      let current = null;

      function redraw() {
        if (!baseImg) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(baseImg, 0, 0, canvas.width, canvas.height);
        for (const s of strokes) drawStroke(s);
        if (current) drawStroke(current);
      }
      function drawStroke(s) {
        ctx.strokeStyle = s.color;
        ctx.fillStyle = s.color;
        ctx.lineWidth = s.size;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (s.tool === "pen") {
          ctx.beginPath();
          s.pts.forEach((p, i) => i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
          ctx.stroke();
        } else if (s.tool === "circle" && s.pts.length >= 2) {
          const a = s.pts[0], b = s.pts[s.pts.length - 1];
          const r = Math.hypot(b.x - a.x, b.y - a.y);
          ctx.beginPath();
          ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
          ctx.stroke();
        } else if (s.tool === "arrow" && s.pts.length >= 2) {
          const a = s.pts[0], b = s.pts[s.pts.length - 1];
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          const head = Math.max(12, s.size * 3.2);
          ctx.beginPath();
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - head * Math.cos(ang - Math.PI / 6), b.y - head * Math.sin(ang - Math.PI / 6));
          ctx.lineTo(b.x - head * Math.cos(ang + Math.PI / 6), b.y - head * Math.sin(ang + Math.PI / 6));
          ctx.closePath();
          ctx.fill();
        }
      }
      function canvasPos(e) {
        const rect = canvas.getBoundingClientRect();
        return {
          x: (e.clientX - rect.left) * (canvas.width / rect.width),
          y: (e.clientY - rect.top) * (canvas.height / rect.height),
        };
      }
      baseImg = new Image();
      baseImg.crossOrigin = "anonymous";
      baseImg.onload = () => {
        canvas.width = baseImg.naturalWidth || 960;
        canvas.height = baseImg.naturalHeight || 540;
        redraw();
      };
      baseImg.src = ASSET.mediaUrl;

      canvas.addEventListener("pointerdown", e => {
        canvas.setPointerCapture(e.pointerId);
        drawing = true;
        current = { tool, color, size, pts: [canvasPos(e)] };
        redraw();
      });
      canvas.addEventListener("pointermove", e => {
        if (!drawing || !current) return;
        const p = canvasPos(e);
        if (tool === "pen") current.pts.push(p);
        else current.pts = [current.pts[0], p];
        redraw();
      });
      const finish = () => {
        if (!drawing || !current) return;
        drawing = false;
        strokes.push(current);
        current = null;
        redraw();
      };
      canvas.addEventListener("pointerup", finish);
      canvas.addEventListener("pointercancel", finish);

      document.querySelectorAll("button[data-tool]").forEach(btn => {
        btn.addEventListener("click", () => {
          tool = btn.dataset.tool;
          document.querySelectorAll("button[data-tool]").forEach(b => b.classList.toggle("active", b === btn));
        });
      });
      document.querySelectorAll(".swatch").forEach(btn => {
        btn.addEventListener("click", () => {
          color = btn.dataset.color;
          document.querySelectorAll(".swatch").forEach(b => b.classList.toggle("active", b === btn));
        });
      });
      document.getElementById("brushSize").addEventListener("input", e => { size = Number(e.target.value); });
      document.getElementById("btnUndo").addEventListener("click", () => { strokes.pop(); redraw(); });
      document.getElementById("btnClear").addEventListener("click", () => { strokes = []; redraw(); });
    }

    // --- Approve & Send Feedback / Markup to AI ---
    document.getElementById("btnApprove").addEventListener("click", async () => {
      const reviewer = nameInput.value.trim() || "Studio Dev";
      try {
        const res = await fetch("/viewer/api/approve/" + encodeURIComponent(ASSET.assetId) + "?sig=" + ASSET.sig, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reviewer }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Approval failed");
        badge.className = "badge approved";
        badge.textContent = "✅ Approved";
        showToast("Approved! Discord has been updated.");
      } catch (err) {
        showToast(err.message, false);
      }
    });

    document.getElementById("btnSendChanges").addEventListener("click", async () => {
      const reviewer = nameInput.value.trim() || "Studio Dev";
      const notes = notesInput.value.trim();
      if (!notes && strokes.length === 0) {
        showToast("Draw on the image or type a note first!", false);
        return;
      }
      const btn = document.getElementById("btnSendChanges");
      btn.disabled = true;
      try {
        let res;
        if (ASSET.kind === "image" && strokes.length > 0 && canvas) {
          const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
          const form = new FormData();
          form.append("file", blob, ASSET.assetId.toLowerCase() + "-markup.png");
          form.append("reviewer", reviewer);
          form.append("notes", notes || "See attached redline sketch markup.");
          res = await fetch("/viewer/api/markup/" + encodeURIComponent(ASSET.assetId) + "?sig=" + ASSET.sig, {
            method: "POST",
            body: form,
          });
        } else {
          res = await fetch("/viewer/api/revise/" + encodeURIComponent(ASSET.assetId) + "?sig=" + ASSET.sig, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reviewer, notes }),
          });
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not send feedback");
        badge.className = "badge changes_requested";
        badge.textContent = "✏️ Changes Requested";
        showToast(data.message || "Sent to Discord & rang the AI studio doorbell!");
      } catch (err) {
        showToast(err.message, false);
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}
