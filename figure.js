/* Figurmotor: en tecknad gravid kvinna i sidovy, animerad med 2-leds-IK.
   Poser anges med höftposition, bålvinkel, huvudvinkel och mål för fotleder och händer.
   Vinklar i grader, matematisk konvention (0 = höger, 90 = upp). Koordinater i SVG (y nedåt). */
(function () {
  const L = { torso: 50, neck: 15, head: 11, ua: 27, fa: 25, th: 41, sh: 40, foot: 13 };
  const W = { torso: 25, th: 16, sh: 11.5, foot: 7, ua: 9.5, fa: 8, neck: 8 };
  const rad = (d) => (d * Math.PI) / 180;
  const dir = (a) => [Math.cos(rad(a)), -Math.sin(rad(a))];
  const add = (p, v, k = 1) => [p[0] + v[0] * k, p[1] + v[1] * k];
  const lerp = (a, b, t) => a + (b - a) * t;
  const lerpP = (p, q, t) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t)];
  const lerpA = (a, b, t) => { let d = ((b - a + 540) % 360) - 180; return a + d * t; };
  const ease = (t) => 0.5 - Math.cos(Math.PI * t) / 2;

  function ik(root, target, l1, l2, s) {
    const dx = target[0] - root[0], dy = -(target[1] - root[1]);
    let d = Math.hypot(dx, dy);
    d = Math.max(Math.abs(l1 - l2) + 0.01, Math.min(l1 + l2 - 0.01, d));
    const a = (Math.atan2(dy, dx) * 180) / Math.PI;
    const c = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d);
    const al = (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
    const j = add(root, dir(a + s * al), l1);
    const e = add(root, dir(a), d);
    return [j, e];
  }

  // Gör om relativa mål till absoluta koordinater
  function resolve(p) {
    const hip = p.hip;
    const sho = add(hip, dir(p.t), L.torso);
    const r = (v, dflt) => {
      if (!v) return dflt;
      if (Array.isArray(v)) return v;
      const base = v.s ? sho : hip;
      const d = v.s || v.h;
      return [base[0] + d[0], base[1] + d[1]];
    };
    return {
      hip, t: p.t, n: p.n ?? p.t, c: p.c ?? 0, bm: p.bm || 'front', pf: p.pf, tk: !!p.tk,
      a1: r(p.a1), a2: r(p.a2 || p.a1),
      f1: p.f1 ?? 0, f2: p.f2 ?? (p.f1 ?? 0),
      h1: r(p.h1, add(sho, [ -4, 46 ])), h2: r(p.h2 || p.h1, add(sho, [ -6, 46 ])),
      kb: p.kb ?? 1, kb2: p.kb2 ?? (p.kb ?? 1), eb: p.eb ?? -1, eb2: p.eb2 ?? (p.eb ?? -1),
    };
  }

  function mix(a, b, t) {
    return {
      hip: lerpP(a.hip, b.hip, t), t: lerpA(a.t, b.t, t), n: lerpA(a.n, b.n, t), c: lerp(a.c, b.c, t), bm: a.bm, tk: a.tk, pf: a.pf === undefined ? undefined : lerp(a.pf, b.pf ?? a.pf, t),
      a1: lerpP(a.a1, b.a1, t), a2: lerpP(a.a2, b.a2, t),
      f1: lerpA(a.f1, b.f1, t), f2: lerpA(a.f2, b.f2, t),
      h1: lerpP(a.h1, b.h1, t), h2: lerpP(a.h2, b.h2, t),
      kb: t < 0.5 ? a.kb : b.kb, kb2: t < 0.5 ? a.kb2 : b.kb2,
      eb: t < 0.5 ? a.eb : b.eb, eb2: t < 0.5 ? a.eb2 : b.eb2,
    };
  }

  function solve(r) {
    const sho = add(r.hip, dir(r.t), L.torso);
    const head = add(sho, dir(r.n), L.neck + 4);
    let k1, an1, k2, an2;
    if (r.tk) {
      // Framifrån på knä: bara låren syns, underbenen är dolda bakom.
      const kp = (a) => { const dx = a[0] - r.hip[0], dy = a[1] - r.hip[1], d = Math.hypot(dx, dy) || 1; return [r.hip[0] + dx / d * L.th, r.hip[1] + dy / d * L.th]; };
      k1 = kp(r.a1); an1 = k1; k2 = kp(r.a2); an2 = k2;
    } else {
      [k1, an1] = ik(r.hip, r.a1, L.th, L.sh, r.kb);
      [k2, an2] = ik(r.hip, r.a2, L.th, L.sh, r.kb2);
    }
    const [e1, w1] = ik(sho, r.h1, L.ua, L.fa, r.eb);
    const [e2, w2] = ik(sho, r.h2, L.ua, L.fa, r.eb2);
    return {
      hip: r.hip, sho, head, t: r.t, n: r.n, c: r.c, bm: r.bm, pf: r.pf,
      k1, an1, toe1: r.tk ? an1 : add(an1, dir(r.f1), L.foot), k2, an2, toe2: r.tk ? an2 : add(an2, dir(r.f2), L.foot), tk: r.tk,
      e1, w1, e2, w2,
    };
  }

  // Magens storlek efter graviditetsvecka (0 före v. 12, sedan växande)
  function bellyR(week) {
    if (!week || week < 12) return 0;
    return Math.min(19, 4 + (week - 12) * 0.55);
  }

  const seg = (a, b, w, cls) => `<line class="${cls}" x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke-width="${w}"/>`;

  function propsSvg(props) {
    if (!props) return '';
    return props.map((p) => {
      if (p.type === 'mat') return `<rect class="prop-mat" x="${p.x ?? 30}" y="180" width="${p.w ?? 180}" height="4" rx="2"/>`;
      if (p.type === 'ball') return `<circle class="prop-ball" cx="${p.c[0]}" cy="${p.c[1]}" r="${p.r}"/><path class="prop-ball-line" d="M${p.c[0] - p.r * 0.7} ${p.c[1] - p.r * 0.2} q ${p.r * 0.7} ${p.r * 0.5} ${p.r * 1.4} 0" fill="none"/>`;
      if (p.type === 'wall') return `<rect class="prop-wall" x="${p.x}" y="10" width="8" height="172"/>`;
      if (p.type === 'chair') {
        const x = p.x, s = p.y ?? 140;
        return `<g class="prop-chair"><rect x="${x}" y="${s}" width="${p.w ?? 34}" height="5" rx="2"/><rect x="${p.back === 'right' ? x + (p.w ?? 34) - 5 : x}" y="${s - 42}" width="5" height="46" rx="2"/><rect x="${x + 2}" y="${s + 4}" width="4" height="${180 - s - 4}"/><rect x="${x + (p.w ?? 34) - 6}" y="${s + 4}" width="4" height="${180 - s - 4}"/></g>`;
      }
      if (p.type === 'pillow') return `<rect class="prop-pillow" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="${p.h / 2}"/>`;
      if (p.type === 'bench') return `<g class="prop-chair"><rect x="${p.x}" y="${p.y}" width="${p.w}" height="10" rx="3"/><rect x="${p.x + 3}" y="${p.y + 9}" width="5" height="${172 - p.y}"/><rect x="${p.x + p.w - 8}" y="${p.y + 9}" width="5" height="${172 - p.y}"/></g>`;
      return '';
    }).join('');
  }

  // Hårslingan hänger med tyngdkraften från bakhuvudet, ner över ryggen
  function hairLock(s) {
    const hf = s.n - 90;
    const b = dir(hf + 180);
    const st = add(add(s.head, b, 6), dir(s.n), 2);
    let dx = 0.45 * b[0], dy = 0.85 + 0.45 * b[1];
    const m = Math.hypot(dx, dy) || 1; dx /= m; dy /= m;
    const len = 37;
    let end = [st[0] + dx * len, st[1] + dy * len];
    if (end[1] > 177) end = [end[0] + (end[1] - 177) * (b[0] >= 0 ? 0.6 : -0.6), 177];
    const mid = add([st[0] + dx * len * 0.5, st[1] + dy * len * 0.5], b, 4);
    const d = `M${st[0].toFixed(1)} ${st[1].toFixed(1)} Q ${mid[0].toFixed(1)} ${mid[1].toFixed(1)} ${end[0].toFixed(1)} ${end[1].toFixed(1)}`;
    return `<path class="hair-lock" d="${d}" stroke-width="13" fill="none"/><path class="hair-lock deep" d="${d}" stroke-width="6" fill="none" transform="translate(${(b[0] * 2).toFixed(1)} ${(b[1] * 2).toFixed(1)})"/>`;
  }

  function figureSvg(s, opts) {
    const week = opts.week || 0;
    const br = bellyR(week);
    const front = s.t - 90;
    const focus = opts.focus || [];
    let out = '';
    // bortre arm och ben
    out += `<g class="far">`;
    out += seg(s.hip, s.k2, W.th, 'limb') + (s.tk ? '' : seg(s.k2, s.an2, W.sh, 'limb') + seg(s.an2, s.toe2, W.foot, 'limb'));
    out += seg(s.sho, s.e2, W.ua, 'limb') + seg(s.e2, s.w2, W.fa, 'limb');
    out += `<circle class="limb-fill" cx="${s.w2[0]}" cy="${s.w2[1]}" r="4.6"/>`;
    out += hairLock(s);
    out += `</g>`;
    // bål
    const hipW = add(s.hip, dir(s.t), 4);
    out += `<g class="near">`;
    const shoW = add(s.sho, dir(s.t), -3);
    const mid = add(lerpP(hipW, shoW, 0.5), dir(front), -(s.c || 0));
    out += `<path class="torso" d="M${hipW[0].toFixed(1)} ${hipW[1].toFixed(1)} Q ${mid[0].toFixed(1)} ${mid[1].toFixed(1)} ${shoW[0].toFixed(1)} ${shoW[1].toFixed(1)}" stroke-width="${W.torso}" fill="none"/>`;
    // bröst och mage
    if (s.bm !== 'center') {
      const bust = add(add(add(s.hip, dir(s.t), L.torso * 0.72), dir(front), 8.5), dir(front), -(s.c || 0) * 0.4);
      out += `<circle class="torso-fill" cx="${bust[0]}" cy="${bust[1]}" r="6.5"/>`;
    }
    if (br > 0) {
      const bc = s.bm === 'center' ? add(s.hip, dir(s.t), L.torso * 0.36) : add(add(add(s.hip, dir(s.t), L.torso * 0.36), dir(front), 6 + br * 0.55), dir(front), -(s.c || 0) * 0.5);
      out += `<circle class="belly" cx="${bc[0].toFixed(1)}" cy="${bc[1].toFixed(1)}" r="${br.toFixed(1)}"/>`;
    }
    // hals och huvud
    out += seg(s.sho, add(s.sho, dir(s.n), L.neck), W.neck, 'torso');
    const hf = s.n - 90;
    // långt blont hår utan lugg: hårcirkel bakom ansiktet ger en hårkant upptill och bak
    const hc = add(add(s.head, dir(hf), -1.9), dir(s.n), 1.3);
    out += `<circle class="hair" cx="${hc[0].toFixed(1)}" cy="${hc[1].toFixed(1)}" r="12.2"/>`;
    const face = add(add(s.head, dir(hf), 1.4), dir(s.n), -0.7);
    const nose = add(s.head, dir(hf), 10.8);
    out += `<circle class="head" cx="${nose[0].toFixed(1)}" cy="${nose[1].toFixed(1)}" r="2.5"/>`;
    out += `<circle class="head" cx="${face[0].toFixed(1)}" cy="${face[1].toFixed(1)}" r="10.3"/>`;
    // närmre ben
    out += seg(s.hip, s.k1, W.th, 'limb') + (s.tk ? '' : seg(s.k1, s.an1, W.sh, 'limb') + seg(s.an1, s.toe1, W.foot, 'limb'));
    // fokusmuskler
    if (focus.includes('ben')) out += seg(s.hip, s.k1, W.th - 6, 'focus');
    if (focus.includes('sate')) out += `<circle class="focus-fill" cx="${add(s.hip, dir(front), -7)[0]}" cy="${add(s.hip, dir(front), -7)[1]}" r="6"/>`;
    if (focus.includes('vad')) out += seg(s.k1, s.an1, W.sh - 5, 'focus');
    if (focus.includes('rygg')) out += seg(add(s.hip, dir(s.t), 6), add(s.sho, dir(s.t), -6), 5, 'focus focus-back').replace('<line', `<line transform="translate(${dir(front)[0] * -8} ${dir(front)[1] * -8})"`);
    if (focus.includes('bal')) out += seg(add(s.hip, dir(s.t), 4), add(s.hip, dir(s.t), 30), 6, 'focus').replace('<line', `<line transform="translate(${dir(front)[0] * (6 + br * 0.3)} ${dir(front)[1] * (6 + br * 0.3)})"`);
    // bäckenbotten: en båge under bäckenet som lyfts vid knip och sjunker vid avslappning
    if (s.pf !== undefined) {
      const cx = s.hip[0] + 2, cy = s.hip[1] + 7;
      const sag = 7 - s.pf * 9;
      out += `<circle class="pf-zone" cx="${cx}" cy="${cy - 2}" r="17"/>`;
      out += `<path class="pf-arc" d="M${cx - 13} ${cy - 3} Q ${cx} ${(cy + sag).toFixed(1)} ${cx + 13} ${cy - 3}" fill="none"/>`;
      if (s.pf > 0.25) out += `<path class="pf-arrow" d="M${cx} ${(cy + sag - 4).toFixed(1)} l0 -8 m-4 4 l4 -4 l4 4" fill="none" opacity="${Math.min(1, (s.pf - 0.25) * 2).toFixed(2)}"/>`;
      if (s.pf < -0.2) out += `<path class="pf-arrow soft" d="M${cx} ${(cy + sag + 3).toFixed(1)} l0 7 m-4 -4 l4 4 l4 -4" fill="none" opacity="${Math.min(1, (-s.pf - 0.2) * 2).toFixed(2)}"/>`;
    }
    // närmre arm
    out += seg(s.sho, s.e1, W.ua, 'limb') + seg(s.e1, s.w1, W.fa, 'limb');
    if (focus.includes('arm')) out += seg(s.sho, s.e1, W.ua - 5, 'focus');
    out += `<circle class="limb-fill" cx="${s.w1[0]}" cy="${s.w1[1]}" r="4.6"/>`;
    if (opts.weight) out += `<rect class="prop-weight" x="${s.w1[0] - 7}" y="${s.w1[1] - 4}" width="14" height="8" rx="3"/>`;
    out += `</g>`;
    return out;
  }

  class Figure {
    constructor(el, ex, opts = {}) {
      this.el = el; this.ex = ex; this.opts = opts; this.t0 = null; this.raf = null; this.paused = true; this.offset = 0;
      this.frames = ex.anim.map((k) => ({ ...k, r: resolve(k.p) }));
      this.total = this.frames.reduce((s, k) => s + (k.go ?? 1.2) + (k.hold ?? 0.4), 0);
      el.innerHTML = `<svg viewBox="${opts.viewBox || '0 0 240 200'}" class="fig" role="img" aria-label="${ex.name}"><g class="props">${propsSvg(ex.props)}</g><line class="floor" x1="0" y1="181" x2="240" y2="181"/><g class="body"></g></svg>`;
      this.body = el.querySelector('.body');
      this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (opts.still) { const fr = this.frames[Math.min(ex.thumb ?? 1, this.frames.length - 1)]; this.body.innerHTML = figureSvg(solve(fr.r), { week: opts.week, focus: ex.focus, weight: ex.weight }); return; }
      this.draw(0);
      this.play();
    }
    at(time) {
      const fr = this.frames;
      if (fr.length === 1) return fr[0].r;
      let t = time % this.total;
      for (let i = 0; i < fr.length; i++) {
        const k = fr[i], next = fr[(i + 1) % fr.length];
        const hold = k.hold ?? 0.4, go = next.go ?? 1.2;
        if (t < hold) return k.r;
        t -= hold;
        if (t < go) return mix(k.r, next.r, ease(t / go));
        t -= go;
      }
      return fr[0].r;
    }
    draw(time) {
      const s = solve(this.at(time));
      this.body.innerHTML = figureSvg(s, { week: this.opts.week, focus: this.ex.focus, weight: this.ex.weight });
    }
    play() {
      if (this.reduced) { this.draw(this.opts.stillAt ?? 0); return; }
      this.paused = false;
      const step = (ts) => {
        if (this.paused) return;
        if (this.t0 === null) this.t0 = ts - ((this.offset || 0) / (this.opts.speed || 1)) * 1000;
        this.draw(((ts - this.t0) / 1000) * (this.opts.speed || 1));
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }
    pause() { if (this.paused) return; this.paused = true; cancelAnimationFrame(this.raf); if (this.t0 !== null) this.offset = (performance.now() - this.t0) / 1000 * (this.opts.speed || 1); this.t0 = null; }
    destroy() { this.pause(); }
  }

  window.Figure = Figure;
  window.FigureUtil = { resolve, solve, figureSvg, propsSvg, bellyR };
})();
