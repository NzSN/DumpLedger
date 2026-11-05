/**
 * Gentelella shell smoke tests (design section 8.4).
 *
 * The shell is the integration point every operator page renders inside, so
 * these tests pin its accessible structure and its two layout behaviours
 * (desktop rail, mobile drawer) independently of the visual screenshot review:
 *
 *   - a labelled primary-navigation landmark with the six grouped links and an
 *     active route marked `aria-current="page"`;
 *   - a breadcrumb landmark;
 *   - a skip link that targets the focusable main region;
 *   - the topbar toggle: `aria-controls` points at the sidebar, `aria-expanded`
 *     tracks the mobile drawer, and desktop toggling collapses to the
 *     `body.sidebar-rail` rail with its preference persisted;
 *   - the mobile drawer opens/closes with the toggle, Escape, and the backdrop.
 *
 * jsdom has no `matchMedia`, so the shell treats the viewport as desktop; the
 * mobile test stubs the query instead of weakening the component.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FakeHttpClient } from "./fake-http-client";
import { renderWeb } from "./render";

const DESKTOP_QUERY = "(min-width: 769px)";

/** Stubs `matchMedia` so the shell resolves the requested viewport class. */
function stubViewport(desktop: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === DESKTOP_QUERY ? desktop : false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.className = "";
  window.localStorage.clear();
});

function renderShell(): void {
  const fake = new FakeHttpClient();
  fake.preAuthenticate();
  renderWeb(fake, { initialEntries: ["/"] });
}

describe("Gentelella operator shell", () => {
  it("renders the sidebar, breadcrumb, and grouped primary navigation landmarks", async () => {
    renderShell();
    await screen.findByRole("heading", { name: "Dashboard" });

    // The sidebar nav is the labelled primary navigation landmark; the aside
    // itself is the complementary landmark with the same name.
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav.className).toContain("sidebar-nav");
    expect(within(nav).getAllByRole("link").map((link) => link.textContent?.trim())).toEqual([
      "Overview",
      "Customers",
      "Cases",
      "Dumps",
      "Operations",
      "Symbols",
      "Users",
    ]);
    // Group labels are presentation-only `.nav-label` text.
    expect([...nav.querySelectorAll(".nav-label")].map((label) => label.textContent)).toEqual([
      "General",
      "Evidence",
      "Operations",
    ]);

    // The active route is marked for assistive technology.
    const overviewLink = within(nav).getByRole("link", { name: "Overview" });
    expect(overviewLink.getAttribute("aria-current")).toBe("page");
    expect(overviewLink.className).toContain("active");

    // Topbar breadcrumb landmark, and the skip link targets the main region.
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeTruthy();
    const skipLink = screen.getByRole("link", { name: "Skip to content" });
    expect(skipLink.getAttribute("href")).toBe("#content");
    const main = document.getElementById("content");
    expect(main?.tagName).toBe("MAIN");
    expect(main?.getAttribute("tabindex")).toBe("-1");
  });

  it("collapses to the desktop rail, updates aria-pressed, and persists the preference", async () => {
    // No matchMedia stub: the shell defaults to desktop.
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("heading", { name: "Dashboard" });

    const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
    expect(toggle.getAttribute("aria-controls")).toBe("sidebar");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById("sidebar")?.className).toContain("sidebar");

    await user.click(toggle);
    await waitFor(() => expect(document.body.classList.contains("sidebar-rail")).toBe(true));
    expect(screen.getByRole("button", { name: "Expand sidebar" }).getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem("dump-ledger.sidebar-rail")).toBe("1");

    await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
    await waitFor(() => expect(document.body.classList.contains("sidebar-rail")).toBe(false));
    expect(window.localStorage.getItem("dump-ledger.sidebar-rail")).toBe("0");
  });

  it("opens the mobile drawer with aria-expanded and closes it on Escape and backdrop", async () => {
    stubViewport(false);
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("heading", { name: "Dashboard" });

    const toggle = screen.getByRole("button", { name: "Open menu" });
    expect(toggle.getAttribute("aria-controls")).toBe("sidebar");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const sidebar = document.getElementById("sidebar");
    expect(sidebar?.className).not.toContain("open");
    expect(document.querySelector(".sidebar-backdrop")?.hasAttribute("hidden")).toBe(true);

    await user.click(toggle);
    await waitFor(() => expect(document.body.classList.contains("sidebar-open")).toBe(true));
    expect(document.getElementById("sidebar")?.className).toContain("open");
    expect(screen.getByRole("button", { name: "Close menu" }).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".sidebar-backdrop")?.hasAttribute("hidden")).toBe(false);

    // Escape closes the drawer without losing the session.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.body.classList.contains("sidebar-open")).toBe(false));
    expect(document.querySelector(".sidebar-backdrop")?.hasAttribute("hidden")).toBe(true);
    expect(screen.getByRole("button", { name: "Open menu" })).toBeTruthy();

    // A backdrop click is the second close affordance.
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await waitFor(() => expect(document.body.classList.contains("sidebar-open")).toBe(true));
    const backdrop = document.querySelector(".sidebar-backdrop");
    expect(backdrop).not.toBeNull();
    await user.click(backdrop as HTMLElement);
    await waitFor(() => expect(document.body.classList.contains("sidebar-open")).toBe(false));
  });
});
