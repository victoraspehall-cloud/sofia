/* Sofias träningsapp. Ingen server, all data sparas i telefonen. */
(function () {
  'use strict';
  const D = window.DATA;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const view = $('#view');
  const sheet = $('#sheet');
  let figures = [];

  /* ---------- Lagring ---------- */
  const KEY = 'bara.v1';
  const store = {
    load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } },
    save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* privat läge */ } },
  };
  let S = Object.assign({ due: null, level: 'van', voice: true, sound: true, log: [], pf: {}, checkin: {} }, store.load());
  // Tidsstämpel per synkad inställning, så att senast ändrade vinner mellan telefoner
  const SYNCED = ['due', 'level', 'contra', 'contraItems', 'contraOk', 'contraChecked', 'paused'];
  let snap = {}; SYNCED.forEach((k) => { snap[k] = JSON.stringify(S[k]); });
  S._ts = S._ts || {}; S.deleted = S.deleted || {};
  let syncMod = null, syncTimer = null, cloud = { state: 'off' };
  const persist = () => {
    SYNCED.forEach((k) => { const v = JSON.stringify(S[k]); if (v !== snap[k]) { snap[k] = v; S._ts[k] = Date.now(); } });
    store.save(S);
    if (syncMod && cloud.state === 'signedIn') { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncMod.sync(), 1500); }
  };
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2));

  /* ---------- Datum och vecka ---------- */
  const DAY = 86400000;
  const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parseIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  function gest(date = today0()) {
    if (!S.due) return null;
    const days = 280 - Math.round((parseIso(S.due) - date) / DAY);
    const w = Math.floor(days / 7), d = days - w * 7;
    const tri = w < 14 ? 1 : w < 28 ? 2 : 3;
    return { days, w, d, tri };
  }
  const mondayOf = (d) => { const x = new Date(d); const k = (x.getDay() + 6) % 7; x.setDate(x.getDate() - k); x.setHours(0, 0, 0, 0); return x; };
  const WD = ['Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lördag', 'Söndag'];
  const WDS = ['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'];
  const MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  const nice = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;

  function weekStats(offset = 0) {
    const mon = new Date(mondayOf(today0()).getTime() + offset * 7 * DAY), sun = new Date(mon.getTime() + 7 * DAY);
    const inWeek = S.log.filter((e) => { const t = parseIso(e.date); return t >= mon && t < sun; });
    const minutes = inWeek.reduce((s, e) => s + (e.cardioMin || 0), 0);
    const strength = inWeek.filter((e) => e.kind === 'styrka').length;
    const pfDays = [];
    for (let i = 0; i < 7; i++) pfDays.push(!!S.pf[iso(new Date(mon.getTime() + i * DAY))]);
    const sessions = inWeek.filter((e) => e.session).length;
    return { minutes, strength, pfDays, mon, sessions, any: inWeek.length > 0 || pfDays.some(Boolean) };
  }

  /* ---------- Hälsofrågor (går att ändra när som helst) ---------- */
  function contraItems() {
    if (Array.isArray(S.contraItems)) return S.contraItems;
    return S.contra ? [] : [];
  }
  function contraChecks(sel) {
    return D.contra.map((c, i) => `<label class="check"><input type="checkbox" name="contra" value="${i}" ${sel.includes(i) ? 'checked' : ''}><span>${esc(c)}</span></label>`).join('');
  }
  function setContra(items, ok) {
    S.contraItems = items; S.contraOk = !!ok && items.length > 0; S.contra = items.length > 0 && !S.contraOk; persist();
  }
  function openContraSheet(after) {
    const sel = contraItems();
    openSheet(`<button class="icon-btn sheet-x" data-close aria-label="Stäng">${icon('close')}</button>
      <h2 class="display-s">Hälsofrågor</h2>
      <p class="body">Kryssa i det som gäller dig just nu. Du kan ändra svaren när som helst.</p>
      <form id="contraForm" class="form">
        <fieldset class="contra">${contraChecks(sel)}</fieldset>
        <button class="btn primary" type="submit">Spara</button>
      </form>`, () => {
      $('#contraForm').onsubmit = (e) => {
        e.preventDefault();
        const items = [...sheet.querySelectorAll('input[name=contra]:checked')].map((x) => +x.value);
        setContra(items, S.contraOk && items.length > 0);
        closeSheet(); if (after) after(); render(); toast('Svaren är sparade.');
      };
    });
  }

  /* ---------- Molnsynk ---------- */
  const CLOUD_TEXT = 'Allt du loggar sparas automatiskt i molnet, så att du kan byta eller tappa telefonen utan att något försvinner. Det krypteras med ditt lösenord innan det lämnar telefonen, så ingen annan kan läsa det, varken Victor eller Google. Victor äger appens kod och varje ändring av den syns öppet. Din e-postadress sparas hos Google.';
  function cloudRow() {
    if (cloud.state === 'off') return '';
    const st = cloud.state;
    const stale = S.lastSync && Date.now() - S.lastSync > 3 * DAY ? `Inte synkad sedan ${nice(new Date(S.lastSync))}` : '';
    const last = stale ? stale : cloud.last ? `Senast synkad ${String(cloud.last.getHours()).padStart(2, '0')}:${String(cloud.last.getMinutes()).padStart(2, '0')}` : '';
    const line = st === 'signedIn' || st === 'syncing' ? `Inloggad som ${esc(cloud.email || '')}<br><span class="meta">${st === 'syncing' ? 'Synkar…' : last || 'Sparas automatiskt'}</span>`
      : st === 'error' ? `Inloggad som ${esc(cloud.email || '')}<br><span class="meta">${esc(cloud.message || '')}</span>`
      : st === 'needPassword' ? `Inloggad som ${esc(cloud.email || '')}<br><span class="meta">Skriv lösenordet en gång för att låsa upp synken.</span>`
      : st === 'offline' ? 'Molnsynk<br><span class="meta">Ingen kontakt med nätet just nu.</span>'
      : 'Molnsynk<br><span class="meta">Spara allt automatiskt och krypterat.</span>';
    const btn = st === 'signedIn' || st === 'syncing' || st === 'error' ? '<button class="btn small" data-cloud="signout">Logga ut</button>'
      : st === 'needPassword' ? '<button class="btn small primary" data-cloud="unlock">Lås upp</button>'
      : st === 'offline' ? '' : '<button class="btn small primary" data-cloud="signup">Skapa konto</button>';
    return `<div class="row"><span>${line}</span>${btn}</div>`;
  }
  function setCloudState(m) {
    // nytt sammanslaget tillstånd från molnet: spara utan att röra tidsstämplarna
    S = Object.assign(S, m); S.lastSync = Date.now();
    SYNCED.forEach((k) => { snap[k] = JSON.stringify(S[k]); });
    store.save(S);
    if (!P && sheet.hidden && ['idag', 'logg', 'program'].includes(document.body.dataset.route)) render();
  }
  function openCloudSheet(mode) {
    const titles = { signup: 'Skapa konto', signin: 'Logga in', unlock: 'Lås upp synken', locked: 'Molnkopian är låst' };
    const locked = mode === 'locked';
    openSheet(`<button class="icon-btn sheet-x" data-close aria-label="Stäng">${icon('close')}</button>
      <h2 class="display-s">${titles[mode]}</h2>
      <p class="body">${locked ? 'Molnkopian är låst med ditt gamla lösenord, och den här telefonen har inte nyckeln. Du kan börja om i molnet med det som finns i telefonen nu. Det som bara fanns i molnet går då inte att öppna.' : mode === 'unlock' ? 'Skriv ditt lösenord för att låsa upp synken i den här telefonen. Det behövs bara en gång.' : esc(CLOUD_TEXT)}</p>
      <form id="cloudForm" class="form">
        ${mode === 'unlock' || locked ? `<input type="email" name="username" autocomplete="username" value="${esc(cloud.email || '')}" hidden readonly>` : `<label for="cEmail">E-post</label><input id="cEmail" name="username" type="email" autocomplete="username" required value="${esc(cloud.email || '')}">`}
        <label for="cPw">Lösenord</label><input id="cPw" type="password" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" minlength="8" required>
        ${mode === 'signup' ? '<p class="hint">Minst 8 tecken. Välj ett du kommer ihåg: lösenordet är också nyckeln till din data.</p>' : ''}
        <p class="form-err" id="cErr" hidden></p>
        <button class="btn primary" type="submit">${locked ? 'Börja om i molnet' : titles[mode]}</button>
        ${mode === 'signin' ? '<button type="button" class="link" id="cForgot">Glömt lösenordet?</button>' : ''}
        ${mode === 'signup' ? '<button type="button" class="link" data-cloud-switch="signin">Har du redan ett konto? Logga in</button>' : ''}
      </form>`, () => {
      const err = (m) => { const e = $('#cErr'); e.textContent = m; e.hidden = false; };
      const sw = sheet.querySelector('[data-cloud-switch]'); if (sw) sw.onclick = () => openCloudSheet(sw.dataset.cloudSwitch);
      const fg = $('#cForgot'); if (fg) fg.onclick = async () => { const em = $('#cEmail').value.trim(); if (!em) return err('Skriv din e-postadress först.'); try { await syncMod.sendReset(em); err('Vi har skickat ett mejl med en länk för att välja nytt lösenord. Logga sedan in här.'); } catch (e) { err(e.message); } };
      $('#cloudForm').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Vänta…';
        const pw = $('#cPw').value, em = $('#cEmail') ? $('#cEmail').value.trim() : '';
        try {
          if (!syncMod) { await startCloud(true); }
          if (!syncMod) throw new Error('Ingen kontakt med nätet. Försök igen när du har täckning.');
          let uid = null;
          if (mode === 'signup') uid = await syncMod.signUp(em, pw);
          else if (mode === 'signin') uid = await syncMod.signIn(em, pw);
          if (uid) { S.cloudUid = uid; delete S._netFail; store.save(S); }
          else if (mode === 'unlock') await syncMod.unlock(pw);
          else if (locked) await syncMod.resetCloud(pw);
          closeSheet(); toast(mode === 'signup' ? 'Kontot är skapat. Allt sparas nu automatiskt.' : 'Klart. Allt sparas nu automatiskt.');
          if (location.hash.includes('konto')) go(S.due ? '#/idag' : '#/start');
          else if (location.hash.includes('start') && S.due) go('#/idag'); else render();
        } catch (ex) {
          btn.disabled = false; btn.textContent = locked ? 'Börja om i molnet' : titles[mode];
          if (ex.message === 'LOCKED') { openCloudSheet('locked'); return; }
          if (/nätet|täckning/.test(ex.message || '') && location.hash.includes('konto')) { S._netFail = true; err(ex.message + ' Du kan också börja utan nät och skapa kontot senare.'); const sk = document.createElement('button'); sk.type = 'button'; sk.className = 'btn small'; sk.textContent = 'Börja utan nät'; sk.onclick = () => { S.skipAccount = true; persist(); closeSheet(); go('#/start'); }; $('#cErr').after(sk); return; }
          err(ex.message || 'Något gick fel. Försök igen.');
        }
      };
    });
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cloud]'); if (!b) return;
    const m = b.dataset.cloud;
    if (m === 'signout') { if (confirm('Logga ut? Det du har sparat finns kvar i molnet, och du loggar in igen med samma e-post och lösenord.')) { await syncMod.signOut(); render(); } return; }
    openCloudSheet(m);
  });
  const APPV = (document.querySelector('script[src*="app.js"]') || { src: '' }).src.split('v=')[1] || '1';
  let cloudStarted = null;
  function startCloud(wait) {
    if (!window.BARA_FIREBASE || !window.BARA_FIREBASE.apiKey) return Promise.resolve();
    if (cloudStarted) return cloudStarted;
    cloudStarted = import('./sync.js?v=' + APPV).then((m) => {
      syncMod = m;
      return m.init({
        getState: () => S,
        setState: setCloudState,
        onStatus: (st, x) => { if (st === 'signedIn' && x.uid && S.cloudUid !== x.uid) { S.cloudUid = x.uid; store.save(S); } const prev = cloud.state; cloud = Object.assign({}, cloud, x, { state: st }); if (st !== 'syncing' && (prev !== st || st === 'signedIn') && !P && sheet.hidden && ['idag', 'logg', 'start'].includes(document.body.dataset.route)) render(); },
      });
    }).catch(() => { cloud.state = 'offline'; cloudStarted = null; if (location.hash.includes('konto')) render(); });
    if (!startCloud.vis) {
      startCloud.vis = true;
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && syncMod && cloud.state === 'signedIn') syncMod.sync(); });
      window.addEventListener('online', () => { if (location.hash.includes('konto')) render(); });
      window.addEventListener('offline', () => { if (location.hash.includes('konto')) render(); });
    }
    return cloudStarted;
  }

  /* ---------- Milstolpar ---------- */
  function earned() {
    const e = new Set(S.badges || []);
    const sess = S.log.filter((x) => x.session);
    if (sess.length >= 1) e.add('forsta');
    if (sess.length >= 10) e.add('pass10');
    if (sess.length >= 25) e.add('pass25');
    if (Object.values(S.pf).filter(Boolean).length >= 7) e.add('bb7');
    if (weekStats().minutes >= 150) e.add('min150');
    if (S.quizBest === D.quiz.length) e.add('quiz');
    const pfTotal = Object.values(S.pf).filter(Boolean).length;
    if (pfTotal >= 50) e.add('bb50');
    if (pfTotal >= 100) e.add('bb100');
    if (S.log.filter((x) => x.withVictor).length >= 5) e.add('tillsammans');
    const g = gest(); if (!S.paused && g && g.w >= 14) e.add('t2'); if (!S.paused && g && g.w >= 28) e.add('t3');
    return e;
  }
  function checkBadges() {
    if (S.paused) return;
    const before = new Set(S.badges || []);
    const now = earned();
    const fresh = [...now].filter((b) => !before.has(b));
    S.badges = [...now]; persist();
    fresh.forEach((id, i) => { const b = D.badges.find((x) => x.id === id); if (b) setTimeout(() => toast(`Ny milstolpe: ${b.name}. ${b.text}`, 'badge'), 600 + i * 3600); });
  }

  /* Rörelser visas lite snabbare än verkligt tempo så att animationen syns tydligt.
     Knip och andning följer rösten och sekunderna och behåller sitt tempo. */
  function animSpeed(ex) { return ex && ex.rhythm ? 1 : 1.4; }

  /* ---------- Hjälpare ---------- */
  function clearFigures() { figures.forEach((f) => f.destroy()); figures = []; }
  function mountFigures(root = document) {
    const g = gest();
    root.querySelectorAll('[data-fig]').forEach((el) => {
      const id = el.dataset.fig; const pose = window.POSES[D.ex[id]?.pose || id];
      if (!pose) return;
      figures.push(new Figure(el, { ...pose, name: D.ex[id]?.name || id, focus: D.ex[id]?.focus }, { week: g ? g.w : 0, still: el.hasAttribute('data-still'), speed: animSpeed(D.ex[id]), viewBox: el.dataset.vb }));
    });
  }
  function exFor(id) {
    const g = gest();
    let e = D.ex[id];
    if (e && e.levelSwap && e.levelSwap[S.level]) { id = e.levelSwap[S.level]; e = D.ex[id]; }
    if (e && e.until && g && g.w >= e.until) id = e.swapTo;
    return id;
  }
  function exOk(id) { const e = D.ex[id]; const g = gest(); return !(e && e.until && g && g.w >= e.until); }
  // Dosen följer graviditeten: trimester 2 full dos (tre set för den som var van), trimester 3 lättare vikter och fler repetitioner.
  function sessionItems(sess) {
    const g = gest(); const tri = g ? g.tri : 1;
    return sess.items.map((it) => {
      let sets = it.sets, reps = it.reps;
      if (sess.kind === 'styrka') {
        if (tri === 2 && S.level !== 'ovan' && sets >= 2) sets = 3;
        if (S.level === 'ovan' && sets > 1) sets -= 1;
        if (tri === 3 && reps && D.ex[exFor(it.id)].unit === 'gånger') reps += 2;
      }
      const id = exFor(it.id);
      const sec = it.sec && D.ex[id].sec ? D.ex[id].sec : it.sec;
      return { ...it, sets, reps, sec, id };
    });
  }
  function weekPlan() {
    const g = gest();
    return D.week.map((d, i) => (g && g.tri === 3 && D.weekT3 && D.weekT3[i]) ? D.weekT3[i] : d);
  }
  function doseText(it) {
    const e = D.ex[it.id];
    if (it.reps) return `${it.sets && it.sets > 1 ? it.sets + ' × ' : ''}${it.reps} ${e && e.unit ? e.unit : 'gånger'}`;
    if (it.sec) {
      const rh = e && e.rhythm && e.unit === 'knip' ? ` · ${Math.floor(it.sec / e.rhythm.period)} knip` : '';
      return `${it.sets && it.sets > 1 ? it.sets + ' × ' : ''}${it.sec >= 55 ? Math.round(it.sec / 60) + ' min' : it.sec + ' s'}${e && e.sides ? ' per sida' : ''}${rh}`;
    }
    return '';
  }
  function sessMinutes(sess, tri) {
    if (sess.min) return sess.min;
    let s = 0; sessionItems(sess).forEach((it) => { const sets = (it.sets || 1) * (D.ex[it.id].sides ? 2 : 1); s += sets * ((it.sec || (it.reps || 10) * 4) + (sess.rest ?? 30)); });
    return Math.max(5, Math.round(s / 60));
  }

  /* ---------- Vyer ---------- */
  const routes = {};
  function go(hash) { if (location.hash !== hash) location.hash = hash; else render(); }
  function stopPlayer() {
    if (!P) return;
    clearInterval(P.timer); if (P.fig) P.fig.destroy(); keepAwake(false);
    try { speechSynthesis.cancel(); } catch (e) { /* */ }
    document.body.classList.remove('playing'); P = null;
  }
  function render() {
    stopPlayer();
    clearFigures();
    const h = location.hash.replace(/^#\/?/, '') || 'idag';
    const [name, arg] = h.split('/');
    const cloudOn = !!(window.BARA_FIREBASE && window.BARA_FIREBASE.apiKey);
    // Konto först: krävs en gång. Styrs av en lokal markering, aldrig av nätet, så att hon inte kan låsas ute.
    if (cloudOn && !S.cloudUid && !S.skipAccount && !S.due && S.log.length === 0 && name !== 'konto') { location.replace('#/konto'); return; }
    if (!S.due && name !== 'start' && name !== 'konto') { location.replace('#/start'); return; }
    const r = routes[name] || routes.idag;
    document.body.dataset.route = name === 'konto' ? 'start' : name;
    document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === name || (name === 'pass' && a.dataset.tab === 'program') || (name === 'ovning' && a.dataset.tab === 'program') || ((name === 'artikel' || name === 'quiz') && a.dataset.tab === 'kunskap')));
    view.innerHTML = r(arg);
    view.scrollTop = 0; window.scrollTo(0, 0);
    mountFigures(view);
    const after = r.after; if (after) after(arg);
  }
  window.addEventListener('hashchange', render);

  /* Konto: första steget */
  routes.konto = () => {
    const off = cloud.state === 'offline' || !navigator.onLine || !!S._netFail;
    return `<section class="start">
      <div class="start-fig" data-fig="bollvick"></div>
      <h1 class="display">Hej Sofia</h1>
      <p class="lead">Din träning för graviditeten. Korta pass, tydliga övningar och det forskningen säger om förlossningen.</p>
      ${!(window.navigator.standalone || matchMedia('(display-mode: standalone)').matches) ? `<div class="card soft home-tip"><h2 class="h4">Först: lägg appen på hemskärmen</h2><p class="body">Tryck på dela-knappen i Safari och välj Lägg till på hemskärmen. Öppna sedan appen därifrån.</p></div>` : ''}
      ${off ? `<div class="card soft warnishq"><h2 class="h4">Ingen kontakt med nätet</h2><p class="body">Kontot skapas när du har internet. Du kan börja ändå, så sparas allt i molnet när kontot finns.</p><div class="row btns"><button class="btn small" id="retryCloud">Försök igen</button><button class="link" id="skipAccount">Börja utan nät</button></div></div>` : ''}
      <button class="btn primary big" data-cloud="signup">Skapa konto</button>
      <p class="start-login center konto-login">Har du redan ett konto? <button class="link" data-cloud="signin">Logga in</button></p>
    </section>`;
  };
  routes.konto.after = () => {
    const r = $('#retryCloud'); if (r) r.onclick = () => location.reload();
    const sk = $('#skipAccount'); if (sk) sk.onclick = () => { S.skipAccount = true; persist(); go('#/start'); };
  };

  /* Start: sätt beräknat förlossningsdatum */
  routes.start = () => {
    const t = today0();
    const suggested = iso(new Date(t.getTime() + (280 - 49) * DAY));
    return `<section class="start">
      <div class="start-fig" data-fig="bollvick"></div>
      <h1 class="display">Hej Sofia</h1>
      <p class="lead">Några snabba frågor, så anpassas träningen efter dig.</p>
      ${!(window.navigator.standalone || matchMedia('(display-mode: standalone)').matches) ? `<div class="card soft home-tip"><h2 class="h4">Först: lägg appen på hemskärmen</h2><p class="body">Tryck på dela-knappen i Safari och välj Lägg till på hemskärmen. Öppna sedan appen därifrån och fyll i det här. Det du sparar i Safari följer inte med till hemskärmen.</p></div>` : ''}
      ${cloud.state === 'signedOut' || cloud.state === 'needPassword' ? `<p class="start-login">Har du redan ett konto? <button class="link" data-cloud="signin">Logga in</button></p>` : ''}
      <form id="startForm" class="card form">
        <label for="due">Beräknat förlossningsdatum</label>
        <input id="due" type="date" required value="${S.due || suggested}">
        <p class="hint">Förifyllt för vecka 7 idag. Ändra till datumet från ultraljudet eller barnmorskan när du har det.</p>
        <fieldset class="seg"><legend>Hur tränade du innan graviditeten?</legend>
          <label><input type="radio" name="lvl" value="van" ${S.level !== 'ovan' ? 'checked' : ''}><span>Regelbundet</span></label>
          <label><input type="radio" name="lvl" value="ovan" ${S.level === 'ovan' ? 'checked' : ''}><span>Lite eller inte alls</span></label>
        </fieldset>
        <fieldset class="seg"><legend>Har barnmorskan eller läkaren sagt något om din graviditet som du vet påverkar träning?</legend>
          <label><input type="radio" name="hasContra" value="nej" ${contraItems().length ? '' : 'checked'}><span>Nej, inget jag vet om</span></label>
          <label><input type="radio" name="hasContra" value="ja" ${contraItems().length ? 'checked' : ''}><span>Ja</span></label>
        </fieldset>
        <fieldset class="contra" id="contraList" ${contraItems().length ? '' : 'hidden'}>
          <p class="hint">Kryssa i det som gäller. Du kan ändra svaren när som helst under Logg, och appen frågar igen i vecka 20 och 28.</p>
          ${contraChecks(contraItems())}
        </fieldset>
        <button class="btn primary" type="submit">Börja</button>
      </form>
      <p class="fine">${esc(D.disclaimer)}</p>
    </section>`;
  };
  routes.start.after = () => {
    document.querySelectorAll('input[name=hasContra]').forEach((r) => r.onchange = () => { $('#contraList').hidden = r.value !== 'ja' || !r.checked; });
    $('#startForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      S.due = $('#due').value; S.level = fd.get('lvl') || 'van'; setContra(fd.get('hasContra') === 'ja' ? fd.getAll('contra').map(Number) : [], false); go('#/idag');
    });
  };

  /* Idag */
  function todayPlan(g) {
    const k = (new Date().getDay() + 6) % 7;
    const plan = weekPlan()[k];
    return plan;
  }
  routes.idag = () => {
    if (S.paused) return `<section class="paused"><h1 class="display-s">Appen är pausad</h1><p class="lead-s">Inga veckor, inga påminnelser. Allt du loggat finns kvar.</p><button class="btn" id="unpause">Starta appen igen</button></section>`;
    const g = gest();
    const tri = g.tri;
    const ws = weekStats();
    const plan = todayPlan(g);
    const ck = S.checkin[iso(today0())];
    const weekCard = (() => {
      const monKey = iso(mondayOf(today0()));
      const dow = (new Date().getDay() + 6) % 7;
      if (dow > 2 || (S.weekCardSeen || {})[monKey]) return '';
      const lw = weekStats(-1);
      const started = S.log.some((e) => parseIso(e.date) < mondayOf(today0()));
      if (!lw.any) return dow === 0 && started ? `<section class="card week-sum"><p class="kicker">Ny vecka</p><p class="fd-text">Börja där du är. Ett kort pass räknas.</p><button class="link" id="wkClose">Stäng</button></section>` : '';
      const pf = lw.pfDays.filter(Boolean).length;
      const good = lw.minutes >= 150 ? 'Du nådde hela veckomålet på 150 minuter.' : pf >= 5 ? `Bäckenbotten ${pf} dagar, riktigt starkt.` : lw.strength >= 2 ? 'Båda styrkepassen gjorda.' : 'Du rörde på dig, och det är det som räknas.';
      return `<section class="card week-sum" data-mon="${monKey}"><p class="kicker">Förra veckan</p><p class="fd-text">${esc(good)}</p>
        <div class="ws-nums"><div><b>${lw.minutes}</b><span>min pulshöjande</span></div><div><b>${lw.sessions}</b><span>pass</span></div><div><b>${pf}</b><span>dagar knip</span></div></div>
        <div class="row btns"><button class="link" id="wkClose">Stäng</button></div></section>`;
    })();
    const tiredMode = ck && (ck.energy === 'låg' || ck.sick);
    const sessIds = tiredMode ? ['kort', 'backenbotten'] : plan.sessions;
    const weekInfo = D.weeks.find((x) => g.w >= x.from && g.w <= x.to) || D.weeks[D.weeks.length - 1];
    const goalMin = S.level === 'ovan' ? 150 : 150;
    const pct = Math.min(1, ws.minutes / goalMin);
    const pfToday = !!S.pf[iso(today0())];
    const daysLeft = 280 - g.days;
    return `<header class="hero">
      <div class="hero-text">
        <p class="kicker">${(() => { const h = new Date().getHours(); return h < 10 ? 'God morgon' : h < 17 ? 'Hej' : 'God kväll'; })()} Sofia · ${WD[(new Date().getDay() + 6) % 7].toLowerCase()} ${nice(new Date())}</p>
        <h1 class="week">Vecka ${g.w}<span class="d">+${g.d}</span></h1>
        <p class="tri">Trimester ${tri} · ${daysLeft > 0 ? daysLeft + ' dagar kvar' : 'Beräknat datum har passerat'}</p>
      </div>
      <div class="hero-fig" data-vb="40 2 160 184" data-fig="${tri === 1 ? 'promenad' : tri === 2 ? 'bollvick' : 'djupsitt'}"></div>
    </header>
    ${S.contra ? `<section class="card soft warnish"><h2 class="h4">Prata med barnmorskan först</h2><p class="body">Du har kryssat i: ${esc(contraItems().map((i) => D.contra[i].toLowerCase()).join(', '))}. Fråga barnmorskan vad som passar dig innan du kör passen. Bäckenbotten och promenader brukar gå bra, men fråga.</p><div class="row btns"><button class="btn small" id="contraEdit">Ändra svar</button><button class="link" id="contraOff">Jag har pratat med barnmorskan</button></div></section>` : ''}
    ${(() => { const wk = D.contraCheckWeeks.filter((x) => g.w >= x && !(S.contraChecked || {})[x]).pop(); return wk ? `<section class="card soft warnishq" id="contraCheck" data-wk="${wk}"><h2 class="h4">Vecka ${wk}: har något ändrats?</h2><p class="body">${wk === 20 ? 'Efter rutinultraljudet' : 'Efter de senaste besöken på MVC'}: har barnmorskan sagt något nytt som påverkar träningen?</p><div class="row btns"><button class="btn small" data-ans="nej">${contraItems().length ? 'Inget nytt' : 'Inget av detta'}</button><button class="btn small" data-ans="ja">Uppdatera svar</button></div></section>` : ''; })()}
    ${g.w >= 34 && g.w < 42 ? `<a class="card soft" href="#/artikel/perinealmassage"><h2 class="h4">Perinealmassage, vecka 34 och framåt</h2><p class="body">En gång i veckan räcker. Minskar risken för skador som behöver sys, främst klipp. Så gör du.</p></a>` : ''}
    ${!ck ? `<section class="card checkin">
      <h2 class="h3">Hur mår du idag?</h2>
      <div class="chips" id="ckEnergy">
        <button class="chip" data-v="bra">Pigg</button><button class="chip" data-v="okej">Okej</button><button class="chip" data-v="låg">Trött eller illamående</button>
      </div>
    </section>` : `<p class="ck-done">${tiredMode ? 'Trött dag: kortare pass idag. Vila räknas också.' : 'Du kände dig ' + (ck.energy === 'bra' ? 'pigg' : 'okej') + ' idag.'} <button class="link" id="ckReset">Ändra</button></p>`}
    ${cloud.state === 'signedOut' && !S.cloudUid ? `<section class="card soft cloud-card"><h2 class="h4">Skapa ditt konto</h2><p class="body">Då sparas allt du loggar automatiskt och krypterat, och inget försvinner om du byter telefon.</p><div class="row btns"><button class="btn small primary" data-cloud="signup">Skapa konto</button><button class="link" data-cloud="signin">Logga in</button></div></section>` : ''}
    <section class="today">
      <h2 class="h2">Idag</h2>
      ${sessIds.map((id) => sessionCard(id, tri)).join('')}
      ${plan.cardio && !tiredMode ? (() => { const done = S.log.filter((e) => e.date === iso(today0()) && e.kind === 'kondition'); const m = done.reduce((a, e) => a + (e.cardioMin || 0), 0); return `<button class="card session cardio${done.length ? ' done' : ''}" id="addCardio"><div class="s-ico">${icon('walk')}</div><div><h3 class="h3">${esc(S.level === 'ovan' && plan.cardioOvan ? plan.cardioOvan : plan.cardio)}</h3><p class="meta">${done.length ? `${m} min loggat idag` : 'Du ska kunna prata, men inte sjunga'}</p></div>${done.length ? `<span class="tick">${icon('check')}</span>` : '<span class="log-pill">Logga</span>'}</button>`; })() : ''}
    </section>
    ${weekCard}
    <section class="card fact-day"><p class="kicker">Dagens fakta</p><p class="fd-text">${esc(D.facts[Math.floor(today0().getTime() / DAY) % D.facts.length])}</p></section>
    <section class="card progress">
      <h2 class="h3 prog-h">Den här veckan <span class="meta">måndag till söndag</span></h2>
      <div class="ring" style="--p:${pct};"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" class="ring-bg"/><circle cx="60" cy="60" r="52" class="ring-fg" pathLength="100" stroke-dasharray="${(pct * 100).toFixed(1)} 100"/></svg><div class="ring-c"><b>${ws.minutes}</b><span>av ${goalMin} min<br>i veckan</span></div></div>
      <div class="prog-list">
        <p><b>${ws.strength}</b> av 2 styrkepass</p>
        <div class="pf-dots" aria-label="Bäckenbotten denna vecka">${ws.pfDays.map((on, i) => `<span class="${on ? 'on' : ''}${i === (new Date().getDay() + 6) % 7 ? ' now' : ''}" title="${WDS[i]}">${WDS[i][0]}</span>`).join('')}</div>
        <p class="meta">Bäckenbotten ${ws.pfDays.filter(Boolean).length} av 7 dagar</p>
        <p class="meta ring-help">Promenad, simning, cykling och annat som höjer pulsen.</p>
      </div>
    </section>
    <section class="card weekcard">
      <h2 class="h3">Din kropp just nu</h2>
      <p class="body">${esc(weekInfo.text)}</p>
    </section>
    <a class="card k-short-link" href="#/artikel/kortfattat"><div><p class="kicker">Forskningen</p><h2 class="h3">Vad hjälper inför förlossningen? Svaret i korthet</h2></div><span class="go">${icon('play')}</span></a>
    <button class="card warn-link" id="openWarn">${icon('alert')}<span>Varningstecken: när du ska sluta och ringa</span></button>
    <p class="fine">${esc(D.disclaimer)}</p>`;
  };
  routes.idag.after = () => {
    const up = $('#unpause'); if (up) { up.onclick = () => { S.paused = false; persist(); render(); }; return; }
    const ckE = $('#ckEnergy');
    if (ckE) ckE.addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      S.checkin[iso(today0())] = { energy: b.dataset.v, sick: b.dataset.v === 'låg' }; persist(); render();
    });
    const r = $('#ckReset'); if (r) r.onclick = () => { delete S.checkin[iso(today0())]; persist(); render(); };
    const c = $('#addCardio'); if (c) c.onclick = () => openCardio();
    const wc = $('#wkClose'); if (wc) wc.onclick = () => { S.weekCardSeen = Object.assign({}, S.weekCardSeen, { [iso(mondayOf(today0()))]: true }); persist(); render(); };
    const cc2 = $('#cloudClose'); if (cc2) cc2.onclick = () => { S.cloudCardClosed = true; persist(); render(); };
    const co = $('#contraOff'); if (co) co.onclick = () => { setContra(contraItems(), true); render(); };
    const ce = $('#contraEdit'); if (ce) ce.onclick = () => openContraSheet();
    const cc = $('#contraCheck'); if (cc) cc.querySelectorAll('[data-ans]').forEach((b) => b.onclick = () => { S.contraChecked = Object.assign({}, S.contraChecked); D.contraCheckWeeks.filter((x) => x <= +cc.dataset.wk).forEach((x) => { S.contraChecked[x] = true; }); persist(); if (b.dataset.ans === 'ja') openContraSheet(); else render(); });
    $('#openWarn').onclick = () => openWarnings();
    bindSessionCards();
  };
  function icon(n) {
    const I = {
      walk: '<svg viewBox="0 0 24 24"><circle cx="13" cy="4" r="2"/><path d="M10 21l2-6 3 3v3M9 11l3-3 3 3 2 1M12 8l-1 5"/></svg>',
      alert: '<svg viewBox="0 0 24 24"><path d="M12 3l9.5 16.5h-19z"/><path d="M12 10v4.5M12 17.2v.3"/></svg>',
      strength: '<svg viewBox="0 0 24 24"><path d="M3 9v6M6 7v10M18 7v10M21 9v6M6 12h12"/></svg>',
      pelvic: '<svg viewBox="0 0 24 24"><path d="M4 9c2 6 14 6 16 0"/><path d="M7 13c1.5 2.5 8.5 2.5 10 0"/></svg>',
      mobility: '<svg viewBox="0 0 24 24"><path d="M4 16c3-8 13-8 16 0"/><circle cx="12" cy="17" r="2"/></svg>',
      short: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M10 2.5h4"/></svg>',
      check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
      play: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5.5v13l10.5-6.5z"/></svg>',
      pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
      next: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M6 5.5v13l9-6.5z"/><path d="M18 5v14"/></svg>',
      prev: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M18 5.5v13l-9-6.5z"/><path d="M6 5v14"/></svg>',
      close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
      back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
      sound: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9a4 4 0 010 6M18 6.5a7.5 7.5 0 010 11"/></svg>',
      mute: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>',
    };
    return I[n] || '';
  }
  function sessionCard(id, tri) {
    const s = D.sessions[id]; if (!s) return '';
    const items = sessionItems(s);
    const nToday = S.log.filter((e) => e.date === iso(today0()) && e.session === id).length;
    const multi = id === 'backenbotten';
    const doneToday = multi ? nToday >= 2 : nToday > 0;
    return `<a class="card session${doneToday ? ' done' : ''}" href="#/pass/${id}">
      <div class="s-ico ${s.kind}">${icon(s.icon)}</div>
      <div class="s-txt"><h3 class="h3">${esc(s.name)}</h3><p class="meta">${sessMinutes(s, tri)} min · ${multi ? `${nToday === 1 ? '1 gång' : nToday + ' gånger'} idag, målet är 2 till 3` : items.length + ' övningar'}${!multi && doneToday ? ' · Klart idag' : ''}</p></div>
      ${doneToday ? `<span class="tick">${icon('check')}</span>` : `<span class="go">${icon('play')}</span>`}
    </a>`;
  }
  function bindSessionCards() { /* länkar sköter sig själva */ }

  /* Program */
  routes.program = () => {
    const g = gest();
    const k = (new Date().getDay() + 6) % 7;
    return `<header class="page-h"><h1 class="display-s">Program</h1><p class="lead-s">Vecka ${g.w}, trimester ${g.tri}. Programmet ändras av sig självt när kroppen förändras.</p></header>
    <section class="weekplan card">
      ${weekPlan().map((d, i) => `<div class="wp-row${i === k ? ' now' : ''}"><span class="wp-d">${WDS[i]}</span><span class="wp-s">${d.sessions.map((id) => esc(D.sessions[id].short || D.sessions[id].name)).join(' + ')}${d.cardio ? ` <em>+ ${esc((S.level === 'ovan' && d.cardioOvan ? d.cardioOvan : d.cardio).toLowerCase())}</em>` : ''}</span></div>`).join('')}
    </section>
    <h2 class="h2">Så ändras programmet</h2>
    <ol class="timeline card">${D.timeline.map((t) => `<li class="${g.w >= t.w ? 'past' : ''}${D.timeline.filter((x) => g.w >= x.w).pop() === t ? ' now' : ''}"><b>Vecka ${t.w}</b><span>${esc(t.text)}</span></li>`).join('')}</ol>
    <h2 class="h2">Pass</h2>
    ${Object.keys(D.sessions).map((id) => sessionCard(id, g.tri)).join('')}
    <h2 class="h2">Alla övningar</h2>
    <div class="ex-grid">
      ${Object.entries(D.ex).filter(([id, e]) => !e.hidden).map(([id, e]) => `<a class="ex-tile" href="#/ovning/${id}"><div class="ex-fig" data-fig="${id}" data-still></div><span>${esc(e.name)}</span>${!exOk(id) ? '<em class="tag">Inte nu</em>' : ''}</a>`).join('')}
    </div>`;
  };

  /* Pass-detalj */
  routes.pass = (id) => {
    const s = D.sessions[id]; if (!s) return routes.program();
    const g = gest();
    const items = sessionItems(s);
    return `<header class="sub-h"><button class="icon-btn" onclick="history.length > 1 ? history.back() : (location.hash = '#/program')" aria-label="Tillbaka">${icon('back')}</button></header>
    <section class="pass-head"><h1 class="display-s">${esc(s.name)}</h1><p class="lead-s">${esc(s.desc)}</p><p class="meta">${sessMinutes(s, g.tri)} min · ${items.length} övningar${s.equip ? ' · Du behöver: ' + esc(s.equip) : ''}</p></section>
    <ol class="pass-list">
      ${items.map((it, i) => { const e = D.ex[it.id]; return `<li><a href="#/ovning/${it.id}" class="pl-row"><div class="pl-fig" data-fig="${it.id}" data-still></div><div><h3 class="h4">${esc(e.name)}</h3><p class="meta">${doseText(it)}${it.note ? ' · ' + esc(it.note) : ''}</p></div></a></li>`; }).join('')}
    </ol>
    ${s.tip ? `<p class="note">${esc(s.tip)}</p>` : ''}
    ${s.why ? `<section class="card why"><h2 class="h3">Varför det här passet</h2><p class="body">${esc(s.why)}</p></section>` : ''}
    <div class="sticky-cta"><button class="btn primary big" id="startPass">${icon('play')}<span>Starta passet</span></button></div>`;
  };
  routes.pass.after = (id) => { $('#startPass').onclick = () => startPlayer(id); };

  /* Övning */
  routes.ovning = (id) => {
    const e = D.ex[id]; if (!e) return routes.program();
    const g = gest();
    return `<header class="sub-h"><button class="icon-btn" onclick="history.back()" aria-label="Tillbaka">${icon('back')}</button></header>
    <div class="ex-stage" data-fig="${id}"></div>
    <section class="ex-body">
      <h1 class="display-s">${esc(e.name)}</h1>
      ${!exOk(id) ? `<p class="note warn">${esc(e.triNote)}</p>` : ''}
      <ol class="steps">${e.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      ${e.cue ? `<p class="cue">${esc(e.cue)}</p>` : ''}
      ${exOk(id) && e.triNote ? `<p class="note">${esc(e.triNote)}</p>` : ''}
      ${e.easier ? `<div class="card soft"><h2 class="h4">Lättare variant</h2><p class="body">${esc(e.easier)}</p></div>` : ''}
      ${e.why ? `<div class="card soft"><h2 class="h4">Varför</h2><p class="body">${esc(e.why)}</p></div>` : ''}
      ${e.avoid ? `<div class="card soft warnish"><h2 class="h4">Tänk på</h2><p class="body">${esc(e.avoid)}</p></div>` : ''}
    </section>`;
  };

  /* Kunskap */
  routes.kunskap = () => `<header class="page-h"><h1 class="display-s">Vad studierna visar</h1><p class="lead-s">${esc(D.knowledgeIntro)}</p></header>
    <a class="card short-card" href="#/artikel/kortfattat"><div><h2 class="h3">Svaret i korthet</h2><p class="meta">Vad som hjälper inför förlossningen, och vad som inte gör det. En minuts läsning.</p></div></a>
    <a class="card k-item" href="#/artikel/ordlista"><div><h3 class="h3">Ord som är bra att kunna</h3><p class="meta">Krystskede, mellangård, klipp och några ord till.</p></div></a>
    <a class="card quiz-card" href="#/quiz"><div><h2 class="h3">Myt eller fakta?</h2><p class="meta">${D.quiz.length} påståenden från Instagram och vardagen. ${S.quizBest != null ? `Ditt bästa: ${S.quizBest} av ${D.quiz.length}.` : 'Testa dig själv på två minuter.'}</p></div><span class="go">${icon('play')}</span></a>
    ${D.knowledge.filter((sec) => !sec.hidden).map((sec) => `<section class="k-sec"><h2 class="h2">${esc(sec.title)}</h2>${sec.items.map((a) => `<a class="card k-item" href="#/artikel/${a.id}"><div>${a.verdict ? `<span class="verdict v-${a.verdict}">${esc(D.verdicts[a.verdict])}</span>` : ''}<h3 class="h3">${esc(a.title)}</h3><p class="meta">${esc(a.summary)}</p></div></a>`).join('')}</section>`).join('')}
    <section class="k-sec"><a class="card k-item" href="#/artikel/kallor"><div><h3 class="h3">Alla källor</h3><p class="meta">${D.sources.length} studier och riktlinjer</p></div></a></section>`;

  let Q = null;
  routes.quiz = () => {
    Q = { i: 0, score: 0, order: D.quiz.map((_, i) => i).sort(() => Math.random() - 0.5), answered: false };
    return `<header class="sub-h"><a class="icon-btn" href="#/kunskap" aria-label="Tillbaka">${icon('back')}</a><span class="q-prog" id="qProg"></span></header><section id="quiz" class="quiz"></section>`;
  };
  routes.quiz.after = () => drawQuiz();
  function drawQuiz() {
    const el = $('#quiz'); if (!el) return;
    if (Q.i >= Q.order.length) {
      const all = Q.score === D.quiz.length;
      S.quizBest = Math.max(S.quizBest ?? 0, Q.score); persist(); checkBadges();
      $('#qProg').textContent = '';
      el.innerHTML = `<div class="q-done"><div class="burst" aria-hidden="true"></div><p class="kicker">Resultat</p><h1 class="display">${Q.score} av ${D.quiz.length}</h1><p class="lead-s">${all ? 'Alla rätt. Du vet mer än de flesta på Instagram.' : Q.score >= D.quiz.length - 3 ? 'Riktigt bra. Läs gärna de du missade.' : 'Nu vet du mer än i morse. Ordningen blandas nästa gång.'}</p><button class="btn primary" id="qAgain">Spela igen</button> <a class="btn" href="#/kunskap">Till Kunskap</a></div>`;
      $('#qAgain').onclick = () => render();
      return;
    }
    const it = D.quiz[Q.order[Q.i]];
    $('#qProg').textContent = `${Q.i + 1} av ${D.quiz.length}`;
    el.innerHTML = `<div class="q-card"><p class="kicker">Myt eller fakta?</p><p class="q-text">${esc(it.q)}</p></div>
      <div class="q-btns">${['myt', 'delvis', 'fakta'].map((k) => `<button class="q-btn" data-k="${k}">${D.quizLabels[k]}</button>`).join('')}</div>
      <div class="q-ans" id="qAns" hidden></div>`;
    el.querySelectorAll('.q-btn').forEach((b) => b.onclick = () => {
      if (Q.answered) return; Q.answered = true;
      const right = b.dataset.k === it.a;
      if (right) Q.score++;
      el.querySelectorAll('.q-btn').forEach((x) => { x.disabled = true; if (x.dataset.k === it.a) x.classList.add('right'); else if (x === b) x.classList.add('wrong'); });
      beep(right ? 990 : 330, 0.12, right ? 2 : 1);
      const a = $('#qAns'); a.hidden = false;
      a.innerHTML = `<p class="q-verdict ${right ? 'ok' : 'no'}">${right ? 'Rätt!' : 'Inte riktigt.'} Det är ${{ myt: 'en myt', fakta: 'fakta', delvis: 'delvis sant' }[it.a]}.</p><p class="body">${esc(it.ex)}</p><div class="q-next"><a class="link" href="#/artikel/${it.link}">Läs mer</a><button class="btn primary" id="qNext">${Q.i + 1 < D.quiz.length ? 'Nästa' : 'Se resultat'}</button></div>`;
      $('#qNext').onclick = () => { Q.i++; Q.answered = false; drawQuiz(); };
    });
  }

  routes.artikel = (id) => {
    if (id === 'kallor') {
      return `<header class="sub-h"><button class="icon-btn" onclick="history.back()" aria-label="Tillbaka">${icon('back')}</button></header>
      <article class="article"><h1 class="display-s">Källor</h1><ol class="sources">${D.sources.map((s) => `<li id="k-${s.id}">${esc(s.text)}${s.url ? ` <a href="${esc(s.url)}" target="_blank" rel="noopener">Länk</a>` : ''}</li>`).join('')}</ol></article>`;
    }
    let a = null; D.knowledge.forEach((s) => s.items.forEach((x) => { if (x.id === id) a = x; }));
    if (!a) return routes.kunskap();
    return `<header class="sub-h"><button class="icon-btn" onclick="history.back()" aria-label="Tillbaka">${icon('back')}</button></header>
    <article class="article">
      ${a.verdict ? `<span class="verdict v-${a.verdict}">${esc(D.verdicts[a.verdict])}</span>` : ''}
      <h1 class="display-s">${esc(a.title)}</h1>
      <p class="lead-s">${esc(a.summary)}</p>
      ${a.body.map((b) => typeof b === 'string' ? `<p>${esc(b)}</p>` : b.list ? `<ul>${b.list.map((li) => `<li>${esc(li)}</li>`).join('')}</ul>` : b.fact ? `<div class="fact"><b>${esc(b.fact)}</b><span>${esc(b.label)}</span></div>` : b.h ? `<h2 class="h3">${esc(b.h)}</h2>` : '').join('')}
      ${a.cta && D.sessions[a.cta] ? `<a class="btn primary art-cta" href="#/pass/${a.cta}">${icon('play')}<span>Till passet ${esc(D.sessions[a.cta].name)}</span></a>` : ''}
      ${a.src ? `<p class="src">Källor: ${a.src.map((k) => { const s = D.sources.find((x) => x.id === k); return s ? `<a href="#/artikel/kallor">${esc(s.short)}</a>` : ''; }).join(', ')}</p>` : ''}
    </article>`;
  };

  /* Logg */
  routes.logg = () => {
    const g = gest();
    const items = [...S.log].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 60);
    return `<header class="page-h"><h1 class="display-s">Logg</h1></header>
    <button class="btn" id="addCardio2">${icon('walk')}<span>Logga aktivitet</span></button>
    <section class="log-list">
      ${items.length ? items.map((e) => `<div class="log-row"><div class="log-d">${parseIso(e.date).getDate()} ${MONTHS[parseIso(e.date).getMonth()].slice(0, 3)}</div><div class="log-t"><b>${esc(e.title)}</b><span class="meta">${e.min ? e.min + ' min' : ''}${e.cardioMin ? e.cardioMin + ' min' : ''}${e.feel ? ' · ' + esc(e.feel) : ''}${e.note ? ' · ' + esc(e.note) : ''}</span></div><button class="link del" data-id="${e.id}" aria-label="Ta bort">${icon('close')}</button></div>`).join('') : '<p class="empty">Inga pass än. Det första passet du gör hamnar här.</p>'}
    </section>
    <h2 class="h2">Milstolpar</h2>
    <div class="badges">${(() => { const e = earned(); return D.badges.map((b) => `<div class="badge${e.has(b.id) ? ' on' : ''}"><span class="b-ico" aria-hidden="true">${e.has(b.id) ? icon('check') : ''}</span><b>${esc(b.name)}</b><span class="meta">${esc(b.text)}</span></div>`).join(''); })()}</div>
    <section class="card settings">
      <h2 class="h3">Inställningar</h2>
      <label class="row">Beräknat förlossningsdatum<input type="date" id="setDue" value="${S.due}"></label>
      <p class="meta">Just nu: vecka ${g.w}+${g.d}, trimester ${g.tri}</p>
      ${cloudRow()}
      <div class="row"><span>Hälsofrågor<br><span class="meta">${contraItems().length === 1 ? '1 ikryssad' : contraItems().length ? contraItems().length + ' ikryssade' : 'Inget ikryssat'}</span></span><button class="btn small" id="contraEdit2">Ändra</button></div>
      <label class="row switch">Röst som läser upp övningarna<input type="checkbox" id="setVoice" ${S.voice ? 'checked' : ''}></label>
      <label class="row switch">Signalljud<input type="checkbox" id="setSound" ${S.sound ? 'checked' : ''}></label>
      <div class="row btns"><button class="btn small" id="icsBtn">Lägg påminnelser i kalendern</button></div>
      <div class="row"><span>${S.paused ? 'Appen är pausad' : 'Pausa appen'}<br><span class="meta">Döljer veckor, pass och påminnelser tills du startar den igen. Loggen finns kvar.</span></span><button class="btn small" id="pauseBtn">${S.paused ? 'Starta' : 'Pausa'}</button></div>
    </section>
    <p class="fine">${esc(D.disclaimer)}</p>`;
  };
  routes.logg.after = () => {
    $('#addCardio2').onclick = () => openCardio();
    view.querySelectorAll('.del').forEach((b) => b.onclick = () => { if (confirm('Ta bort det här passet ur loggen?')) { S.deleted[b.dataset.id] = Date.now(); S.log = S.log.filter((e) => e.id !== b.dataset.id); persist(); render(); } });
    $('#setDue').onchange = (e) => { if (e.target.value) { S.due = e.target.value; persist(); render(); } };
    $('#setVoice').onchange = (e) => { S.voice = e.target.checked; persist(); };
    $('#setSound').onchange = (e) => { S.sound = e.target.checked; persist(); };
    $('#contraEdit2').onclick = () => openContraSheet();
    $('#pauseBtn').onclick = () => { S.paused = !S.paused; persist(); go('#/idag'); };
    $('#icsBtn').onclick = () => downloadIcs();
  };

  /* Kalenderfil: återkommande påminnelser kl 18 de dagar det finns styrkepass, och bäckenbotten varje dag kl 8 */
  function downloadIcs() {
    const mon = mondayOf(today0());
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = (d, h) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(h)}0000`;
    const until = S.due ? stamp(parseIso(S.due), 23).replace(/T23/, 'T23').replace(/0000$/, '5959') : '';
    const ev = [];
    const byday = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
    weekPlan().forEach((d, i) => {
      if (!d.sessions.some((id) => D.sessions[id].kind === 'styrka')) return;
      const day = new Date(mon.getTime() + i * DAY); if (day < today0()) day.setDate(day.getDate() + 7);
      ev.push(['Träningspass', stamp(day, 18), `FREQ=WEEKLY;BYDAY=${byday[i]}${until ? ';UNTIL=' + until : ''}`]);
    });
    ev.push(['Bäckenbotten, 5 minuter', stamp(today0(), 8), `FREQ=DAILY${until ? ';UNTIL=' + until : ''}`]);
    ev.push(['Bäckenbotten, 5 minuter', stamp(today0(), 20), `FREQ=DAILY${until ? ';UNTIL=' + until : ''}`]);
    const body = ev.map(([t, st, rr], k) => `BEGIN:VEVENT\r\nUID:bara-${k}-${Date.now()}@bara\r\nDTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z\r\nDTSTART:${st}\r\nDURATION:PT15M\r\nRRULE:${rr}\r\nSUMMARY:${t}\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:${t}\r\nTRIGGER:PT0M\r\nEND:VALARM\r\nEND:VEVENT`).join('\r\n');
    const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Bara//SV\r\n${body}\r\nEND:VCALENDAR\r\n`;
    saveFile(new Blob([ics], { type: 'text/calendar' }), 'bara-paminnelser.ics');
  }
  // Returnerar true om filen delades eller laddades ner, false om hon avbröt
  async function saveFile(blob, name) {
    try {
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return true; }
    } catch (e) { if (e && e.name === 'AbortError') return false; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    return true;
  }

  /* ---------- Blad: kondition och varningstecken ---------- */
  function openSheet(html, after) {
    sheet.innerHTML = `<div class="sheet-bg" data-close></div><div class="sheet-card" role="dialog" aria-modal="true">${html}</div>`;
    sheet.hidden = false; document.body.classList.add('locked');
    sheet.querySelectorAll('[data-close]').forEach((b) => b.onclick = closeSheet);
    if (after) after();
  }
  function closeSheet() { sheet.hidden = true; sheet.innerHTML = ''; document.body.classList.remove('locked'); }
  function openWarnings() {
    openSheet(`<button class="icon-btn sheet-x" data-close aria-label="Stäng">${icon('close')}</button>
      <h2 class="display-s">${esc(D.warnings.title)}</h2>
      <p class="body">${esc(D.warnings.intro)}</p>
      <ul class="warn-list">${D.warnings.stop.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      <div class="card soft"><h3 class="h4">${esc(D.warnings.callTitle)}</h3><p class="body">${esc((gest() && gest().w >= 22) ? D.warnings.callLate : D.warnings.callEarly)}</p><p class="meta">${esc(D.warnings.source)}</p></div>
      <a class="btn primary" href="tel:1177">Ring 1177</a> <a class="btn" href="tel:112">Ring 112 vid akut läge</a>`);
  }
  function openCardio() {
    openSheet(`<button class="icon-btn sheet-x" data-close aria-label="Stäng">${icon('close')}</button>
      <h2 class="display-s">Lägg till aktivitet</h2>
      <form id="cForm" class="form">
        <div class="chips" id="cType">${D.cardioTypes.map((t, i) => `<button type="button" class="chip${i === 0 ? ' on' : ''}" data-v="${esc(t)}">${esc(t)}</button>`).join('')}</div>
        <label for="cMin">Minuter</label>
        <div class="stepper"><button type="button" data-d="-5">−5</button><input id="cMin" type="number" inputmode="numeric" min="5" max="240" value="30"><button type="button" data-d="5">+5</button></div>
        <label class="check together"><input type="checkbox" id="cWith"><span>Med Victor</span></label>
        <label>Hur kändes det?</label>
        <div class="chips" id="cFeel"><button type="button" class="chip on" data-v="Lagom">Kunde prata</button><button type="button" class="chip" data-v="Lätt">Lätt</button><button type="button" class="chip" data-v="Tungt">Svårt att prata</button></div>
        <button class="btn primary" type="submit">Spara</button>
      </form>`, () => {
      const pick = (id) => $(id).addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (!b) return; $(id).querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b)); });
      pick('#cType'); pick('#cFeel');
      sheet.querySelectorAll('.stepper button').forEach((b) => b.onclick = () => { const i = $('#cMin'); i.value = Math.max(5, Math.min(240, (+i.value || 0) + +b.dataset.d)); });
      $('#cForm').onsubmit = (e) => {
        e.preventDefault();
        const type = $('#cType .on').dataset.v, feel = $('#cFeel .on').dataset.v;
        S.log.push({ id: newId(), date: iso(today0()), at: new Date().toISOString(), updatedAt: Date.now(), kind: 'kondition', title: type, cardioMin: +$('#cMin').value || 0, feel, withVictor: $('#cWith').checked || undefined });
        persist(); closeSheet(); render(); checkBadges();
        if (feel === 'Tungt') toast('Nästa gång: sänk tempot så att du kan prata i hela meningar.');
      };
    });
  }
  function toast(msg, kind) {
    const t = document.createElement('div'); t.className = 'toast' + (kind ? ' ' + kind : ''); t.textContent = msg; document.body.appendChild(t);
    setTimeout(() => t.classList.add('out'), 3200); setTimeout(() => t.remove(), 3800);
  }

  /* ---------- Spelaren ---------- */
  let P = null;
  let audioCtx = null;
  function beep(freq = 880, dur = 0.12, n = 1) {
    if (!S.sound) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      for (let i = 0; i < n; i++) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.frequency.value = freq; o.type = 'sine';
        const t0 = audioCtx.currentTime + i * (dur + 0.08);
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        o.connect(g).connect(audioCtx.destination); o.start(t0); o.stop(t0 + dur + 0.02);
      }
    } catch (e) { /* ljud saknas */ }
  }
  let svVoice = null;
  function pickVoice() {
    try { const vs = speechSynthesis.getVoices(); svVoice = vs.find((v) => /sv[-_]SE/i.test(v.lang)) || vs.find((v) => /^sv/i.test(v.lang)) || null; } catch (e) { /* */ }
  }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function say(text) {
    if (!S.voice || !('speechSynthesis' in window)) return;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'sv-SE'; if (svVoice) u.voice = svVoice; u.rate = 0.98; speechSynthesis.speak(u); } catch (e) { /* */ }
  }
  let wakeLock = null;
  async function keepAwake(on) {
    try { if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; } } catch (e) { /* */ }
  }
  document.addEventListener('visibilitychange', () => { if (P && document.visibilityState === 'visible') keepAwake(true); });
  // Om appen ligger öppen över midnatt eller öppnas igen en ny dag: rita om så att dag, vecka och dagens pass stämmer
  let shownDay = iso(today0());
  const dayCheck = () => { const d = iso(today0()); if (d !== shownDay) { shownDay = d; if (!P && !document.body.classList.contains('locked')) render(); } };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') dayCheck(); });
  setInterval(dayCheck, 60000);

  function buildSteps(sessId) {
    const g = gest();
    const s = D.sessions[sessId];
    const items = sessionItems(s);
    const steps = [];
    items.forEach((it, idx) => {
      const sets = it.sets || 1;
      const sides = D.ex[it.id].sides ? 2 : 1;
      for (let k = 0; k < sets; k++) {
        for (let sd = 0; sd < sides; sd++) {
          steps.push({ type: 'work', it, ex: D.ex[it.id], set: k + 1, sets, side: sides === 2 ? (sd === 0 ? 'Höger sida' : 'Vänster sida') : null, idx });
          const last = idx === items.length - 1 && k === sets - 1 && sd === sides - 1;
          const rest = sd < sides - 1 ? Math.min(10, it.rest ?? 10) : (it.rest ?? s.rest ?? 30);
          if (!last && rest > 0) steps.push({ type: 'rest', sec: rest });
        }
      }
    });
    return { s, steps, items };
  }

  function startPlayer(sessId) {
    const b = buildSteps(sessId);
    P = { id: sessId, ...b, i: -1, t0: Date.now(), timer: null, left: 0, paused: false, fig: null };
    document.body.classList.add('playing');
    beep(660, 0.01); // lås upp ljud med trycket
    if ('speechSynthesis' in window && S.voice) { try { const u = new SpeechSynthesisUtterance(' '); u.lang = 'sv-SE'; speechSynthesis.speak(u); } catch (e) { /* */ } }
    keepAwake(true);
    view.innerHTML = `<section class="player" id="player">
      <header class="pl-top"><button class="icon-btn" id="plClose" aria-label="Avsluta">${icon('close')}</button><div class="pl-bar"><span id="plBar"></span></div><div class="pl-tr"><button class="icon-btn" id="plWarn" aria-label="Varningstecken">${icon('alert')}</button><button class="icon-btn" id="plSound" aria-label="Röst och ljud av eller på">${icon(S.voice || S.sound ? 'sound' : 'mute')}</button></div></header>
      <div class="pl-stage" id="plStage"></div>
      <div class="pl-info" id="plInfo"></div>
      <footer class="pl-ctrl"><button class="icon-btn lg" id="plPrev" aria-label="Föregående">${icon('prev')}</button><button class="btn primary round" id="plMain"></button><button class="icon-btn lg" id="plNext" aria-label="Nästa">${icon('next')}</button></footer>
    </section>`;
    $('#plClose').onclick = () => { if (P.i > 0 && !confirm('Avsluta passet? Det du gjort hittills sparas.')) return; finish(true); };
    $('#plWarn').onclick = () => { if (P.timer && !P.paused && P.steps[P.i]?.it?.sec) mainAction(); openWarnings(); };
    $('#plSound').onclick = () => { const on = !(S.voice || S.sound); S.voice = on; S.sound = on; persist(); $('#plSound').innerHTML = icon(on ? 'sound' : 'mute'); if (!on) speechSynthesis.cancel(); };
    $('#plPrev').onclick = () => gotoStep(Math.max(0, P.i - (P.steps[P.i - 1]?.type === 'rest' ? 2 : 1)));
    $('#plNext').onclick = () => gotoStep(P.i + 1);
    $('#plMain').onclick = () => mainAction();
    readyStep();
  }
  function readyStep() {
    P.i = -1;
    const first = P.steps[0];
    stage(first.ex, first.it.id);
    $('#plInfo').innerHTML = `<p class="pl-kicker">Gör dig redo</p><h2 class="display-s">${esc(first.ex.name)}</h2><p class="pl-count" id="plCount">5</p>`;
    $('#plMain').innerHTML = `${icon('play')}`; $('#plMain').setAttribute('aria-label', 'Starta nu');
    say(`Först: ${first.ex.name}`);
    countdown(5, (n) => { $('#plCount').textContent = n; if (n <= 3 && n > 0) beep(660, 0.08); }, () => gotoStep(0));
  }
  function stage(ex, id) {
    if (P.fig) P.fig.destroy();
    const el = $('#plStage'); el.innerHTML = '<div class="pl-fig"></div>';
    const pose = window.POSES[ex.pose || id];
    const g = gest();
    if (pose) P.fig = new Figure(el.firstChild, { ...pose, name: ex.name, focus: ex.focus }, { week: g.w, viewBox: '14 8 212 182', speed: animSpeed(ex) });
  }
  function countdown(sec, tick, done) {
    clearInterval(P.timer); P.left = sec; P.onTick = tick; P.onDone = done; tick(sec);
    P.timer = setInterval(() => {
      if (P.paused) return;
      P.left -= 1; tick(P.left);
      if (P.left <= 0) { clearInterval(P.timer); done(); }
    }, 1000);
  }
  function gotoStep(i) {
    clearInterval(P.timer); P.paused = false;
    if (i >= P.steps.length) return finish(false);
    P.i = i;
    const st = P.steps[i];
    $('#plBar').style.width = `${(i / P.steps.length) * 100}%`;
    if (st.type === 'work') {
      stage(st.ex, st.it.id);
      const timed = !!st.it.sec;
      $('#plInfo').innerHTML = `<p class="pl-kicker">${st.sets > 1 ? `Set ${st.set} av ${st.sets}` : 'Övning'}${st.side ? ' · ' + st.side : ''}</p>
        <h2 class="display-s">${esc(st.ex.name)}</h2>
        ${timed && st.ex.rhythm ? `<div class="pl-phase" id="plPhase" aria-live="polite"><b id="plPhaseT">Gör dig redo</b><span id="plPhaseN"></span></div>` : ''}
        ${timed ? `<p class="pl-count${st.ex.rhythm ? ' small' : ''}" id="plCount">${fmt(st.it.sec)}</p>` : `<p class="pl-reps">${st.it.reps} <span>${esc(st.ex.unit || 'gånger')}</span></p>`}
        <ol class="steps compact">${st.ex.steps.slice(0, 3).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
        ${st.ex.cue ? `<p class="cue">${esc(st.ex.cue)}</p>` : ''}
        ${st.ex.easier ? `<p class="pl-easier"><b>För tungt?</b> ${esc(st.ex.easier)}</p>` : ''}`;
      if (timed) {
        $('#plMain').innerHTML = icon('pause'); $('#plMain').setAttribute('aria-label', 'Pausa');
        if (!st.ex.rhythm) say(`${st.ex.name}. ${st.side ? st.side + '. ' : ''}${st.ex.say || st.ex.steps[0]}`);
        beep(880, 0.15);
        const rh = st.ex.rhythm;
        countdown(st.it.sec, (n) => {
          const c = $('#plCount'); if (c) c.textContent = fmt(n);
          const el = st.it.sec - n;
          if (rh) {
            rh.marks.forEach(([at, txt]) => { const k = Math.floor((el - at) / rh.period); const t = at + k * rh.period; if (k >= 0 && t > el - 1 && t <= el && n > 2) say(txt); });
            const ph = el % rh.period; let cur = null; rh.marks.forEach(([at, txt]) => { if (ph >= Math.floor(at)) cur = txt; });
            const total = Math.floor(st.it.sec / rh.period), nr = Math.min(total, Math.floor(el / rh.period) + 1);
            const pt = $('#plPhaseT'), pn = $('#plPhaseN'), pp = $('#plPhase');
            if (pt) { pt.textContent = cur || 'Vila'; pp.dataset.on = cur && !/Släpp|Vila|ut/i.test(cur) ? '1' : '0'; if (st.ex.unit === 'knip') pn.textContent = `${nr} av ${total}`; }
          }
          else if (n === Math.floor(st.it.sec / 2) && st.it.sec >= 40) say('Halvvägs');
          if (n <= 3 && n > 0) beep(660, 0.08);
        }, () => { beep(990, 0.25); gotoStep(P.i + 1); });
      } else {
        $('#plMain').innerHTML = `${icon('check')}<span>Klar</span>`; $('#plMain').classList.add('wide'); $('#plMain').setAttribute('aria-label', 'Klar');
        say(`${st.ex.name}. ${st.side ? st.side + '. ' : ''}${st.it.reps} ${st.ex.unit || 'repetitioner'}. ${st.ex.say || st.ex.steps[0]}`);
        beep(880, 0.15);
      }
      if (timed) $('#plMain').classList.remove('wide');
    } else {
      const next = P.steps.slice(i + 1).find((x) => x.type === 'work');
      stage(next.ex, next.it.id);
      if (P.fig) P.fig.pause();
      $('#plInfo').innerHTML = `<p class="pl-kicker">Vila</p><p class="pl-count" id="plCount">${st.sec}</p><p class="pl-next">Nästa: <b>${esc(next.ex.name)}</b>${next.side ? ' · ' + next.side : ''}</p>
        <div class="rest-btns"><button class="chip" id="plMore">+15 s</button></div>`;
      $('#plMain').classList.remove('wide'); $('#plMain').innerHTML = icon('next'); $('#plMain').setAttribute('aria-label', 'Hoppa över vilan');
      say(`Vila. Nästa: ${next.ex.name}`);
      $('#plMore').onclick = () => { P.left += 15; $('#plCount').textContent = fmt(P.left); };
      countdown(st.sec, (n) => { const c = $('#plCount'); if (c) c.textContent = fmt(n); if (n <= 3 && n > 0) beep(660, 0.08); }, () => gotoStep(P.i + 1));
    }
  }
  const fmt = (n) => (n >= 60 ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}` : String(Math.max(0, n)));
  function mainAction() {
    if (P.i < 0) return gotoStep(0);
    const st = P.steps[P.i];
    if (st.type === 'rest') return gotoStep(P.i + 1);
    if (st.it.sec) {
      P.paused = !P.paused;
      $('#plMain').innerHTML = icon(P.paused ? 'play' : 'pause');
      if (P.fig) P.paused ? P.fig.pause() : P.fig.play();
      return;
    }
    gotoStep(P.i + 1);
  }
  function finish(aborted) {
    clearInterval(P.timer); if (P.fig) P.fig.destroy(); keepAwake(false);
    try { speechSynthesis.cancel(); } catch (e) { /* */ }
    const min = Math.max(1, Math.round((Date.now() - P.t0) / 60000));
    const done = P.i;
    const sid = P.id, s = P.s, items = P.items;
    document.body.classList.remove('playing');
    P = null;
    if (aborted && done < 1) { render(); return; }
    const entry = { id: newId(), date: iso(today0()), at: new Date().toISOString(), updatedAt: Date.now(), kind: s.kind, session: sid, title: s.name, min, feel: 'Lagom' };
    S.log.push(entry);
    if (s.kind === 'backenbotten' || items.some((it) => D.ex[it.id]?.pelvic)) S.pf[iso(today0())] = true;
    persist();
    setTimeout(checkBadges, 1200);
    say('Bra jobbat');
    view.innerHTML = `<section class="finish">
      <div class="finish-fig"><div class="burst" aria-hidden="true"></div><div data-fig="andning"></div></div>
      <h1 class="display">${aborted ? 'Bra att du rörde på dig' : ['Klart!', 'Snyggt jobbat!', 'Där satt det!', 'Starkt gjort!'][S.log.filter((x) => x.session).length % 4]}</h1>
      <p class="lead">${esc(s.name)} · ${min} min · pass nummer ${S.log.filter((x) => x.session).length}</p>
      <form id="fForm" class="card form">
        <label>Hur kändes det?</label>
        <div class="chips" id="fFeel"><button type="button" class="chip" data-v="Lätt">Lätt</button><button type="button" class="chip on" data-v="Lagom">Lagom</button><button type="button" class="chip" data-v="Tungt">Tungt</button></div>
        <label>Kändes något fel?</label>
        <div class="chips" id="fAny"><button type="button" class="chip on" data-v="nej">Nej</button><button type="button" class="chip" data-v="ja">Ja</button></div>
        <div class="chips multi" id="fSym" hidden>${D.symptoms.filter((x) => !(D.lateOnlySymptoms.includes(x) && gest().w < 20)).map((x) => `<button type="button" class="chip" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div>
        <button class="btn primary" type="submit">Spara passet</button>
      </form>
    </section>`;
    mountFigures(view);
    $('#fFeel').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; $('#fFeel').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b)); };
    $('#fAny').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; $('#fAny').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b)); $('#fSym').hidden = b.dataset.v !== 'ja'; if ($('#fSym').hidden) $('#fSym').querySelectorAll('.on').forEach((c) => c.classList.remove('on')); };
    $('#fSym').onclick = (e) => { const b = e.target.closest('.chip'); if (b) b.classList.toggle('on'); };
    $('#fForm').onsubmit = (e) => {
      e.preventDefault();
      const feel = $('#fFeel .on').dataset.v;
      const sym = [...document.querySelectorAll('#fSym .on')].map((b) => b.dataset.v);
      entry.feel = feel; entry.note = sym.join(', '); entry.updatedAt = Date.now();
      persist();
      checkBadges();
      if (sym.some((x) => D.redSymptoms.includes(x))) { go('#/idag'); setTimeout(openWarnings, 300); return; }
      if (sym.length) toast(D.symptomAdvice);
      go('#/idag');
    };
  }

  /* ---------- Start ---------- */
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {}));
    // När en ny version har installerats: ladda om en gång, så att den syns direkt
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloaded || P) return; reloaded = true; location.reload(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {}); });
  }
  // Be webbläsaren att inte rensa datan automatiskt när lagringsutrymmet blir knappt
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* */ }
  render();
  startCloud();
  if (S.due) setTimeout(checkBadges, 800);
})();
