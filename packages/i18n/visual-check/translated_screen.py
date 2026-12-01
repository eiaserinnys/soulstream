"""번역한 화면 검수의 공용 함수: 사전 문구, 남은 한글, 잘림과 겹침, 픽셀 비교."""

import json
import re
from pathlib import Path

LOCALES = Path(__file__).resolve().parents[1] / "src" / "locales"
BROWSER_LOCALES = {"ko": "ko-KR", "en": "en-US", "ja": "ja-JP", "zh-Hans": "zh-CN"}
HANGUL = re.compile(r"[ᄀ-ᇿ㄰-㆏가-힣]")
# 같은 화면이 늘 같은 픽셀이 되게 한다(둥근 모서리와 글자 가장자리의 흔들림을 없앤다).
RASTER_ARGS = ["--num-raster-threads=1", "--disable-partial-raster", "--disable-skia-runtime-opts", "--font-render-hinting=none"]

SCREEN_TEXT_JS = """
() => {
  const values = [document.title];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement.closest('script, style')) values.push(node.textContent);
  }
  for (const element of document.querySelectorAll('*')) {
    for (const name of ['title', 'aria-label', 'placeholder', 'alt', 'aria-description']) {
      if (element.hasAttribute(name)) values.push(element.getAttribute(name));
    }
  }
  return values.map((value) => value.trim()).filter(Boolean);
}
"""

LAYOUT_JS = """
(root) => {
  const scope = root ? document.querySelector(root) : document.body;
  const viewport = document.documentElement.clientWidth;
  const hidden = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return true;
    }
    return false;
  };
  const textRects = (element) => {
    const range = document.createRange();
    const rects = [];
    for (const node of element.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    }
    return rects;
  };
  const label = (element) => `${element.tagName.toLowerCase()} "${element.textContent.trim().slice(0, 40)}"`;
  const issues = [];
  const ellipsized = [];
  const boxes = [];
  for (const element of scope.querySelectorAll('*')) {
    if (element.closest('script, style, svg') || hidden(element)) continue;
    const rects = textRects(element);
    if (!rects.length) continue;
    if (rects.every((rect) => rect.width < 1)) {
      issues.push(`zero-width ${label(element)}`);
      continue;
    }
    let shown = rects.map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const box = node.getBoundingClientRect();
      const cut = shown.some((rect) => rect.right > box.right + 1 || rect.left < box.left - 1);
      if (cut && style.textOverflow === 'ellipsis') ellipsized.push(label(element));
      else if (cut && (style.overflowX === 'hidden' || style.overflowX === 'clip')) issues.push(`clipped ${label(element)}`);
      // 줄 수 말줄임(line clamp)은 데이터를 일부러 자르는 것이라 세로 잘림에서 뺀다.
      if (['hidden', 'clip'].includes(style.overflowY) && style.webkitLineClamp === 'none'
          && shown.some((rect) => rect.bottom > box.bottom + 2 || rect.top < box.top - 2)) {
        issues.push(`clipped vertically ${label(element)}`);
      }
      shown = shown
        .map((rect) => ({ left: Math.max(rect.left, box.left), right: Math.min(rect.right, box.right),
          top: Math.max(rect.top, box.top), bottom: Math.min(rect.bottom, box.bottom) }))
        .filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
    }
    if (shown.some((rect) => rect.right > viewport + 1 || rect.left < -1)) issues.push(`off-screen ${label(element)}`);
    if (element.closest('button, h1, h2, h3, label, strong') && new Set(rects.map((rect) => Math.round(rect.top))).size > 1) {
      issues.push(`wrapped ${label(element)}`);
    }
    boxes.push({ element, rects: shown });
  }
  for (const control of scope.querySelectorAll('button, input, [role=combobox]')) {
    if (!hidden(control)) boxes.push({ element: control, rects: [control.getBoundingClientRect()] });
  }
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const first = boxes[i];
      const second = boxes[j];
      if (first.element.contains(second.element) || second.element.contains(first.element)) continue;
      const crosses = first.rects.some((a) => second.rects.some((b) =>
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1));
      if (crosses) issues.push(`overlap ${label(first.element)} / ${label(second.element)}`);
    }
  }
  for (const input of scope.querySelectorAll('input[placeholder]')) {
    if (hidden(input) || input.value) continue;
    const style = getComputedStyle(input);
    const context = document.createElement('canvas').getContext('2d');
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (context.measureText(input.placeholder).width > room + 1) issues.push(`clipped placeholder "${input.placeholder}"`);
  }
  for (const element of scope.querySelectorAll('*')) {
    if (['auto', 'scroll'].includes(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth + 1 && !hidden(element)) {
      issues.push(`scrolls sideways inside ${label(element)}`);
    }
  }
  if (document.documentElement.scrollWidth > viewport) issues.push(`page scrolls sideways ${document.documentElement.scrollWidth}>${viewport}`);
  return { issues, ellipsized };
}
"""


def dictionary_text(language: str, key: str, **values) -> str:
    namespace, *path = key.split(".")
    node = json.loads((LOCALES / language / f"{namespace}.json").read_text(encoding="utf-8"))
    for part in path:
        node = node[part]
    text = re.sub(r"</?\w+>", "", node)
    for name, value in values.items():
        text = re.sub(r"\{\{\s*" + name + r"(\s*,[^}]*)?\}\}", lambda _: str(value), text)
    return text


def hangul_left(page, data: tuple[str, ...] = ()) -> list[str]:
    left = []
    for value in page.evaluate(SCREEN_TEXT_JS):
        for item in data:
            value = value.replace(item, "")
        if HANGUL.search(value):
            left.append(value)
    return left


def compare_captures(before: Path, after: Path) -> list[dict]:
    from PIL import Image, ImageChops

    results = []
    names = sorted({p.name for p in before.glob("*.png")} | {p.name for p in after.glob("*.png")})
    if not names:
        raise ValueError(f"비교할 캡처가 없다: {before}, {after}")
    for name in names:
        first, second = before / name, after / name
        if not first.exists() or not second.exists():
            results.append({"name": name, "missing": "before" if not first.exists() else "after"})
            continue
        a = Image.open(first).convert("RGB")
        b = Image.open(second).convert("RGB")
        if a.size != b.size:
            results.append({"name": name, "size": [a.size, b.size]})
            continue
        difference = ImageChops.difference(a, b)
        red, green, blue = difference.split()
        strongest = ImageChops.lighter(ImageChops.lighter(red, green), blue)
        changed = a.width * a.height - strongest.histogram()[0]
        results.append({"name": name, "pixels": changed, "box": difference.getbbox()})
    return results
