import { defineConfig } from "vitest/config";

/**
 * The RN components are rendered by the mobile suite (jest-expo +
 * @testing-library/react-native), not from Node — this project exists so the
 * root `vitest run` picks the package up without demanding test files.
 */
export default defineConfig({
  test: {
    name: "ui",
    include: ["test/**/*.test.ts"],
    passWithNoTests: true,
  },
});
