// Vinyl Room: the moving half of the scene.
// The still light was rendered ahead of time (bake.html). Here we mix those lights, put the current
// cover on the sleeve, spin the record, move the tonearm, and write the lyrics on the wall.
import { COMMON, RECORD, ARM, LYRICS, SHELF, PANEL, BUTTONS, KNOB, CAM, TX, TY, SHIFT, project } from './scene.js';
import { findLyrics, fullLength } from './lyrics.js';
import { drawFallbackCover, readCover, palette, drawLabel, drawBack } from './cover.js';
import { demoNow, demoDo } from './demo.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const canvas = document.getElementById('room');
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---------------------------------------------------------------- shader
const VS = `#version 300 es
void main(){ gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); }`;

const FS = `#version 300 es
precision highp float; precision highp int;
${COMMON}
out vec4 outColor;
uniform sampler2D uLamp, uGlow, uWin, uMask, uArtA, uArtB, uLabel, uText, uShelf, uBack, uBare;
uniform vec3 uScale;                 // stored brightness range of each plate
uniform vec2 uRes, uCropS, uCropO;   // canvas size, and canvas -> plate mapping
uniform vec3 uLampC, uGlowC, uWinC;
uniform float uArtMix, uSpin, uTime, uTextOn, uSteam;
uniform vec3 uArm;                   // angle, lift, unused
uniform vec4 uLyr;                   // wall rectangle x, y, w, h
uniform vec4 uShelfR;                // x, y, size, pitch
uniform float uSlots[5];
uniform vec3 uBtn[5];                // x, radius, heat (0 rest, 1 pointed at, 2 pressed)
uniform vec2 uKnob;                  // volume 0..1 (below 0: none to show), heat
uniform float uPause;                // 0 shows play, 1 shows pause
uniform vec3 uSlvC, uSlvX, uSlvU;    // the sleeve as it is held now: centre, right, up
uniform vec4 uSlvP;                  // 1 while it is off its stand, how far it is out, shine, where the shine is
uniform vec4 uBareR;                 // the part of the plate that uBare covers
const float COVER = 6.0;             // how brightly the cover is lit

float h11(float p) { p = fract(p * .1031); p *= p + 33.33; return fract(p * (p + p)); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3. - 2. * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
vec3 dec(vec3 v, float s) { return pow(v, vec3(2.2)) * s; }

// the lit room at a plate position, blurred by lod
vec3 room(vec2 u, float lod) {
  return dec(textureLod(uLamp, u, lod).rgb, uScale.x) * uLampC + dec(textureLod(uGlow, u, lod).rgb, uScale.y) * uGlowC + dec(textureLod(uWin, u, lod).rgb, uScale.z) * uWinC;
}
// what a mirror-ish surface at p sees in direction r: mostly the wall behind the turntable
vec3 seen(vec3 p, vec3 r, float lod) {
  if (r.z > -.02) return uLampC * vec3(.05, .032, .018);
  vec3 w = p + r * (-p.z / r.z); vec2 u = toPlate(w); vec2 e = smoothstep(vec2(-.15), vec2(.05), u) * smoothstep(vec2(1.15), vec2(.95), u);
  return room(clamp(u, .01, .99), lod) * e.x * e.y;
}

// ---- tonearm
vec3 armEnd, armX, armS, armU;
void armSetup() {
  armEnd = ARM_P + vec3(cos(uArm.x) * ARM_L, -.75 + uArm.y, sin(uArm.x) * ARM_L);
  armX = normalize(armEnd - ARM_P); armS = normalize(cross(armX, vec3(0., 1., 0.))); armU = cross(armS, armX);
}
float seg(vec3 p, vec3 a, vec3 b) { vec3 q = p - a, d = b - a; return length(q - d * clamp(dot(q, d) / dot(d, d), 0., 1.)); }
vec2 arm(vec3 p) {
  vec3 q = p - ARM_P; vec3 l = vec3(dot(q, armX), dot(q, armU), dot(q, armS));
  float tube = seg(l, vec3(-2., 0., 0.), vec3(ARM_L - 1.4, 0., 0.)) - .34;
  vec2 d = vec2(tube, 0.);
  float w = max(length(l.yz) - 1.35, abs(l.x + 4.4) - 1.5); w = min(max(w + .2, 0.), 9.) + min(w + .2, 0.) - .2; if (w < d.x) d = vec2(w, 1.);
  float g = max(length(l.yz) - 1.0, abs(l.x) - .9); if (g < d.x) d = vec2(g, 1.);
  vec3 h = l - vec3(ARM_L - .2, 0., 0.); float hs = sdBox(h, vec3(1.9, .16, .82), .12); if (hs < d.x) d = vec2(hs, 1.);
  float ct = sdBox(h - vec3(.35, -.52, 0.), vec3(1.05, .42, .52), .1); if (ct < d.x) d = vec2(ct, 2.);
  float lf = seg(h, vec3(1.2, .02, .7), vec3(1.7, .35, 2.)) - .09; if (lf < d.x) d = vec2(lf, 0.);
  return d;
}

// ---- icons printed on the buttons, as distances in cm
float tri(vec2 p, float base, float tip, float h) { return max(base - p.x, dot(vec2(p.x - tip, abs(p.y)), normalize(vec2(h, tip - base)))); }
float bar(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, q.y), 0.); }
float icon(int i, vec2 p) {
  if (i == 1) return mix(tri(p, -.48, .76, .72), min(bar(p - vec2(.33, 0.), vec2(.15, .64)), bar(p + vec2(.33, 0.), vec2(.15, .64))), uPause);
  if (i == 0) p.x = -p.x;
  if (i < 3) return min(tri(p, -.56, .36, .53), bar(p - vec2(.48, 0.), vec2(.09, .52)));
  float d = bar(p, vec2(.44, .085)); return i == 4 ? min(d, bar(p, vec2(.085, .44))) : d;
}
// a point on the plane a height h out of the front of the turntable, from the middle of a control
vec2 front(vec3 rd, float x, float h) { return (CAM + rd * (CAM.z - 45. - h)).xy - vec2(x, 4.9); }
vec3 tone(vec3 x) { x *= 1.42; x = mix(vec3(dot(x, vec3(.3, .59, .11))), x, 1.04); x = pow(max(x, 0.), vec3(1.13)); return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }

void main() {
  vec2 cv = gl_FragCoord.xy / uRes, u = cv * uCropS + uCropO;
  vec3 rd = camRay(u); float px = 2. * TX * uCropS.x / uRes.x;      // cm per pixel per cm of distance
  bool panel = false; { vec2 f = front(rd, 3., 0.); panel = abs(f.x) < 21.8 && abs(f.y) < 3.4; }
  if (panel) for (int i = 0; i < 5; i++) {                           // a pressed cap sinks into its ring
    float down = max(uBtn[i].z - 1., 0.); if (down > 0.) u.y -= down * .0026 * step(length(front(rd, uBtn[i].x, ctl(uBtn[i].x).z)), uBtn[i].y);
  }
  vec4 mask = texture(uMask, u);
  vec3 lampL = dec(texture(uLamp, u).rgb, uScale.x) * uLampC;
  vec3 rest = dec(texture(uGlow, u).rgb, uScale.y) * uGlowC + dec(texture(uWin, u).rgb, uScale.z) * uWinC;
  armSetup();

  // tonearm shadow from the lamp, on the record or the deck
  float tr = (REC.y - CAM.y) / rd.y; vec3 R = CAM + rd * tr; vec2 rp = R.xz - REC.xz; float rr = length(rp);
  float td = (9.05 - CAM.y) / rd.y; vec3 D = CAM + rd * td;
  bool onDeck = mask.g < .5 && D.x > -18.8 && D.x < 24.8 && D.z > 11.2 && D.z < 44.8 && length(D.xz - REC.xz) > 15.4;
  if (mask.g > .01 || onDeck) {
    vec3 P = mask.g > .01 ? R : D, ld = LAMP - P; float hgt = 12.9 + uArm.y * .6 - P.y, k = hgt / ld.y; vec3 S = P + ld * k;     // where the light ray crosses arm height
    vec2 a = ARM_P.xz, b = armEnd.xz, q = S.xz - a, e = b - a; float s = clamp(dot(q, e) / dot(e, e), 0., 1.); float d = length(q - e * s);
    float wdt = mix(.4, 1.0, smoothstep(.86, .93, s)), soft = .25 + k * LAMP_R * .85;
    lampL *= 1. - .62 * (1. - smoothstep(wdt - soft * .5, wdt + soft, d)) * min(1., wdt * 2.2 / soft + .35);
  }
  vec3 col = lampL + rest;

  // ---- where this pixel meets the sleeve, and the wall behind it once it is picked up
  vec3 sN = cross(uSlvX, uSlvU); float sd = dot(sN, rd) < 0. ? 1. : -1.; vec3 sP = CAM + rd * (dot(uSlvC + sN * .16 * sd - CAM, sN) / dot(rd, sN)) - uSlvC;
  vec2 sq = vec2(dot(sP, uSlvX) * sd, -dot(sP, uSlvU)) / (2. * SLV_H) + .5, sdx = dFdx(sq), sdy = dFdy(sq); float sa = mask.r, stand = 1.;
  if (uSlvP.x > .5) {
    vec2 fw = max(abs(sdx) + abs(sdy), 1e-5), e = clamp(min(sq, 1. - sq) / fw + .5, 0., 1.);
    vec3 p0 = CAM + rd * (dot(SLV_O + SLV_N * .16 - CAM, SLV_N) / dot(rd, SLV_N)) - SLV_O; vec2 q0 = vec2(p0.x / (2. * SLV_H) + .5, 1. - dot(p0, SLV_U) / (2. * SLV_H));
    if (q0.y > .9 && q0.y < 1.12 && q0.x > .13 && q0.x < .87) stand = mask.r;
    sa = abs(sq.x - .5) < .8 && abs(sq.y - .5) < .8 ? e.x * e.y * stand : 0.;
    vec2 b = (u - uBareR.xy) / max(uBareR.zw, vec2(1e-4));
    if (b.x > 0. && b.x < 1. && b.y > 0. && b.y < 1.) {
      float w = 4.5 / float(textureSize(uBare, 0).x); vec2 t = vec2(clamp(b.x, w, 1. - w) / 3., 1. - b.y);
      vec3 bl = dec(textureLod(uBare, t, 0.).rgb, uScale.x) * uLampC + dec(textureLod(uBare, t + vec2(1. / 3., 0.), 0.).rgb, uScale.y) * uGlowC + dec(textureLod(uBare, t + vec2(2. / 3., 0.), 0.).rgb, uScale.z) * uWinC;
      float away = length(max(abs(sq - vec2(.5, .47)) - .5, 0.)); bl *= 1. - .45 * smoothstep(.20, .0, away);                      // its shadow goes along with it
      col = mix(col, bl, max(smoothstep(0., .02, mask.r), uSlvP.y) * smoothstep(1., .93, b.x) * smoothstep(0., .05, b.y) * smoothstep(1., .93, b.y));
    }
  }

  // ---- wall: lyrics as warm light, then the shelf of finished records
  if (mask.b > .003) {
    vec2 w = (CAM + rd * (CAM.z / 1.)).xy;
    vec2 t = (w - uLyr.xy) / uLyr.zw;
    if (uTextOn > .001 && all(greaterThan(t, vec2(0.))) && all(lessThan(t, vec2(1.)))) {
      vec4 s = texture(uText, vec2(t.x, 1. - t.y)); float halo = textureLod(uText, vec2(t.x, 1. - t.y), 4.5).a;
      vec3 smooth_ = room(u, 3.5); float grain = clamp(dot(col, vec3(1.)) / max(dot(smooth_, vec3(1.)), 1e-3), .75, 1.25);
      vec3 ink = (vec3(1., .80, .57) * .92 + smooth_ * .35) * grain;
      col *= 1. - .30 * smoothstep(.0, .5, halo) * smoothstep(.15, .6, dot(smooth_, vec3(.333))) * uTextOn * mask.b; col = mix(col, max(ink, col * 1.6), s.a * uTextOn * mask.b);
      col += vec3(1., .62, .33) * halo * .035 * uTextOn * mask.b;
    }
  }
  float zS = 1.1; vec3 W = CAM + rd * (CAM.z - zS);
  if (W.x > uShelfR.x - 4. && W.x < uShelfR.x + uShelfR.w * 5. + 4. && W.y > uShelfR.y - .5 && W.y < uShelfR.y + uShelfR.z + 5.) {
    vec3 base = room(u, 2.); vec3 lit = base / .47; lit = mix(lit, vec3(dot(lit, vec3(.34, .50, .16))), .45); float shade = 1.;
    for (int i = 0; i < 5; i++) {
      float on = uSlots[i]; if (on <= 0.) continue; float x0 = uShelfR.x + uShelfR.w * float(i), sz = uShelfR.z;
      vec2 c = W.xy - vec2(x0 + sz * .5 + (x0 + sz * .5 - LAMP.x) * .025, uShelfR.y + sz * .5 + .7); vec2 q = abs(c) - sz * .5; float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.);
      shade *= 1. - .5 * on * (1. - smoothstep(-.9, 1.5, d));
    }
    col *= mix(1., shade, mask.b);
    for (int i = 0; i < 5; i++) {
      float on = uSlots[i]; if (on <= 0.) continue; float x0 = uShelfR.x + uShelfR.w * float(i), sz = uShelfR.z, rise = (1. - on) * 2.5;
      vec2 q = (W.xy - vec2(x0, uShelfR.y + rise)) / sz; float f = px * CAM.z / sz;
      vec2 e = smoothstep(vec2(-f), vec2(f), q) * smoothstep(vec2(1. + f), vec2(1. - f), q); float a = e.x * e.y * smoothstep(0., .7, on);
      vec3 art = texture(uShelf, vec2((clamp(q.x, .004, .996) + float(i)) / 5., 1. - q.y)).rgb;
      col = mix(col, art * lit * .92 + .012 * lit, a);
    }
  }

  // ---- sleeve
  if (sa > .003) {
    vec3 gray = vec3(.34, .50, .16); vec2 at = clamp(vec2((uSlvC.x + sP.x - SLV_O.x) / (2. * SLV_H) + .5, sq.y), vec2(.012), vec2(.988, .955));   // it keeps the light of its place on the stand
    vec3 lit = room(toPlate(SLV_O + SLV_N * .16 + vec3((at.x - .5) * 2. * SLV_H, 0., 0.) + SLV_U * (1. - at.y) * 2. * SLV_H), 0.) / .3; lit = mix(lit, vec3(dot(lit, gray)), .74);
    vec3 nf = sN * sd; lit *= mix(.55, 1., clamp(dot(nf, SLV_N), 0., 1.)); lit += uLampC * vec3(1., .74, .50) * .20 * max(dot(nf, normalize(LAMP - uSlvC - sP)) - .14, 0.);   // turned to the lamp, it catches it
    vec3 a = sd < 0. ? textureGrad(uBack, sq, sdx, sdy).rgb : mix(textureGrad(uArtA, sq, sdx, sdy).rgb, textureGrad(uArtB, sq, sdx, sdy).rgb, uArtMix);
    vec2 ed = min(sq, 1. - sq); float wear = (1. - smoothstep(.0, .006, min(ed.x, ed.y))) * .10;
    float y = dot(lit, gray) * COVER, over = max(y - .85, 0.); lit *= (min(y, .85) + over / (1. + over * 2.2)) / max(y, 1e-4);   // sun on it is bright, but the picture stays readable
    vec3 c = (a * .95 + wear) * lit * COVER + lit * .010;
    float s = sq.x * .86 + sq.y * .42 - uSlvP.w; s = exp(-s * s / .016) * .7 + exp(-(s - .24) * (s - .24) / .0014) * .4;
    c += (uLampC * vec3(1., .74, .50) * .5 + uWinC * .5) * s * uSlvP.z;
    col = mix(col, c, sa);
  }
  if (uSlvP.x > .5) {                                                 // the thin side of the cardboard
    float so = dot(uSlvX, uSlvC - CAM) > 0. ? -1. : 1.; vec3 eN = uSlvX * so, e = CAM + rd * (dot(uSlvC + eN * SLV_H - CAM, eN) / dot(rd, eN)) - uSlvC;
    vec2 k = vec2(dot(e, sN), dot(e, uSlvU)), kw = max(abs(dFdx(k)) + abs(dFdy(k)), 1e-5), r = clamp((vec2(.16, SLV_H) - abs(k)) / kw + .5, 0., 1.);
    if (dot(rd, eN) < 0. && abs(k.x) < 2. && abs(k.y) < 17.) col = mix(col, vec3(.55, .50, .43) * dot(room(toPlate(SLV_O + SLV_U * 15.), 3.) / .3, vec3(.34, .50, .16)) * COVER, r.x * r.y * stand);
  }

  // ---- record
  if (mask.g > .003) {
    vec3 lit = col / .3, V = normalize(-rd);
    vec3 T = vec3(-rp.y, 0., rp.x) / max(rr, 1e-3), B = vec3(rp.x, 0., rp.y) / max(rr, 1e-3);
    vec3 c;
    float fw = px * tr;
    // vinyl: a groove is a tiny mirror along its length and very rough across it, which makes the bow-tie glints
    float g1 = sin(rr * 41.) * .5 + sin(rr * 67. + 1.3) * .5; float band = .82 + .18 * vn(vec2(rr * 3.2, 4.)) + g1 * .10 * smoothstep(.09, .03, fw);
    float gap = 0.; for (int i = 0; i < 5; i++) { float c0 = 6.9 + float(i) * 1.62 + h11(float(i) + 3.) * .55; gap = max(gap, 1. - smoothstep(.035, .035 + fw * 1.4, abs(rr - c0))); }
    float smoothRing = max(gap, max(smoothstep(6.25, 6.1, rr), smoothstep(14.45, 14.6, rr)));
    float sa = sin(uSpin), ca = cos(uSpin); vec2 sp = vec2(ca * rp.x + sa * rp.y, ca * rp.y - sa * rp.x);   // position on the disc itself
    float wob = (vn(sp * .38 + 40.) - .5) * .07;
    vec3 L = LAMP - R; float d2 = dot(L, L); L /= sqrt(d2); vec3 Hh = normalize(L + V);
    float al = .10 + wob * .5; vec3 warm = uLampC * vec3(1., .66, .38);
    float e1 = dot(Hh, T) / (al * Hh.y), e2 = dot(Hh, B) / Hh.y; vec3 spec = warm * exp(-e1 * e1) / (1. + pow(e2 / 1.45, 4.)) * mix(1.15, .25, smoothRing);
    Hh = normalize(normalize(vec3(-.80, .42, .43)) + V); e1 = dot(Hh, T) / (.12 * Hh.y); e2 = dot(Hh, B) / Hh.y;
    spec += (uWinC * 1.1 + uGlowC * .025) * exp(-e1 * e1) / (1. + pow(e2 / 1.45, 4.)) * mix(1., .25, smoothRing);
    vec3 r = reflect(-V, vec3(0., 1., 0.)); float fr = .045 + .955 * pow(1. - V.y, 5.);
    spec += seen(R, normalize(r + B * .05), 4.) * fr * mix(.30, .85, smoothRing);
    float dust = smoothstep(.95, 1., vn(sp * 5.3 + 90.)) * .035 + smoothstep(.6, 1., vn(sp * .9 + 60.)) * .006;
    c = lit * (.006 + dust * .8) + spec * band; c *= 1. - .5 * smoothstep(14.75, 15., rr);
    // label
    float la = 1. - smoothstep(5. - fw, 5. + fw, rr);
    if (la > 0.) { vec2 lp = sp / 10. + .5;
      vec3 lb = texture(uLabel, lp).rgb; lb *= 1. - .35 * smoothstep(.12, .0, abs(rr - 1.75)) * .4; c = mix(c, lb * lit * 1.05 + seen(R, r, 5.) * fr * .5, la); }
    float hole = 1. - smoothstep(.36, .36 + fw, rr); c = mix(c, col * .9 + .02, hole);
    col = mix(col, c, mask.g);
  }

  // ---- tonearm
  vec3 rn = normalize(rd); float k0 = (17.5 - CAM.y) / rn.y, k1 = (9. - CAM.y) / rn.y; vec3 m = CAM + rn * mix(k0, k1, .5);
  if (m.x > -8. && m.x < 30. && m.z > 4. && m.z < 50.) {
    float t = k0, best = 1e3, bt = t; float w = px * abs(rn.z);
    for (int i = 0; i < 44; i++) { float d = arm(CAM + rn * t).x; float r = d / (t * w); if (r < best) { best = r; bt = t; } if (d < .004 || t > k1) break; t += d * .92; }
    float a = 1. - smoothstep(0., 1.1, best);
    if (a > 0.) {
      vec3 p = CAM + rn * bt; float id = arm(p).y; vec2 e = vec2(.02, 0.); float d0 = arm(p).x;
      vec3 n = normalize(vec3(arm(p + e.xyy).x, arm(p + e.yxy).x, arm(p + e.yyx).x) - d0 + 1e-6), r = reflect(rn, n);
      vec3 L = normalize(LAMP - p); float dl = length(LAMP - p); vec3 lc = uLampC * vec3(1., .66, .38);
      float sp = smoothstep(.93, .985, dot(r, L)) * 1.6 + pow(max(dot(r, L), 0.), 10.) * .28; float df = max(dot(n, L), 0.) * 320. / (dl * dl);
      vec3 amb = room(vec2(.55, .35), 7.);
      vec3 met = vec3(.86, .83, .78), blk = vec3(.03);
      vec3 c = id < .5 ? met * (seen(p, r, 5.) * .9 + amb * (.35 + .35 * n.y)) + lc * sp : id < 1.5 ? vec3(.10, .095, .09) * (amb * (1.2 + n.y) + lc * df * .9) + lc * sp * .35 + seen(p, r, 5.) * .10
        : vec3(.45, .17, .06) * (amb * (1. + n.y) + lc * df) + lc * sp * .2;
      col = mix(col, c, a);
    }
  }

  // ---- print on the controls, and the pointer of the volume knob
  if (panel) {
    float w = px * (CAM.z - 45.) * .7; vec3 light = room(toPlate(vec3(2.9, 4.9, 45.)), 4.) / vec3(.41, .25, .135); vec3 ink = vec3(.90, .82, .68) * mix(light, vec3(dot(light, vec3(.34, .50, .16))), .45) * 2.3;
    for (int i = 0; i < 5; i++) {
      vec3 b = uBtn[i]; float hot = min(b.z, 1.), down = max(b.z - 1., 0.); vec2 q = front(rd, b.x, ctl(b.x).z - .34 * down); if (abs(q.x) > b.y + .5) continue;
      float cap = smoothstep(b.y + w, b.y - w, length(q)); col *= 1. + cap * (.55 * hot - .80 * down);
      col *= 1. - cap * down * .80 * smoothstep(-.42, .10, length(front(rd, b.x, ctl(b.x).z) + vec2(.20, .34)) - b.y);              // pressed in, the ring shades its edge
      col = mix(col, ink * (1. + .45 * hot - .30 * down), smoothstep(w, -w, icon(i, q)) * cap * .94);
    }
    if (uKnob.x >= 0.) {
      vec4 k = ctl(15.); vec2 q = front(rd, k.x, 0.); float r = length(q), a = atan(q.x, q.y), stp = 2.3562 / 5., n = clamp(floor(a / stp + .5), -5., 5.);          // scale on the wood
      vec2 e = vec2(sin(n * stp), cos(n * stp)); float along = dot(q, e), d = max(abs(along - 2.86) - .17, abs(dot(q, vec2(e.y, -e.x))) - .035);
      col = mix(col, ink * (((n + 5.) / 10. <= uKnob.x + .005) ? 1. : .34), smoothstep(w, -w, d) * .9);
      q = front(rd, k.x, k.z); r = length(q); a = (uKnob.x * 2. - 1.) * 2.3562; e = vec2(sin(a), cos(a)); along = dot(q, e); float across = dot(q, vec2(e.y, -e.x));
      col *= 1. + .28 * uKnob.y * smoothstep(k.y + w, k.y - w, r);
      d = max(abs(along - 1.30) - .50, abs(across) - .10);
      col *= 1. - .86 * smoothstep(w, -w, d); col *= 1. + .35 * smoothstep(w, -w, max(abs(along - 1.30) - .50, abs(across - .16) - .03));     // an engraved line, lit along one edge
    }
  }
  // ---- steam over the mug
  vec3 M = CAM + rd * (CAM.z - 43.); vec2 s = M.xy - vec2(-29., 8.4);
  if (uSteam > 0. && s.y > -.6 && s.y < 15. && abs(s.x) < 7.) {
    float sway = (vn(vec2(s.y * .22 - uTime * .34, 2.)) - .5) * 3.2 * smoothstep(0., 7., s.y); float x = (s.x - sway) / (1.5 + s.y * .17);
    float w = vn(vec2(x * 1.6 + 4., s.y * .34 - uTime * .85)) * vn(vec2(x * 2.7 - uTime * .12, s.y * .62 - uTime * 1.25 + 7.));
    float a = .42 * smoothstep(.08, .75, w) * exp(-x * x * 1.6) * smoothstep(-.6, 1.6, s.y) * smoothstep(15., 4., s.y);
    col += (uLampC * vec3(1., .74, .5) * .22 + uWinC * .10 + uGlowC * .05) * a * uSteam;
  }

  // ---- lens: lamp bloom, vignette, tone, dither
  vec2 lc = toPlate(LAMP); vec2 q = (u - lc) * vec2(1.7778, 1.); float ld = length(q);
  col += uLampC * vec3(1., .56, .25) * (.055 * exp(-ld * 5.) + .11 * exp(-ld * 13.));
  vec2 v = cv - .5; col *= 1. - dot(v, v) * .62;
  col = pow(tone(col), vec3(1. / 2.2)); col += (h21(gl_FragCoord.xy + 17.) - .5) / 255.;
  outColor = vec4(col, 1.);
}`;

function program(vs, fs) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h)); gl.attachShader(p, h); }
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
const prog = program(VS, FS); gl.useProgram(prog);
const loc = {}; const U = n => loc[n] ??= gl.getUniformLocation(prog, n);

// ---------------------------------------------------------------- textures
const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
const UNITS = ['uLamp', 'uGlow', 'uWin', 'uMask', 'uArtA', 'uArtB', 'uLabel', 'uText', 'uShelf', 'uBack', 'uBare'], TEX = {};
UNITS.forEach((n, i) => {
  TEX[n] = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, TEX[n]); gl.uniform1i(U(n), i);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w, gl.CLAMP_TO_EDGE);
});
function upload(name, src, { srgb = false, flip = false, mips = true } = {}) {
  gl.activeTexture(gl.TEXTURE0 + UNITS.indexOf(name)); gl.bindTexture(gl.TEXTURE_2D, TEX[name]);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (mips) gl.generateMipmap(gl.TEXTURE_2D);
  if (aniso && srgb) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
}
const image = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });

// ---------------------------------------------------------------- state
const S = {
  now: { title: '', artist: '', album: '', art: '', playing: false, pos: 0, dur: 0, lyrics: true, covered: false }, at: performance.now(),
  key: null, artKey: null, album: null, cover: null,
  lamp: 0, glow: 0, win: 0, glowRGB: [1, .45, .2], glowTo: [1, .45, .2],
  spin: 0, speed: 0, arm: 0, lift: 1.4, artMix: 0, artTo: 0, text: 0,
  lines: null, active: -2, scroll: 0, textDirty: true, slots: [0, 0, 0, 0, 0],
  full: 3,
  vol: -1, volS: -1, pause: 0, heat: [0, 0, 0, 0, 0], slotHeat: 0, hover: null, pressed: null, pressedAt: 0, hold: 0, volHold: 0,
  near: 0, tiltX: 0, tiltY: 0, atX: 0, atY: 0, flip: 0, flipTo: 0, flipAt: 0, back: '',
};
const position = () => S.now.pos + (S.now.playing ? (performance.now() - S.at) / 1000 : 0);

// ---------------------------------------------------------------- finished records on the shelf
const SHELF_PX = 192, shelfCv = document.createElement('canvas'); shelfCv.width = SHELF_PX * 5; shelfCv.height = SHELF_PX;
let shelf = [];
try { shelf = DEMO ? [] : JSON.parse(localStorage.getItem('shelf') || '[]'); } catch { }
async function drawShelf(fresh) {
  const c = shelfCv.getContext('2d'); const pics = await Promise.all(shelf.map(s => image(s.pic).catch(() => null)));
  c.clearRect(0, 0, shelfCv.width, SHELF_PX);
  pics.forEach((p, i) => { if (p) c.drawImage(p, i * SHELF_PX, 0, SHELF_PX, SHELF_PX); });
  upload('uShelf', shelfCv, { srgb: true, mips: false });
  for (let i = 0; i < 5; i++) S.slots[i] = pics[i] ? (fresh && i === 0 ? .001 : Math.max(S.slots[i], fresh ? 1 : .001)) : 0;
  S.full = 2;
}
function shelve(cover, id) {
  if (!cover || shelf[0]?.id === id) return;
  const c = document.createElement('canvas'); c.width = c.height = SHELF_PX; c.getContext('2d').drawImage(cover, 0, 0, SHELF_PX, SHELF_PX);
  shelf = [{ id, pic: c.toDataURL('image/jpeg', .86) }, ...shelf.filter(s => s.id !== id)].slice(0, 5);
  if (!DEMO) try { localStorage.setItem('shelf', JSON.stringify(shelf)); } catch { }
  drawShelf(true);
}

// ---------------------------------------------------------------- lyrics on the wall
const textCv = document.createElement('canvas'), tc = textCv.getContext('2d');
const SERIF = '"Sitka Display", "Sitka Text", Georgia, "Segoe UI", serif', SANS = '"Segoe UI Variable Text", "Segoe UI", sans-serif';
const isRTL = s => /[\u0590-\u08FF\uFB1D-\uFEFC]/.test(s);
let layout = [], unit = 1;
function wrap(text, font, width) {
  tc.font = font; const out = []; let line = '';
  const words = /\s/.test(text.trim()) ? text.split(/\s+/) : [...text];           // scripts without spaces break anywhere
  const glue = words.length > 1 && !/\s/.test(text.trim()) ? '' : ' ';
  for (const w of words) { const t = line ? line + glue + w : w; if (tc.measureText(t).width > width && line) { out.push(line); line = w; } else line = t; }
  if (line) out.push(line); return out;
}
function setLines(list) {
  const size = unit * 3.05, font = `400 ${size}px ${SERIF}`, width = textCv.width - unit * 1.2; let y = 0;
  layout = list.map(l => { const rows = l.text ? wrap(l.text, font, width) : ['\u266A']; const it = { t: l.t, rows, y, h: rows.length * size * 1.16, rtl: isRTL(l.text) }; y += it.h + size * .62; return it; });
  S.active = -2; S.textDirty = true;
}
function sizeText() {
  const wpx = LYRICS.w / (300 * .235 * 2) * plateWidth(); textCv.width = Math.round(clamp(wpx, 200, 1600)); textCv.height = Math.round(textCv.width * LYRICS.h / LYRICS.w); unit = textCv.width / LYRICS.w;
  relayout();
}
let source = null;
function relayout() { setLines(source || []); }
function drawText() {
  const w = textCv.width, h = textCv.height, size = unit * 3.05; tc.clearRect(0, 0, w, h); tc.textBaseline = 'alphabetic'; tc.fillStyle = '#fff';
  const n = S.now, rtlHead = layout.length ? layout.filter(l => l.rtl).length > layout.length / 2 : isRTL(n.title), edge = r => r ? w - unit * .6 : unit * .6;
  const head = unit * 1.32; tc.direction = rtlHead ? 'rtl' : 'ltr'; tc.textAlign = 'start';
  const fit = (s, f) => { tc.font = f; if (tc.measureText(s).width <= w - unit * 1.2) return s; while (s.length > 1 && tc.measureText(s + '\u2026').width > w - unit * 1.2) s = s.slice(0, -1); return s.trimEnd() + '\u2026'; };
  if (layout.length) {
    tc.globalAlpha = .62; const f = `500 ${head}px ${SANS}`; const s = fit([n.title, n.artist].filter(Boolean).join('  \u00B7  '), f); tc.font = f; tc.fillText(s, edge(rtlHead), h * .955);
    const top = h * .30; tc.font = `400 ${size}px ${SERIF}`;
    for (let i = 0; i < layout.length; i++) {
      const L = layout[i], y = top + L.y - S.scroll; if (y + L.h < -size || y > h * .92) continue;
      const d = i - S.activeSoft; let a = d < 0 ? Math.max(0, 1 + d * .78) * (d < -.5 ? .5 : 1) : Math.max(0, 1 - d * .72) || 0; if (d > .5) a = Math.max(.05, .30 - (d - 1) * .10);
      a *= clamp((y + L.h * .5) / (h * .10), 0, 1) * clamp((h * .915 - y - L.h) / (h * .06), 0, 1); if (a <= .01) continue;
      tc.globalAlpha = a; tc.direction = L.rtl ? 'rtl' : 'ltr'; L.rows.forEach((r, k) => tc.fillText(r, edge(L.rtl), y + size * (.82 + k * 1.16)));
    }
  } else if (n.title) {                                       // no lyrics: the title gets the wall
    const big = unit * 4.3, rows = wrap(n.title, `400 ${big}px ${SERIF}`, w - unit * 1.2).slice(0, 4); let y = h * .30;
    tc.globalAlpha = .95; for (const r of rows) { tc.fillText(r, edge(rtlHead), y + big * .8); y += big * 1.1; }
    tc.globalAlpha = .6; const f = `500 ${unit * 1.75}px ${SANS}`; tc.direction = isRTL(n.artist) ? 'rtl' : 'ltr'; tc.textAlign = rtlHead ? 'right' : 'left'; const s = fit(n.artist, f); tc.font = f; tc.fillText(s, edge(rtlHead), y + unit * 2.6);
  } else {
    tc.globalAlpha = .8; tc.font = `400 ${unit * 4.3}px ${SERIF}`; tc.fillText('Put a record on.', edge(false), h * .42);
    tc.globalAlpha = .5; tc.font = `500 ${unit * 1.6}px ${SANS}`; tc.fillText('Play something in Spotify to start.', edge(false), h * .42 + unit * 3.6);
  }
  tc.globalAlpha = 1; upload('uText', textCv);
}
S.activeSoft = 0;
function stepLyrics(dt) {
  let moving = false;
  if (layout.length) {
    // The sound is heard .2 s after the position Spotify gives, and a line takes about .15 s to slide in.
    const t = position() - .05; let a = -1; for (let i = 0; i < layout.length && layout[i].t <= t; i++) a = i;
    const jump = S.active === -2; S.active = a;
    const ty = a < 0 ? -textCv.height * .02 : layout[a].y, k = jump ? 1 : 1 - Math.exp(-dt * 6.5);
    if (Math.abs(ty - S.scroll) > .25 || Math.abs(a - S.activeSoft) > .004) { S.scroll = lerp(S.scroll, ty, k); S.activeSoft = lerp(S.activeSoft, a, k); moving = true; }
  }
  if (moving || S.textDirty) { drawText(); S.textDirty = false; return true; }
  return false;
}

// ---------------------------------------------------------------- track changes
let ticket = 0;
async function setCover(cv, id) {
  const back = S.artTo ? 'uArtA' : 'uArtB'; upload(back, cv, { srgb: true }); S.artTo = S.artTo ? 0 : 1;
  S.cover = cv; S.coverId = id; const pal = S.pal = palette(cv); S.glowTo = pal.glow; upload('uLabel', drawLabel(pal, S.now), { srgb: true }); S.full = 2;
}
async function onNow(n) {
  const prev = S.now, t = performance.now();
  if (t < S.hold) n = { ...n, playing: prev.playing };               // a press shows at once; Windows needs a moment to agree
  if (t > S.volHold) S.vol = n.vol >= 0 ? n.vol / 100 : -1;
  S.now = n; S.at = t;
  const key = `${n.title}|${n.artist}`, album = n.title ? `${n.album || n.title}|${n.album ? '' : n.artist}` : '';
  if (key !== S.key) {
    ticket++;
    if (S.key !== null && S.album && album && album !== S.album && S.heard > 20) shelve(S.cover, S.album);
    if (album !== S.album) S.heard = 0;
    S.key = key; S.album = album; S.artKey = null; source = null; S.textDirty = true; setLines([]); S.changed = performance.now();
    S.lyricsFor = null;
  }
  const length = Math.round(fullLength(n));
  if (n.title && (S.lyricsFor === null ? t > (S.askAgain || 0) || key !== S.askedKey : Math.abs(length - S.lyricsFor) > 1)) {
    const mine = ++ticket; S.lyricsFor = length; S.askedKey = key;
    findLyrics(n, DEMO).then(l => {
      if (mine !== ticket) return;
      if (l === undefined) { S.lyricsFor = null; S.askAgain = performance.now() + 8000; } else if (l !== source) { source = l; setLines(l || []); }
    });
  }
  if (n.playing !== prev.playing) S.full = 2;
  if (n.lyrics !== prev.lyrics) S.textDirty = true;
  const want = n.art || (n.title && performance.now() - S.changed > 2500 ? 'none:' + key : n.title ? null : 'idle');
  if (want && want !== S.artKey) {
    S.artKey = want;
    if (n.art) try { const b = DEMO ? n.art : `/api/art?id=${n.art}`; const cv = DEMO ? n.cover : await readCover(b, n.app); if (S.artKey === want) return setCover(cv, S.album); } catch { }
    if (S.artKey === want) setCover(drawFallbackCover(n.title || 'Vinyl Room', n.artist), S.album);
  }
}
async function poll() {
  try { onNow(DEMO ? demoNow(params) : await (await fetch('/api/now')).json()); } catch { S.now = { ...S.now, playing: false }; }
  setTimeout(poll, 700);
}
const post = what => DEMO ? demoDo(what) : fetch('/api/cmd?do=' + what, { method: 'POST', headers: { 'X-Vinyl-Room': '1' } }).catch(() => { });
function send(what) {
  const t = performance.now();
  if (what === 'toggle' && S.now.title) { S.now = { ...S.now, pos: position(), playing: !S.now.playing }; S.at = t; S.hold = t + 1500; S.full = 2; }
  if (what === 'volup' || what === 'voldown') return volume(S.vol + (what === 'volup' ? .05 : -.05));
  post(what);
}
function volume(to) { if (S.vol < 0) return; S.vol = clamp(Math.round(to * 100) / 100, 0, 1); S.volHold = performance.now() + 1200; post('vol&to=' + Math.round(S.vol * 100)); }

// ---------------------------------------------------------------- frame
let crop = [1, 1, 0, 0];
const plateWidth = () => canvas.width / crop[0];
function resize() {
  const d = Math.min(devicePixelRatio || 1, 2560 / innerWidth), w = Math.round(innerWidth * d), h = Math.round(innerHeight * d); if (!w || !h || (w === canvas.width && h === canvas.height)) return;
  canvas.width = w; canvas.height = h; const a = w / h, A = 16 / 9; crop = a > A ? [1, A / a, 0, (1 - A / a) * .25] : [a / A, 1, (1 - a / A) * .45, 0];
  sizeText(); S.full = 3;
}
function rect(pts) {                                                // world points -> scissor box in canvas pixels
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0; for (const p of pts) { const [u, v] = project(p), x = (u - crop[2]) / crop[0], y = (v - crop[3]) / crop[1]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  x0 = clamp(Math.floor(x0 * canvas.width) - 3, 0, canvas.width); y0 = clamp(Math.floor(y0 * canvas.height) - 3, 0, canvas.height);
  return [x0, y0, clamp(Math.ceil(x1 * canvas.width) + 3, 0, canvas.width) - x0, clamp(Math.ceil(y1 * canvas.height) + 3, 0, canvas.height) - y0];
}
function part(u0, v0, u1, v1) {                                     // the same, from a part of the plate
  const X = u => clamp(Math.round((u - crop[2]) / crop[0] * canvas.width), 0, canvas.width), Y = v => clamp(Math.round((v - crop[3]) / crop[1] * canvas.height), 0, canvas.height);
  return [X(u0), Y(v0), X(u1) - X(u0), Y(v1) - Y(v0)];
}
const box = (x0, x1, y0, y1, z0, z1) => [x0, x1].flatMap(x => [y0, y1].flatMap(y => [z0, z1].map(z => [x, y, z])));
const DECK = box(-20, 27, 8.5, 16.5, 10, 45.2), DISC = box(-17.4, 13.4, 11, 11.6, 12.6, 43.4), STEAM = box(-36, -22, 7.5, 23.5, 43, 43), WORDS = box(LYRICS.x, LYRICS.x + LYRICS.w, LYRICS.y, LYRICS.y + LYRICS.h, 0, 0);

// stylus radius -> arm angle around its pivot
const PX = RECORD.x - ARM.x, PZ = RECORD.z - ARM.z, PD = Math.hypot(PX, PZ), P0 = Math.atan2(PZ, PX);
const armAngle = r => P0 - Math.acos((PD * PD + ARM.len * ARM.len - r * r) / (2 * PD * ARM.len));
const REST = armAngle(17.6);
S.arm = REST;

function draw(r) { if (r) { gl.enable(gl.SCISSOR_TEST); gl.scissor(...r); } else gl.disable(gl.SCISSOR_TEST); gl.drawArrays(gl.TRIANGLES, 0, 3); }
const ease = (k, to, rate, dt, eps = .002) => { const d = to - S[k]; if (Math.abs(d) < eps) { S[k] = to; return false; } S[k] += d * (1 - Math.exp(-rate * dt)); return true; };

let last = 0, started = false;
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min((t - last) / 1000, .1); if (dt < 1 / 31) return; last = t;
  S.heard = (S.heard || 0) + (S.now.playing ? dt : 0);
  if (!S.now.covered) S.seenAt = t; S.seenAt ??= t;
  if (document.hidden || t - S.seenAt > 6000) return;               // covered for a while: draw nothing
  resize();
  const on = S.now.playing && !!S.now.title, p = S.now.dur > 0 ? clamp(position() / S.now.dur, 0, 1) : .2;

  // tonearm: lift, swing, lower
  const goal = on ? armAngle(lerp(14.4, 6.6, p)) : REST, far = Math.abs(goal - S.arm); let armMoves = false;
  if (far > .012) { if (S.lift < 1.25) { S.lift = Math.min(1.4, S.lift + dt * 2.6); } else S.arm += Math.sign(goal - S.arm) * Math.min(far, dt * .55 * Math.min(1, far * 5 + .12)); armMoves = true; }
  else { if (far > 5e-4) { S.arm = goal; armMoves = true; }          // tiny steps, and all of the arm is drawn again each time, so it stays in one piece
    const to = on ? 0 : .35; if (Math.abs(S.lift - to) > .004) { S.lift += Math.sign(to - S.lift) * Math.min(Math.abs(to - S.lift), dt * 1.1); armMoves = true; } }
  ease('speed', on ? 3.4907 : 0, on ? 1.6 : 1.1, dt, .01); S.spin = (S.spin + S.speed * dt) % 6.2831853;

  // light follows the music and the clock
  const hr = params.has('hour') ? +params.get('hour') : new Date().getHours() + new Date().getMinutes() / 60, day = clamp(Math.min((hr - 6.5) / 2, (18.5 - hr) / 2), 0, 1);
  let full = false;
  full = ease('lamp', on ? lerp(1.0, .72, day) : .5, 1.6, dt) || full; full = ease('glow', on ? 1 : .22, 1.4, dt) || full; full = ease('win', lerp(.09, .42, day), 1, dt) || full; S.day = day;
  for (let i = 0; i < 3; i++) { const d = S.glowTo[i] - S.glowRGB[i]; if (Math.abs(d) > .003) { S.glowRGB[i] += d * (1 - Math.exp(-dt * 1.8)); full = true; } }
  { const d = S.artTo - S.artMix; if (d) { S.artMix = clamp(S.artMix + Math.sign(d) * dt / 1.1, 0, 1); full = true; } }
  full = ease('text', S.now.lyrics ? 1 : 0, 3, dt) || full;
  for (let i = 0; i < 5; i++) if (S.slots[i] > 0 && S.slots[i] < 1) { S.slots[i] = Math.min(1, S.slots[i] + dt / .9); full = true; }
  const words = stepLyrics(dt), panel = stepPanel(dt), cover = stepCover(dt);
  if (S.full > 0) { S.full--; full = true; }

  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.uniform2f(U('uRes'), canvas.width, canvas.height); gl.uniform2f(U('uCropS'), crop[0], crop[1]); gl.uniform2f(U('uCropO'), crop[2], crop[3]);
  const L = S.lamp * 1.0, G = S.glow * 1.9, W = S.win * .85, g = S.glowRGB, sm = S.artMix * S.artMix * (3 - 2 * S.artMix);
  gl.uniform3f(U('uLampC'), L, L, L); gl.uniform3f(U('uGlowC'), g[0] * G, g[1] * G, g[2] * G);
  gl.uniform3f(U('uWinC'), W * lerp(.50, 1.05, day), W * lerp(.66, .93, day), W * lerp(1.05, .78, day));
  gl.uniform1f(U('uArtMix'), sm); gl.uniform1f(U('uSpin'), S.spin); gl.uniform1f(U('uTime'), (t / 1000) % 1000); gl.uniform1f(U('uTextOn'), S.text); gl.uniform1f(U('uSteam'), 1);
  gl.uniform3f(U('uArm'), S.arm, S.lift, 0); gl.uniform4f(U('uLyr'), LYRICS.x, LYRICS.y, LYRICS.w, LYRICS.h); gl.uniform4f(U('uShelfR'), SHELF.x, SHELF.y, SHELF.size, SHELF.size + SHELF.gap);
  gl.uniform1fv(U('uSlots'), S.slots.map(s => s <= 0 ? 0 : s * s * (3 - 2 * s)));
  gl.uniform3fv(U('uBtn'), BUTTONS.flatMap((b, i) => [b.x, b.r, S.heat[i]])); gl.uniform2f(U('uKnob'), S.volS, S.slotHeat); gl.uniform1f(U('uPause'), S.pause);
  holdCover();
  if (full) draw(null);
  else { if (cover) draw(part(0, .2, .4, .84)); if (panel) draw(rect(FRONT)); if (words) draw(rect(WORDS)); if (armMoves) draw(rect(DECK)); else if (S.speed > .01) draw(rect(DISC)); draw(rect(STEAM)); }
  if (!started) { started = true; canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1200, easing: 'ease-out' }); }
}

// ---------------------------------------------------------------- the buttons on the turntable
const FRONT = box(PANEL.x0, PANEL.x1, PANEL.y0, PANEL.y1, PANEL.z, PANEL.z);
function control(x, y) {                                             // window fractions, y down -> what is under the pointer
  const u = x * crop[0] + crop[2], v = (1 - y) * crop[1] + crop[3];
  const at = (cx, h) => { const d = CAM[2] - PANEL.z - h; return [CAM[0] + (u * 2 - 1) * TX * d - cx, CAM[1] + (SHIFT + (v * 2 - 1) * TY) * d - PANEL.y]; };
  const b = BUTTONS.find(b => Math.hypot(...at(b.x, b.h)) < b.r + .45); if (b) return { id: b.id };
  if (S.vol >= 0) {                                                  // the knob: click where the pointer should point, or scroll
    const [kx, ky] = at(KNOB.x, KNOB.h), [sx, sy] = at(KNOB.x, 0), r = Math.hypot(kx, ky);
    if (r < KNOB.r) return { id: 'knob', to: r < .7 ? S.vol : clamp(Math.atan2(kx, ky) / 2.3562 / 2 + .5, 0, 1) };
    if (Math.hypot(sx, sy) < 3.3) return { id: 'knob', to: clamp(Math.atan2(sx, sy) / 2.3562 / 2 + .5, 0, 1) };
  }
  const s = onCover(u, v); return s && { id: 'cover', x: s[0], y: s[1] };
}
function pointer(kind, x, y) {
  const c = kind === 'leave' ? null : control(x, y); S.hover = c?.id ?? null; if (c?.id === 'cover') { S.atX = c.x; S.atY = c.y; }
  if (kind === 'louder' || kind === 'softer') { if (c?.id === 'knob' || c?.id === 'volup' || c?.id === 'voldown') volume(S.vol + (kind === 'louder' ? .02 : -.02)); return c; }
  if (kind === 'down' && c) { S.pressed = c.id; S.pressedAt = performance.now(); if (c.id === 'knob') volume(c.to); else if (c.id === 'cover') { S.flipTo = 1 - S.flipTo; S.flipAt = S.pressedAt; } else send(c.id); }
  if (kind === 'up' || kind === 'leave') S.released = true; else if (kind === 'down') S.released = false;
  return c;
}
function stepPanel(dt) {
  if (S.released && performance.now() - S.pressedAt > 140) S.pressed = null;
  let moving = false; const go = (v, to, rate) => { if (v === to) return v; moving = true; return Math.abs(to - v) < .004 ? to : v + (to - v) * (1 - Math.exp(-rate * dt)); };
  BUTTONS.forEach((b, i) => { S.heat[i] = go(S.heat[i], S.pressed === b.id ? 2 : S.hover === b.id ? 1 : 0, 16); });
  S.slotHeat = go(S.slotHeat, S.hover === 'knob' || S.hover === 'volup' || S.hover === 'voldown' ? 1 : 0, 12);
  S.pause = go(S.pause, S.now.playing ? 1 : 0, 18); S.volS = S.vol < 0 || S.volS < 0 ? (moving ||= S.volS !== S.vol, S.vol) : go(S.volS, S.vol, 14);
  return moving;
}

// ---------------------------------------------------------------- the album cover: it leans to the mouse, and a click turns it over
const SLV = { x: -46, y: .9, z: 10, h: 15.5, uy: .9659258, uz: -.2588190 };
function onCover(u, v) {                                             // -1..1 across the cover as it stands, or null
  const d = [(u * 2 - 1) * TX, SHIFT + (v * 2 - 1) * TY, -1], ny = -SLV.uz, nz = SLV.uy;
  const t = ((SLV.y + ny * .16 - CAM[1]) * ny + (SLV.z + nz * .16 - CAM[2]) * nz) / (d[1] * ny + d[2] * nz);
  const x = CAM[0] + d[0] * t - SLV.x, y = (CAM[1] + d[1] * t - SLV.y) * SLV.uy + (CAM[2] + d[2] * t - SLV.z) * SLV.uz;
  return Math.abs(x) < SLV.h && y > 0 && y < SLV.h * 2 ? [x / SLV.h, y / SLV.h - 1] : null;
}
function stepCover(dt) {
  const t = performance.now(), here = S.hover === 'cover'; if (here && S.flipTo) S.flipAt = t; if (S.flipTo && t - S.flipAt > 9000) S.flipTo = 0;
  let moving = ease('near', here ? 1 : 0, 9, dt); moving = ease('tiltX', here ? S.atX : 0, 9, dt) || moving; moving = ease('tiltY', here ? S.atY : 0, 9, dt) || moving;
  if (S.flip !== S.flipTo) { const d = S.flipTo - S.flip; S.flip += Math.sign(d) * Math.min(Math.abs(d), dt / 1.05); moving = true; }
  if (S.flip > 0 && S.cover) {                                       // the back shows the time, so it is printed again every second
    const at = Math.floor(position()), key = `${S.key}|${S.coverId}|${at}`;
    if (key !== S.back) { S.back = key; upload('uBack', drawBack(S.pal, S.now, S.cover, at, fullLength(S.now)), { srgb: true }); moving = true; }
  }
  const before = S.coverMoved; S.coverMoved = moving; return moving || before;
}
function holdCover() {
  const f = S.flip * S.flip * (3 - 2 * S.flip), out = Math.sin(Math.PI * f), a = Math.PI * f + S.tiltX * .135, b = S.tiltY * .09 * Math.cos(Math.PI * f);
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), N = [sa, -SLV.uz * ca, SLV.uy * ca], X = [ca, SLV.uz * sa, -SLV.uy * sa];
  const near = 7 * S.near * (1 - .5 * out) + 10 * out, up = near * .36 + .15 * S.near + 5.5 * out;                            // straight towards you, and up out of the stand
  gl.uniform3f(U('uSlvC'), SLV.x + near * .158, SLV.y + SLV.h * SLV.uy + up, SLV.z + SLV.h * SLV.uz + near); gl.uniform3f(U('uSlvX'), X[0], X[1], X[2]);
  gl.uniform3f(U('uSlvU'), -N[0] * sb, SLV.uy * cb - N[1] * sb, SLV.uz * cb - N[2] * sb);
  const off = S.near > 0 || S.tiltX !== 0 || S.tiltY !== 0 || out > 1e-6;
  gl.uniform4f(U('uSlvP'), off ? 1 : 0, Math.min(1, out * 1.7), .11 * Math.max(S.near, out), .66 + S.tiltX * .5 - S.tiltY * .2 + (f - .5) * 1.4 * out);
}
// Behind the desktop icons the page gets no mouse of its own, so the app passes it along.
if (!DEMO) new EventSource('/api/pointer').onmessage = e => { const [kind, x, y] = e.data.split(' '); pointer(kind, +x, +y); };

// ---------------------------------------------------------------- mouse + keys (full-screen window mode)
const inside = (e, pts) => { const r = rect(pts), s = canvas.width / innerWidth, x = e.clientX * s, y = canvas.height - e.clientY * s; return x > r[0] && x < r[0] + r[2] && y > r[1] && y < r[1] + r[3]; };
let idle; addEventListener('pointermove', e => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 2500); const c = pointer('move', e.clientX / innerWidth, e.clientY / innerHeight); canvas.style.cursor = c || inside(e, DECK) ? 'pointer' : ''; });
addEventListener('pointerdown', e => { if (e.button === 0) pointer('down', e.clientX / innerWidth, e.clientY / innerHeight); });
addEventListener('pointerup', e => pointer('up', e.clientX / innerWidth, e.clientY / innerHeight));
addEventListener('wheel', e => pointer(e.deltaY < 0 ? 'louder' : 'softer', e.clientX / innerWidth, e.clientY / innerHeight), { passive: true });
document.addEventListener('pointerleave', () => pointer('leave'));
addEventListener('click', e => { if (control(e.clientX / innerWidth, e.clientY / innerHeight)) return; if (inside(e, DECK)) send('toggle'); });
addEventListener('keydown', e => { const k = { ' ': 'toggle', ArrowRight: 'next', ArrowLeft: 'prev', ArrowUp: 'volup', ArrowDown: 'voldown', l: 'lyrics', L: 'lyrics' }[e.key]; if (k) { e.preventDefault(); send(k); } });
addEventListener('resize', () => { S.full = 3; });

// ---------------------------------------------------------------- go
window.vinyl = S;
const [meta, ...plates] = await Promise.all([fetch('assets/meta.json').then(r => r.json()), ...['lamp', 'glow', 'window', 'mask'].map(n => image(`assets/${n}.png`))]);
['uLamp', 'uGlow', 'uWin', 'uMask'].forEach((n, i) => upload(n, plates[i], { flip: true, mips: i < 3 }));
gl.uniform3f(U('uScale'), meta.lamp, meta.glow, meta.window);
if (meta.bare) { upload('uBare', await image('assets/bare.png'), { mips: false }); gl.uniform4f(U('uBareR'), ...meta.bare); }
await document.fonts.ready;
resize(); drawShelf(false); poll(); requestAnimationFrame(frame);
