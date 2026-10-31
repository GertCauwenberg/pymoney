/**
 * The chosen language survives a restart (E0.4's `LanguageBar`, persisted in
 * the kv table like the book prefs): a stored `locale` boots the app in that
 * language, and a chip press is written back for the next run.
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { screen } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { mockKv } from "./expoSqliteMock";

import { actor, json, resetHarness, setHandlers } from "./harness";

beforeEach(() => {
  resetHarness();
  // Signed out: the login form's labels are the locale's clearest signal.
  setHandlers({
    "GET /auth/me": () => json(401, { detail: "Not authenticated" }),
  });
});

describe("language persistence", () => {
  it("boots in the language a previous run chose", async () => {
    mockKv.locale = "nl";
    await renderRouter("app", { initialUrl: "/" });

    expect(await screen.findByText("Wachtwoord")).toBeTruthy();
    expect(screen.queryByText("Password")).toBeNull();
  });

  it("writes the chosen language to the kv table", async () => {
    await renderRouter("app", { initialUrl: "/" });
    expect(await screen.findByText("Password")).toBeTruthy();

    await actor().press(screen.getByTestId("lang-nl"));
    expect(mockKv.locale).toBe("nl");
    expect(await screen.findByText("Wachtwoord")).toBeTruthy();
  });
});
