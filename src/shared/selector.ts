import type { SelectorBundle } from './types';

const STABLE_ATTR_NAMES = ['name', 'role', 'aria-label', 'title', 'placeholder', 'type', 'href'];
const RANDOM_HASH_RE = /^[a-z]*[-_]?[a-z0-9]{6,}$/i;

// An id that looks machine-generated — a per-render counter / hash that will NOT
// survive to the next page load, so it must never be trusted in a selector. Catches
// three shapes, incl. the alimama one.alimama.com ids that slipped RANDOM_HASH_RE:
//   1. the existing hash-like token shape (RANDOM_HASH_RE)
//   2. a run of 4+ digits anywhere         → mx_47453 / toggle_mx_20147
//   3. a token segment ending in 3+ digits → trigger_mx_5150
export function isUnstableId(id: string): boolean {
  return RANDOM_HASH_RE.test(id)
    || /\d{4,}/.test(id)
    || /(^|[_-])\w*\d{3,}/.test(id);
}

/** Replay-time rescue for recordings made before the id heuristic hardened: neutralise
 *  `#<unstableId>` segments (mx_47453 / trigger_mx_5150 …) that were baked into the css
 *  path but regenerate every render. Mirrors the existing data-* strip — swap the dead
 *  `#id` compound for `*` so surrounding structure + the text filter can still land it,
 *  instead of dying on a `#mx_47453` that will never match again. */
export function relaxUnstableCssIds(css: string): string {
  // Match a `#id` token: `#` then word chars / hyphen (or CSS.escape backslash escapes).
  // Kept ASCII — the counter/hash ids we target are all ascii.
  return css.replace(/#((?:\\.|[\w-])+)/g, (whole: string, rawId: string) => {
    const id = rawId.replace(/\\(.)/g, '$1'); // undo CSS.escape backslashes
    return isUnstableId(id) ? '*' : whole;
  });
}

/** True when an xpath is nothing but an unstable-id lookup (`//*[@id="mx_47453"]`) — it
 *  can't survive replay and may even collide with a different element, so skip it and let
 *  text/attr scoring take over. */
export function isUnstableIdXPath(xpath: string): boolean {
  const m = xpath.match(/^\/\/\*\[@id="([^"]+)"\]$/);
  return m != null && isUnstableId(m[1]);
}

// data-* prefixes used by tracking / framework runtime — values change per
// session or per render and must NOT be encoded into selectors.
const UNSTABLE_DATA_PREFIXES = [
  'data-spm-',     // Alibaba SPM tracking (taobao / sycm / 1688 / cainiao etc.)
  'data-track-',
  'data-tracker-',
  'data-trace-',
  'data-monitor-',
  'data-react-',   // React internal markers
  'data-reactid',
  'data-v-',       // Vue scoped CSS
  'data-aurelia-',
  'data-ng-',
];

function isUnstableDataAttr(name: string): boolean {
  return UNSTABLE_DATA_PREFIXES.some((p) => name.startsWith(p));
}

export function buildSelectorBundle(el: Element): SelectorBundle {
  return {
    css: buildCssPath(el),
    xpath: buildXPath(el),
    textContent: extractText(el),
    tagName: el.tagName.toLowerCase(),
    attributes: collectAttrs(el),
  };
}

export function findElement(bundle: SelectorBundle): Element | null {
  const byCss = tryCss(bundle);
  if (byCss) return byCss;

  const byXPath = tryXPath(bundle.xpath);
  if (byXPath) return byXPath;

  return tryByTextAndAttrs(bundle);
}

function tryCss(bundle: SelectorBundle): Element | null {
  const exact = querySelectorBest(bundle.css, bundle.textContent);
  if (exact) return exact;

  // Fallback for recordings made before unstable-attr / unstable-id filtering:
  //   1. strip any [data-*="..."] tracking segment (data-spm-* was the #1 cause of
  //      CSS misses on Alibaba-ecosystem sites)
  //   2. neutralise #<unstableId> segments baked in before the id heuristic hardened
  //      (mx_47453 / trigger_mx_5150 …) — replay-time rescue for already-broken recordings.
  // Only reached when the exact css already failed, so this can only rescue, never
  // regress a currently-passing lookup.
  const relaxed = relaxUnstableCssIds(bundle.css.replace(/\[data-[\w-]+="[^"]*"\]/g, ''));
  if (relaxed !== bundle.css && relaxed.trim().length > 0) {
    return querySelectorBest(relaxed, bundle.textContent);
  }
  return null;
}

function querySelectorBest(css: string, textContent: string | null): Element | null {
  try {
    const matches = document.querySelectorAll(css);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1 && textContent) {
      for (const el of Array.from(matches)) {
        if (extractText(el) === textContent) return el;
      }
    }
  } catch {}
  return null;
}

function tryXPath(xpath: string): Element | null {
  // An xpath that is nothing but an unstable-id lookup won't survive replay and could
  // collide with a different element — skip it so text/attr scoring takes over.
  if (isUnstableIdXPath(xpath)) return null;
  try {
    const r = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
    return r.singleNodeValue as Element | null;
  } catch {
    return null;
  }
}

function tryByTextAndAttrs(bundle: SelectorBundle): Element | null {
  const candidates = document.querySelectorAll(bundle.tagName);
  let best: { el: Element; score: number } | null = null;

  for (const el of Array.from(candidates)) {
    const score = scoreCandidate(el, bundle);
    if (score > 0 && (!best || score > best.score)) {
      best = { el, score };
    }
  }
  return best?.el ?? null;
}

function scoreCandidate(el: Element, bundle: SelectorBundle): number {
  let score = 0;
  if (bundle.textContent && extractText(el) === bundle.textContent) score += 5;
  for (const [k, v] of Object.entries(bundle.attributes)) {
    if (el.getAttribute(k) === v) score += 2;
  }
  return score;
}

// Require at least this many ancestors in the CSS path before accepting a
// "uniquely matches one element" early return. Without this, recording on a
// partially loaded SPA can fix a selector like `a` (the only `<a>` so far),
// which becomes worthless on replay once the rest of the page has rendered.
const MIN_CSS_PATH_DEPTH = 3;

function buildCssPath(el: Element): string {
  const parts: string[] = [];
  let curr: Element | null = el;

  while (curr && curr !== document.body && curr.nodeType === Node.ELEMENT_NODE) {
    const piece = describeElement(curr);
    parts.unshift(piece);
    if (parts.length >= MIN_CSS_PATH_DEPTH) {
      const path = parts.join(' > ');
      try {
        if (document.querySelectorAll(path).length === 1) return path;
      } catch {}
    }
    curr = curr.parentElement;
  }
  return parts.join(' > ');
}

function describeElement(el: Element): string {
  if (el.id && /^[a-zA-Z_][\w-]*$/.test(el.id) && !isUnstableId(el.id)) {
    return `#${CSS.escape(el.id)}`;
  }

  let s = el.tagName.toLowerCase();

  const stableClasses = Array.from(el.classList)
    .filter(c => /^[a-z][a-z0-9_-]*$/i.test(c) && !RANDOM_HASH_RE.test(c) && c.length < 30)
    .slice(0, 2);
  if (stableClasses.length > 0) {
    s += '.' + stableClasses.map(c => CSS.escape(c)).join('.');
  }

  for (const attr of Array.from(el.attributes)) {
    if (
      attr.name.startsWith('data-') &&
      !isUnstableDataAttr(attr.name) &&
      attr.value &&
      attr.value.length < 40
    ) {
      s += `[${attr.name}="${attr.value.replaceAll('"', '\\"')}"]`;
      break;
    }
  }
  return s;
}

function buildXPath(el: Element): string {
  if (el.id && /^[a-zA-Z_][\w-]*$/.test(el.id) && !isUnstableId(el.id)) {
    return `//*[@id="${el.id}"]`;
  }
  const parts: string[] = [];
  let curr: Element | null = el;
  while (curr && curr.nodeType === Node.ELEMENT_NODE && curr.parentElement) {
    let nth = 1;
    let sib = curr.previousElementSibling;
    while (sib) {
      if (sib.tagName === curr.tagName) nth++;
      sib = sib.previousElementSibling;
    }
    parts.unshift(`${curr.tagName.toLowerCase()}[${nth}]`);
    curr = curr.parentElement;
    if (curr === document.body) {
      parts.unshift('body');
      break;
    }
  }
  return '//' + parts.join('/');
}

function collectAttrs(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of STABLE_ATTR_NAMES) {
    const v = el.getAttribute(a);
    if (v) out[a] = v;
  }
  for (const a of Array.from(el.attributes)) {
    if (a.name.startsWith('data-') && !isUnstableDataAttr(a.name) && a.value) {
      out[a.name] = a.value;
    }
  }
  return out;
}

export function extractText(el: Element): string | null {
  const t = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return null;
  return t.slice(0, 100);
}
