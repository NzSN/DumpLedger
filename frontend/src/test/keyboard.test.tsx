/**
 * Keyboard navigation tests (design section 8.4 acceptance): the Gentelella
 * shell's skip link, sidebar navigation, topbar controls, and sign-out are
 * reachable in DOM order, and login completes from the keyboard alone.
 *
 * The expected order is derived from the rendered shell (and cross-checked in
 * a real browser by the verifier screenshot harness): skip link, sidebar brand,
 * the seven grouped sidebar links (including admin Users), the topbar sidebar
 * toggle, the Theme select, then Sign out — before any page-content links.
 */

import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FakeHttpClient } from "./fake-http-client";
import { renderWeb } from "./render";

describe("keyboard navigation", () => {
  it("reaches skip link, brand, sidebar links, toggle, theme, and sign out in tab order", async () => {
    const fake = new FakeHttpClient();
    fake.preAuthenticate();
    const user = userEvent.setup();
    renderWeb(fake, { initialEntries: ["/"] });

    await screen.findByRole("heading", { name: "Dashboard" });

    const order: string[] = [];
    const capture = (): void => {
      const active = document.activeElement;
      const label =
        active?.getAttribute("aria-label") ??
        active?.textContent?.trim().split("\n")[0] ??
        active?.tagName ??
        "";
      if (label.length > 0) order.push(label);
    };

    // Skip link is the first focusable element in the operator shell.
    await user.tab();
    capture();
    expect(order[0]).toBe("Skip to content");

    // Brand link, then the grouped sidebar links in shell order.
    await user.tab();
    capture();
    expect(order[1]).toContain("DumpLedger");
    await user.tab();
    capture();
    expect(order[2]).toBe("Overview");
    await user.tab();
    capture();
    expect(order[3]).toBe("Customers");
    await user.tab();
    capture();
    expect(order[4]).toBe("Cases");
    await user.tab();
    capture();
    expect(order[5]).toBe("Dumps");
    await user.tab();
    capture();
    expect(order[6]).toBe("Operations");
    await user.tab();
    capture();
    expect(order[7]).toBe("Symbols");
    await user.tab();
    capture();
    expect(order[8]).toBe("Users");

    // The topbar toggle (desktop label in jsdom: no matchMedia → desktop),
    // then the native Theme select, then Sign out.
    await user.tab();
    capture();
    expect(order[9]).toBe("Collapse sidebar");
    await user.tab();
    capture();
    expect(order[10]).toBe("Theme");
    await user.tab();
    capture();
    expect(order[11]).toBe("Sign out");

    // The whole shell — skip link through Sign out — is reachable before the
    // page content; the shell test file covers the landmarks themselves.
  });

  it("signs in entirely from the keyboard (auto-focused field, Enter submits)", async () => {
    const fake = new FakeHttpClient();
    const user = userEvent.setup();
    renderWeb(fake, { initialEntries: ["/login"] });

    // autoFocus lands keyboard users on the password field.
    const password = screen.getByLabelText("Password");
    expect(document.activeElement).toBe(password);

    await user.keyboard("correct horse battery staple");
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeTruthy();
  });

  it("moves focus to the error summary after a failed sign-in", async () => {
    const fake = new FakeHttpClient();
    const user = userEvent.setup();
    renderWeb(fake, { initialEntries: ["/login"] });

    const password = screen.getByLabelText("Password");
    await user.type(password, "wrong password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The operator password is incorrect.");
    // LoginPage moves focus to the focusable error summary region.
    const errorRegion = alert.closest(".auth-error");
    expect(errorRegion).not.toBeNull();
    await waitForFocus(errorRegion as HTMLElement);
  });
});

/** jsdom + React focus management can settle a frame late; wait for it. */
async function waitForFocus(element: HTMLElement): Promise<void> {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    if (document.activeElement === element) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(document.activeElement).toBe(element);
}
