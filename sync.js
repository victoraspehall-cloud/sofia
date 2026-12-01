/* Molnsynk för Sofias träningsapp: Firebase Auth (e-post och lösenord) + Firestore i EU.
   All data krypteras i telefonen innan den skickas. Nyckeln (datanyckeln) är slumpad och låses
   med en nyckel som räknas fram ur Sofias lösenord. I molnet finns bara krypterad text.
   Laddas med import() först när det behövs, så att appen alltid startar även utan nät. */
const V = '10.14.1';
const FB = `https://www.gstatic.com/firebasejs/${V}`;

let fb = null, app, auth, db, user = null, dek = null, kid = null, cb = {}, busy = null, again = false;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ---------- Nyckelförvaring i telefonen (IndexedDB, icke-exporterbar nyckel) ---------- */
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open('bara-keys', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function keyGet(id) { try { const d = await idb(); return await new Promise((res) => { const q = d.transaction('k').objectStore('k').get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); } catch (e) { return null; } }
async function keyPut(id, k) { try { const d = await idb(); await new Promise((res) => { const t = d.transaction('k', 'readwrite'); t.objectStore('k').put(k, id); t.oncomplete = res; t.onerror = res; }); } catch (e) { /* bara i minnet */ } }
async function keyDel(id) { try { const d = await idb(); await new Promise((res) => { const t = d.transaction('k', 'readwrite'); t.objectStore('k').delete(id); t.oncomplete = res; t.onerror = res; }); } catch (e) { /* */ } }

/* ---------- Kryptering ---------- */
async function kek(password, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function wrapDek(rawDek, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await kek(password, salt);
  const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, rawDek);
  return { salt: b64(salt), iv: b64(iv), wrapped: b64(wrapped), v: 1, kid: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) };
}
async function unwrapDek(meta, password) {
  const k = await kek(password, unb64(meta.salt));
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(meta.iv) }, k, unb64(meta.wrapped));
}
async function importDek(raw) { return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); }
async function seal(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dek, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(ct), v: 1 };
}
async function open(doc) { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(doc.iv) }, dek, unb64(doc.ct)))); }

/* ---------- Firebase ---------- */
async function load() {
  if (fb) return fb;
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000));
  const [a, au, fs] = await Promise.race([Promise.all([import(`${FB}/firebase-app.js`), import(`${FB}/firebase-auth.js`), import(`${FB}/firebase-firestore.js`)]), timeout]);
  fb = { ...a, ...au, ...fs };
  app = fb.initializeApp(window.BARA_FIREBASE);
  auth = fb.getAuth(app);
  await fb.setPersistence(auth, fb.indexedDBLocalPersistence).catch(() => {});
  db = fb.getFirestore(app);
  return fb;
}
const metaRef = () => fb.doc(db, 'users', user.uid);
const stateRef = () => fb.doc(db, 'users', user.uid, 'data', 'state');

function status(s, extra) { if (cb.onStatus) cb.onStatus(s, extra || {}); }
const svError = (e) => {
  const c = (e && e.code) || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Fel e-post eller lösenord.';
  if (c.includes('email-already-in-use')) return 'Det finns redan ett konto med den e-postadressen. Logga in i stället.';
  if (c.includes('weak-password')) return 'Lösenordet måste vara minst 8 tecken.';
  if (c.includes('invalid-email')) return 'E-postadressen ser inte rätt ut.';
  if (c.includes('too-many-requests')) return 'För många försök. Vänta en stund och försök igen.';
  if (c.includes('network')) return 'Ingen kontakt med nätet. Försök igen när du har täckning.';
  if (c.includes('operation-not-allowed') || c.includes('admin-restricted')) return 'Det går inte att skapa fler konton i appen.';
  return 'Något gick fel. Försök igen.';
};

/* ---------- Publika funktioner ---------- */
export async function init(callbacks) {
  cb = callbacks;
  if (!window.BARA_FIREBASE || !window.BARA_FIREBASE.apiKey) { status('off'); return; }
  try { await load(); } catch (e) { status('offline'); return; }
  fb.onAuthStateChanged(auth, async (u) => {
    user = u;
    if (!u) { dek = null; status('signedOut'); return; }
    dek = await keyGet('dek-' + u.uid); kid = await keyGet('kid-' + u.uid);
    if (!dek) { status('needPassword', { email: u.email }); return; }
    status('signedIn', { email: u.email, uid: u.uid });
    sync();
  });
}

export async function signUp(email, password) {
  try { await load(); } catch (e) { throw new Error('Ingen kontakt med nätet. Försök igen när du har täckning.'); }
  if (password.length < 8) throw new Error('Lösenordet måste vara minst 8 tecken.');
  try {
    const c = await fb.createUserWithEmailAndPassword(auth, email, password);
    user = c.user;
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const meta = await wrapDek(raw.buffer, password); kid = meta.kid;
    await fb.setDoc(metaRef(), meta);
    dek = await importDek(raw.buffer); raw.fill(0);
    await keyPut('dek-' + user.uid, dek); await keyPut('kid-' + user.uid, kid);
    status('signedIn', { email: user.email, uid: user.uid });
    await sync();
    return user.uid;
  } catch (e) { throw new Error(e.message && !e.code ? e.message : svError(e)); }
}

export async function signIn(email, password) {
  try { await load(); } catch (e) { throw new Error('Ingen kontakt med nätet. Försök igen när du har täckning.'); }
  try {
    const c = await fb.signInWithEmailAndPassword(auth, email, password);
    user = c.user;
    await unlock(password);
    return user.uid;
  } catch (e) { throw new Error(e.message && !e.code ? e.message : svError(e)); }
}

/* Låser upp synken med lösenordet (ny telefon, eller om nyckeln försvunnit ur telefonen) */
export async function unlock(password) {
  const snap = await fb.getDoc(metaRef());
  if (!snap.exists()) {
    // inget nyckelregister i molnet: skapa ett nytt
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const meta = await wrapDek(raw.buffer, password); kid = meta.kid;
    await fb.setDoc(metaRef(), meta);
    dek = await importDek(raw.buffer); raw.fill(0);
  } else {
    let raw = null;
    try { raw = await unwrapDek(snap.data(), password); } catch (e) { raw = null; }
    if (raw) { dek = await importDek(raw); kid = snap.data().kid || null; }
    else {
      // Lösenordet har bytts via e-post. Finns den gamla nyckeln kvar i telefonen: hämta och slå ihop med den,
      // byt sedan till en ny nyckel som låses med det nya lösenordet. Inget går förlorat.
      const local = await keyGet('dek-' + user.uid);
      if (!local) throw new Error('LOCKED');
      dek = local;
      const synced = await sync();
      if (!synced) throw new Error('Det gick inte att hämta datan från molnet just nu. Försök igen när du har bra täckning, så försvinner inget.');
      await resetCloud(password);
      return;
    }
  }
  await keyPut('dek-' + user.uid, dek); await keyPut('kid-' + user.uid, kid);
  status('signedIn', { email: user.email, uid: user.uid });
  await sync();
}

/* Om molnkopian är låst med ett gammalt lösenord och telefonen saknar nyckeln: börja om i molnet med datan i telefonen */
export async function resetCloud(password) {
  // Inget raderas: den gamla krypterade kopian och dess nyckelregister arkiveras, så att historiken
  // går att öppna igen om det gamla lösenordet kommer tillbaka. Sedan startas en ny nyckel med telefonens data.
  const oldMeta = await fb.getDoc(metaRef());
  const oldState = await fb.getDoc(stateRef());
  if (oldMeta.exists()) {
    await fb.setDoc(fb.doc(fb.collection(db, 'users', user.uid, 'archive')), { meta: oldMeta.data(), state: oldState.exists() ? oldState.data() : null, at: fb.serverTimestamp() });
  }
  const prevKey = await keyGet('dek-' + user.uid), prevKid = await keyGet('kid-' + user.uid);
  if (prevKey) await keyPut('dek-old-' + (prevKid || Date.now()), prevKey);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const meta = await wrapDek(raw.buffer, password); kid = meta.kid;
  await fb.setDoc(metaRef(), meta);
  dek = await importDek(raw.buffer); raw.fill(0);
  await keyPut('dek-' + user.uid, dek); await keyPut('kid-' + user.uid, kid);
  await fb.deleteDoc(stateRef()).catch(() => {});
  status('signedIn', { email: user.email, uid: user.uid });
  await sync();
}

export async function sendReset(email) { try { await load(); } catch (e) { throw new Error('Ingen kontakt med nätet. Försök igen när du har täckning.'); } try { await fb.sendPasswordResetEmail(auth, email); } catch (e) { throw new Error(svError(e)); } }

export async function signOut() { if (!auth) return; const uid = user && user.uid; await fb.signOut(auth); if (uid) await keyDel('dek-' + uid); dek = null; status('signedOut'); }

/* Hämta, slå ihop och skriv tillbaka i en transaktion, så att två telefoner aldrig skriver över varandra */
export async function sync() {
  if (!user || !dek) return;
  if (busy) { again = true; return busy; }
  let ok = false;
  busy = (async () => {
    status('syncing', { email: user.email });
    try {
      const M = window.BaraMerge;
      const merged = await fb.runTransaction(db, async (tx) => {
        const snap = await tx.get(stateRef());
        const remote = snap.exists() ? await open(snap.data()) : null;
        const out = M.merge(cb.getState(), remote);
        const sealed = await seal(M.pickSynced(out));
        tx.set(stateRef(), { ...sealed, updatedAt: fb.serverTimestamp() });
        tx.set(fb.doc(fb.collection(db, 'users', user.uid, 'versions')), { ...sealed, kid: kid || null, at: fb.serverTimestamp() });
        return out;
      });
      cb.setState(merged);
      ok = true;
      pruneVersions().catch(() => {});
      status('signedIn', { email: user.email, uid: user.uid, last: new Date() });
    } catch (e) {
      status('error', { email: user && user.email, message: (e && e.code && e.code.includes('unavailable')) ? 'Ingen kontakt med nätet, synkar när du har täckning.' : 'Synken misslyckades, försöker igen nästa gång.' });
    } finally { busy = null; if (again) { again = false; sync(); } }
    return ok;
  })();
  return busy;
}

/* Behåll de tio senaste versionerna */
async function pruneVersions() {
  const q = fb.query(fb.collection(db, 'users', user.uid, 'versions'), fb.orderBy('at', 'desc'));
  const snap = await fb.getDocs(q);
  const old = snap.docs.filter((d) => (d.data().kid || null) === (kid || null)).slice(10);
  await Promise.all(old.map((d) => fb.deleteDoc(d.ref)));
}

/* Bara för test: kryptering utan Firebase */
export const _test = { wrapDek, unwrapDek, importDek, seal, open, setDek: (k) => { dek = k; } };
