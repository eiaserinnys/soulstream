import { expect, type Locator } from "./test";

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
const near = (a: number, b: number) => Math.abs(a - b) <= 1;
const same = (values: number[]) => values.every(value => near(value, values[0]!));
const sameEdges = (boxes: Box[]) => same(boxes.map(box => box.left)) && same(boxes.map(box => box.right));
const centerY = (box: Box) => (box.top + box.bottom) / 2;

export async function measureSettingGroups(scope: Locator, buttonName: string) {
  return scope.evaluate((element, name) => {
    const box = (node: Element) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const row = (item: Element) => {
      const label = item.querySelector(":scope > div > div > :first-child")!;
      const style = getComputedStyle(item);
      return {
        label: label.textContent ?? "", font: getComputedStyle(label).font, padding: style.padding,
        columns: style.gridTemplateColumns.split(" ").length, labelBox: box(label), controlBox: box(item.children[1]!),
      };
    };
    const groups = [...element.querySelectorAll("div.rounded-floor.border.p-3")];
    const neighbor = [...element.querySelectorAll('[data-testid="config-field-row"]')].find(item => !groups.some(group => group.contains(item)))!;
    const button = [...element.querySelectorAll("button")].find(item => item.textContent === name)!;
    const detail = element.closest(".config-detail")!;
    return {
      neighbor: row(neighbor),
      groups: groups.map(group => ({
        box: box(group),
        rows: [...group.querySelectorAll('[data-testid="config-field-row"]')].map(row),
        selects: [...group.querySelectorAll('[role="combobox"]')].map(box),
      })),
      button: box(button),
      overflow: detail.scrollWidth - detail.clientWidth,
    };
  }, buttonName);
}
type SettingGroups = Awaited<ReturnType<typeof measureSettingGroups>>;

export function settingGroupLayout(measured: SettingGroups, stacked: boolean) {
  const { neighbor, groups, button, overflow } = measured;
  const rows = groups.flatMap(group => group.rows);
  const selects = groups.flatMap(group => group.selects);
  return {
    selectsShareEdges: sameEdges(selects),
    labels: groups.map(group => group.rows.map(row => row.label)),
    rowsMatchNeighbor: rows.every(row => row.font === neighbor.font && row.padding === neighbor.padding && row.columns === neighbor.columns),
    controlsShareEdges: sameEdges(rows.map(row => row.controlBox)),
    placement: rows.every(row => stacked ? row.controlBox.top >= row.labelBox.bottom - 1 : row.controlBox.left >= row.labelBox.right - 1),
    buttonAtGroupEnd: near(button.right, groups[0]!.box.right) && button.top >= groups[0]!.box.bottom - 1,
    noHorizontalOverflow: overflow <= 1,
  };
}

export const expectedSettingGroupLayout = (labels: string[][]) => ({
  selectsShareEdges: true, labels, rowsMatchNeighbor: true, controlsShareEdges: true,
  placement: true, buttonAtGroupEnd: true, noHorizontalOverflow: true,
});

export async function measureSwitchRows(scope: Locator) {
  return scope.evaluate(element => {
    const box = (node: Element | DOMRect) => { const r = "getBoundingClientRect" in node ? node.getBoundingClientRect() : node; return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const scroller = element.closest(".config-detail") ?? document.scrollingElement!;
    const heading = element.closest(".config-detail")?.querySelector(".config-detail-heading");
    const references = [
      ...[...element.querySelectorAll("button")].filter(button => button.textContent === "변경 저장" || button.textContent === "세션 추가").map(button => button.getBoundingClientRect().right),
      ...(heading ? [heading.getBoundingClientRect().right] : []),
    ];
    return {
      references,
      overflow: scroller.scrollWidth - scroller.clientWidth,
      switches: [...element.querySelectorAll('[data-testid="config-field-row"] [role="switch"]')].map(control => {
        const row = control.closest('[data-testid="config-field-row"]')!;
        const label = row.querySelector(":scope > div > div > :first-child")!;
        const range = document.createRange();
        range.selectNodeContents(label);
        const firstLine = range.getClientRects()[0]!;
        return {
          name: control.getAttribute("aria-label") ?? "", switchBox: box(control), labelBox: box(label), firstLine: box(firstLine),
          rowRight: row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight),
        };
      }),
    };
  });
}
type SwitchRows = Awaited<ReturnType<typeof measureSwitchRows>>;

export function switchRowLayout(measured: SwitchRows) {
  const { switches, references, overflow } = measured;
  return {
    names: switches.map(item => item.name),
    atRowEnd: switches.every(item => near(item.switchBox.right, item.rowRight)),
    atControlsEnd: references.every(right => switches.every(item => near(item.switchBox.right, right))),
    onLabelLine: switches.every(item => Math.abs(centerY(item.switchBox) - centerY(item.firstLine)) <= 2 && item.switchBox.left >= item.labelBox.right - 1),
    noHorizontalOverflow: overflow <= 1 && switches.every(item => item.switchBox.left >= item.labelBox.left),
  };
}

export const expectedSwitchRowLayout = (names: string[]) => ({
  names, atRowEnd: true, atControlsEnd: true, onLabelLine: true, noHorizontalOverflow: true,
});

export async function measureModelRows(form: Locator, footerNames: string[]) {
  return form.evaluate((element, names) => {
    const box = (node: Element) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const detail = element.closest(".config-detail") ?? element;
    return {
      rows: [...element.querySelectorAll("fieldset")].map(row => {
        const name = document.getElementById(row.getAttribute("aria-labelledby") ?? "") ?? row.querySelector("legend") ?? row.querySelector("label")!;
        return {
          name: name.textContent ?? "", nameBox: box(name), box: box(row),
          selects: [...row.querySelectorAll('[role="combobox"]')].map(box),
          buttons: [...row.querySelectorAll('button:not([role="combobox"])')].map(button => ({
            ...box(button), accessibleName: button.getAttribute("aria-label") ?? "", text: button.textContent ?? "",
          })),
        };
      }),
      footer: names.map(name => box([...element.querySelectorAll("button")].find(button => button.textContent === name)!)),
      overflow: detail.scrollWidth - detail.clientWidth,
      oldWord: element.textContent!.includes("노력"),
    };
  }, footerNames);
}
type ModelRows = Awaited<ReturnType<typeof measureModelRows>>;

export function modelRowLayout(measured: ModelRows, stacked: boolean) {
  const { rows, footer, overflow, oldWord } = measured;
  const selectCount = rows[0]?.selects.length ?? 0;
  return {
    names: rows.map(row => row.name),
    iconButtons: rows.every(row => row.buttons.length === 3 && row.buttons.every(button => button.text === "" && near(button.width, button.height))),
    buttonsOnLine: rows.every(row => row.buttons.every(button => near(centerY(button), centerY(stacked ? row.nameBox : row.selects[0]!)))),
    buttonsAtRowEnd: rows.every(row => row.buttons.length > 0 && near(row.buttons.at(-1)!.right, row.box.right)),
    selectsPlacement: rows.every(row => row.selects.length === selectCount && row.selects.every((select, index) => index === 0
      || (stacked ? select.top >= row.selects[0]!.bottom : near(centerY(select), centerY(row.selects[0]!))))),
    nameAboveSelects: rows.every(row => row.selects[0]!.top >= row.nameBox.bottom - 1),
    equalRowHeights: same(rows.map(row => row.box.height)),
    selectsShareEdges: Array.from({ length: selectCount }, (_, index) => sameEdges(rows.map(row => row.selects[index]!))).every(Boolean),
    footerAtEndInOneLine: footer.length === 0 || (same(footer.map(centerY)) && near(footer.at(-1)!.right, rows[0]!.box.right)
      && footer.every((button, index) => index === 0 || button.left >= footer[index - 1]!.right)),
    noHorizontalOverflow: overflow <= 1 && rows.every(row => [...row.selects, ...row.buttons].every(control => control.left >= row.box.left - 1 && control.right <= row.box.right + 1)),
    oldWord,
  };
}

export const expectedModelRowLayout = (names: string[]) => ({
  names, iconButtons: true, buttonsOnLine: true, buttonsAtRowEnd: true, selectsPlacement: true, nameAboveSelects: true,
  equalRowHeights: true, selectsShareEdges: true, footerAtEndInOneLine: true, noHorizontalOverflow: true, oldWord: false,
});

export async function operateSelect(trigger: Locator) {
  const page = trigger.page();
  const listbox = page.getByRole("listbox");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(listbox).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("role"))).toMatch(/^(option|listbox)$/);
  const firstFocus = await page.evaluate(() => document.activeElement!.getAttribute("role")!);
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator(".config-dialog:visible")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(listbox).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(listbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  return firstFocus;
}
