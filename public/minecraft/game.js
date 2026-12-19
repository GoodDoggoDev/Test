/* Minecraft-style game layer: procedural block textures, pixel icons, title-screen splash,
   HUD (hotbar nav, XP scroll bar, hearts), advancement toasts and a short loading screen. */
(() => {
  "use strict";
  const doc = document, root = doc.documentElement;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const rand = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(1337);

  /* ---------- Procedural 16x16 block textures ---------- */
  function texture(fn) {
    const c = doc.createElement("canvas"); c.width = c.height = 16;
    const ctx = c.getContext("2d"), img = ctx.createImageData(16, 16);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const [r, g, b] = fn(x, y, rand()), i = (y * 16 + x) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return `url("${c.toDataURL()}")`;
  }
  const shade = (base, n, spread) => base.map(v => Math.max(0, Math.min(255, v + (n - .5) * spread)));
  const dirt = (x, y, n) => shade([121, 85, 58], n, 56);
  const textures = {
    dirt: texture(dirt),
    grass: texture((x, y, n) => y < 3 || (y === 3 && n > .55) ? shade([91, 142, 52], n, 44) : dirt(x, y, n)),
    grassTop: texture((x, y, n) => shade([98, 157, 58], n, 48)),
    stone: texture((x, y, n) => shade([128, 128, 128], n, 50)),
    deepslate: texture((x, y, n) => shade([58, 58, 64], n, 34)),
    bedrock: texture((x, y, n) => shade([70, 70, 70], n, 110)),
    planks: texture((x, y, n) => (y % 4 === 3) ? shade([120, 94, 54], n, 20) : shade([176, 142, 86], n, 24)),
    obsidian: texture((x, y, n) => shade([20, 14, 32], n, 26)),
    cobble: texture((x, y, n) => ((x >> 2) + (y >> 2)) % 2 ? shade([116, 116, 116], n, 60) : shade([96, 96, 96], n, 60))
  };
  for (const k in textures) root.style.setProperty("--tex-" + k.replace(/[A-Z]/g, m => "-" + m.toLowerCase()), textures[k]);

  /* ---------- 8x8 pixel icons ---------- */
  const P = { K: "#1a1a1a", W: "#f4f4f4", g: "#5d9b3a", G: "#3f7a26", d: "#79553a", D: "#5a3d27", s: "#8b8b8b", S: "#5a5a5a",
    y: "#ffd83d", Y: "#c99a1c", c: "#4ee1e9", C: "#2a9fb5", e: "#17dd62", E: "#0e8f3e", r: "#ff5555", R: "#aa0000",
    b: "#b47d4a", B: "#7a4e27", o: "#ff9a3c", p: "#d99b6c", h: "#3b2a1c", i: "#d8d8d8", I: "#9a9a9a", u: "#2f3f8f", t: "#eae2c8", m: "#a2a2a2", a: "#8a4d9c" };
  const ICONS = {
    grass: ["gggggggg", "gGggGggg", "dDddDddd", "ddDdddDd", "dddddDdd", "DdddDddd", "ddDddddD", "dddddddd"],
    book: ["..BBBBB.", ".Bttttb.", ".Bttttb.", ".Bttttb.", ".Bttttb.", ".Bttttb.", ".BBBBBb.", "...bbbb."],
    emerald: ["...ee...", "..eEEe..", ".eEeeEe.", "eEeeeeEe", "eEeeeeEe", ".eEeeEe.", "..eEEe..", "...ee..."],
    diamond: ["..cccc..", ".cWWccc.", "cWcccccC", "cccccccC", ".ccccCC.", "..ccCC..", "...cC...", "...cC..."],
    gold: ["........", "..yyyyy.", ".yYYYYyy", "yyyyyyYy", "yYYYYYYy", ".yyyyyy.", "........", "........"],
    iron: ["........", "..iiiii.", ".iIIIIii", "iiiiiiIi", "iIIIIIIi", ".iiiiii.", "........", "........"],
    sword: [".....bbb", "....bbb.", "...bbb..", "..bbb...", "KKbbK...", ".KKK....", ".hKKK...", "hh..KK.."],
    chest: ["BBBBBBBB", "Bbbbbbbb", "BbbbbbbB", "BBBBBBBB", "BbbKKbbB", "BbbKKbbB", "BbbbbbbB", "BBBBBBBB"],
    steve: ["hhhhhhhh", "hhhhhhhh", "pppppppp", "pWupWupp", "pppppppp", "ppDDDDpp", "ppDppDpp", "pppppppp"],
    compass: ["..SSSS..", ".SmmmmS.", "SmmrmmmS", "SmmrmmmS", "SmmWmmmS", "SmmmmmmS", ".SmmmmS.", "..SSSS.."],
    note: ["..bbbbb.", ".bKKKKKb", ".bKyKyKb", ".bKKKKKb", ".bKKKKKb", ".bKyyyKb", ".bKKKKKb", "..bbbbb."],
    map: ["tttttttt", "tggtttgt", "tgggttgt", "tttgggtt", "ttuuuttt", "tuuuuutt", "tttuuttt", "tttttttt"],
    eye: ["..EEEE..", ".EeeeeE.", "EeeKKeeE", "EeKKKKeE", "EeKKKKeE", "EeeKKeeE", ".EeeeeE.", "..EEEE.."],
    heart: [".rr..rr.", "rWrrrrrr", "rrrrrrrr", "rrrrrrrr", ".rrrrrr.", "..rrrr..", "...rr...", "........"],
    heartEmpty: [".KK..KK.", "KSKKKKKK", "KSSSSSSK", "KSSSSSSK", ".KSSSSK.", "..KSSK..", "...KK...", "........"],
    food: ["....ooo.", "...oppo.", "...oppo.", "..oooo..", ".bbbo...", "bbb.....", "Bb......", "........"],
    creeper: ["gggggggg", "gKKggKKg", "gKKggKKg", "gggKKggg", "ggKKKKgg", "ggKKKKgg", "ggKggKgg", "gggggggg"],
    key: ["..yyy...", ".y...y..", ".y...y..", "..yyy...", "...y....", "...yy...", "...y....", "...yy..."],
    tv: ["SSSSSSSS", "SuuuuuuS", "SuWuuuuS", "SuuuuuuS", "SuuuuuuS", "SSSSSSSS", "...SS...", "..SSSS.."],
    pickaxe: ["...bbbb.", "..bb..bb", ".bb....b", "bb......", "...K....", "..K.....", ".K......", "K......."],
    sign: ["bbbbbbbb", "bBBBBBBb", "bBttttBb", "bBttttBb", "bbbbbbbb", "...bb...", "...bb...", "...bb..."]
  };
  const iconCache = {};
  function icon(name, size = 32) {
    const key = name + size;
    if (iconCache[key]) return iconCache[key];
    const rows = ICONS[name]; if (!rows) return "";
    const c = doc.createElement("canvas"); c.width = c.height = 8; const ctx = c.getContext("2d");
    rows.forEach((row, y) => [...row].forEach((ch, x) => { if (P[ch]) { ctx.fillStyle = P[ch]; ctx.fillRect(x, y, 1, 1); } }));
    const out = doc.createElement("canvas"); out.width = out.height = size;
    const o = out.getContext("2d"); o.imageSmoothingEnabled = false; o.drawImage(c, 0, 0, size, size);
    return iconCache[key] = out.toDataURL();
  }
  function iconEl(name, size = 32, cls = "mc-icon") {
    const img = new Image(size, size); img.src = icon(name, size); img.alt = ""; img.className = cls; img.setAttribute("aria-hidden", "true");
    return img;
  }
  window.MC = { icon, iconEl, textures };
  doc.querySelectorAll("[data-mc-icon]").forEach(el => el.prepend(iconEl(el.dataset.mcIcon, +el.dataset.mcSize || 32)));

  /* ---------- Click sound (synthesised, no asset needed) ---------- */
  let audio;
  function click() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const t = audio.currentTime, osc = audio.createOscillator(), gain = audio.createGain();
      osc.type = "square"; osc.frequency.setValueAtTime(880, t); osc.frequency.exponentialRampToValueAtTime(420, t + .05);
      gain.gain.setValueAtTime(.045, t); gain.gain.exponentialRampToValueAtTime(.0001, t + .07);
      osc.connect(gain).connect(audio.destination); osc.start(t); osc.stop(t + .08);
    } catch (e) { /* audio blocked */ }
  }
  doc.addEventListener("click", e => { if (e.target.closest(".btn,.mc-btn,.site-nav a,.plan,.hotbar-slot,button")) click(); }, true);

  /* ---------- Splash text ---------- */
  const splashes = ["Also try Minecraft 1.8.9!", "Now with 100% more pixels!", "Made with care!", "Not affiliated with Mojang!",
    "Press 1-9 to navigate!", "Diamonds not included!", "Don't dig straight down!", "Creeper? Aww man.", "Sign in with Discord!",
    "Free Mode may be on!", "Lifetime means lifetime!", "Check the changelog!", "Blocky and proud!", "Beta build!", "It's a feature!",
    "Punch a tree!", "Herobrine removed!", "Loading terrain...", "Keys in stock inside!", "Trial keys are limited!", "Respawn ready!",
    "Hello, world!", "Crafted, not built!", "Right-click to plant!", "Uses canvas, not mods!", "Follow the hotbar!", "Ghast tears not needed!"];
  const splash = doc.getElementById("mc-splash");
  if (splash) {
    const setSplash = () => splash.textContent = splashes[Math.floor(Math.random() * splashes.length)];
    setSplash();
    splash.addEventListener("click", () => { click(); setSplash(); });
  }

  /* ---------- Hotbar navigation + HUD ---------- */
  const slots = [
    ["top", "grass", "Home"], ["about", "book", "About"], ["pricing", "emerald", "Plans"], ["proof", "tv", "Video"],
    ["changelog", "map", "Changelog"], ["members", "steve", "Members"], ["download", "chest", "Download"],
    ["account", "compass", "Your space"], ["music", "note", "Music"]
  ];
  const hud = doc.createElement("div"); hud.className = "mc-hud"; hud.setAttribute("aria-label", "Game HUD");
  hud.innerHTML = `<div class="mc-status"><div class="mc-hearts" aria-hidden="true"></div><div class="mc-food" aria-hidden="true"></div></div>
    <div class="mc-xp" aria-hidden="true"><div class="mc-xp-fill"></div><span class="mc-xp-level">0</span></div>
    <div class="hotbar-name" aria-live="polite"></div><nav class="hotbar" aria-label="Quick navigation"></nav>`;
  const hotbar = hud.querySelector(".hotbar"), nameEl = hud.querySelector(".hotbar-name");
  const hearts = hud.querySelector(".mc-hearts"), food = hud.querySelector(".mc-food");
  for (let i = 0; i < 10; i++) { hearts.append(iconEl("heart", 18, "mc-hud-icon")); food.append(iconEl("food", 18, "mc-hud-icon")); }
  slots.forEach(([hash, ic, label], i) => {
    const a = doc.createElement(hash === "music" ? "button" : "a");
    a.className = "hotbar-slot"; a.dataset.hash = hash; a.title = label; a.setAttribute("aria-label", label);
    if (hash === "music") { a.type = "button"; a.addEventListener("click", () => doc.querySelector(".music-toggle")?.click()); }
    else a.href = "#" + hash;
    a.append(iconEl(ic, 32)); const n = doc.createElement("b"); n.textContent = i + 1; a.append(n);
    a.addEventListener("mouseenter", () => showName(label)); a.addEventListener("focus", () => showName(label));
    hotbar.append(a);
  });
  let nameTimer;
  function showName(label) {
    nameEl.textContent = label; nameEl.classList.add("show");
    clearTimeout(nameTimer); nameTimer = setTimeout(() => nameEl.classList.remove("show"), 1600);
  }
  doc.body.append(hud);
  const aliases = { top: "top", home: "top", hero: "top", about: "about", technology: "about", pricing: "pricing", plans: "pricing", proof: "proof", video: "proof",
    changelog: "changelog", updates: "changelog", members: "members", download: "download", account: "account" };
  function currentKey() { const h = decodeURIComponent(location.hash.slice(1)); return /^member-/.test(h) ? "members" : aliases[h] || "top"; }
  function syncHotbar() {
    const key = currentKey();
    hotbar.querySelectorAll(".hotbar-slot").forEach(s => s.classList.toggle("is-selected", s.dataset.hash === key));
    const idx = slots.findIndex(s => s[0] === key);
    if (idx >= 0) showName(slots[idx][2]);
    advancement(key);
  }
  doc.addEventListener("keydown", e => {
    if (e.target.closest("input,textarea,select,[contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
    const n = +e.key; if (n >= 1 && n <= 9) { const s = hotbar.children[n - 1]; s.click(); s.focus({ preventScroll: true }); }
  });

  /* XP bar = scroll progress, level = how far you've explored */
  const xpFill = hud.querySelector(".mc-xp-fill"), xpLevel = hud.querySelector(".mc-xp-level");
  let frame = 0;
  function xp() {
    frame = 0;
    const max = root.scrollHeight - innerHeight, p = max > 0 ? Math.min(1, scrollY / max) : 0;
    xpFill.style.width = (p * 100).toFixed(1) + "%";
    xpLevel.textContent = Math.round(p * 30);
  }
  const scheduleXp = () => { if (!frame) frame = requestAnimationFrame(xp); };
  addEventListener("scroll", scheduleXp, { passive: true }); addEventListener("resize", scheduleXp); addEventListener("hashchange", () => setTimeout(xp, 300));
  xp();

  /* ---------- Advancement toasts ---------- */
  const advancements = {
    about: ["Lore Keeper", "Read about AuroraClient", "book"], pricing: ["Shopping Spree", "Browsed the plans", "emerald"],
    proof: ["Eye Spy", "Watched the video", "tv"], changelog: ["Patch Notes", "Checked the changelog", "map"],
    members: ["Meet the Locals", "Visited the members", "steve"], download: ["Getting an Upgrade", "Opened the downloads", "chest"],
    account: ["Open Inventory", "Opened your space", "compass"]
  };
  let seen; try { seen = new Set(JSON.parse(sessionStorage.getItem("mc-adv") || "[]")); } catch (e) { seen = new Set(); }
  const toastWrap = doc.createElement("div"); toastWrap.className = "mc-toasts"; toastWrap.setAttribute("aria-live", "polite"); doc.body.append(toastWrap);
  function toast(title, desc, ic) {
    const t = doc.createElement("div"); t.className = "mc-toast";
    t.append(iconEl(ic, 32)); const txt = doc.createElement("div"); txt.innerHTML = `<span>Advancement Made!</span><strong></strong>`;
    txt.querySelector("strong").textContent = title; txt.title = desc; t.append(txt); toastWrap.append(t);
    requestAnimationFrame(() => t.classList.add("show"));
    setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 500); }, 4200);
  }
  function advancement(key) {
    const a = advancements[key]; if (!a || seen.has(key)) return;
    seen.add(key); try { sessionStorage.setItem("mc-adv", JSON.stringify([...seen])); } catch (e) { }
    setTimeout(() => toast(...a), 500);
  }
  window.MC.toast = toast;
  addEventListener("hashchange", syncHotbar); addEventListener("popstate", syncHotbar); syncHotbar();
  // The site router uses pushState for same-page sections, which fires no hashchange.
  doc.addEventListener("click", e => { if (e.target.closest('a[href^="#"]')) setTimeout(syncHotbar, 0); });
  // Web fonts and textures shift the layout after the router's initial scroll; re-align deep links once settled.
  const realign = () => {
    const key = currentKey(); if (key === "top" || !doc.body.classList.contains("is-home")) return;
    const el = doc.getElementById(key); if (el && !el.hidden) el.scrollIntoView({ block: "start", behavior: "instant" });
  };
  (doc.fonts ? doc.fonts.ready : Promise.resolve()).then(() => setTimeout(realign, 150));

  /* ---------- Loading screen (once per session) ---------- */
  const loader = doc.getElementById("mc-loading");
  if (loader) {
    let shown = false; try { shown = sessionStorage.getItem("mc-loaded") === "1"; } catch (e) { }
    if (shown || reduceMotion.matches) loader.remove();
    else {
      try { sessionStorage.setItem("mc-loaded", "1"); } catch (e) { }
      const bar = loader.querySelector(".mc-loading-fill"); let p = 0;
      const tick = setInterval(() => { p = Math.min(100, p + 8 + Math.random() * 18); bar.style.width = p + "%"; if (p >= 100) { clearInterval(tick); loader.classList.add("done"); setTimeout(() => loader.remove(), 450); } }, 70);
    }
  }

  /* ---------- Hero: floating blocks + day/night parallax ---------- */
  const sky = doc.querySelector(".mc-sky");
  if (sky && !reduceMotion.matches) {
    const layer = doc.createElement("div"); layer.className = "mc-floaters";
    const kinds = ["grass", "diamond", "gold", "emerald", "iron", "creeper", "pickaxe", "key"];
    for (let i = 0; i < 10; i++) {
      const b = iconEl(kinds[i % kinds.length], 40, "mc-floater");
      b.style.left = (5 + rand() * 90) + "%"; b.style.animationDelay = (-rand() * 14) + "s"; b.style.animationDuration = (12 + rand() * 10) + "s";
      layer.append(b);
    }
    sky.append(layer);
  }
})();
