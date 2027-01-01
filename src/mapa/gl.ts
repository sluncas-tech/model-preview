/** Přeloží program; atributy dostanou pevná místa podle pořadí. */
export function program(gl: WebGL2RenderingContext, vs: string, fs: string, attributes: readonly string[] = []): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const q = gl.createShader(t)!;
    gl.shaderSource(q, `#version 300 es\n${s}`); gl.compileShader(q); gl.attachShader(p, q);
    if (!gl.getShaderParameter(q, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(q) ?? 'shader');
  }
  attributes.forEach((a, i) => gl.bindAttribLocation(p, i, a));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? 'program');
  return p;
}
export const uniforms = <K extends string>(gl: WebGL2RenderingContext, p: WebGLProgram, names: readonly K[]) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])) as Record<K, WebGLUniformLocation | null>;

/**
 * Průmět světa do okna stejnou projekcí, jakou má obraz. uCam = střed pohledu
 * v pixelech průmětu a měřítko na polovinu okna; uDepth = rozsah D a posun ke kameře.
 */
export const WORLD_GLSL = /* glsl */ `
uniform vec4 uCam; uniform vec3 uDepth;
vec4 screen(vec3 p){ vec2 q=vec2((p.x-p.z)*31.17691453623979,(p.x+p.z)*18.-p.y*36.);
  float d=(p.x+p.y+p.z)*.5773502691896258+uDepth.z;
  return vec4((q.x-uCam.x)*uCam.z,-(q.y-uCam.y)*uCam.w,1.-2.*(d-uDepth.x)/(uDepth.y-uDepth.x),1.); }
`;
