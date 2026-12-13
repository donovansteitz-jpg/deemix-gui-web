import { useEffect, useRef, useState } from 'react';
import type { ButterchurnVisualizer } from 'butterchurn';
import type { ButterchurnPreset } from 'butterchurn-presets';
import type { PlayerTrack } from '../player';
import { Cover } from '../ui';

const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/** MilkDrop-like feedback pass: warp and swirl the last frame, then paint rings. */
const FEEDBACK_SHADER = `#version 300 es
precision highp float;
uniform sampler2D uPrev;
uniform vec2 uViewport;
uniform float uTime;
uniform float uBass;
uniform float uMid;
uniform float uTreble;
uniform float uLevel;
uniform float uHue;
in vec2 vUv;
out vec4 outColor;

vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}

void main() {
  float aspect = uViewport.x / max(uViewport.y, 1.0);
  vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);
  float radius = length(p);
  float angle = atan(p.y, p.x);

  angle += (0.02 + 0.05 * uBass + 0.012 * sin(uTime * 0.31)) * (0.35 + radius);
  float warped = radius * (0.999 + 0.004 * uBass + 0.0015 * sin(uTime * 0.37));

  vec2 source = vec2(cos(angle), sin(angle)) * warped;
  vec2 uv = clamp(0.5 + source / vec2(aspect, 1.0), 0.002, 0.998);

  vec3 color = texture(uPrev, uv).rgb * (0.945 - 0.012 * uLevel);
  color.r = mix(color.r, texture(uPrev, clamp(uv * 1.003, 0.002, 0.998)).r, 0.3);
  color.b = mix(color.b, texture(uPrev, clamp(uv * 0.997, 0.002, 0.998)).b, 0.3);

  // Each frame adds a little light. The feedback multiplies the input by
  // about 16, so keep these values small and let the display pass tone map.
  vec3 ink = hsv2rgb(vec3(fract(uHue + warped * 0.55 - uTime * 0.02), 0.78, 1.0));
  float rings = smoothstep(0.88, 1.0, sin(radius * 22.0 - uTime * 2.2 - uBass * 3.0)) * (0.3 + 0.8 * uBass);
  float petals = smoothstep(0.2, 1.0, cos(angle * 3.0 - radius * 7.0 + uTime * 0.9)) * smoothstep(0.95, 0.15, radius) * (0.18 + 0.7 * uMid);
  float thin = smoothstep(0.985, 1.0, sin(radius * 40.0 - uTime * 3.0)) * (0.15 + 0.6 * uBass);
  color += ink * (rings + petals + thin) * 0.026;

  float rays = pow(max(0.0, cos(angle * 7.0 - uTime * 0.6)), 24.0) * smoothstep(1.0, 0.2, radius) * (0.1 + 0.5 * uTreble);
  color += hsv2rgb(vec3(fract(uHue + 0.5), 0.6, 1.0)) * rays * 0.018;

  // Three drifting light blobs make the flowing colour clouds.
  for (int index = 0; index < 3; index += 1) {
    float fi = float(index);
    vec2 offset = 0.34 * vec2(cos(uTime * 0.31 + fi * 2.09), sin(uTime * 0.24 + fi * 1.71)) * (0.5 + 0.5 * uBass);
    float dist = length(p - offset);
    float glow = 0.0018 / (0.0018 + dist * dist * 16.0);
    color += hsv2rgb(vec3(fract(uHue + 0.16 * fi + 0.12), 0.72, 1.0)) * glow * (0.009 + 0.016 * uLevel);
  }

  float bloom = 0.0007 / (0.0007 + warped * warped * 7.0);
  color += hsv2rgb(vec3(fract(uHue + 0.45), 0.45, 1.0)) * bloom * (0.05 + 0.6 * uBass) * 0.03;

  outColor = vec4(clamp(color, 0.0, 4.0), 1.0);
}`;

const DISPLAY_SHADER = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uViewport;
uniform float uTime;
in vec2 vUv;
out vec4 outColor;

void main() {
  float aspect = uViewport.x / max(uViewport.y, 1.0);
  vec2 centered = (vUv - 0.5) * vec2(aspect, 1.0);
  vec3 color = texture(uTex, vUv).rgb;
  color = color / (1.0 + color * 0.3);
  color = pow(max(color, vec3(0.0)), vec3(0.8));
  color *= 1.45;
  float vignette = smoothstep(1.05, 0.25, length(centered));
  color *= 0.55 + 0.45 * vignette;
  color *= 0.985 + 0.015 * sin(vUv.y * uViewport.y * 1.6 + uTime * 3.0);
  outColor = vec4(color, 1.0);
}`;

export interface Bands {
  bass: number;
  mid: number;
  treble: number;
  level: number;
}

interface PresetEntry {
  name: string;
  preset: unknown;
}

/** The VHS and glitch filter remembers its last state here. */
const VHS_KEY = 'deemix-gui.vhs-filter';

function readVhs(): boolean {
  try {
    return window.localStorage.getItem(VHS_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Wait this long before the next preset, then change on the next beat. */
const PRESET_INTERVAL_MS = 10_000;
/** Seconds to blend from the old preset into the new one. */
const PRESET_BLEND_SECONDS = 2.4;

/** One drawn pixel covers this many screen pixels. Small devices use more. */
const MIN_PIXEL_SCALE = 2;
const MAX_PIXEL_SCALE = 4;
/** A draw slower than this needs coarser pixels. */
const SLOW_DRAW_MS = 10;
/** A draw faster than this can use finer pixels. */
const FAST_DRAW_MS = 3;
/** Wait this long before the pixel scale changes again. */
const SCALE_HOLD_MS = 4_000;

/**
 * Pixel doubling for the MilkDrop canvas. The shader draws into a small canvas
 * and CSS stretches it to the window. Weak hardware draws 4x coarser pixels.
 */
export class PixelScale {
  private current: number;
  private total = 0;
  private count = 0;
  private since = performance.now();

  constructor(start: number) {
    this.current = Math.min(MAX_PIXEL_SCALE, Math.max(MIN_PIXEL_SCALE, Math.round(start)));
  }

  get value(): number {
    return this.current;
  }

  /** Canvas size in pixels for a window size in CSS pixels. */
  canvasSize(width: number, height: number): { width: number; height: number } {
    return {
      width: Math.max(2, Math.round(width / this.current)),
      height: Math.max(2, Math.round(height / this.current)),
    };
  }

  /** Keep the coarsest scale that still draws smoothly. True means it changed. */
  sample(drawMs: number, now: number): boolean {
    this.total += drawMs;
    this.count += 1;
    if (now - this.since < SCALE_HOLD_MS || this.count < 30) return false;
    const average = this.total / this.count;
    this.total = 0;
    this.count = 0;
    this.since = now;
    if (average > SLOW_DRAW_MS && this.current < MAX_PIXEL_SCALE) {
      this.current += 1;
      return true;
    }
    if (average < FAST_DRAW_MS && this.current > MIN_PIXEL_SCALE) {
      this.current -= 1;
      return true;
    }
    return false;
  }
}

/** Start at 2x on strong devices and at 4x on small ones. */
export function initialPixelScale(): number {
  const cores = navigator.hardwareConcurrency || 0;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
  if ((cores > 0 && cores <= 2) || (memory > 0 && memory <= 2)) return 4;
  if ((cores > 0 && cores <= 4) || (memory > 0 && memory <= 4)) return 3;
  return MIN_PIXEL_SCALE;
}

/** A preset is usable only when it is an object with base values. */
function isPreset(value: unknown): value is ButterchurnPreset {
  if (typeof value !== 'object' || value === null) return false;
  const baseVals = (value as ButterchurnPreset).baseVals;
  return typeof baseVals === 'object' && baseVals !== null;
}

/** Keep only the presets rated 5 of 5, in a stable order. */
function topRatedPresets(presets: Record<string, ButterchurnPreset>): PresetEntry[] {
  return Object.entries(presets)
    .filter(([, preset]) => isPreset(preset))
    .map(([name, preset]) => ({ name, preset, rating: Number(preset.baseVals?.rating) || 0 }))
    .filter((entry) => entry.rating >= 5)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name, preset }) => ({ name, preset }));
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Cannot create the shader.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Shader compile failed.';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function buildProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('Cannot create the shader program.');
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'Shader link failed.';
    gl.deleteProgram(program);
    throw new Error(log);
  }
  return program;
}

/** Ping-pong framebuffer feedback, the old MilkDrop-style look. */
class FeedbackRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly feedback: WebGLProgram;
  private readonly display: WebGLProgram;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private readonly targets: WebGLFramebuffer[] = [];
  private readonly textures: WebGLTexture[] = [];
  private width = 0;
  private height = 0;
  private read = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available.');
    this.gl = gl;
    this.feedback = buildProgram(gl, VERTEX_SHADER, FEEDBACK_SHADER);
    this.display = buildProgram(gl, VERTEX_SHADER, DISPLAY_SHADER);

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Cannot create the vertex array.');
    gl.bindVertexArray(vao);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
  }

  private location(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    const key = `${program === this.feedback ? 'feedback' : 'display'}:${name}`;
    if (!this.locations.has(key)) {
      this.locations.set(key, this.gl.getUniformLocation(program, name));
    }
    return this.locations.get(key) ?? null;
  }

  resize(width: number, height: number): void {
    const gl = this.gl;
    // Cap the feedback buffer near 0.9 megapixel so trails stay sharp on a
    // large screen but the shader work stays cheap.
    const scale = Math.min(1, Math.sqrt(900_000 / Math.max(width * height, 1)));
    const simWidth = Math.max(240, Math.round(width * scale));
    const simHeight = Math.max(160, Math.round(height * scale));
    if (simWidth === this.width && simHeight === this.height) return;
    this.width = simWidth;
    this.height = simHeight;

    for (const texture of this.textures) gl.deleteTexture(texture);
    for (const framebuffer of this.targets) gl.deleteFramebuffer(framebuffer);
    this.textures.length = 0;
    this.targets.length = 0;

    for (let index = 0; index < 2; index += 1) {
      const texture = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      if (!texture || !framebuffer) throw new Error('Cannot create the feedback buffers.');
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, simWidth, simHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.textures.push(texture);
      this.targets.push(framebuffer);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.read = 0;
  }

  frame(time: number, bands: Bands, hue: number): void {
    const gl = this.gl;
    if (this.width === 0 || this.height === 0) return;
    const write = 1 - this.read;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[write]);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.feedback);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[this.read]);
    gl.uniform1i(this.location(this.feedback, 'uPrev'), 0);
    gl.uniform2f(this.location(this.feedback, 'uViewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(this.location(this.feedback, 'uTime'), time);
    gl.uniform1f(this.location(this.feedback, 'uBass'), bands.bass);
    gl.uniform1f(this.location(this.feedback, 'uMid'), bands.mid);
    gl.uniform1f(this.location(this.feedback, 'uTreble'), bands.treble);
    gl.uniform1f(this.location(this.feedback, 'uLevel'), bands.level);
    gl.uniform1f(this.location(this.feedback, 'uHue'), hue);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.display);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[write]);
    gl.uniform1i(this.location(this.display, 'uTex'), 0);
    gl.uniform2f(this.location(this.display, 'uViewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(this.location(this.display, 'uTime'), time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.read = write;
  }

  dispose(): void {
    const gl = this.gl;
    for (const texture of this.textures) gl.deleteTexture(texture);
    for (const framebuffer of this.targets) gl.deleteFramebuffer(framebuffer);
    this.textures.length = 0;
    this.targets.length = 0;
    gl.deleteProgram(this.feedback);
    gl.deleteProgram(this.display);
  }
}

/**
 * Plays the best-rated MilkDrop presets through Butterchurn and changes preset
 * on a beat. If Butterchurn cannot start, the old feedback shader takes over.
 */
export class MilkdropRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly getAnalyser: () => AnalyserNode | null;
  private visualizer: ButterchurnVisualizer | null = null;
  private fallback: FeedbackRenderer | null = null;
  private presets: PresetEntry[] = [];
  private presetIndex = -1;
  private startup: Promise<void> | null = null;
  private failed = false;
  private disposed = false;
  private width = 0;
  private height = 0;
  private beatFloor = 0;
  private lastBeat = 0;
  private lastChange = 0;
  private badPresets = new Set<string>();
  private currentPreset: string | null = null;
  private renderErrors = 0;

  constructor(canvas: HTMLCanvasElement, getAnalyser: () => AnalyserNode | null) {
    this.canvas = canvas;
    this.getAnalyser = getAnalyser;
  }

  private start(): void {
    if (this.startup || this.visualizer || this.failed) return;
    const analyser = this.getAnalyser();
    if (!analyser) return;
    const context = analyser.context as AudioContext;
    this.startup = Promise.all([import('butterchurn'), import('butterchurn-presets')])
      .then(([butterchurn, presetPack]) => {
        if (this.disposed) return;
        const entries = topRatedPresets(presetPack.default.getPresets());
        if (entries.length === 0) throw new Error('No top-rated presets found.');
        const visualizer = butterchurn.default.createVisualizer(context, this.canvas, {
          width: Math.max(this.canvas.width, 2),
          height: Math.max(this.canvas.height, 2),
          pixelRatio: 1,
        });
        visualizer.connectAudio(analyser);
        this.presets = entries;
        this.visualizer = visualizer;
        if (this.width > 0 && this.height > 0) {
          visualizer.setRendererSize(this.width, this.height);
        }
        this.showNextPreset(0);
        this.lastChange = performance.now();
      })
      .catch((reason: unknown) => {
        console.warn('MilkDrop presets could not start. The old look is used instead.', reason);
        this.failed = true;
        this.useFallback();
      })
      .finally(() => {
        this.startup = null;
      });
  }

  private useFallback(): void {
    if (this.fallback) return;
    try {
      this.fallback = new FeedbackRenderer(this.canvas);
      if (this.width > 0 && this.height > 0) this.fallback.resize(this.width, this.height);
    } catch {
      this.fallback = null;
    }
  }

  /** Use the old look when no preset can draw. */
  private giveUp(): void {
    this.visualizer = null;
    this.currentPreset = null;
    this.failed = true;
    this.useFallback();
  }

  /** Find the next preset that did not fail in this session. */
  private nextPreset(): PresetEntry | null {
    for (let step = 0; step < this.presets.length; step += 1) {
      this.presetIndex = (this.presetIndex + 1) % this.presets.length;
      const entry = this.presets[this.presetIndex];
      if (entry && !this.badPresets.has(entry.name)) return entry;
    }
    return null;
  }

  /** Skip a preset that failed and show the next one, or use the old look. */
  private rejectPreset(name: string, reason: unknown): void {
    this.badPresets.add(name);
    this.currentPreset = null;
    this.renderErrors = 0;
    console.warn(`MilkDrop preset "${name}" failed. It is skipped.`, reason);
    if (this.badPresets.size >= this.presets.length) {
      this.giveUp();
      return;
    }
    this.showNextPreset(0);
  }

  /** Move to the next top-rated preset and blend into it. */
  private showNextPreset(blend: number): void {
    const visualizer = this.visualizer;
    if (!visualizer) return;
    const entry = this.nextPreset();
    if (!entry) {
      this.giveUp();
      return;
    }
    try {
      visualizer.loadPreset(entry.preset, blend);
      this.currentPreset = entry.name;
      this.renderErrors = 0;
    } catch (reason) {
      this.rejectPreset(entry.name, reason);
    }
  }

  /** Change preset on a bass peak, about once every ten seconds. */
  private trackBeat(now: number, bass: number): void {
    this.beatFloor += (bass - this.beatFloor) * 0.01;
    const threshold = Math.max(0.06, this.beatFloor * 1.1);
    if (bass < threshold || now - this.lastBeat < 280) return;
    this.lastBeat = now;
    if (now - this.lastChange < PRESET_INTERVAL_MS) return;
    this.lastChange = now;
    this.showNextPreset(PRESET_BLEND_SECONDS);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.visualizer?.setRendererSize(width, height);
    this.fallback?.resize(width, height);
  }

  frame(time: number, bands: Bands, hue: number): void {
    if (this.visualizer) {
      const visualizer = this.visualizer;
      const name = this.currentPreset;
      try {
        visualizer.render();
        this.renderErrors = 0;
      } catch (reason) {
        this.renderErrors += 1;
        // Three failed frames in a row mean this preset cannot draw.
        if (name && this.renderErrors >= 3) this.rejectPreset(name, reason);
        return;
      }
      this.trackBeat(time * 1000, bands.bass);
      return;
    }
    if (this.fallback) {
      this.fallback.frame(time, bands, hue);
      return;
    }
    if (!this.failed) this.start();
  }

  dispose(): void {
    this.disposed = true;
    this.fallback?.dispose();
    this.fallback = null;
    this.visualizer = null;
  }
}

export function average(values: Uint8Array, from: number, to: number): number {
  let sum = 0;
  let count = 0;
  for (let index = from; index < Math.min(to, values.length); index += 1) {
    sum += values[index] ?? 0;
    count += 1;
  }
  return count === 0 ? 0 : sum / count;
}

/** Drawing without WebGL keeps the view usable on old browsers. */
export function drawFallback(
  canvas: HTMLCanvasElement,
  time: number,
  bands: Bands,
  hue: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const cx = width / 2;
  const cy = height / 2;
  ctx.fillStyle = 'rgba(4, 4, 10, 0.22)';
  ctx.fillRect(0, 0, width, height);
  const radius = Math.min(width, height) * 0.38;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(time * 0.2);
  for (let index = 0; index < 72; index += 1) {
    const angle = (index / 72) * Math.PI * 2;
    const wave = 0.55 + 0.45 * Math.sin(time * 2.2 + index * 0.7) * (0.4 + bands.level);
    ctx.strokeStyle = `hsl(${(hue * 360 + index * 5) % 360} 85% ${45 + 25 * wave}%)`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    ctx.lineTo(Math.cos(angle) * radius * (1.15 + 0.3 * wave), Math.sin(angle) * radius * (1.15 + 0.3 * wave));
    ctx.stroke();
  }
  ctx.restore();
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <path d="M8 5h3v14H8V5Zm5 0h3v14h-3V5Z" fill="currentColor" />
    </svg>
  );
}

function PreviousIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <path
        d="M18 6v12l-9-6 9-6ZM6 5v14"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function NextIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <path
        d="M6 6v12l9-6-9-6ZM18 5v14"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface VisualizerProps {
  track: PlayerTrack;
  playing: boolean;
  getAnalyser: () => AnalyserNode | null;
  onToggle: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
  /** When on, the field also runs behind the app. */
  background: boolean;
  onToggleBackground: () => void;
}

export function Visualizer({
  track,
  playing,
  getAnalyser,
  onToggle,
  onNext,
  onPrevious,
  onClose,
  background,
  onToggleBackground,
}: VisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [vhs, setVhs] = useState<boolean>(readVhs);

  const toggleVhs = (): void => {
    setVhs((value) => {
      const next = !value;
      try {
        window.localStorage.setItem(VHS_KEY, next ? 'on' : 'off');
      } catch {
        // The choice still holds for this visit.
      }
      return next;
    });
  };

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sectionRef.current?.querySelector<HTMLElement>('.visualizer-close')?.focus();

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !sectionRef.current) return;
      const items = Array.from(
        sectionRef.current.querySelectorAll<HTMLElement>('button:not(:disabled)'),
      );
      if (items.length === 0) return;
      const first = items[0] as HTMLElement;
      const last = items[items.length - 1] as HTMLElement;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previousFocus?.focus();
    };
  }, [onClose]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: MilkdropRenderer | null = null;
    try {
      renderer = new MilkdropRenderer(canvas, getAnalyser);
    } catch {
      renderer = null;
    }

    const scale = new PixelScale(initialPixelScale());
    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      const size = scale.canvasSize(rect.width, rect.height);
      canvas.width = size.width;
      canvas.height = size.height;
      if (renderer) {
        try {
          renderer.resize(canvas.width, canvas.height);
        } catch {
          renderer?.dispose();
          renderer = null;
        }
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const smoothed: Bands = { bass: 0, mid: 0, treble: 0, level: 0 };
    let spectrum: Uint8Array | null = null;
    let spectrumFor: AnalyserNode | null = null;
    let lastSignal = 0;
    let frame = 0;

    const loop = (now: number): void => {
      const time = now / 1000;
      const analyser = getAnalyser();
      let bass = 0;
      let mid = 0;
      let treble = 0;
      let level = 0;

      if (analyser && analyser !== spectrumFor) {
        spectrumFor = analyser;
        spectrum = new Uint8Array(analyser.frequencyBinCount);
      }

      if (analyser && spectrum) {
        analyser.getByteFrequencyData(spectrum as Uint8Array<ArrayBuffer>);
        bass = average(spectrum, 1, 8) / 255;
        mid = average(spectrum, 8, 60) / 255;
        treble = average(spectrum, 60, 240) / 255;
        level = Math.max(bass, mid * 0.9, treble * 0.8);
      }

      if (level > 0.02) lastSignal = now;
      if (now - lastSignal > 1500) {
        // A synthetic kick keeps the presets moving while the audio is blocked.
        const pulse = Math.max(0, Math.sin(time * Math.PI * 4)) ** 6;
        bass = 0.24 + 0.5 * pulse;
        mid = 0.2 + 0.18 * Math.sin(time * 3.4 + 1.3) ** 2;
        treble = 0.16 + 0.16 * Math.sin(time * 5.2 + 2.1) ** 2;
        level = 0.28 + 0.12 * Math.sin(time * 1.7) ** 2;
      }

      smoothed.bass += (bass - smoothed.bass) * 0.22;
      smoothed.mid += (mid - smoothed.mid) * 0.22;
      smoothed.treble += (treble - smoothed.treble) * 0.25;
      smoothed.level += (level - smoothed.level) * 0.2;

      const hue = (0.58 + time * 0.05 + smoothed.bass * 0.05) % 1;
      const drawStart = performance.now();
      if (renderer) renderer.frame(time, smoothed, hue);
      else drawFallback(canvas, time, smoothed, hue);
      if (scale.sample(performance.now() - drawStart, now)) resize();

      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer?.dispose();
    };
  }, [getAnalyser]);

  return (
    <section
      className={`visualizer ${vhs ? 'is-vhs' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="Visualizer"
      ref={sectionRef}
    >
      <canvas className="visualizer-canvas" ref={canvasRef} aria-hidden="true" />

      {/* Cheap VHS look: flat overlays plus compositor-only movement. */}
      <div className={`visualizer-vhs ${vhs ? 'is-on' : ''}`} aria-hidden="true">
        <div className="visualizer-vhs-tint" />
        <div className="visualizer-vhs-scan" />
        <div className="visualizer-vhs-grain" />
        <div className="visualizer-vhs-band" />
        <div className="visualizer-vhs-tear" />
        <div className="visualizer-vhs-flash" />
      </div>

      <button
        className={`visualizer-setting visualizer-vhs-toggle ${vhs ? 'is-on' : ''}`}
        type="button"
        aria-pressed={vhs}
        title="VHS and glitch filter over the MilkDrop field"
        onClick={toggleVhs}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
          <rect
            x="2.6"
            y="6"
            width="18.8"
            height="12"
            rx="2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <circle cx="8.4" cy="12.6" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="15.6" cy="12.6" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M4.9 18l2.1-3.2h10l2.1 3.2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
        <span>{vhs ? 'VHS on' : 'VHS off'}</span>
      </button>

      <div className="visualizer-ui">
        <div className="visualizer-top">
          <button className="visualizer-close" type="button" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
              <path
                d="M15 5l-7 7 7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>Back</span>
          </button>
          <div className="visualizer-top-right">
            <span className="visualizer-tag">Visualizer · Top rated MilkDrop presets</span>
            <button
              className={`visualizer-setting ${background ? 'is-on' : ''}`}
              type="button"
              aria-pressed={background}
              title="Use the visualizer as the app background"
              onClick={onToggleBackground}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
                <rect
                  x="3"
                  y="4.5"
                  width="18"
                  height="15"
                  rx="2.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                />
                <path
                  d="M4 16l4.2-4.2 3.6 3.6 3.1-3.1L20 16.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>{background ? 'Background on' : 'Background off'}</span>
            </button>
          </div>
        </div>

        <div className="visualizer-bottom">
          <Cover src={track.cover} alt="" className="visualizer-cover" />
          <div className="visualizer-meta">
            <h2 title={track.title}>{track.title}</h2>
            <p className="visualizer-artist" title={track.artist}>
              {track.artist}
            </p>
            <p className="visualizer-note">
              {track.source === 'preview' ? '30-second Deezer preview' : 'From your library'}
            </p>
          </div>
          <div className="visualizer-controls">
            <button
              className="visualizer-skip"
              type="button"
              onClick={onPrevious}
              aria-label="Previous track"
              title="Previous (P)"
            >
              <PreviousIcon />
            </button>
            <button
              className="visualizer-play"
              type="button"
              onClick={onToggle}
              aria-label={playing ? 'Pause preview' : 'Play preview'}
              title={playing ? 'Pause (Space)' : 'Play (Space)'}
            >
              {playing ? <PauseIcon /> : <PlayIcon />}
            </button>
            <button
              className="visualizer-skip"
              type="button"
              onClick={onNext}
              aria-label="Next track"
              title="Next (N)"
            >
              <NextIcon />
            </button>
          </div>
        </div>
      </div>

      <span className="visualizer-hint">Esc closes · Space plays or pauses · N / P change track</span>
    </section>
  );
}
