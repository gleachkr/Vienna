import { expect, test } from "bun:test";
import { notices } from "../scripts/notices";

test("THIRD-PARTY-NOTICES.md lists what's bundled now", async () => {
  const kept = await Bun.file(
    `${import.meta.dir}/../THIRD-PARTY-NOTICES.md`,
  ).text();
  // If this fails, a dependency changed: run `bun scripts/notices.ts`.
  expect(kept).toBe(await notices());
});
