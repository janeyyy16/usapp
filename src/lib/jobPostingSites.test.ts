import { describe, expect, it } from "vitest";
import { BUILT_IN_JOB_POSTING_SITES, jobPostingSiteLabel, jobPostingSiteNameProblem, withBuiltInSites, type JobPostingSite } from "./jobPostingSites";

const linkedIn: JobPostingSite = { id: "1", key: "site_abc", label: "LinkedIn", builtIn: false };

describe("withBuiltInSites", () => {
  it("puts Zip Recruiter and Indeed first, then the company's own", () => {
    expect(withBuiltInSites([linkedIn]).map((s) => s.label)).toEqual(["Zip Recruiter", "Indeed", "LinkedIn"]);
  });
  it("never lists a built-in twice", () => {
    expect(withBuiltInSites([{ ...BUILT_IN_JOB_POSTING_SITES[0], id: "x", builtIn: false }]).length).toBe(2);
  });
});

describe("jobPostingSiteLabel", () => {
  const sites = withBuiltInSites([linkedIn]);
  it("names built-in and added sites", () => {
    expect(jobPostingSiteLabel(sites, "indeed")).toBe("Indeed");
    expect(jobPostingSiteLabel(sites, "site_abc")).toBe("LinkedIn");
  });
  it("falls back for an unknown key", () => {
    expect(jobPostingSiteLabel(sites, "site_gone")).toBe("Other site");
  });
});

describe("jobPostingSiteNameProblem", () => {
  const sites = withBuiltInSites([linkedIn]);
  it("accepts a new name", () => {
    expect(jobPostingSiteNameProblem(" Facebook ", sites)).toBeNull();
  });
  it("refuses blanks, long names and names already on the list (any case)", () => {
    expect(jobPostingSiteNameProblem("  ", sites)).toBe("Type the site's name.");
    expect(jobPostingSiteNameProblem("x".repeat(61), sites)).toMatch(/60 characters/);
    expect(jobPostingSiteNameProblem("linkedin", sites)).toBe("linkedin is already on the list.");
    expect(jobPostingSiteNameProblem("INDEED", sites)).toMatch(/already on the list/);
    expect(jobPostingSiteNameProblem("ZipRecruiter", sites)).toMatch(/already on the list/);
    expect(jobPostingSiteNameProblem("Branch", sites)).toMatch(/already on the list/);
  });
});
