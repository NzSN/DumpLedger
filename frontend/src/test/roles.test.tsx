/**
 * Role-aware shell: hide admin-only navigation and unauthorized mutation
 * controls. Server guards remain authoritative.
 */

import { describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { FakeHttpClient } from "./fake-http-client";
import { OperatorFakeHttpClient } from "./operator-fake-http-client";
import { caseDetailFixture, caseGrant, dumpDetailFixture } from "./operator-fixtures";
import { renderWeb } from "./render";

describe("role-aware navigation", () => {
  it("shows the Users and Operations links for an administrator", async () => {
    const fake = new FakeHttpClient();
    fake.preAuthenticate("admin");
    renderWeb(fake, { initialEntries: ["/"] });
    await screen.findByRole("heading", { name: "Dashboard" });
    expect(screen.getByRole("link", { name: "Users" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Operations" })).toBeTruthy();
  });

  it("hides the Users and Operations links for an analyst", async () => {
    const fake = new FakeHttpClient();
    fake.preAuthenticate("analyst");
    renderWeb(fake, { initialEntries: ["/"] });
    await screen.findByRole("heading", { name: "Dashboard" });
    expect(screen.queryByRole("link", { name: "Users" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Operations" })).toBeNull();
  });

  it("hides the Users and Operations links for a viewer", async () => {
    const fake = new FakeHttpClient();
    fake.preAuthenticate("viewer");
    renderWeb(fake, { initialEntries: ["/"] });
    await screen.findByRole("heading", { name: "Dashboard" });
    expect(screen.queryByRole("link", { name: "Users" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Operations" })).toBeNull();
  });
});

describe("role-aware mutation controls", () => {
  it("hides customer, case, grant, dump, and symbol mutations from a viewer", async () => {
    const fake = new OperatorFakeHttpClient();
    fake.preAuthenticate("viewer");
    fake.setQueryResponder("/api/v1/dashboard", () => ({
      counts: { customers: 1, activeCases: 1, availableDumps: 1, processingDumps: 0 },
      customers: [{ customerId: "customer-acme", displayName: "Acme Corp", customerNo: 1 }],
      recentCases: [],
    }));
    fake.setQueryResponder(
      "/api/v1/cases/case-1001",
      () => caseDetailFixture({ grants: [caseGrant("grant-1", "issued")] }),
    );
    fake.setQueryResponder("/api/v1/dumps/dump-9001", () => dumpDetailFixture({ downloadable: true }));
    fake.setQueryResponder("/api/v1/dumps/dump-9001/analyses", () => ({ analyses: [] }));
    fake.setQueryResponder("/api/v1/symbols", () => ({
      symbols: [
        {
          artifactId: "sym-1",
          kind: "pdb",
          debugFile: "electron.pdb",
          debugId: "3A9C1B2C3D4E5F60718293A4B5C6D7E81",
          codeFile: null,
          codeId: null,
          byteSize: 1024n,
          sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          ingestedAt: "2026-09-16T03:00:00.000Z",
        },
      ],
    }));

    renderWeb(fake, { initialEntries: ["/customers"] });
    await screen.findByText(/Acme Corp/);
    expect(screen.queryByRole("button", { name: "Add customer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create" })).toBeNull();
    cleanup();

    renderWeb(fake, { initialEntries: ["/cases/case-1001"] });
    await screen.findByText("Renderer crash on startup");
    expect(screen.queryByRole("button", { name: "Start investigation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Generate secure link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    cleanup();

    renderWeb(fake, { initialEntries: ["/dumps/dump-9001"] });
    await screen.findByText("minidump.dmp");
    expect(await screen.findByRole("heading", { name: "Analysis reports" })).toBeTruthy();
    expect(await screen.findByText("No analysis reports yet")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Download original dump" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Update retention" })).toBeNull();
    cleanup();

    renderWeb(fake, { initialEntries: ["/symbols"] });
    await screen.findByText("electron.pdb");
    expect(screen.queryByRole("button", { name: "Purge" })).toBeNull();
    expect(screen.queryByText("Ingest symbol files")).toBeNull();
  });

  it("hides retention and purge from an analyst while keeping download and ingest", async () => {
    const fake = new OperatorFakeHttpClient();
    fake.preAuthenticate("analyst");
    fake.setQueryResponder("/api/v1/dumps/dump-9001", () => dumpDetailFixture({ downloadable: true }));
    fake.setQueryResponder("/api/v1/dumps/dump-9001/analyses", () => ({ analyses: [] }));
    fake.setQueryResponder("/api/v1/symbols", () => ({
      symbols: [
        {
          artifactId: "sym-1",
          kind: "pdb",
          debugFile: "electron.pdb",
          debugId: "3A9C1B2C3D4E5F60718293A4B5C6D7E81",
          codeFile: null,
          codeId: null,
          byteSize: 1024n,
          sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          ingestedAt: "2026-09-16T03:00:00.000Z",
        },
      ],
    }));

    renderWeb(fake, { initialEntries: ["/dumps/dump-9001"] });
    await screen.findByText("minidump.dmp");
    expect(await screen.findByRole("heading", { name: "Analysis reports" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Download original dump" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update retention" })).toBeNull();
    cleanup();

    renderWeb(fake, { initialEntries: ["/symbols"] });
    await screen.findByText("electron.pdb");
    expect(screen.queryByRole("button", { name: "Purge" })).toBeNull();
    expect(screen.getByText("Ingest symbol files")).toBeTruthy();
  });
});
