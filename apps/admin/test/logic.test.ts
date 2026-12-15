import { describe, expect, it } from "vitest";
import { REQUIRED_IMMICH_PERMISSIONS } from "@frame/shared";
import { nnAdmin, errorText, t } from "../src/i18n";
import {
  apiKeysUrl, dateProblem, generatePassword, isOnline, nameProblem, nextAge, normalizeImmichUrl,
  passwordProblem, permissionChecklist, timeProblem, usernameProblem,
} from "../src/logic";

describe("form validation mirrors the server limits", () => {
  it("checks usernames and passwords", () => {
    expect(usernameProblem("  ")).toBe("valid.usernameRequired");
    expect(usernameProblem("x".repeat(65))).toBe("valid.usernameLong");
    expect(usernameProblem(" ola ")).toBeNull();
    expect(passwordProblem("short")).toBe("valid.passwordShort");
    expect(passwordProblem("ten chars!")).toBeNull();
    expect(passwordProblem("ten chars!", "ten chars?")).toBe("valid.passwordMismatch");
    expect(passwordProblem("x".repeat(257))).toBe("valid.passwordLong");
  });
  it("checks names, real calendar dates and times", () => {
    expect(nameProblem("")).toBe("valid.nameRequired");
    expect(nameProblem("Stova")).toBeNull();
    expect(dateProblem("2023-02-29")).toBe("valid.dateInvalid");
    expect(dateProblem("2024-02-29")).toBeNull();
    expect(dateProblem("")).toBe("valid.dateRequired");
    expect(timeProblem("20:00")).toBeNull();
    expect(timeProblem("24:00")).toBe("valid.timeInvalid");
  });
  it("normalizes Immich URLs and builds the API-key deep link", () => {
    expect(normalizeImmichUrl("https://immich.example.no/api/")).toBe("https://immich.example.no");
    expect(normalizeImmichUrl("http://10.0.0.2:2283")).toBe("http://10.0.0.2:2283");
    expect(normalizeImmichUrl("https://u:p@immich.example.no")).toBeNull();
    expect(normalizeImmichUrl("immich.example.no")).toBeNull();
    expect(normalizeImmichUrl("ftp://immich.example.no")).toBeNull();
    expect(apiKeysUrl("https://immich.example.no/")).toBe("https://immich.example.no/user-settings?isOpen=api-keys");
  });
});

describe("permission checklist", () => {
  it("lists every required permission in server order with a Nynorsk label", () => {
    const rows = permissionChecklist();
    expect(rows.map(r => r.id)).toEqual([...REQUIRED_IMMICH_PERMISSIONS]);
    expect(rows.every(r => r.state === "unknown" && nnAdmin[r.label].length > 0)).toBe(true);
  });
  it("marks missing and confirmed permissions after validation", () => {
    const rows = permissionChecklist(["asset.read", "person.read"]);
    expect(rows.filter(r => r.state === "missing").map(r => r.id)).toEqual(["asset.read", "person.read"]);
    expect(rows.filter(r => r.state === "ok")).toHaveLength(REQUIRED_IMMICH_PERMISSIONS.length - 2);
    expect(permissionChecklist([]).every(r => r.state === "ok")).toBe(true);
  });
});

describe("helpers", () => {
  it("treats a screen as online for two and a half minutes after its last report", () => {
    const at = Date.parse("2026-12-15T10:00:00Z");
    const status = { receivedAt: new Date(at).toISOString() } as Parameters<typeof isOnline>[0];
    expect(isOnline(status, at + 60_000)).toBe(true);
    expect(isOnline(status, at + 200_000)).toBe(false);
    expect(isOnline(null, at)).toBe(false);
  });
  it("generates readable temporary passwords that pass validation", () => {
    const pw = generatePassword();
    expect(pw).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    expect(passwordProblem(pw)).toBeNull();
  });
  it("computes the age at the next birthday", () => {
    expect(nextAge("1950-03-10", "2026-12-15")).toBe(77);
    expect(nextAge("1950-12-20", "2026-12-15")).toBe(76);
    expect(nextAge("1950-12-15", "2026-12-15")).toBe(76);
  });
  it("formats messages and falls back for unknown error codes", () => {
    expect(t("albums.photos", { count: 3 })).toBe("3 bilete");
    expect(errorText("last_admin")).toBe(nnAdmin["error.last_admin"]);
    expect(errorText("something_new")).toBe("Noko gjekk gale (something_new).");
  });
});
