// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { hasOpenDialog } from "./dialogOpen";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("hasOpenDialog", () => {
  it("開いているダイアログがなければ false", () => {
    expect(hasOpenDialog()).toBe(false);
    document.body.innerHTML = "<dialog></dialog>";
    expect(hasOpenDialog()).toBe(false);
  });

  it("開いているダイアログがあれば true", () => {
    document.body.innerHTML = "<dialog open></dialog>";
    expect(hasOpenDialog()).toBe(true);
  });
});
