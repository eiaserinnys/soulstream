import { describe, expect, it } from "vitest";

import { broadSearchDenial } from "../../../src/engine/shell_rules/broad_search_denial.js";

const FAKE_HOME = "/tmp/fakehome";

describe("broad search denial", () => {
  it.each([
    "find / -name x",
    "find ~ -name x",
    "grep -rn foo $HOME",
    `find ${FAKE_HOME}/proj -name x`,
    "find /mnt/c -name x",
  ])("denies %j", (command) => {
    expect(broadSearchDenial(command, FAKE_HOME)).toContain("-maxdepth");
  });

  it.each([
    `find ${FAKE_HOME}/proj -maxdepth 2 -name x`,
    `find ${FAKE_HOME}/proj/sub -name x`,
    "find ./src -name x",
    "grep -rn foo src/",
    "git grep foo",
  ])("allows %j", (command) => {
    expect(broadSearchDenial(command, FAKE_HOME)).toBeUndefined();
  });
});
