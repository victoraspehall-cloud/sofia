/* Slår ihop två versioner av appens data utan att något försvinner.
   Poster: union på id, senast ändrade vinner, borttagna poster sparas som gravstenar.
   Inställningar: den som ändrades senast vinner (tidsstämplar i _ts).
   Bara det som ska följa med mellan telefoner synkas; röst, ljud och dagens incheckning stannar lokalt. */
(function (root) {
  const SYNCED = ['due', 'level', 'contra', 'contraItems', 'contraOk', 'contraChecked', 'paused'];
  const LOCAL = ['voice', 'sound', 'checkin', 'lastBackup', 'weekCardSeen'];

  function pickSynced(s) {
    const out = { log: s.log || [], pf: s.pf || {}, deleted: s.deleted || {}, badges: s.badges || [], quizBest: s.quizBest, _ts: s._ts || {} };
    SYNCED.forEach((k) => { if (s[k] !== undefined) out[k] = s[k]; });
    return out;
  }

  function stamp(e) { return e.updatedAt || (e.at ? Date.parse(e.at) : 0) || 0; }

  function merge(local, remote) {
    if (!remote) return Object.assign({}, local);
    const out = Object.assign({}, local);
    const lt = local._ts || {}, rt = remote._ts || {};
    out._ts = Object.assign({}, lt);
    SYNCED.forEach((k) => {
      if ((rt[k] || 0) > (lt[k] || 0)) { out[k] = remote[k]; out._ts[k] = rt[k]; }
      else if (local[k] === undefined && remote[k] !== undefined) { out[k] = remote[k]; out._ts[k] = rt[k] || 0; }
    });
    // gravstenar: behåll den senaste tidpunkten per id
    const del = Object.assign({}, remote.deleted || {});
    Object.entries(local.deleted || {}).forEach(([id, t]) => { del[id] = Math.max(t, del[id] || 0); });
    out.deleted = del;
    // poster: union, den senast ändrade vinner, borttagna filtreras bort
    const byId = new Map();
    [...(remote.log || []), ...(local.log || [])].forEach((e) => {
      const cur = byId.get(e.id);
      if (!cur || stamp(e) >= stamp(cur)) byId.set(e.id, e);
    });
    out.log = [...byId.values()].filter((e) => !(del[e.id] && del[e.id] >= stamp(e))).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : stamp(a) - stamp(b)));
    out.pf = Object.assign({}, remote.pf || {}, local.pf || {});
    out.badges = [...new Set([...(remote.badges || []), ...(local.badges || [])])];
    const q = [local.quizBest, remote.quizBest].filter((x) => typeof x === 'number');
    if (q.length) out.quizBest = Math.max(...q);
    return out;
  }

  const api = { merge, pickSynced, SYNCED, LOCAL };
  if (typeof module !== 'undefined') module.exports = api; else root.BaraMerge = api;
})(typeof window !== 'undefined' ? window : globalThis);
