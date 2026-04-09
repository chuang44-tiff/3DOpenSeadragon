/**
 * volume-renderer.js — WebGL2 MIP Volume Renderer
 *
 * Creates a WebGL2 renderer that performs Maximum Intensity Projection (MIP)
 * ray-marching through a 3D texture. Supports grayscale (R8) and RGB (RGBA8)
 * volumes. Uses the two-stage applyLevels formula matching contrast.js.
 *
 * Exports: createVolumeRenderer, buildMIPShader, setupUniforms,
 *          packRGBA8, computeVolumeAutoContrast
 */

// ── Vertex shader (full-screen quad, NDC pass-through) ──
// The quad spans [-1,1] in NDC. gl_Position is NOT transformed by MVP.
// MVP is used only in the fragment shader for ray generation via gl_FragCoord.

const VERT_SRC = `#version 300 es
precision highp float;

in  vec2 a_position;

void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

// ── Fragment shader builder ──

/**
 * Build and return the MIP fragment shader source string.
 * @param {object} [opts={}]
 * @param {number} [opts.steps=256]
 * @returns {string}
 */
export function buildMIPShader(opts = {}) {
  const steps = opts.steps || 256;
  return `#version 300 es
precision highp float;
precision highp sampler3D;

uniform sampler3D u_volume;
uniform int       u_nChannels;

uniform mat4  u_mvp;
uniform vec2  u_resolution;
uniform mat4  u_invMVP;
uniform vec3  u_cameraPos;

uniform float u_gain;
uniform float u_black;
uniform float u_white;

uniform float u_rGain;
uniform float u_rBlack;
uniform float u_rWhite;
uniform float u_gGain;
uniform float u_gBlack;
uniform float u_gWhite;
uniform float u_bGain;
uniform float u_bBlack;
uniform float u_bWhite;

uniform int   u_steps;
uniform float u_quality;

uniform vec3  u_voxelSize;
uniform float u_dithering;

uniform vec3  u_clipMin;
uniform vec3  u_clipMax;
uniform int   u_renderMode; // 0 = MIP, 1 = Solid (first-hit), 2 = Composite (alpha blend)

uniform float u_compositeCutoff; // alpha cutoff (slider inverted: 0=everything, 1=nothing)
uniform float u_opacityScale;   // controls opacity ramp (hardcoded 10.0 — solid above cutoff)
uniform int   u_invertComposite; // 0 = dark bg (fluorescence), 1 = bright bg (histology)

out vec4 fragColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float applyLevels(float raw) {
  if (u_white <= u_black) return 0.0;
  float value = raw * 255.0;
  float windowed = (value - u_black) / (u_white - u_black) * 255.0;
  windowed = clamp(windowed, 0.0, 255.0);
  float display = windowed * u_gain;
  display = clamp(display, 0.0, 255.0);
  return display / 255.0;
}

float applyLevelsChannel(float raw, float gain, float black, float white) {
  if (white <= black) return 0.0;
  float value = raw * 255.0;
  float windowed = (value - black) / (white - black) * 255.0;
  windowed = clamp(windowed, 0.0, 255.0);
  float display = windowed * gain;
  return clamp(display, 0.0, 255.0) / 255.0;
}

vec2 rayBoxIntersect(vec3 origin, vec3 dir) {
  vec3 invDir = vec3(1.0) / dir;
  vec3 tMin3 = (u_clipMin - origin) * invDir;
  vec3 tMax3 = (u_clipMax - origin) * invDir;
  vec3 tNear = min(tMin3, tMax3);
  vec3 tFar  = max(tMin3, tMax3);
  float tMin = max(max(tNear.x, tNear.y), tNear.z);
  float tMax = min(min(tFar.x,  tFar.y),  tFar.z);
  return vec2(tMin, tMax);
}

void main() {
  // Anisotropy is handled by the caller via MVP model matrix scaling (Approach B).
  // u_voxelSize is declared but not used in the ray-march at M2.

  vec2 uv = (gl_FragCoord.xy / u_resolution) * 2.0 - 1.0;
  vec4 near = u_invMVP * vec4(uv, -1.0, 1.0);
  vec4 far  = u_invMVP * vec4(uv,  1.0, 1.0);
  near /= near.w;
  far  /= far.w;
  // Shift from object space [-0.5, 0.5] to texture space [0, 1]
  near.xyz += 0.5;
  far.xyz  += 0.5;
  // Use per-pixel near plane point as ray origin (correct for orthographic)
  vec3 rayOrigin = near.xyz;
  vec3 rayDir    = normalize(far.xyz - near.xyz);

  vec2 tRange = rayBoxIntersect(rayOrigin, rayDir);
  if (tRange.x >= tRange.y) {
    fragColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }

  float tMin = max(tRange.x, 0.0);
  float tMax = tRange.y;

  int nSteps = max(int(float(u_steps) * u_quality), 8);
  float stepSize = (tMax - tMin) / float(nSteps);

  float jitter = (u_renderMode == 1) ? 0.0
    : (u_dithering > 0.0 ? hash(gl_FragCoord.xy) * stepSize * u_dithering : 0.0);
  float tStart = tMin + jitter;

  vec3 step = rayDir * stepSize;

  float maxVal = 0.0;
  vec3 maxRGB = vec3(0.0);
  vec4 accumColor = vec4(0.0);
  vec3 pos = rayOrigin + tStart * rayDir;
  for (int i = 0; i < 512; i++) {
    if (i >= nSteps) break;
    if (any(lessThan(pos, vec3(0.0))) || any(greaterThan(pos, vec3(1.0)))) {
      pos += step;
      continue;
    }
    if (u_nChannels == 1) {
      float sampleVal = texture(u_volume, pos).r;
      if (u_renderMode == 1) {
        if (sampleVal > 0.005) { maxVal = sampleVal; break; }
      } else if (u_renderMode == 2) {
        float v = (u_invertComposite == 1) ? (1.0 - sampleVal) : sampleVal;
        float baseAlpha = clamp((v - u_compositeCutoff) * u_opacityScale, 0.0, 1.0);
        float refStep = (tMax - tMin) / float(u_steps);
        float alpha = 1.0 - pow(1.0 - baseAlpha, stepSize / refStep);
        accumColor.rgb += (1.0 - accumColor.a) * alpha * vec3(sampleVal);
        accumColor.a += (1.0 - accumColor.a) * alpha;
        if (accumColor.a > 0.99) break;
      } else {
        maxVal = max(maxVal, sampleVal);
      }
    } else {
      vec3 rgb = texture(u_volume, pos).rgb;
      if (u_renderMode == 1) {
        if (rgb.r > 0.005 || rgb.g > 0.005 || rgb.b > 0.005) { maxRGB = rgb; break; }
      } else if (u_renderMode == 2) {
        float lum = (u_invertComposite == 1) ? (1.0 - max(max(rgb.r, rgb.g), rgb.b)) : max(max(rgb.r, rgb.g), rgb.b);
        float baseAlpha = clamp((lum - u_compositeCutoff) * u_opacityScale, 0.0, 1.0);
        float refStep = (tMax - tMin) / float(u_steps);
        float alpha = 1.0 - pow(1.0 - baseAlpha, stepSize / refStep);
        accumColor.rgb += (1.0 - accumColor.a) * alpha * rgb;
        accumColor.a += (1.0 - accumColor.a) * alpha;
        if (accumColor.a > 0.99) break;
      } else {
        maxRGB = max(maxRGB, rgb);
      }
    }
    pos += step;
  }

  if (u_renderMode == 2) {
    // Composite output: apply per-channel levels to accumulated color
    if (u_nChannels == 1) {
      float outVal = applyLevels(accumColor.r);
      fragColor = vec4(outVal, outVal, outVal, 1.0);
    } else {
      float r = applyLevelsChannel(accumColor.r, u_rGain, u_rBlack, u_rWhite);
      float g = applyLevelsChannel(accumColor.g, u_gGain, u_gBlack, u_gWhite);
      float b = applyLevelsChannel(accumColor.b, u_bGain, u_bBlack, u_bWhite);
      fragColor = vec4(r, g, b, 1.0);
    }
  } else if (u_nChannels == 1) {
    float outVal = applyLevels(maxVal);
    fragColor = vec4(outVal, outVal, outVal, 1.0);
  } else {
    float r = applyLevelsChannel(maxRGB.r, u_rGain, u_rBlack, u_rWhite);
    float g = applyLevelsChannel(maxRGB.g, u_gGain, u_gBlack, u_gWhite);
    float b = applyLevelsChannel(maxRGB.b, u_bGain, u_bBlack, u_bWhite);
    fragColor = vec4(r, g, b, 1.0);
  }
}
`;
}

// ── RGBA8 packing ──

/**
 * Pack a channel-major Uint8Array (3 planes ZYX) into interleaved RGBA8.
 * @param {Uint8Array} channelMajorBuf - length 3*Z*Y*X
 * @param {number} Z
 * @param {number} Y
 * @param {number} X
 * @returns {Uint8Array} length 4*Z*Y*X, A=255
 */
export function packRGBA8(channelMajorBuf, Z, Y, X) {
  if (channelMajorBuf.length !== 3 * Z * Y * X) {
    throw new Error(`packRGBA8: buffer length ${channelMajorBuf.length} !== expected ${3 * Z * Y * X}`);
  }
  const planeSize = Z * Y * X;
  const out = new Uint8Array(4 * planeSize);
  for (let i = 0; i < planeSize; i++) {
    out[i * 4 + 0] = channelMajorBuf[i];                   // R
    out[i * 4 + 1] = channelMajorBuf[planeSize + i];       // G
    out[i * 4 + 2] = channelMajorBuf[2 * planeSize + i];   // B
    out[i * 4 + 3] = 255;                                   // A
  }
  return out;
}

// ── Auto-contrast histogram ──

/**
 * Compute p1/p99 percentiles of a uint8 volume buffer using a 256-bucket histogram.
 * For RGB (nChannels=3), computes per-channel histograms on the channel-major buffer.
 * @param {Uint8Array} buf
 * @param {number} [nChannels=1]
 * @returns {{ black: number, white: number, gain?: number, rBlack?: number, rWhite?: number, gBlack?: number, gWhite?: number, bBlack?: number, bWhite?: number }}
 */
export function computeVolumeAutoContrast(buf, nChannels = 1) {
  if (nChannels === 1 || !nChannels) {
    // Existing grayscale path — UNCHANGED
    const hist = new Uint32Array(256);
    for (let i = 0; i < buf.length; i++) hist[buf[i]]++;

    const total = buf.length;
    if (total === 0) return { black: 0, white: 255 };

    const p1Target  = total * 0.01;
    const p99Target = total * 0.99;

    let cumulative = 0;
    let black = 0;
    let white = 255;

    for (let v = 0; v < 256; v++) {
      cumulative += hist[v];
      if (cumulative < p1Target)  black = v;
      if (cumulative < p99Target) white = v;
    }

    if (black >= white) {
      black = 0;
      white = 255;
    }

    return { black, white };
  }

  // RGB: per-channel histograms on channel-major buffer
  const planeSize = buf.length / 3;
  const result = { gain: 1.0, black: 0, white: 255, rGain: 1.0, gGain: 1.0, bGain: 1.0 };
  const names = ['r', 'g', 'b'];
  for (let ch = 0; ch < 3; ch++) {
    const hist = new Uint32Array(256);
    const offset = ch * planeSize;
    for (let i = 0; i < planeSize; i++) hist[buf[offset + i]]++;
    // p1/p99 percentiles
    let cum = 0, bk = 0, wt = 255;
    const p1 = planeSize * 0.01, p99 = planeSize * 0.99;
    for (let v = 0; v < 256; v++) {
      cum += hist[v];
      if (cum < p1) bk = v;
      if (cum < p99) wt = v;
    }
    if (bk >= wt) { bk = 0; wt = 255; }  // guard for uniform channels
    result[names[ch] + 'Black'] = bk;
    result[names[ch] + 'White'] = wt;
  }
  return result;
}

// ── Uniform setup ──

/**
 * Set all shared uniforms on the current shader program.
 * @param {WebGL2RenderingContext} gl
 * @param {WebGLProgram} program
 * @param {object} params
 */
export function setupUniforms(gl, program, params) {
  const loc = (name) => gl.getUniformLocation(program, name);
  gl.uniformMatrix4fv(loc('u_mvp'), false, params.mvp);
  gl.uniform1f(loc('u_gain'), params.gain ?? 1.0);
  gl.uniform1f(loc('u_black'), params.black ?? 0);
  gl.uniform1f(loc('u_white'), params.white ?? 255);
  gl.uniform1f(loc('u_rGain'),  params.rGain  ?? params.gain ?? 1.0);
  gl.uniform1f(loc('u_rBlack'), params.rBlack ?? params.black ?? 0);
  gl.uniform1f(loc('u_rWhite'), params.rWhite ?? params.white ?? 255);
  gl.uniform1f(loc('u_gGain'),  params.gGain  ?? params.gain ?? 1.0);
  gl.uniform1f(loc('u_gBlack'), params.gBlack ?? params.black ?? 0);
  gl.uniform1f(loc('u_gWhite'), params.gWhite ?? params.white ?? 255);
  gl.uniform1f(loc('u_bGain'),  params.bGain  ?? params.gain ?? 1.0);
  gl.uniform1f(loc('u_bBlack'), params.bBlack ?? params.black ?? 0);
  gl.uniform1f(loc('u_bWhite'), params.bWhite ?? params.white ?? 255);
  gl.uniform1f(loc('u_dithering'), params.dithering ?? 0.5);
  gl.uniform1f(loc('u_quality'), params.quality ?? 1.0);
  const vs = params.voxelSize || [1.0, 1.0, 1.0];
  gl.uniform3f(loc('u_voxelSize'), vs[0], vs[1], vs[2]);
  gl.uniform1i(loc('u_nChannels'), params.nChannels ?? 1);
  gl.uniform1i(loc('u_steps'), params.steps ?? 256);
  gl.uniform3f(loc('u_clipMin'), params.clipMin?.[0] ?? 0, params.clipMin?.[1] ?? 0, params.clipMin?.[2] ?? 0);
  gl.uniform3f(loc('u_clipMax'), params.clipMax?.[0] ?? 1, params.clipMax?.[1] ?? 1, params.clipMax?.[2] ?? 1);
  gl.uniform1i(loc('u_renderMode'), params.renderMode ?? 0);
  gl.uniform1f(loc('u_compositeCutoff'), params.compositeCutoff ?? 0.0);
  gl.uniform1f(loc('u_opacityScale'), params.opacityScale ?? 10.0);
  gl.uniform1i(loc('u_invertComposite'), params.invertComposite ? 1 : 0);
  if (params.resolution) {
    gl.uniform2f(loc('u_resolution'), params.resolution[0], params.resolution[1]);
  }
  if (params.invMVP) {
    gl.uniformMatrix4fv(loc('u_invMVP'), false, params.invMVP);
  }
  if (params.cameraPos) {
    gl.uniform3f(loc('u_cameraPos'), params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
  }
}

// ── Renderer factory ──

// ── Wireframe shaders (M7.5 Increment 2) ──

export const WIREFRAME_VERT_SRC = `#version 300 es
precision highp float;
uniform mat4 u_mvp;
uniform vec3 u_clipMin;
uniform vec3 u_clipMax;

// 12 edges x 2 endpoints = 24 vertices
const int EDGES[24] = int[24](
  0,1, 1,3, 3,2, 2,0,
  4,5, 5,7, 7,6, 6,4,
  0,4, 1,5, 2,6, 3,7
);

void main() {
  int cornerIdx = EDGES[gl_VertexID];
  vec3 corner = vec3(
    ((cornerIdx & 1) != 0) ? u_clipMax.x : u_clipMin.x,
    ((cornerIdx & 2) != 0) ? u_clipMax.y : u_clipMin.y,
    ((cornerIdx & 4) != 0) ? u_clipMax.z : u_clipMin.z
  );
  gl_Position = u_mvp * vec4(corner - 0.5, 1.0);
}
`;

export const WIREFRAME_FRAG_SRC = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(1.0, 1.0, 1.0, 0.3);
}
`;

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('Shader compile error: ' + log);
  }
  return s;
}

/**
 * Create a WebGL2 volume renderer on the given canvas.
 * @param {HTMLCanvasElement} canvas
 * @param {object} [opts={}]
 * @param {number} [opts.steps=256]
 * @returns {VolumeRenderer}
 */
export function createVolumeRenderer(canvas, opts = {}) {
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 context unavailable');

  const max3DTextureSize = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
  const steps = opts.steps || 256;

  // Compile shaders
  const fragSrc = buildMIPShader({ steps });
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);

  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Program link error: ' + gl.getProgramInfoLog(program));
  }

  // Full-screen quad VAO (NDC pass-through, [-1, 1])
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1,
     1, -1,
    -1,  1,
     1,  1,
  ]), gl.STATIC_DRAW);

  const aPos = gl.getAttribLocation(program, 'a_position');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  // Wireframe shader program (M7.5 Increment 2)
  const wfVs = compileShader(gl, gl.VERTEX_SHADER, WIREFRAME_VERT_SRC);
  const wfFs = compileShader(gl, gl.FRAGMENT_SHADER, WIREFRAME_FRAG_SRC);
  const wfProgram = gl.createProgram();
  gl.attachShader(wfProgram, wfVs);
  gl.attachShader(wfProgram, wfFs);
  gl.linkProgram(wfProgram);
  if (!gl.getProgramParameter(wfProgram, gl.LINK_STATUS)) {
    throw new Error('Wireframe program link error: ' + gl.getProgramInfoLog(wfProgram));
  }
  // Empty VAO for gl_VertexID-only draw (no VBO needed)
  const wfVao = gl.createVertexArray();

  // Context loss handler
  let contextLost = false;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
  });

  let volumeTexture = null;
  let currentNChannels = 1;
  let destroyed = false;

  const renderer = {
    gl,
    program,
    canvas,

    /**
     * Upload a volume buffer to a 3D texture.
     * @param {Uint8Array} buf - channel-major flat buffer
     * @param {object} dims - { nChannels, Z, Y, X }
     * @param {number[]} [voxelSize=[1,1,1]]
     */
    uploadVolume(buf, dims, voxelSize = [1.0, 1.0, 1.0]) {
      const { nChannels, Z, Y, X } = dims;

      // MAX_3D_TEXTURE_SIZE guard
      if (Z > max3DTextureSize || Y > max3DTextureSize || X > max3DTextureSize) {
        throw new Error(
          `Volume dimension exceeds MAX_3D_TEXTURE_SIZE (${max3DTextureSize}): ` +
          `Z=${Z}, Y=${Y}, X=${X}`
        );
      }

      if (volumeTexture) gl.deleteTexture(volumeTexture);

      volumeTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, volumeTexture);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

      if (nChannels === 1) {
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, X, Y, Z, 0, gl.RED, gl.UNSIGNED_BYTE, buf);
      } else {
        const packed = packRGBA8(buf, Z, Y, X);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, X, Y, Z, 0, gl.RGBA, gl.UNSIGNED_BYTE, packed);
      }

      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      currentNChannels = nChannels;
      renderer._voxelSize = voxelSize;
      renderer._dims = dims;
    },

    /**
     * Render a MIP frame.
     * @param {Float32Array} mvp        - 4x4 column-major MVP matrix
     * @param {Float32Array} invMVP     - 4x4 column-major inverse-MVP matrix
     * @param {number[]}     cameraPos  - [x, y, z] camera position in texture space
     * @param {object}       renderState - { gain, black, white, quality, dithering, steps, nChannels }
     */
    renderMIP(mvp, invMVP, cameraPos, renderState = {}) {
      if (contextLost || destroyed || !volumeTexture) return;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(program);
      gl.bindVertexArray(vao);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, volumeTexture);
      gl.uniform1i(gl.getUniformLocation(program, 'u_volume'), 0);

      setupUniforms(gl, program, {
        mvp,
        invMVP,
        cameraPos,
        resolution: [canvas.width, canvas.height],
        voxelSize: renderer._voxelSize || [1, 1, 1],
        nChannels: currentNChannels,
        gain: renderState.gain ?? 1.0,
        black: renderState.black ?? 0,
        white: renderState.white ?? 255,
        rGain: renderState.rGain, rBlack: renderState.rBlack, rWhite: renderState.rWhite,
        gGain: renderState.gGain, gBlack: renderState.gBlack, gWhite: renderState.gWhite,
        bGain: renderState.bGain, bBlack: renderState.bBlack, bWhite: renderState.bWhite,
        dithering: renderState.dithering ?? 0.5,
        quality: renderState.quality ?? 1.0,
        steps: renderState.steps ?? steps,
        clipMin: renderState.clipMin,
        clipMax: renderState.clipMax,
        renderMode: renderState.renderMode,
        compositeCutoff: renderState.compositeCutoff,
        opacityScale: renderState.opacityScale,
        invertComposite: renderState.invertComposite,
      });

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);

      // Update render-status sentinel
      const statusEl = typeof document !== 'undefined'
        ? document.getElementById('render-status')
        : null;
      if (statusEl) {
        statusEl.textContent = `[PASS] ${Date.now()}`;
      }
      if (typeof window !== 'undefined') {
        window.lastModelMatrix = new Float32Array(mvp);
      }
    },

    /**
     * Render wireframe overlay showing the clip box edges.
     * Must be called AFTER renderMIP with the same MVP matrix.
     * @param {Float32Array} mvp - 4x4 column-major MVP matrix (same as main render)
     * @param {number[]} clipMin - [x, y, z] clip min bounds
     * @param {number[]} clipMax - [x, y, z] clip max bounds
     */
    renderWireframe(mvp, clipMin, clipMax) {
      if (contextLost || destroyed) return;

      gl.useProgram(wfProgram);
      gl.bindVertexArray(wfVao);

      gl.uniformMatrix4fv(gl.getUniformLocation(wfProgram, 'u_mvp'), false, mvp);
      gl.uniform3f(gl.getUniformLocation(wfProgram, 'u_clipMin'),
        clipMin[0] ?? 0, clipMin[1] ?? 0, clipMin[2] ?? 0);
      gl.uniform3f(gl.getUniformLocation(wfProgram, 'u_clipMax'),
        clipMax[0] ?? 1, clipMax[1] ?? 1, clipMax[2] ?? 1);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.LINES, 0, 24);
      gl.disable(gl.BLEND);

      gl.bindVertexArray(null);
    },

    /**
     * Set a named uniform value.
     * @param {string} name
     * @param {number} value
     */
    setUniform(name, value) {
      if (contextLost || destroyed) return;
      gl.useProgram(program);
      const loc = gl.getUniformLocation(program, name);
      if (loc !== null) gl.uniform1f(loc, value);
    },

    /**
     * Destroy renderer: cleanup WebGL resources.
     */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (volumeTexture) gl.deleteTexture(volumeTexture);
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      // Wireframe cleanup
      gl.deleteVertexArray(wfVao);
      gl.deleteProgram(wfProgram);
      gl.deleteShader(wfVs);
      gl.deleteShader(wfFs);
    },
  };

  return renderer;
}
