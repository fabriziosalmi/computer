import { describe, expect, it } from "vitest";

import type { Database } from "../storage.js";
import { find } from "./find.js";
import { mkdir } from "./mkdir.js";
import { withDB } from "./with-db.js";
import { writeFile } from "./writeFile.js";

// Read-through proxy that counts the child-listing queries `find`
// issues. readChildren is the only statement carrying a `d.name > ?`
// pagination clause, so counting those isolates directory descents
// from the up-front path resolution. It lets a test prove that
// excluding a directory prunes its subtree, so the directory is never
// listed, rather than walking it and filtering the results afterward.
function countingDb(db: Database): { db: Database; childQueries: () => number } {
  let childQueries = 0;
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === "all") {
        return <Row extends object>(query: string, ...bindings: unknown[]): Row[] => {
          if (query.includes("d.name > ?")) childQueries += 1;
          return target.all<Row>(query, ...bindings);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: proxy, childQueries: () => childQueries };
}

describe("find", () => {
  it("returns nothing for an empty directory", async () => {
    await withDB((db) => {
      expect(find(db, "/")).toEqual([]);
    });
  });

  it("walks every entry without a pattern", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/b", { recursive: true }, () => 0);
      await writeFile(db, "/a/x.ts", "", {}, () => 0);
      await writeFile(db, "/a/b/y.md", "", {}, () => 0);
      const entries = find(db, "/").sort((p, q) => p.path.localeCompare(q.path));
      expect(entries).toEqual([
        { path: "/a", type: "dir" },
        { path: "/a/b", type: "dir" },
        { path: "/a/b/y.md", type: "file" },
        { path: "/a/x.ts", type: "file" },
      ]);
    });
  });

  it("treats an empty pattern like no pattern and returns every entry", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/b", { recursive: true }, () => 0);
      await writeFile(db, "/a/x.ts", "", {}, () => 0);
      await writeFile(db, "/a/b/y.md", "", {}, () => 0);
      const entries = find(db, "/", "").sort((p, q) => p.path.localeCompare(q.path));
      expect(entries).toEqual([
        { path: "/a", type: "dir" },
        { path: "/a/b", type: "dir" },
        { path: "/a/b/y.md", type: "file" },
        { path: "/a/x.ts", type: "file" },
      ]);
    });
  });

  it("matches a single-level glob *.ts within the directory only", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/b", { recursive: true }, () => 0);
      await writeFile(db, "/a/x.ts", "", {}, () => 0);
      await writeFile(db, "/a/b/y.ts", "", {}, () => 0);
      const paths = find(db, "/a", "*.ts")
        .map((e) => e.path)
        .sort();
      expect(paths).toEqual(["/a/x.ts"]);
    });
  });

  it("matches ? as one non-separator character", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a", {}, () => 0);
      await writeFile(db, "/a/a.ts", "", {}, () => 0);
      await writeFile(db, "/a/ab.ts", "", {}, () => 0);
      await writeFile(db, "/a/b.ts", "", {}, () => 0);
      const paths = find(db, "/a", "?.ts").map((entry) => entry.path);
      expect(paths).toEqual(["/a/a.ts", "/a/b.ts"]);
    });
  });

  it("matches ** recursively", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/b/c", { recursive: true }, () => 0);
      await writeFile(db, "/a/x.md", "", {}, () => 0);
      await writeFile(db, "/a/b/y.md", "", {}, () => 0);
      await writeFile(db, "/a/b/c/z.md", "", {}, () => 0);
      const paths = find(db, "/a", "**/*.md")
        .map((e) => e.path)
        .sort();
      expect(paths).toEqual(["/a/b/c/z.md", "/a/b/y.md", "/a/x.md"]);
    });
  });

  it("walks from a nested directory", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/b/c", { recursive: true }, () => 0);
      await writeFile(db, "/a/b/y.ts", "", {}, () => 0);
      await writeFile(db, "/a/b/c/z.ts", "", {}, () => 0);
      const paths = find(db, "/a/b", "**/*.ts")
        .map((e) => e.path)
        .sort();
      expect(paths).toEqual(["/a/b/c/z.ts", "/a/b/y.ts"]);
    });
  });

  it("applies limit and offset while walking in deterministic order", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/b", { recursive: true }, () => 0);
      await writeFile(db, "/a/1.ts", "", {}, () => 0);
      await writeFile(db, "/a/b/2.ts", "", {}, () => 0);
      await writeFile(db, "/a/b/3.ts", "", {}, () => 0);
      await writeFile(db, "/a/z.ts", "", {}, () => 0);

      expect(find(db, "/a", "**/*.ts", { offset: 1, limit: 2 })).toEqual([
        { path: "/a/b/2.ts", type: "file" },
        { path: "/a/b/3.ts", type: "file" },
      ]);
    });
  });

  it("does not match files outside the start directory even with **", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a", {}, () => 0);
      mkdir(db, "/b", {}, () => 0);
      await writeFile(db, "/a/x.ts", "", {}, () => 0);
      await writeFile(db, "/b/x.ts", "", {}, () => 0);
      const paths = find(db, "/a", "**/*.ts").map((e) => e.path);
      expect(paths).toEqual(["/a/x.ts"]);
    });
  });

  it("throws ENOENT when the directory is missing", async () => {
    await withDB((db) => {
      expect(() => find(db, "/missing")).toThrowError(expect.objectContaining({ code: "ENOENT" }));
    });
  });

  it("throws ENOTDIR when called on a file", async () => {
    await withDB(async (db) => {
      await writeFile(db, "/file.txt", "x", {}, () => 0);
      expect(() => find(db, "/file.txt")).toThrowError(
        expect.objectContaining({ code: "ENOTDIR" }),
      );
    });
  });

  it("escapes regex metacharacters in literal segments of a pattern", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a", {}, () => 0);
      await writeFile(db, "/a/file.ts", "", {}, () => 0);
      // The dot in `*.ts` is a regex metacharacter; make sure we don't match
      // any other single character against it.
      await writeFile(db, "/a/fileXts", "", {}, () => 0);
      const paths = find(db, "/a", "*.ts").map((e) => e.path);
      expect(paths).toEqual(["/a/file.ts"]);
    });
  });
});

describe("find exclude", () => {
  it("omits files matching an exclude glob", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a", {}, () => 0);
      await writeFile(db, "/a/keep.ts", "", {}, () => 0);
      await writeFile(db, "/a/skip.test.ts", "", {}, () => 0);
      const paths = find(db, "/a", "*.ts", { exclude: ["*.test.ts"] }).map((e) => e.path);
      expect(paths).toEqual(["/a/keep.ts"]);
    });
  });

  it("prunes an excluded directory's subtree instead of filtering it afterward", async () => {
    await withDB(async (db) => {
      mkdir(db, "/root/keep", { recursive: true }, () => 0);
      mkdir(db, "/root/skip/deep", { recursive: true }, () => 0);
      await writeFile(db, "/root/keep/a.ts", "", {}, () => 0);
      await writeFile(db, "/root/skip/deep/b.ts", "", {}, () => 0);

      const full = countingDb(db);
      const everything = find(full.db, "/root")
        .map((e) => e.path)
        .sort();
      expect(everything).toEqual([
        "/root/keep",
        "/root/keep/a.ts",
        "/root/skip",
        "/root/skip/deep",
        "/root/skip/deep/b.ts",
      ]);
      // Listing every subtree means one child query per directory:
      // /root, /root/keep, /root/skip, /root/skip/deep.
      expect(full.childQueries()).toBe(4);

      const pruned = countingDb(db);
      const kept = find(pruned.db, "/root", undefined, { exclude: ["skip"] })
        .map((e) => e.path)
        .sort();
      expect(kept).toEqual(["/root/keep", "/root/keep/a.ts"]);
      // Only /root and /root/keep are listed. The skip subtree is never
      // queried; a post-traversal filter would still issue all four.
      expect(pruned.childQueries()).toBe(2);
    });
  });

  it("gives exclusion precedence over the inclusion pattern", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a", {}, () => 0);
      await writeFile(db, "/a/keep.ts", "", {}, () => 0);
      await writeFile(db, "/a/gen.ts", "", {}, () => 0);
      const paths = find(db, "/a", "*.ts", { exclude: ["gen.ts"] }).map((e) => e.path);
      expect(paths).toEqual(["/a/keep.ts"]);
    });
  });

  it("applies every pattern in the exclude list", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/node_modules/x", { recursive: true }, () => 0);
      mkdir(db, "/a/.git/y", { recursive: true }, () => 0);
      await writeFile(db, "/a/src.ts", "", {}, () => 0);
      await writeFile(db, "/a/node_modules/x/dep.ts", "", {}, () => 0);
      await writeFile(db, "/a/.git/y/obj", "", {}, () => 0);
      const paths = find(db, "/a", undefined, { exclude: ["node_modules", ".git"] })
        .map((e) => e.path)
        .sort();
      expect(paths).toEqual(["/a/src.ts"]);
    });
  });

  it("matches exclude globs relative to the search root, like the pattern", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/pkg/node_modules", { recursive: true }, () => 0);
      await writeFile(db, "/a/pkg/index.ts", "", {}, () => 0);
      await writeFile(db, "/a/pkg/node_modules/dep.ts", "", {}, () => 0);
      // A bare "node_modules" is rooted at /a and matches only a direct
      // child, so the nested copy survives.
      const bare = find(db, "/a", "**/*.ts", { exclude: ["node_modules"] })
        .map((e) => e.path)
        .sort();
      expect(bare).toEqual(["/a/pkg/index.ts", "/a/pkg/node_modules/dep.ts"]);

      // A "**/" prefix reaches it at any depth.
      const anywhere = find(db, "/a", "**/*.ts", { exclude: ["**/node_modules"] }).map(
        (e) => e.path,
      );
      expect(anywhere).toEqual(["/a/pkg/index.ts"]);
    });
  });

  it("ignores empty exclude entries", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a", {}, () => 0);
      await writeFile(db, "/a/x.ts", "", {}, () => 0);
      const paths = find(db, "/a", undefined, { exclude: [""] }).map((e) => e.path);
      expect(paths).toEqual(["/a/x.ts"]);
    });
  });

  it("applies limit and offset to the entries left after exclusion", async () => {
    await withDB(async (db) => {
      mkdir(db, "/a/skip", { recursive: true }, () => 0);
      await writeFile(db, "/a/1.ts", "", {}, () => 0);
      await writeFile(db, "/a/2.ts", "", {}, () => 0);
      await writeFile(db, "/a/3.ts", "", {}, () => 0);
      await writeFile(db, "/a/skip/x.ts", "", {}, () => 0);
      // Traversal order is 1.ts, 2.ts, 3.ts, then the pruned skip
      // subtree. offset counts only surviving matches.
      const paths = find(db, "/a", "**/*.ts", { exclude: ["skip"], offset: 1, limit: 1 }).map(
        (e) => e.path,
      );
      expect(paths).toEqual(["/a/2.ts"]);
    });
  });
});
