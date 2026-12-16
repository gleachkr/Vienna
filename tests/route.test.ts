import { expect, test } from "bun:test";
import { fullPath, hashFor, routeOf } from "../src/route";

test("a repository, and a file after /-/", () => {
  expect(hashFor("gleachkr/Lean0/spec", "lean.mm0")).toBe(
    "#gleachkr/Lean0/spec/-/lean.mm0",
  );
  expect(routeOf("#gleachkr/Lean0/spec/-/lean.mm0")).toEqual({
    repo: "gleachkr/Lean0/spec",
    file: "lean.mm0",
  });
  expect(routeOf("#gleachkr/Lean0@main")).toEqual({
    repo: "gleachkr/Lean0@main",
  });
  expect(routeOf("#")).toBeNull();
  expect(routeOf("")).toBeNull();
});

test("a GitLab folder's /-/ isn't a file", () => {
  expect(routeOf("#gitlab.com/g/p/-/spec")).toEqual({
    repo: "gitlab.com/g/p/-/spec",
  });
  expect(routeOf("#gitlab.com/g/p/-/spec/-/sub/a.auf")).toEqual({
    repo: "gitlab.com/g/p/-/spec",
    file: "sub/a.auf",
  });
});

test("paths read as typed; anything odd is escaped and comes back", () => {
  expect(hashFor("folder:ab12", "t.auf")).toBe("#folder:ab12/-/t.auf");
  expect(hashFor("git.example.org:8080/p.git")).toBe(
    "#git.example.org:8080/p.git",
  );
  const odd = hashFor("o/r", "a b/#c%.mm0");
  expect(odd).toBe("#o/r/-/a%20b/%23c%25.mm0");
  expect(routeOf(odd)).toEqual({ repo: "o/r", file: "a b/#c%.mm0" });
});

test("a file is found in the repository through the opened folder", () => {
  expect(fullPath("spec", "tg/a.mm0")).toBe("spec/tg/a.mm0");
  expect(fullPath(undefined, "a.mm0")).toBe("a.mm0");
});

test("a folder called - in the file's path isn't the marker", () => {
  const hash = hashFor("o/r", "a/-/b.mm0");
  expect(hash).toBe("#o/r/-/a/%2D/b.mm0");
  expect(routeOf(hash)).toEqual({ repo: "o/r", file: "a/-/b.mm0" });
});

test("a stray % leaves the rest decoded", () => {
  expect(routeOf("#o/r/-/caf%C3%A9 50%.auf")).toEqual({
    repo: "o/r",
    file: "café 50%.auf",
  });
});
