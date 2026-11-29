import { describe, expect, it } from "bun:test";
import { findPackageManager, managerOfLockfile, packageManagers } from "./registry";

describe("package manager registry", () => {
  describe("every registered manager", () => {
    it("has a unique id and a unique lockfile", () => {
      const ids = packageManagers.map(manager => manager.id);
      const lockfiles = packageManagers.map(manager => manager.lockfile);

      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(lockfiles).size).toBe(lockfiles.length);
    });

    it("tracks its lockfile and package.json, and nothing outside the repo root", () => {
      for (const manager of packageManagers) {
        expect(manager.trackedFiles).toContain(manager.lockfile);
        expect(manager.trackedFiles).toContain("package.json");
        for (const file of manager.trackedFiles) {
          expect(file).not.toContain("/");
        }
      }
    });

    it("describes setup, install and fix, with named steps", () => {
      for (const manager of packageManagers) {
        const groups = [manager.setupSteps(), manager.installSteps(), manager.fixSteps()];
        for (const steps of groups) {
          expect(steps.length).toBeGreaterThan(0);
          for (const step of steps) {
            expect(step.name.length).toBeGreaterThan(0);
          }
        }
      }
    });

    it("tolerates a non-zero exit from every fix step", () => {
      for (const manager of packageManagers) {
        for (const step of manager.fixSteps()) {
          expect(step.continueOnError).toBe(true);
        }
      }
    });

    it("never lets an install step run lifecycle scripts", () => {
      for (const manager of packageManagers) {
        for (const step of manager.installSteps()) {
          expect(step.run).toContain("--ignore-scripts");
        }
      }
    });
  });

  describe("findPackageManager", () => {
    it("finds a manager by id", () => {
      const manager = findPackageManager("bun");

      expect(manager?.lockfile).toBe("bun.lock");
    });

    it("returns undefined for an unknown id", () => {
      const manager = findPackageManager("cargo");

      expect(manager).toBeUndefined();
    });
  });

  describe("managerOfLockfile", () => {
    it("finds the manager that owns a lockfile name", () => {
      const manager = managerOfLockfile("package-lock.json");

      expect(manager?.id).toBe("npm");
    });

    it("does not recognise lockfiles of managers we do not support", () => {
      const names = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb"];

      const found = names.map(name => managerOfLockfile(name));

      expect(found).toEqual([undefined, undefined, undefined]);
    });

    it("matches whole file names only", () => {
      const found = [managerOfLockfile("my-bun.lock"), managerOfLockfile("bun.lock.bak")];

      expect(found).toEqual([undefined, undefined]);
    });
  });
});
