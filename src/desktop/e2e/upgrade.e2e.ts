import { type Browser, type Page, expect, test } from "@playwright/test";
import { PEER_NAME } from "./support/people.js";
import { startVyline } from "./support/vyline.js";

type V = Awaited<ReturnType<typeof startVyline>>;
test.setTimeout(180_000);
let v: V;
test.beforeEach(async () => { v = await startVyline("old"); });
test.afterEach(async () => { await v.stop(); });

const press = (p: Page, name: string) => p.getByRole("button", { name, exact: true }).click();
const row = (p: Page) => p.getByRole("button", { name: PEER_NAME });
const read = (p: Page) => p.getByRole("switch", { name: "既読を送る" });

async function device(browser: Browser) {
  const context = await browser.newContext({ locale: "ja-JP" });
  await context.route((u) => u.origin !== v.url, (r) => r.abort());
  return context.newPage();
}
async function open(p: Page) {
  await p.goto(v.url);
  const chat = p.getByRole("button", { name: "チャットを開く" });
  if (await chat.waitFor({ timeout: 4000 }).then(() => true, () => false)) await chat.click();
  await expect(row(p)).toBeVisible();
}
const leave = (p: Page) => p.goto("about:blank");
async function setRead(p: Page, on: boolean) {
  await press(p, "設定");
  await press(p, "既読");
  await expect(read(p)).toBeChecked({ checked: !on });
  await read(p).click();
  await expect(read(p)).toBeChecked({ checked: on });
  await p.waitForTimeout(1000);
  await press(p, "チャットに戻る");
}
async function login(p: Page) {
  await p.goto(v.url);
  await press(p, "トークン");
  await p.getByPlaceholder("LINE authToken").fill("e2e-token");
  await press(p, "ログイン");
  await p.getByLabel("上記の利用規約を読み").check();
  await press(p, "同意して利用を開始する");
  for (let s = 1; s < 5; s++) {
    await expect(p.getByText(`Vyline Setup · ${s}/5`)).toBeVisible();
    await press(p, "次へ");
  }
  await press(p, "Vylineをはじめる");
  await press(p, "チャットを開く");
}
async function second(p: Page) {
  await p.goto(v.url);
  await p.getByLabel("上記の利用規約を読み").check();
  await press(p, "同意して利用を開始する");
  await press(p, "チャットを開く");
}
let n = 0;
/** トークを開いて 1 通受け取り、その間に送った既読の数を返す。 */
async function talk(p: Page) {
  const before = await v.readCount();
  await row(p).first().click();
  await expect(p.locator("[data-pattern]").getByText("はじめまして")).toBeVisible();
  await p.waitForTimeout(2000);
  const opened = (await v.readCount()) - before;
  const text = `新着${++n}番`;
  await v.receive(text);
  await expect(p.locator("[data-pattern]").getByText(text)).toBeVisible();
  await p.waitForTimeout(2500);
  const received = (await v.readCount()) - before - opened;
  console.log(test.info().title, { opened, received });
  return [opened, received];
}

for (const offFirst of [true, false]) {
  test(`2 台で既読の設定が違う状態から更新 (${offFirst ? "オフ" : "オン"}の端末が先)`, async ({ browser }) => {
    const [a, b] = [await device(browser), await device(browser)];
    await login(a);
    expect(await talk(a), "前の版・オン").toEqual([1, 1]);
    await leave(a);
    await second(b);
    await setRead(b, false);
    expect(await talk(b), "前の版・オフ").toEqual([0, 0]);
    await leave(b);

    await v.swap("new");
    if (!offFirst) {
      await open(a); // サーバーは、まだ b がオフなのを知らない
      await a.waitForTimeout(1500);
      await leave(a);
    }
    await open(b);
    expect(await talk(b), "更新後・オフだった端末").toEqual([0, 0]);
    await leave(b);
    await open(a);
    expect(await talk(a), "更新後・オンだった端末").toEqual([0, 0]);

    await setRead(a, true);
    const [, received] = await talk(a);
    expect(received, "本人がオンに戻した後").toBe(1);
    await leave(a);
    await open(b);
    await press(b, "設定");
    await press(b, "既読");
    await expect(read(b)).toBeChecked();
  });
}

test("前の版に戻して既読を切り、また更新", async ({ browser }) => {
  const a = await device(browser);
  await login(a);
  await leave(a);
  await v.swap("new");
  await open(a);
  expect(await talk(a), "更新後・オン").toEqual([1, 1]);
  await leave(a);
  await v.swap("old");
  await open(a);
  await setRead(a, false);
  expect(await talk(a), "戻した後・オフ").toEqual([0, 0]);
  await leave(a);
  await v.swap("new");
  await open(a);
  expect(await talk(a), "また更新した後").toEqual([0, 0]);
});

test("切ったまま、更新・戻す・また更新", async ({ browser }) => {
  const a = await device(browser);
  await login(a);
  await setRead(a, false);
  for (const version of ["new", "old", "new"] as const) {
    await leave(a);
    await v.swap(version);
    await open(a);
    expect(await talk(a), version).toEqual([0, 0]);
  }
});

test("裏にいる間にほかの端末で切ったら、戻っても送らない", async ({ browser }) => {
  const [a, b] = [await device(browser), await device(browser)];
  await login(a);
  await leave(a);
  await v.swap("new");
  await open(a);
  expect(await talk(a)).toEqual([1, 1]);
  const show = (visible: boolean) =>
    a.evaluate((visible) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (visible ? "visible" : "hidden") });
      document.hasFocus = () => visible;
      document.dispatchEvent(new Event("visibilitychange"));
      if (visible) window.dispatchEvent(new Event("focus"));
    }, visible);
  await show(false);
  const before = await v.readCount();
  await v.receive("裏で届いた");
  await a.waitForTimeout(3000);
  expect((await v.readCount()) - before, "裏にいる間").toBe(0);
  await second(b);
  await setRead(b, false);
  await leave(b);
  await a.route(/\/preferences/, async (r) => { await new Promise((f) => setTimeout(f, 800)); await r.continue(); });
  await show(true);
  await a.waitForTimeout(4000);
  expect((await v.readCount()) - before, "戻った後").toBe(0);
});
