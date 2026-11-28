/* D&D Soundboard — plain JS, no build step. */
(() => {
  "use strict";

  const BUCKET = "sounds";
  const MUSIC_FADE_MS = 1500;     // crossfade time between music tracks
  const AMBIENCE_FADE_MS = 1000;
  const STOP_FADE_MS = 800;       // "Stop all" / Esc
  const MUSIC_FADE_OUT_MS = 10000; // "🌙 Fade out" button
  const LOOP_XFADE_MS = 4000;     // looping tracks: end fades out while the start fades back in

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
  const instances = new Set(); // currently playing {sound, audio, fade, stopping, longFade}

  // Random sound effects: one shared rotation, one sound every randMin–randMax minutes
  const randomPool = new Set(); // sound ids
  let randomPick = false;       // "🎲 Random" mode: clicking an effect adds/removes it
  let randomPaused = false;
  let nextRandomAt = null;
  let lastRandomId = null;
  let randMin = loadNumber("randMin", 2);
  let randMax = loadNumber("randMax", 5);

  const isSfx = (s) => s.category === "sfx";
  const panelOf = (s) => (isSfx(s) ? "sfx" : "music"); // music + ambience live in the Music panel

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
    else { stopAll(0); sounds = []; randomPool.clear(); nextRandomAt = null; show("login"); }
  });

  $("#master-volume").value = masterVolume;
  wireUi();
  requestAnimationFrame(tick);
  setInterval(() => { checkLoops(); checkRandom(); }, 200); // timers keep running in background tabs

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
    restoreRandom();
    render();
  }

  function render() {
    renderPanel("music", sounds.filter((s) => panelOf(s) === "music"));
    renderPanel("sfx", sounds.filter((s) => panelOf(s) === "sfx"));

    const dl = $("#group-list");
    dl.innerHTML = "";
    for (const g of new Set(sounds.map((s) => s.grp))) {
      const o = document.createElement("option");
      o.value = g;
      dl.appendChild(o);
    }
  }

  function renderPanel(kind, list) {
    const body = $(`#${kind}-board`);
    body.innerHTML = "";
    $(`#${kind}-empty`).hidden = list.length > 0;

    const groups = new Map();
    for (const s of list) {
      if (!groups.has(s.grp)) groups.set(s.grp, []);
      groups.get(s.grp).push(s);
    }
    // Only show sub-headings once you've actually organised things into sections
    const showHeadings = groups.size > 1 || (groups.size === 1 && !groups.has("General"));
    for (const [name, items] of groups) {
      const section = document.createElement("section");
      section.className = "group";
      if (showHeadings) {
        const h = document.createElement("h3");
        h.textContent = name;
        section.appendChild(h);
      }
      const grid = document.createElement("div");
      grid.className = "grid";
      for (const s of items) grid.appendChild(renderButton(s));
      section.appendChild(grid);
      body.appendChild(section);
    }
  }

  function renderButton(s) {
    const b = document.createElement("button");
    b.className = "sound";
    b.dataset.id = s.id;
    b.style.setProperty("--c", s.color);
    const icon = { music: "🎵", ambience: "🌲", sfx: "💥" }[s.category] || "";
    const loopIcon = !isSfx(s) && s.loop ? " 🔁" : randomPool.has(s.id) ? " 🎲" : "";
    if (randomPool.has(s.id)) b.classList.add("random");
    b.innerHTML = `<span class="name"></span><span class="meta"><span>${icon}${loopIcon}</span><span class="key"></span></span>`;
    b.querySelector(".name").textContent = s.name;
    const key = b.querySelector(".key");
    if (s.hotkey) key.textContent = s.hotkey.toUpperCase(); else key.remove();
    b.addEventListener("click", () => {
      if (editing) openEditor(s.id);
      else if (randomPick && isSfx(s)) toggleRandom(s.id);
      else trigger(s.id);
    });
    return b;
  }

  // ---------- playback ----------
  const playingOf = (id) => [...instances].filter((i) => i.sound.id === id);

  async function trigger(id, gain = 1) {
    const s = sounds.find((x) => x.id === id);
    if (!s) return;

    // Music/ambience buttons are on/off toggles; sound effects just fire (and can overlap)
    const current = playingOf(id).filter((i) => !i.stopping);
    if (!isSfx(s) && current.length) {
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

    startInstance(s, url, isSfx(s) ? 0 : s.category === "music" ? MUSIC_FADE_MS : AMBIENCE_FADE_MS, gain);
  }

  function startInstance(s, url, fadeInMs, gain = 1) {
    // audio.loop stays off: looping is done by crossfading into a fresh copy (see checkLoops)
    const audio = new Audio(url);
    const inst = { sound: s, url, audio, gain, fade: 1, stopping: false, longFade: false, handedOff: false, timer: null };
    instances.add(inst);
    audio.addEventListener("ended", () => {
      // Safety net: if the crossfade was missed (e.g. very short track), restart straight away
      if (!inst.stopping && !inst.handedOff && !isSfx(s) && s.loop) loopNext(inst, 0);
      else removeInstance(inst);
    });
    if (fadeInMs > 0) { inst.fade = 0; fadeTo(inst, 1, fadeInMs); }
    applyVolume(inst);
    audio.play().catch((e) => { removeInstance(inst); status("Playback blocked: " + e.message); });
    return inst;
  }

  // Looping tracks: shortly before the end, start the track again from the top and
  // crossfade the two copies so the loop is seamless.
  function checkLoops() {
    for (const i of [...instances]) {
      if (i.stopping || i.handedOff || isSfx(i.sound) || !i.sound.loop) continue;
      const d = i.audio.duration;
      if (!d || !isFinite(d) || i.audio.paused) continue;
      const xf = Math.min(LOOP_XFADE_MS / 1000, d / 3); // short tracks get a shorter overlap
      if (d - i.audio.currentTime <= xf) loopNext(i, xf * 1000);
    }
  }

  function loopNext(inst, ms) {
    inst.handedOff = true;
    stopInstance(inst, ms);                // old copy fades out as it reaches its end
    startInstance(inst.sound, inst.url, ms, inst.gain); // new copy fades in from the beginning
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

  // Slow 10-second fade of everything in the Music panel (sound effects untouched)
  function fadeOutMusic() {
    for (const i of [...instances]) {
      if (isSfx(i.sound) || (i.stopping && !i.longFade)) continue;
      if (i.longFade) continue; // already on its way out
      i.longFade = true;
      stopInstance(i, MUSIC_FADE_OUT_MS);
    }
  }

  // ---------- random sound effects ----------
  function toggleRandom(id) {
    if (randomPool.has(id)) randomPool.delete(id); else randomPool.add(id);
    if (!randomPool.size) nextRandomAt = null;
    else if (!nextRandomAt) scheduleRandom();
    saveRandom();
    render();
    updateRandomUi();
  }

  // The rotation is remembered in this browser (per user) so a reload doesn't lose it
  const randomKey = () => `randomRotation:${user.id}`;
  function saveRandom() {
    try {
      localStorage.setItem(randomKey(), JSON.stringify({ ids: [...randomPool], paused: randomPaused }));
    } catch { /* ignore */ }
  }
  function restoreRandom() {
    randomPool.clear();
    randomPaused = false;
    try {
      const saved = JSON.parse(localStorage.getItem(randomKey()) || "null");
      if (saved) {
        for (const id of saved.ids || []) if (sounds.some((s) => s.id === id && isSfx(s))) randomPool.add(id);
        randomPaused = !!saved.paused;
      }
    } catch { /* ignore */ }
    scheduleRandom();
    updateRandomUi();
  }

  function scheduleRandom() {
    const lo = Math.min(randMin, randMax), hi = Math.max(randMin, randMax);
    nextRandomAt = randomPool.size && !randomPaused
      ? Date.now() + (lo + Math.random() * (hi - lo)) * 60000
      : null;
  }

  function checkRandom() {
    if (nextRandomAt && Date.now() >= nextRandomAt) {
      const ids = [...randomPool].filter((id) => sounds.some((s) => s.id === id && isSfx(s)));
      const choices = ids.length > 1 ? ids.filter((id) => id !== lastRandomId) : ids;
      const id = choices[Math.floor(Math.random() * choices.length)];
      // slightly different volume each time so repeats feel less mechanical (60–100%)
      if (id) { lastRandomId = id; trigger(id, 0.6 + Math.random() * 0.4); }
      scheduleRandom();
    }
    updateRandomUi();
  }

  let lastRandomText = "";
  function updateRandomUi() {
    $("#random-bar").hidden = !randomPick && !randomPool.size;
    $("#random-hint").hidden = !randomPick;
    let text = "";
    if (randomPool.size) {
      const n = `${randomPool.size} sound${randomPool.size > 1 ? "s" : ""}`;
      if (randomPaused) text = `🎲 ${n} · paused`;
      else if (nextRandomAt) {
        const secs = Math.max(0, Math.ceil((nextRandomAt - Date.now()) / 1000));
        text = `🎲 ${n} · next in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      }
    } else if (randomPick) text = "No sounds chosen yet";
    if (text !== lastRandomText) { $("#random-status").textContent = text; lastRandomText = text; }
    $("#random-pause").hidden = $("#random-clear").hidden = !randomPool.size;
    $("#random-pause").textContent = randomPaused ? "▶ Resume" : "⏸ Pause";
  }

  function setRandomPick(on) {
    randomPick = on;
    document.body.classList.toggle("random-pick", on);
    $("#random-mode").classList.toggle("active", on);
    if (on && editing) setEditing(false);
    updateRandomUi();
  }

  function setEditing(on) {
    editing = on;
    document.body.classList.toggle("editing", on);
    $("#toggle-edit").classList.toggle("active", on);
    $("#edit-hint").hidden = !on;
    if (on && randomPick) setRandomPick(false);
  }

  function applyVolume(inst) {
    const v = inst.sound.volume * masterVolume * inst.fade * inst.gain;
    inst.audio.volume = Math.max(0, Math.min(1, v));
  }

  async function getUrl(s) {
    const path = s.storage_path;
    if (blobUrls.has(path)) return blobUrls.get(path);
    if (pending.has(path)) return pending.get(path);
    setLoading(s.id, true);
    const p = (async () => {
      const { data, error } = await db.storage.from(BUCKET).download(path);
      if (error) throw error;
      const url = URL.createObjectURL(data);
      blobUrls.set(path, url);
      return url;
    })();
    pending.set(path, p);
    try { return await p; }
    finally { pending.delete(path); setLoading(s.id, false); }
  }

  function setLoading(id, on) {
    const b = document.querySelector(`.sound[data-id="${id}"]`);
    b && b.classList.toggle("loading", on);
  }

  // progress bars, "playing" highlight, fade-out button state
  function tick() {
    const byId = new Map();
    let musicFading = false;
    for (const i of instances) {
      const d = i.audio.duration;
      const p = d && isFinite(d) ? i.audio.currentTime / d : 0;
      if (!byId.has(i.sound.id) || !i.stopping) byId.set(i.sound.id, p);
      if (i.longFade) musicFading = true;
    }
    for (const b of document.querySelectorAll(".sound")) {
      const has = byId.has(b.dataset.id);
      b.classList.toggle("playing", has);
      b.style.setProperty("--p", has ? byId.get(b.dataset.id) : 0);
    }
    const fb = $("#fade-music");
    if (fb.classList.contains("active") !== musicFading) {
      fb.classList.toggle("active", musicFading);
      fb.textContent = musicFading ? "🌙 Fading…" : "🌙 Fade out";
    }
    requestAnimationFrame(tick);
  }

  // ---------- upload ----------
  async function uploadFiles(files, kind) {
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

      const row = {
        name: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Untitled",
        grp: "General",
        category: kind,
        loop: kind === "music", // music loops by default; untick in Edit if you want it to play once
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
    status(`Uploaded ${list.length} file(s). Turn on ✏️ Edit to rename, set hotkeys or sections.`, 6000);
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
    syncLoopRow();
    $("#edit-dialog").showModal();
  }

  function syncLoopRow() {
    $("#loop-row").hidden = $("#edit-form").category.value === "sfx";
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
    const category = f.category.value;
    const patch = {
      name: f.name.value.trim() || s.name,
      grp: f.grp.value.trim() || "General",
      category,
      loop: category !== "sfx" && f.loop.checked,
      volume: Number(f.volume.value),
      hotkey,
      color: f.color.value,
      sort_order: parseInt(f.sort_order.value, 10) || 0,
    };
    const { error } = await db.from("sounds").update(patch).eq("id", s.id);
    if (error) { alert("Save failed: " + error.message); return; }
    Object.assign(s, patch);
    if (!isSfx(s) && randomPool.has(s.id)) toggleRandom(s.id); // only sound effects can be random
    for (const i of playingOf(s.id)) applyVolume(i);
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
    if (randomPool.has(s.id)) toggleRandom(s.id);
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
    $("#fade-music").addEventListener("click", fadeOutMusic);

    $("#master-volume").addEventListener("input", (e) => {
      masterVolume = Number(e.target.value);
      saveNumber("masterVolume", masterVolume);
      instances.forEach(applyVolume);
    });

    $("#toggle-edit").addEventListener("click", () => setEditing(!editing));

    $("#random-mode").addEventListener("click", () => setRandomPick(!randomPick));
    $("#random-pause").addEventListener("click", () => {
      randomPaused = !randomPaused;
      scheduleRandom();
      saveRandom();
      updateRandomUi();
    });
    $("#random-clear").addEventListener("click", () => {
      randomPool.clear();
      nextRandomAt = null;
      saveRandom();
      render();
      updateRandomUi();
    });
    $("#rand-min").value = randMin;
    $("#rand-max").value = randMax;
    for (const id of ["#rand-min", "#rand-max"]) {
      $(id).addEventListener("change", () => {
        randMin = Math.max(0.5, Number($("#rand-min").value) || 2);
        randMax = Math.max(0.5, Number($("#rand-max").value) || 5);
        if (randMax < randMin) randMax = randMin;
        $("#rand-min").value = randMin;
        $("#rand-max").value = randMax;
        saveNumber("randMin", randMin);
        saveNumber("randMax", randMax);
        scheduleRandom(); // restart the countdown with the new range
      });
    }

    for (const input of document.querySelectorAll(".file-input")) {
      input.addEventListener("change", (e) => {
        uploadFiles(e.target.files, e.target.dataset.kind);
        e.target.value = "";
      });
    }

    $("#edit-form").addEventListener("submit", (e) => { e.preventDefault(); saveEditor(); });
    $("#edit-form").category.addEventListener("change", syncLoopRow);
    $("#cancel-edit").addEventListener("click", () => $("#edit-dialog").close());
    $("#delete-sound").addEventListener("click", deleteEditing);

    // drag & drop onto a panel uploads into that panel
    for (const panel of document.querySelectorAll(".panel")) {
      panel.addEventListener("dragover", (e) => {
        if (!user || !e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        panel.classList.add("drop-target");
      });
      panel.addEventListener("dragleave", (e) => {
        if (!panel.contains(e.relatedTarget)) panel.classList.remove("drop-target");
      });
      panel.addEventListener("drop", (e) => {
        panel.classList.remove("drop-target");
        if (!user || !e.dataTransfer || !e.dataTransfer.files.length) return;
        e.preventDefault();
        uploadFiles(e.dataTransfer.files, panel.dataset.kind);
      });
    }
    // don't let a drop outside the panels open the file in the browser tab
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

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
