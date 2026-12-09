import { esc } from './util.js'

// A small build-time highlighter: comments, strings, numbers, keywords, types and calls.
const words = (s) => new Set(s.trim().split(/\s+/))

const KEYWORDS = {
  js: words(`as async await break case catch class const continue debugger default delete do else export extends false
    finally for from function get if import in instanceof let new null of return set static super switch this throw
    true try typeof undefined var void while yield`),
  glsl: words(`attribute break centroid const continue discard do else false flat for highp if in inout invariant
    layout lowp mediump out precision return smooth struct switch case default true uniform varying while #define
    #elif #else #endif #extension #if #ifdef #ifndef #include #pragma #undef #version`),
  wgsl: words(`alias break case const const_assert continue continuing default diagnostic discard else enable false fn
    for if let loop override requires return struct switch true var while @align @binding @builtin @compute @const
    @diagnostic @fragment @group @id @interpolate @invariant @location @must_use @size @vertex @workgroup_size`),
  css: words(`@container @font-face @import @keyframes @layer @media @property @supports @view-transition !important`),
  bash: words(`case cd do done echo elif else esac export fi for function if in local return then while`),
}
KEYWORDS.ts = new Set([...KEYWORDS.js, ...words(`abstract declare enum implements interface is keyof namespace private
  protected public readonly satisfies type`)])

const TYPES = {
  glsl: words(`bool bvec2 bvec3 bvec4 double float int ivec2 ivec3 ivec4 mat2 mat3 mat4 sampler2D sampler2DArray
    sampler3D samplerCube uint uvec2 uvec3 uvec4 vec2 vec3 vec4 void`),
  wgsl: words(`array atomic bool f16 f32 function i32 mat2x2 mat2x2f mat3x3 mat3x3f mat4x4 mat4x4f private ptr read
    read_write sampler sampler_comparison storage texture_2d texture_2d_array texture_3d texture_cube
    texture_depth_2d texture_storage_2d u32 uniform vec2 vec2f vec2h vec2i vec2u vec3 vec3f vec3h vec3i vec3u vec4
    vec4f vec4h vec4i vec4u workgroup write`),
}

const ALIASES = {
  javascript: 'js', mjs: 'js', cjs: 'js', jsx: 'js', typescript: 'ts', tsx: 'ts', mts: 'ts', json: 'js',
  frag: 'glsl', vert: 'glsl', fs: 'glsl', vs: 'glsl', hlsl: 'glsl', sh: 'bash', shell: 'bash', zsh: 'bash',
  console: 'bash', scss: 'css', xml: 'html', svg: 'html',
}

const LINE = String.raw`\/\/[^\n]*`
// An unclosed comment runs to the end, as in the languages themselves.
const BLOCK = String.raw`\/\*[\s\S]*?(?:\*\/|$)`
// Strings never start at an escaped quote: \" in bash, and no rescanning an unclosed string from each \".
const DQ = String.raw`(?<!\\)"(?:\\.|[^"\\\n])*"`
const SQ = String.raw`(?<!\\)'(?:\\.|[^'\\\n])*'`
const BT = String.raw`(?<!\\)\`(?:\\.|[^\`\\])*\``
// Digits, then any suffix or unit (0xff, 1e-3, 1.5f, 2u, 10px, 50%); no backtracking on long runs.
const NUM = String.raw`(?:\b\d[\d_]*(?:\.\d*)?|\B\.\d+)(?:[eE][+-]?\d+)?[\w%]*`
const WORD = String.raw`[@#!]?-{0,2}[A-Za-z_$][\w$-]*`

const rule = (comment, string, word = WORD) =>
  new RegExp(`(?<c>${comment})|(?<s>${string})|(?<n>${NUM})|(?<w>${word})`, 'g')

const RULES = {
  js: rule(`${LINE}|${BLOCK}`, `${DQ}|${SQ}|${BT}`, String.raw`#?[A-Za-z_$][\w$]*`),
  glsl: rule(`${LINE}|${BLOCK}`, DQ, String.raw`#?[A-Za-z_][\w]*`),
  wgsl: rule(`${LINE}|${BLOCK}`, DQ, String.raw`@?[A-Za-z_][\w]*`),
  css: rule(BLOCK, `${DQ}|${SQ}`),
  // A comment starts a word: not url#hash, $# or ${#array}.
  bash: rule(`(?<![^\\s;&|()])#[^\n]*`, `${DQ}|${SQ}`, String.raw`[A-Za-z_][\w-]*`),
  // Strings only as attribute values, so apostrophes in text stay plain.
  html: /(?<c><!--[\s\S]*?(?:-->|$))|(?<s>(?<==\s*)(?:"[^"]*"|'[^']*'))|(?<t><[\/!?]?[\w-]+|[\/?]?>)|(?<a>(?<![\w:@.-])[\w:@.-]+(?==))/g,
}
RULES.ts = RULES.js

export function highlight(code, lang) {
  lang = ALIASES[lang] ?? lang
  const re = RULES[lang]
  if (!re) return esc(code)
  const keywords = KEYWORDS[lang]
  const types = TYPES[lang]
  let out = ''
  let last = 0
  for (const m of code.matchAll(re)) {
    const text = m[0]
    const end = m.index + text.length
    let cls = m.groups.c ? 'c' : m.groups.s ? 's' : m.groups.n ? 'n' : m.groups.t ? 'k' : m.groups.a ? 't' : ''
    if (m.groups.w) {
      if (keywords?.has(text)) cls = 'k'
      else if (types?.has(text) || (RULES[lang] === RULES.js && /^[A-Z][a-z]/.test(text))) cls = 't'
      else if (/^\s*\(/.test(code.slice(end, end + 24))) cls = 'f'
      else if (lang === 'css' && /^\s*:/.test(code.slice(end, end + 8)) && /^[a-z-]+$/.test(text)) cls = 't'
    }
    out += esc(code.slice(last, m.index)) + (cls ? `<span class="${cls}">${esc(text)}</span>` : esc(text))
    last = end
  }
  return out + esc(code.slice(last))
}
