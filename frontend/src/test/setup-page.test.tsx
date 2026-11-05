/**
 * Fresh-install setup UI (design sections 5.4 and T6).
 */

import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FakeHttpClient } from "./fake-http-client";
import { renderWeb } from "./render";

const SETUP_CODE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const ROOT_PASSWORD = "correct-horse-setup-password";

describe("fresh setup", () => {
  it("sends an anonymous operator to /setup and establishes the returned session", async () => {
    const fake = new FakeHttpClient({ setupRequired: true, setupCode: SETUP_CODE });
    const user = userEvent.setup();
    renderWeb(fake, { initialEntries: ["/setup"] });

    expect(await screen.findByRole("heading", { name: "Create the root administrator" })).toBeTruthy();
    expect(fake.calls.filter((call) => call.path === "/api/v1/session")).toHaveLength(0);

    await user.type(screen.getByLabelText("Setup code"), SETUP_CODE);
    await user.type(screen.getByLabelText("Password"), ROOT_PASSWORD);
    await user.type(screen.getByLabelText("Confirm password"), ROOT_PASSWORD);
    await user.click(screen.getByRole("button", { name: "Create root" }));

    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(fake.authenticated).toBe(true);
    const posts = fake.calls.filter((call) => call.method === "POST" && call.path === "/api/v1/setup");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toMatchObject({
      setupCode: SETUP_CODE,
      displayName: "Root",
      password: ROOT_PASSWORD,
    });
  });

  it("redirects an operator deep link through login into /setup", async () => {
    const fake = new FakeHttpClient({ setupRequired: true, setupCode: SETUP_CODE });
    renderWeb(fake, { initialEntries: ["/"] });
    expect(await screen.findByRole("heading", { name: "Create the root administrator" })).toBeTruthy();
  });

  it("redirects /login to /setup while setup is required", async () => {
    const fake = new FakeHttpClient({ setupRequired: true, setupCode: SETUP_CODE });
    renderWeb(fake, { initialEntries: ["/login"] });
    expect(await screen.findByRole("heading", { name: "Create the root administrator" })).toBeTruthy();
  });

  it("rejects a replayed setup once root exists", async () => {
    const fake = new FakeHttpClient({ setupRequired: false });
    renderWeb(fake, { initialEntries: ["/setup"] });
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
  });

  it("keeps the operator on /setup when the code is wrong", async () => {
    const fake = new FakeHttpClient({ setupRequired: true, setupCode: SETUP_CODE });
    const user = userEvent.setup();
    renderWeb(fake, { initialEntries: ["/setup"] });
    await screen.findByRole("heading", { name: "Create the root administrator" });
    await user.type(screen.getByLabelText("Setup code"), "wrong-code");
    await user.type(screen.getByLabelText("Password"), ROOT_PASSWORD);
    await user.type(screen.getByLabelText("Confirm password"), ROOT_PASSWORD);
    await user.click(screen.getByRole("button", { name: "Create root" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Create the root administrator" })).toBeTruthy();
    expect(fake.authenticated).toBe(false);
  });
});
