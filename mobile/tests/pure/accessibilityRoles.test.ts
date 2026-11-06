/**
 * Every `accessibilityRole` literal must be one React Native actually accepts.
 * The prop type is `string` at the edges and jest never mounts a native view,
 * so an ARIA-only name (e.g. "listbox") typechecks and tests green — then
 * Android throws "Invalid accessibility role value: …" at view creation on the
 * first open (the picker sheet crash). This scan is the CI-side stand-in for
 * the native validator. Only literal `accessibilityRole="…"` uses exist in the
 * tree today; a computed role would need a different check.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/** `AccessibilityRole` in react-native's ViewAccessibility.js. */
const RN_ROLES = new Set([
  "none",
  "button",
  "dropdownlist",
  "togglebutton",
  "link",
  "search",
  "image",
  "keyboardkey",
  "text",
  "adjustable",
  "imagebutton",
  "header",
  "summary",
  "alert",
  "checkbox",
  "combobox",
  "menu",
  "menubar",
  "menuitem",
  "progressbar",
  "radio",
  "radiogroup",
  "scrollbar",
  "spinbutton",
  "switch",
  "tab",
  "tabbar",
  "tablist",
  "timer",
  "list",
  "toolbar",
  "grid",
  "pager",
  "scrollview",
  "horizontalscrollview",
  "viewgroup",
  "webview",
  "drawerlayout",
  "slidingdrawer",
  "iconmenu",
]);

/** The RN view trees: the app and the shared ui package. */
const ROOTS = ["app", "src", "../frontend/packages/ui/src"];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out;
}

describe("accessibility roles stay inside React Native's set", () => {
  it("no view sets a role Android would reject at mount", () => {
    const offenders: string[] = [];
    for (const root of ROOTS) {
      for (const file of sourceFiles(root)) {
        const text = readFileSync(file, "utf8");
        for (const [, role] of text.matchAll(/accessibilityRole="([^"]*)"/g)) {
          if (!RN_ROLES.has(role as string)) {
            offenders.push(`${relative(process.cwd(), file)}: ${role}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
