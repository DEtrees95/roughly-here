// GLSL for the globe module. All shaders output linear colour and convert via <colorspace_fragment>.

export const oceanVert = /* glsl */ `
varying vec3 vNormalV;
varying vec3 vViewPos;
varying vec2 vUv;
varying vec3 vSurface;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vSurface = normalize(position);
  vViewPos = mv.xyz;
  vNormalV = normalize(normalMatrix * normal);
  vUv = uv;
  gl_Position = projectionMatrix * mv;
}`;

export const oceanFrag = /* glsl */ `
uniform sampler2D uLand;
uniform vec3 uColor;
uniform vec3 uLandColor;
uniform vec3 uCoastColor;
uniform float uCoastOpacity;
uniform vec3 uRimColor;
uniform float uShade;
uniform float uRim;
uniform sampler2D uLights;   // city lights, bright where people are
uniform vec3 uLightsColor;
uniform float uLightsStrength;
uniform float uLightsByDay;  // share of the lights still shown on the day side
uniform float uDayBoost;     // how much brighter the day side is
uniform vec3 uSunDir;        // towards the sun, in the globe's own frame
varying vec3 vNormalV;
varying vec3 vViewPos;
varying vec2 vUv;
varying vec3 vSurface;
void main() {
  vec3 n = normalize(vNormalV);
  vec3 v = normalize(-vViewPos);

  // red = land fill, green = coastline; both are anti-aliased by the texture filtering
  vec2 lm = texture2D(uLand, vUv).rg;
  float land = smoothstep(0.35, 0.65, lm.r);
  float coast = clamp(lm.g * 1.4, 0.0, 1.0) * uCoastOpacity;

  vec3 base = mix(uColor, uLandColor, land);
  base = mix(base, uCoastColor, coast);

  // soft key light fixed to the camera (upper left), so the shading reads the same from any angle
  float light = dot(n, normalize(vec3(-0.55, 0.6, 0.58))) * 0.5 + 0.5;
  float shade = mix(1.0, 0.25 + 1.15 * light * light, uShade);
  float fres = pow(max(clamp(1.0 - dot(n, v), 0.0, 1.0), 1e-6), 3.2) * step(1e-5, 1.0 - dot(n, v));
  // 0 in full daylight, 1 at night, with a soft twilight band between
  float night = 1.0 - smoothstep(-0.18, 0.12, dot(normalize(vSurface), uSunDir));
  vec3 col = base * shade * (1.0 + uDayBoost * (1.0 - night)) + uRimColor * fres * uRim;
  float lightTex = texture2D(uLights, vUv).r;
  float lights = lightTex > 1e-5 ? pow(lightTex, 0.75) : 0.0;
  col += uLightsColor * lights * uLightsStrength * mix(uLightsByDay, 1.0, night);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
  #include <dithering_fragment>
}`;

export const atmoVert = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

export const atmoFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uFalloff;
uniform float uSize;   // outer radius of the glow shell
uniform float uRadius; // globe radius
varying vec3 vWorld;
void main() {
  // closest approach of the view ray to the globe centre: 'uRadius' is exactly the visible limb
  vec3 rd = normalize(vWorld - cameraPosition);
  float b = length(cross(cameraPosition, rd));
  float h = clamp((b - uRadius) / max(uSize - uRadius, 0.0001), 0.0, 1.0);
  float rem = 1.0 - h;
  float a = (rem > 1e-5 ? pow(rem, uFalloff) : 0.0) * uIntensity;
  gl_FragColor = vec4(uColor, a);
  #include <colorspace_fragment>
  #include <dithering_fragment>
}`;
