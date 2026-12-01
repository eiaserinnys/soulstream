import { expect, type Locator } from "./test";

export const footerWidths = [1440, 390, 360] as const;
const smallButtonHeight = (width: number) => width >= 640 ? 28 : 32;

export async function measureFooter(form: Locator) {
  return form.evaluate(element => {
    const box = (node: Element) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, height: r.height }; };
    const detail = element.closest(".config-detail") ?? element;
    return {
      buttons: [...element.querySelectorAll<HTMLButtonElement>(":scope > div:last-child > button")]
        .map(button => ({ ...box(button), text: button.textContent ?? "", submit: button.type === "submit" })),
      rowRight: box([...element.querySelectorAll("fieldset")].at(-1)!).right,
      addHeights: [...element.querySelectorAll("section > button")].map(button => box(button).height),
      overflow: detail.scrollWidth - detail.clientWidth,
    };
  });
}

export async function expectFooterAtEnd(form: Locator, buttonCount: number, width: number, context: string) {
  const height = smallButtonHeight(width);
  await expect.poll(async () => {
    const { buttons, rowRight, addHeights, overflow } = await measureFooter(form);
    return {
      count: buttons.length,
      oneLine: buttons.every(button => Math.abs(button.top - buttons[0]!.top) <= 1),
      inOrder: buttons.every((button, index) => index === 0 || button.left >= buttons[index - 1]!.right),
      endsAtRows: Math.abs(buttons.at(-1)!.right - rowRight) <= 1,
      saveLast: buttons.at(-1)!.submit,
      smallButtons: [...buttons.map(button => button.height), ...addHeights].every(value => Math.abs(value - height) <= 1),
      noHorizontalOverflow: overflow <= 1,
    };
  }, { message: context }).toEqual({
    count: buttonCount, oneLine: true, inOrder: true, endsAtRows: true, saveLast: true, smallButtons: true, noHorizontalOverflow: true,
  });
  return measureFooter(form);
}

async function selectionAfter(target: Locator, gesture: "drag" | "doubleClick") {
  const page = target.page();
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const y = box.y + Math.min(box.height / 2, 10);
  await page.evaluate(() => window.getSelection()!.removeAllRanges());
  if (gesture === "doubleClick") await page.mouse.dblclick(box.x + box.width / 2, y);
  else {
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, y, { steps: 5 });
    await page.mouse.up();
  }
  return page.evaluate(() => window.getSelection()!.toString().trim());
}

export async function expectSelectableText(target: Locator, context: string) {
  await expect(target).toBeVisible();
  expect(await target.evaluate(element => getComputedStyle(element).userSelect), context).toBe("text");
  expect(await selectionAfter(target, "drag"), context).not.toBe("");
}

export async function expectUnselectableChrome(form: Locator) {
  const rowName = form.locator("fieldset .model-order-heading span").first();
  const save = form.locator(":scope > div:last-child > button[type=submit]");
  for (const target of [rowName, save]) {
    for (const gesture of ["drag", "doubleClick"] as const) expect(await selectionAfter(target, gesture), gesture).toBe("");
  }
  expect(await form.getByRole("combobox").first().evaluate(element => getComputedStyle(element).userSelect)).toBe("none");
}
