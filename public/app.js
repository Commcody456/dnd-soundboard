/* D&D Soundboard — plain JS, no build step. */
(() => {
  "use strict";

  const BUCKET = "sounds";
  const MUSIC_FADE_MS = 1500;   // crossfade time between music tracks
  const AMBIENCE_FADE_MS = 1000;
  const STOP_FADE_MS = 800;
  const LONG_TRACK_SECONDS = 45; // uploads longer than this default to looping music

  const $ = (sel) => document.querySelector(sel);
  const cfg = window.SOUNDBOARD_CONFIG || {};

  // ---------- state ----------
  let db = null;
  let user = null;
  let sounds = [];             // rows from the "sounds" table
  let editing = false;
  let editingId = null;
  let masterVolume = loadNumber("masterVolume", 1);

  const blobUrls = new Map();  // storage_path -> object URL (downloaded once per session)
  const pending = new Map();   // storage_path -> Promise<url>
  const instances = new Set(); // currently playing {sound, audio, fade}

  // ---------- startup ----------
  if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR-PROJECT") || !cfg.SUPABASE_KEY || cfg.SUPABASE_KEY.startsWith("YOUR-")) {
    show("config");
    return;
  }

  db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);

  let authResolved = false;
  db.auth.onAuthStateChange((_event, session) => {
    const next = session ? session.user : null;
    if (authResolved && (next && next.id) === (user && user.id)) return; // e.g. token refresh
    authResolved = true;
    user = next;
    if (user) enterBoard();
    else { stopAll(0); sounds = []; show("login"); }
  });

  $("#master-volume").value = masterVolume;
  wireUi();
  requestAnimationFrame(tick);

  // ---------- views ----------
  function show(name) {
    $("#config-view").hidden = name !== "config";
    $("#login-view").hidden = name !== "login";
    $("#board-view").hidden = name !== "board";
  }

  async function enterBoard() {
    show("board");
    await loadSounds();
  }

  async function loadSounds() {
    const { data, error } = await db.from("sounds").select("*")
      .order("grp").order("sort_order").order("name");
    if (error) { status("Couldn't load sounds: " + error.message); return; }
    sounds = data;
    render();
  }

  function render() {
    const board = $("#board");
    board.innerHTML = "";
    $("#empty").hidden = sounds.length > 0;

    const groups = new Map();
    for (const s of sounds) {
      if (!groups.has(s.grp)) groups.set(s.grp, []);
      groups.get(s.grp).push(s);
    }
    for (const [name, list] of groups) {
      const section = document.createElement("section");
      section.className = "group";
      const h = document.createElement("h2");
      h.textContent = name;
      const grid = document.createElement("div");
      grid.className = "grid";
      for (const s of list) grid.appendChild(renderButton(s));
      section.append(h, grid);
      board.appendChild(section);
    }

    const dl = $("#group-list");
    dl.innerHTML = "";
    for (const g of groups.keys()) {
      const o = document.createElement("option");
      o.value = g;
      dl.appendChild(o);
    }
  }

  function renderButton(s) {
    const b = document.createElement("button");
    b.className = "sound";
    b.dataset.id = s.id;
    b.style.setProperty("--c", s.color);
    const icon = { music: "🎵", ambience: "🌲", sfx: "💥" }[s.category] || "";
    b.innerHTML = `<span class="name"></span><span class="meta"><span>${icon}${s.loop ? " 🔁" : ""}</span><span class="key"></span></span>`;
    b.querySelector(".name").textContent = s.name;
    const key = b.querySelector(".key");
    if (s.hotkey) key.textContent = s.hotkey.toUpperCase(); else key.remove();
    b.addEventListener("click", () => (editing ? openEditor(s.id) : trigger(s.id)));
    return b;
  }

  // ---------- playback ----------
  const isToggle = (s) => s.category !== "sfx" || s.loop;
  const playingOf = (id) => [...instances].filter((i) => i.sound.id === id);

  async function trigger(id) {
    const s = sounds.find((x) => x.id === id);
    if (!s) return;

    const current = playingOf(id).filter((i) => !i.stopping);
    if (isToggle(s) && current.length) {
      current.forEach((i) => stopInstance(i, s.category === "music" ? MUSIC_FADE_MS : AMBIENCE_FADE_MS));
      return;
    }

    let url;
    try { url = await getUrl(s); }
    catch (e) { status(`Couldn't load "${s.name}": ${e.message || e}`); return; }

    if (s.category === "music") {
      for (const i of instances) {
        if (i.sound.category === "music" && !i.stopping) stopInstance(i, MUSIC_FADE_MS);
      }
    }

    const audio = new Audio(url);
    audio.loop = !!s.loop;
    const inst = { sound: s, audio, fade: 1, stopping: false, timer: null };
    instances.add(inst);
    audio.addEventListener("ended", () => { if (!audio.loop) removeInstance(inst); });

    if (s.category !== "sfx") {
      inst.fade = 0;
      fadeTo(inst, 1, s.category === "music" ? MUSIC_FADE_MS : AMBIENCE_FADE_MS);
    }
    applyVolume(inst);
    try { await audio.play(); }
    catch (e) { removeInstance(inst); status("Playback blocked: " + e.message); }
  }

  function fadeTo(inst, target, ms, done) {
    clearInterval(inst.timer);
    if (ms <= 0) { inst.fade = target; applyVolume(inst); done && done(); return; }
    const start = inst.fade;
    const t0 = performance.now();
    inst.timer = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      inst.fade = start + (target - start) * k;
      applyVolume(inst);
      if (k >= 1) { clearInterval(inst.timer); done && done(); }
    }, 30);
  }

  function stopInstance(inst, ms = STOP_FADE_MS) {
    inst.stopping = true;
    fadeTo(inst, 0, ms, () => removeInstance(inst));
  }

  function removeInstance(inst) {
    clearInterval(inst.timer);
    inst.audio.pause();
    inst.audio.removeAttribute("src");
    instances.delete(inst);
  }

  function stopAll(ms = STOP_FADE_MS) {
    for (const i of [...instances]) stopInstance(i, ms);
  }

  function applyVolume(inst) {
    const v = inst.sound.volume * masterVolume * inst.fade;
    inst.audio.volume = Math.max(0, Math.min(1, v));
  }

  async function getUrl(s) {
    const path = s.storage_path;
    if (blobUrls.has(path)) return blobUrls.get(path);
    if (pending.has(path)) return pending.get(path);
    const btn = document.querySelector(`.sound[data-id="${s.id}"]`);
    btn && btn.classList.add("loading");
    const p = (async () => {
      const { data, error } = await db.storage.from(BUCKET).download(path);
      if (error) throw error;
      const url = URL.createObjectURL(data);
      blobUrls.set(path, url);
      return url;
    })();
    pending.set(path, p);
    try { return await p; }
    finally {
      pending.delete(path);
      const b = document.querySelector(`.sound[data-id="${s.id}"]`);
      b && b.classList.remove("loading");
    }
  }

  // progress bars + "playing" highlight
  function tick() {
    const byId = new Map();
    for (const i of instances) {
      const d = i.audio.duration;
      const p = d && isFinite(d) ? i.audio.currentTime / d : 0;
      byId.set(i.sound.id, Math.max(byId.get(i.sound.id) || 0, p));
    }
    for (const b of document.querySelectorAll(".sound")) {
      const has = byId.has(b.dataset.id);
      b.classList.toggle("playing", has);
      b.style.setProperty("--p", has ? byId.get(b.dataset.id) : 0);
    }
    requestAnimationFrame(tick);
  }

  // ---------- upload ----------
  async function uploadFiles(files) {
    const list = [...files].filter((f) => f.type.startsWith("audio/") || /\.(mp3|ogg|wav|m4a|flac)$/i.test(f.name));
    if (!list.length) return;
    let n = 0;
    let nextOrder = sounds.reduce((m, s) => Math.max(m, s.sort_order), 0) + 1;

    for (const file of list) {
      n++;
      status(`Uploading ${n}/${list.length}: ${file.name}…`);
      const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [, "mp3"])[1].toLowerCase();
      const path = `${user.id}/${crypto.randomUUID()}.${ext}`;

      const { error: upErr } = await db.storage.from(BUCKET)
        .upload(path, file, { contentType: file.type || "audio/mpeg" });
      if (upErr) { status(`Upload failed for ${file.name}: ${upErr.message}`); continue; }

      const duration = await probeDuration(file);
      const long = duration > LONG_TRACK_SECONDS;
      const row = {
        name: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Untitled",
        grp: "New uploads",
        category: long ? "music" : "sfx",
        loop: long,
        color: randomColor(),
        storage_path: path,
        sort_order: nextOrder++,
      };
      const { data, error } = await db.from("sounds").insert(row).select().single();
      if (error) {
        await db.storage.from(BUCKET).remove([path]);
        status(`Saving ${file.name} failed: ${error.message}`);
        continue;
      }
      blobUrls.set(path, URL.createObjectURL(file)); // no need to re-download what we just uploaded
      sounds.push(data);
      render();
    }
    status(`Uploaded ${list.length} file(s). Turn on ✏️ Edit to rename, set hotkeys, or change type.`, 6000);
  }

  function probeDuration(file) {
    return new Promise((resolve) => {
      const a = new Audio();
      const url = URL.createObjectURL(file);
      const done = (d) => { URL.revokeObjectURL(url); resolve(d); };
      a.preload = "metadata";
      a.onloadedmetadata = () => done(a.duration || 0);
      a.onerror = () => done(0);
      setTimeout(() => done(0), 5000);
      a.src = url;
    });
  }

  // ---------- edit dialog ----------
  function openEditor(id) {
    const s = sounds.find((x) => x.id === id);
    if (!s) return;
    editingId = id;
    const f = $("#edit-form");
    f.name.value = s.name;
    f.grp.value = s.grp;
    f.category.value = s.category;
    f.loop.checked = s.loop;
    f.volume.value = s.volume;
    f.hotkey.value = s.hotkey || "";
    f.color.value = s.color;
    f.sort_order.value = s.sort_order;
    $("#edit-dialog").showModal();
  }

  async function saveEditor() {
    const f = $("#edit-form");
    const s = sounds.find((x) => x.id === editingId);
    if (!s) return;
    const hotkey = f.hotkey.value.trim().toLowerCase() || null;
    if (hotkey) {
      const clash = sounds.find((x) => x.id !== s.id && x.hotkey === hotkey);
      if (clash) { alert(`"${hotkey.toUpperCase()}" is already used by "${clash.name}".`); return; }
    }
    const patch = {
      name: f.name.value.trim() || s.name,
      grp: f.grp.value.trim() || "General",
      category: f.category.value,
      loop: f.loop.checked,
      volume: Number(f.volume.value),
      hotkey,
      color: f.color.value,
      sort_order: parseInt(f.sort_order.value, 10) || 0,
    };
    const { error } = await db.from("sounds").update(patch).eq("id", s.id);
    if (error) { alert("Save failed: " + error.message); return; }
    Object.assign(s, patch);
    for (const i of playingOf(s.id)) { i.audio.loop = s.loop; applyVolume(i); }
    sounds.sort((a, b) => a.grp.localeCompare(b.grp) || a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    $("#edit-dialog").close();
    render();
  }

  async function deleteEditing() {
    const s = sounds.find((x) => x.id === editingId);
    if (!s || !confirm(`Delete "${s.name}"? This removes the file too.`)) return;
    playingOf(s.id).forEach((i) => removeInstance(i));
    const { error } = await db.from("sounds").delete().eq("id", s.id);
    if (error) { alert("Delete failed: " + error.message); return; }
    await db.storage.from(BUCKET).remove([s.storage_path]);
    sounds = sounds.filter((x) => x.id !== s.id);
    $("#edit-dialog").close();
    render();
  }

  // ---------- wiring ----------
  function wireUi() {
    $("#login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("#login-error").textContent = "";
      const { error } = await db.auth.signInWithPassword({
        email: $("#login-email").value.trim(),
        password: $("#login-password").value,
      });
      if (error) $("#login-error").textContent = error.message;
    });

    $("#sign-out").addEventListener("click", () => db.auth.signOut());
    $("#stop-all").addEventListener("click", () => stopAll());

    $("#master-volume").addEventListener("input", (e) => {
      masterVolume = Number(e.target.value);
      saveNumber("masterVolume", masterVolume);
      instances.forEach(applyVolume);
    });

    $("#toggle-edit").addEventListener("click", () => {
      editing = !editing;
      document.body.classList.toggle("editing", editing);
      $("#toggle-edit").classList.toggle("active", editing);
      $("#edit-hint").hidden = !editing;
    });

    $("#file-input").addEventListener("change", (e) => {
      uploadFiles(e.target.files);
      e.target.value = "";
    });

    $("#edit-form").addEventListener("submit", (e) => { e.preventDefault(); saveEditor(); });
    $("#cancel-edit").addEventListener("click", () => $("#edit-dialog").close());
    $("#delete-sound").addEventListener("click", deleteEditing);

    // drag & drop upload
    window.addEventListener("dragover", (e) => {
      if (!user || !e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      document.body.classList.add("dragging");
    });
    window.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget) document.body.classList.remove("dragging");
    });
    window.addEventListener("drop", (e) => {
      document.body.classList.remove("dragging");
      if (!user || !e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      uploadFiles(e.dataTransfer.files);
    });

    // hotkeys
    document.addEventListener("keydown", (e) => {
      if (!user || $("#edit-dialog").open) return;
      if (e.target.matches("input, select, textarea")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.key === "Escape") { stopAll(); return; }
      const key = e.key.toLowerCase();
      const s = sounds.find((x) => x.hotkey === key);
      if (s) { e.preventDefault(); editing ? openEditor(s.id) : trigger(s.id); }
    });
  }

  // ---------- helpers ----------
  let statusTimer = null;
  function status(msg, clearAfter = 0) {
    const el = $("#upload-status");
    el.textContent = msg;
    el.hidden = !msg;
    clearTimeout(statusTimer);
    if (clearAfter) statusTimer = setTimeout(() => (el.hidden = true), clearAfter);
  }

  function randomColor() {
    const palette = ["#7a3b2e", "#4f6b3a", "#2f5a6e", "#6b4f7a", "#8a6a2a", "#3d4f7a", "#6e3a55", "#4a5a4a"];
    return palette[Math.floor(Math.random() * palette.length)];
  }

  function loadNumber(k, d) {
    try { const v = parseFloat(localStorage.getItem(k)); return isNaN(v) ? d : v; } catch { return d; }
  }
  function saveNumber(k, v) {
    try { localStorage.setItem(k, String(v)); } catch { /* ignore */ }
  }
})();
