import { test, expect } from "@playwright/test";

test("homepage has title and main elements", async ({ page }) => {
  await page.goto("/?no-splash");

  await expect(page).toHaveTitle(/SOE/);

  await expect(page.locator("body")).toBeVisible();
});
