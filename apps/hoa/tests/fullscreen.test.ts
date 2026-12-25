import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function readProjectFile(name: string): string {
  for (const base of [process.cwd(), resolve(process.cwd(), "apps/hoa")]) {
    const path = resolve(base, name);
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  throw new Error(`could not find ${name}`);
}

const html = readProjectFile("index.html");
const css = readProjectFile("src/screen.css");
const ts = readProjectFile("src/screen.ts");

test("big screen has an always-visible fullscreen toggle button", () => {
  assert.match(
    html,
    /<button\s+id="fullscreen-btn"\s+class="float-pill"\s+type="button"\s+aria-label="Enter fullscreen"\s+aria-pressed="false">FULLSCREEN<\/button>/,
  );
  const controlsIndex = html.indexOf('id="fullscreen-btn"');
  assert.ok(controlsIndex > 0);
  assert.ok(controlsIndex < html.indexOf('id="mute-btn"'), "button sits with floating controls");
  assert.ok(controlsIndex < html.indexOf('id="menu-overlay"'), "button is outside menu overlay");
});

test("fullscreen toggle CSS is fixed top-left, above overlays, and never hidden by state rules", () => {
  const rule = css.match(/#fullscreen-btn\s*\{([^}]*)\}/);
  assert.ok(rule, "missing #fullscreen-btn base rule");
  assert.match(rule[1], /position:\s*fixed/);
  assert.match(rule[1], /top:\s*calc\(14px \+ env\(safe-area-inset-top\)\)/);
  assert.match(rule[1], /left:\s*calc\(14px \+ env\(safe-area-inset-left\)\)/);
  const z = Number(rule[1].match(/z-index:\s*(\d+)/)?.[1]);
  assert.ok(z > 40, `z-index ${z} should sit above replaced/overlays`);
  assert.match(
    css,
    /body:not\(\.in-game\) #fullscreen-btn,\s*body\.in-game #fullscreen-btn\s*\{\s*display:\s*inline-flex !important;/,
  );
  assert.match(css, /#fullscreen-btn:focus-visible\s*\{[^}]*outline:/);
  assert.match(
    css,
    /@media \(max-width: 760px\), \(max-height: 560px\) \{[\s\S]*?#fullscreen-btn\s*\{[^}]*top:\s*calc\(8px/,
  );
  assert.match(css, /body\.blood-mode #fullscreen-btn\s*\{/);
});

test("fullscreen controller handles toggling, sync, and rejected or missing APIs", () => {
  assert.match(ts, /requestFullscreen/);
  assert.match(ts, /exitFullscreen/);
  assert.match(ts, /addEventListener\("fullscreenchange", syncFullscreenUi\)/);
  assert.match(ts, /addEventListener\("fullscreenerror", syncFullscreenUi\)/);
  assert.match(ts, /setAttribute\("aria-pressed", active \? "true" : "false"\)/);
  assert.match(
    ts,
    /setAttribute\("aria-label", active \? "Exit fullscreen" : "Enter fullscreen"\)/,
  );
  assert.match(ts, /fullscreenBtn\.textContent = active \? "EXIT FULLSCREEN" : "FULLSCREEN"/);
  assert.match(ts, /fullscreenBtn\.disabled = active \? !canExit : !canEnter/);
  assert.match(ts, /result\.catch\(\(\) => \{/);
  assert.match(
    ts,
    /fullscreenBtn\?\.addEventListener\("pointerdown", \(ev\) => \{\s*ev\.stopPropagation\(\);/,
  );
});
