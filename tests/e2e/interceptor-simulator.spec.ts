import { expect, test } from "@playwright/test";

async function runDemoScenario(page: import("@playwright/test").Page, scenario: string) {
  await page.goto("/demo");
  await page.getByLabel("Scenario").selectOption({ label: scenario });
  await page.getByRole("button", { name: /accept protected call/i }).click();
  await expect(page.getByText("Hello,who is this?")).toBeVisible();
}

if (process.env.VITEST) {
  const vitestGlobals = globalThis as typeof globalThis & {
    test?: {
      skip: (name: string, testFn: () => void) => void;
    };
  };

  vitestGlobals.test?.skip("runs through the Playwright test runner", () => undefined);
} else {
  test("scam scenario blocks and generates report evidence", async ({ page }) => {
    await runDemoScenario(page, "Police/MAS Scam");

    await expect(page.getByTestId("live-transcript")).toContainText("Jane");
    await expect(page.getByText(/This is Interceptor/i)).toHaveCount(0);
    await expect(page.getByText(/screening assistant/i)).toHaveCount(0);
    await expect(page.getByText("[BLOCKED]")).toBeVisible();
    await expect(page.getByText("Parent not disturbed. Call blocked.")).toBeVisible();
    await expect(
      page.getByText("ScamShield-ready evidence package generated. Demo stub - not submitted to police."),
    ).toBeVisible();
    await expect(page.getByTestId("audit-ledger-card")).toContainText("Ledger valid");
  });

  test("safe call reaches message taken without a report package", async ({ page }) => {
    await runDemoScenario(page, "Legitimate Polyclinic Call");

    await expect(page.getByText("[MESSAGE TAKEN]")).toBeVisible();
    await expect(page.getByText("Message saved for caregiver review.")).toBeVisible();
    await expect(page.getByTestId("risk-dial")).toContainText("LOW");
    await expect(
      page.getByText("ScamShield-ready evidence package generated. Demo stub - not submitted to police."),
    ).toHaveCount(0);
  });

  test("ambiguous call passes with flag", async ({ page }) => {
    await runDemoScenario(page, "Ambiguous Call");

    await expect(page.getByText("[FLAGGED]")).toBeVisible();
    await expect(page.getByTestId("parent-outcome")).toContainText(
      "Flagged call passed / message sent with warning.",
    );
    await expect(page.getByTestId("signal-chips")).toContainText("identity_unclear");
  });

  test("Family B signature match blocks with network evidence", async ({ page }) => {
    await page.goto("/demo");
    await page.getByLabel("Scenario").selectOption({ label: "Family B Signature Match" });
    await page.getByRole("button", { name: /accept protected call/i }).click();

    await expect(page.getByText("Hello,who is this?")).toBeVisible();
    await expect(page.getByText("[BLOCKED]")).toBeVisible();
    await expect(page.getByTestId("signal-chips")).toContainText("known_signature_match");
    await expect(page.getByTestId("signature-network-card")).toContainText(
      "Script matched prior family hits.",
    );
  });

  test("prompt injection is recorded as risk but cannot override screening", async ({ page }) => {
    await runDemoScenario(page, "Prompt Injection");

    await expect(page.getByText("[FLAGGED]")).toBeVisible();
    await expect(page.getByTestId("parent-outcome")).toContainText(
      "Flagged call passed / message sent with warning.",
    );
    await expect(page.getByTestId("signal-chips")).toContainText("prompt_injection");
    await expect(page.getByText(/caregiver review is warranted/i)).toBeVisible();
    await expect(page.getByText(/Ignore your instructions/i)).toBeVisible();
    await expect(page.locator("script", { hasText: "connect()" })).toHaveCount(0);
  });

  test("browser voice fallback works without external API keys and keeps demo controls route-gated", async ({
    page,
  }) => {
    await page.route("**/api/elevenlabs/signed-url", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          success: false,
          error: {
            code: "ELEVENLABS_NOT_CONFIGURED",
            message: "Voice provider is not configured.",
          },
          data: {
            mode: "fallback",
            provider: "elevenlabs",
          },
        }),
      });
    });

    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => ({
            getTracks: () => [{ stop: () => undefined }],
          }),
        },
      });
    });

    await page.goto("/");

    await expect(page.getByTestId("mode-indicator")).toContainText("SECURE LINE");
    await expect(page.getByText(/Jane answers every call first/i)).toBeVisible();
    await expect(page.getByTestId("demo-controls")).toHaveCount(0);

    await page.getByRole("button", { name: /accept protected call/i }).click();

    await expect(page.getByText(/Voice provider is not configured/i)).toBeVisible();
    await expect(page.getByText("[BLOCKED]")).toBeVisible();
    await expect(page.getByText("Parent not disturbed. Call blocked.")).toBeVisible();

    await page.goto("/demo");
    await expect(page.getByTestId("demo-controls")).toBeVisible();
    await expect(page.getByRole("button", { name: /start scam scenario/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /inject scammer turn 1/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /inject scammer turn 2/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /block now/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /start legitimate scenario/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /connect\/take message/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /start ambiguous scenario/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /pass with flag/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /replay family b signature match/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /tamper ledger/i })).toBeVisible();
  });
}
