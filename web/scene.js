// Shared description of the room. Units are centimetres.
// Used by bake.html (renders the still light) and app.js (everything that moves).
export const CAM = [0, 120, 300], TX = 0.235, TY = 0.1321875, SHIFT = -0.3517;

// World point -> plate coordinates, 0..1 with y up.
export function project([x, y, z]) {
  const d = CAM[2] - z;
  return [((x - CAM[0]) / d / TX) * 0.5 + 0.5, (((y - CAM[1]) / d - SHIFT) / TY) * 0.5 + 0.5];
}

export const RECORD = { x: -2, y: 11.35, z: 28, r: 15 };
export const ARM = { x: 20, y: 13.2, z: 16.5, len: 25.3 };
export const LYRICS = { x: -26, y: 10, w: 46, h: 40 };           // rectangle on the wall
export const SHELF = { x: 23.9, y: 34.05, size: 8.2, gap: 0.8, n: 5 };

// controls on the front of the turntable: x, cap radius and height of each button, and the volume knob
export const PANEL = { x0: -19, x1: 25, y0: 1.5, y1: 8.3, y: 4.9, z: 45 };
export const BUTTONS = [{ id: 'prev', x: -14, r: 1.6, h: .75 }, { id: 'toggle', x: -8.9, r: 2, h: .8 }, { id: 'next', x: -3.8, r: 1.6, h: .75 }, { id: 'voldown', x: 9.3, r: 1.15, h: .6 }, { id: 'volup', x: 20.7, r: 1.15, h: .6 }];
export const KNOB = { x: 15, r: 2.1, h: 1.25 };
export const COMMON = /* glsl */`
const vec3 CAM = vec3(0., 120., 300.);
const float TX = .235, TY = .1321875, SHIFT = -.3517;
const vec3 REC = vec3(-2., 11.35, 28.);
const float REC_R = 15.;
const vec3 LAMP = vec3(49., 25., 17.);
const float LAMP_R = 8.;
// record sleeve, leaning back against the wall
const vec3 SLV_O = vec3(-46., .9, 10.);
const vec3 SLV_U = vec3(0., .9659258, -.2588190);
const vec3 SLV_N = vec3(0., .2588190, .9659258);
const float SLV_H = 15.5;
const vec3 ARM_P = vec3(20., 13.2, 16.5);
const float ARM_L = 25.3;

// the control nearest to x: position, radius, height, and 1 for the knob
vec4 ctl(float x) { return x < -11.65 ? vec4(-14., 1.6, .75, 0.) : x < -6.15 ? vec4(-8.9, 2., .8, 0.) : x < 2.9 ? vec4(-3.8, 1.6, .75, 0.)
  : x < 11.7 ? vec4(9.3, 1.15, .6, 0.) : x < 18.3 ? vec4(15., 2.1, 1.25, 1.) : vec4(20.7, 1.15, .6, 0.); }

vec3 camRay(vec2 uv) { vec2 s = uv * 2. - 1.; return vec3(s.x * TX, SHIFT + s.y * TY, -1.); }
vec2 toPlate(vec3 p) { float d = CAM.z - p.z; return vec2((p.x - CAM.x) / d / TX, ((p.y - CAM.y) / d - SHIFT) / TY) * .5 + .5; }
float sdBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float sdCyl(vec3 p, float r, float h, float e) { vec2 q = vec2(length(p.xz) - r, abs(p.y) - h) + e; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - e; }
`;
