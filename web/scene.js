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

vec3 camRay(vec2 uv) { vec2 s = uv * 2. - 1.; return vec3(s.x * TX, SHIFT + s.y * TY, -1.); }
vec2 toPlate(vec3 p) { float d = CAM.z - p.z; return vec2((p.x - CAM.x) / d / TX, ((p.y - CAM.y) / d - SHIFT) / TY) * .5 + .5; }
float sdBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float sdCyl(vec3 p, float r, float h, float e) { vec2 q = vec2(length(p.xz) - r, abs(p.y) - h) + e; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - e; }
`;
