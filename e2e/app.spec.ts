import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const signIn = async (page: Page, name: string) => { await page.goto("/"); await page.getByRole("button", { name: new RegExp(name) }).click(); await expect(page.getByRole("navigation")).toBeVisible(); };
const clean = async (page: Page, where: string) => {
  await expect(page.getByText("Loading…")).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${where}: ${v.id} ${v.nodes[0]!.html.slice(0, 160)}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), where + " scrolls sideways").toBeLessThanOrEqual(0);
};
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }); };

for (const [size, width] of [["wide", 1280], ["phone", 390]] as const) {
  test(`every OPAE screen is accessible and fits (${size})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/"); await clean(page, "sign-in"); await shot(page, size + "-signin");
    await signIn(page, "Dana Whitfield");
    for (const p of ["overview", "cases", "funding", "reports", "organizations", "people", "rules", "handoffs", "new-case"]) { await page.goto("/#" + p); await page.waitForTimeout(300); await clean(page, p); await shot(page, `${size}-${p}`); }
    for (const who of ["Hughes", "Dunn", "Carver", "Novak", "Rowe", "Delgado", "Price"]) {
      await page.goto("/#cases"); await page.getByLabel("Search").fill(who); await expect(page.getByRole("status")).toHaveText("1 case");
      await page.getByRole("link", { name: /^CA-/ }).click(); await expect(page.getByRole("heading", { level: 1 })).toContainText(who);
      for (const t of ["Application", "Job", "Funding", "Notes", "History"]) { await page.getByRole("group", { name: "Case sections" }).getByRole("button", { name: t }).click(); await clean(page, `${who} ${t}`); if (["Dunn", "Carver"].includes(who)) await shot(page, `${size}-${who}-${t}`); }
    }
  });
}

test("a household goes from application link to payment", async ({ page }) => {
  await signIn(page, "Luis Ortega");
  await page.goto("/#new-case");
  for (const [l, v] of [["First name", "Edie"], ["Last name", "Marlowe"], ["Street address", "5512 Fleet Ave"], ["City", "Cleveland"], ["ZIP code", "44105"]]) await page.getByLabel(l!).fill(v!);
  await page.getByLabel("County").selectOption("Cuyahoga");
  await page.getByRole("button", { name: "Create case" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edie Marlowe");
  const url = page.url();
  await page.getByRole("button", { name: "Create application link" }).click();
  await page.getByRole("link", { name: "Open as the household" }).click();

  await page.getByLabel(/People living/).fill("2"); await page.getByLabel("Property type").selectOption("single_family"); await page.getByLabel(/^Electric company/).selectOption("The Illuminating Company");
  await page.getByLabel(/for sale/).selectOption("no"); await page.getByLabel(/foreclosure/).selectOption("no"); await page.getByLabel("Own or rent").selectOption("own");
  await clean(page, "apply 1"); await shot(page, "apply-1");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("People and income");
  await page.getByLabel(/Income per year/).nth(0).fill("24,000"); await page.getByLabel("Full name").nth(1).fill("Sol Marlowe"); await page.getByLabel("Relationship").nth(1).selectOption("Child"); await page.getByLabel(/Income per year/).nth(1).fill("0");
  await clean(page, "apply 2"); await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Documents");
  const pdf = (name: string) => ({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") });
  await page.getByLabel("Upload proof of income").setInputFiles(pdf("stub.pdf")); await page.getByRole("button", { name: "Upload", exact: true }).nth(0).click(); await expect(page.getByText("stub.pdf")).toBeVisible();
  await page.getByLabel("Upload electric bill").setInputFiles(pdf("bill.pdf")); await page.getByRole("button", { name: "Upload", exact: true }).nth(1).click(); await expect(page.getByText("bill.pdf")).toBeVisible();
  await clean(page, "apply 3"); await page.getByRole("button", { name: "Continue" }).click();
  await clean(page, "apply 4"); await shot(page, "apply-4");
  await page.getByLabel(/full name to confirm/).fill("Edie Marlowe"); await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("We have your application");

  await page.goto(url); await expect(page.getByRole("button", { name: "Accept" })).toHaveCount(2);
  await page.getByRole("button", { name: "Accept" }).first().click(); await expect(page.getByRole("button", { name: "Accept" })).toHaveCount(1); await page.getByRole("button", { name: "Accept" }).click();
  await page.getByRole("button", { name: "Record as eligible" }).click();
  await page.getByLabel("Date").fill("2026-12-30"); await page.getByLabel("Inspector").selectOption({ label: "Robin Achebe" }); await page.getByRole("button", { name: "Schedule visit" }).click();
  const swap = async (name: string) => { await page.getByRole("button", { name: "Sign out" }).click(); await page.getByRole("button", { name: new RegExp(name) }).click(); await expect(page.getByRole("navigation")).toBeVisible(); await page.goto(url); await expect(page.getByRole("heading", { level: 1 })).toHaveText("Edie Marlowe"); };
  await expect(page.getByText("Assigned to Robin Achebe.")).toBeVisible();
  await swap("Robin Achebe"); await clean(page, "inspector");
  await page.getByLabel("Result").selectOption("pass"); await page.getByLabel("Findings").fill("Attic has almost no insulation."); await page.getByLabel(/^Measure 1/).selectOption("ATTIC"); await page.getByLabel(/^Estimated cost 1/).fill("3,200"); await page.getByRole("button", { name: "Record visit" }).click();
  await expect(page.getByText(/Waiting for a manager/)).toBeVisible();
  await swap("Priya Raman"); await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByLabel("Contractor").selectOption({ label: "Casey Brandt" }); await page.getByLabel("Due date").fill("2027-02-15"); await page.getByRole("button", { name: "Issue work order" }).click(); await expect(page.getByText("1 measure still to install")).toBeVisible();
  await swap("Casey Brandt"); await expect(page.getByText("24,000")).toHaveCount(0); await clean(page, "contractor");
  await page.getByLabel("Install date").fill(await page.getByLabel("Install date").getAttribute("max") ?? ""); await page.getByLabel(/Final cost/).fill("3,100"); await page.getByRole("button", { name: "Record install" }).click();
  await page.getByRole("button", { name: "Mark work complete" }).click(); await expect(page.getByText(/Schedule the final inspection/)).toBeVisible();
  await swap("Luis Ortega"); await page.getByLabel("Date").fill("2026-12-30"); await page.getByLabel("Inspector").selectOption({ label: "Robin Achebe" }); await page.getByRole("button", { name: "Schedule visit" }).click();
  await page.getByLabel("Result").selectOption("pass"); await page.getByLabel("Findings").fill("Verified."); await page.getByRole("button", { name: "Record visit" }).click();
  await expect(page.getByRole("heading", { name: "Pay $3,100" })).toBeVisible();
  await swap("Dana Whitfield"); await page.getByLabel("Payment reference").fill("EFT 77"); await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByRole("heading", { name: /^Completed on/ })).toBeVisible();
  await page.getByRole("button", { name: "Funding" }).click(); await expect(page.getByRole("cell", { name: "−$100.00" })).toBeVisible(); await shot(page, "paid");
});

test("program rules save and a stale tab can't overwrite them", async ({ page }) => {
  await signIn(page, "Dana Whitfield"); await page.goto("/#rules");
  const other = await page.context().newPage(); await other.goto("/#rules"); await expect(other.getByLabel(/Cost limit per home/)).toBeVisible();
  await page.getByLabel(/Cost limit per home/).fill("15000"); await page.getByRole("button", { name: "Save rules" }).click(); await expect(page.getByText(/Rules saved/)).toBeVisible();
  await other.getByRole("button", { name: "Save rules" }).click(); await expect(other.getByRole("alert")).toContainText("Someone else changed the rules");
});
