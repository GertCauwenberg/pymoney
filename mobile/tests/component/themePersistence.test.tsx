/**
 * The chosen theme survives a restart (E8.1's manual override): a stored
 * `theme` boots the app in that scheme, and a `ThemeBar` choice is written
 * back to the kv table (and cleared again by "System").
 */
jest.mock("expo-secure-store", () => require("./harness").secureStoreMock);
jest.mock("expo-sqlite", () => require("./expoSqliteMock"));

import { useState } from "react";
import * as ReactNative from "react-native";
import { StyleSheet } from "react-native";
import { screen } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";

import { themeFor } from "@pymoney/tokens";

import { mockKv } from "./expoSqliteMock";
import {
  actor,
  book,
  json,
  resetHarness,
  setHandlers,
  signIn,
  stubBooks,
} from "./harness";

// jest-expo automocks `useColorScheme` to a hook-less stub, so skipping that
// call would not reorder hooks here the way it does on a device. This spy
// subscribes with a real hook — RN's own contract.
jest.spyOn(ReactNative, "useColorScheme").mockImplementation(() => useState("light")[0] as never);

beforeEach(resetHarness);

describe("theme persistence", () => {
  it("boots in the scheme a previous run chose", async () => {
    mockKv.theme = "dark";
    setHandlers({
      "GET /auth/me": () => json(401, { detail: "Not authenticated" }),
    });
    await renderRouter("app", { initialUrl: "/" });

    const label = await screen.findByText("Password");
    expect(StyleSheet.flatten(label.props.style).color).toBe(themeFor("dark").colors.text);
  });

  it("writes the chosen scheme to the kv table and can return to the system", async () => {
    signIn();
    stubBooks([book]);
    await renderRouter("app", { initialUrl: "/" });

    const a = actor();
    await a.press(await screen.findByText("More"));
    await a.press(await screen.findByTestId("theme-dark"));
    expect(mockKv.theme).toBe("dark");
    // The override is live, not just stored: the tab now paints from the
    // dark table.
    const email = screen.getByTestId("session-email");
    expect(StyleSheet.flatten(email.props.style).color).toBe(themeFor("dark").colors.text);

    await a.press(screen.getByTestId("theme-system"));
    expect(mockKv.theme).toBeUndefined();
  });

  it("switching away from System re-renders without changing the hook order", async () => {
    signIn();
    stubBooks([book]);
    await renderRouter("app", { initialUrl: "/" });
    const a = actor();
    await a.press(await screen.findByText("More"));

    // React reports a reordered hook list through console.error; any call
    // here is a Rules of Hooks violation in the scheme switch.
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await a.press(await screen.findByTestId("theme-light"));
      await a.press(screen.getByTestId("theme-dark"));
      await a.press(screen.getByTestId("theme-system"));
    } finally {
      errors.mockRestore();
    }
    expect(errors).not.toHaveBeenCalled();
  });
});
