import { describe, expect, test } from "bun:test";
import { groupByFavorites, readFavorites, toggleFavorite, writeFavorites } from "../src/web/app/favorites";

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
};

describe("favourite models", () => {
  test("starring puts the model first and a second toggle removes it", () => {
    expect(toggleFavorite(["a/one"], "b/two")).toEqual(["b/two", "a/one"]);
    expect(toggleFavorite(["b/two", "a/one"], "b/two")).toEqual(["a/one"]);
  });

  test("the list is capped so a runaway client cannot grow storage", () => {
    const full = Array.from({ length: 30 }, (_, index) => `p/m${index}`);
    const next = toggleFavorite(full, "p/new");
    expect(next).toHaveLength(30);
    expect(next[0]).toBe("p/new");
    expect(next).not.toContain("p/m29");
  });

  test("starred models lead the list in the order they were starred; unavailable ones are skipped", () => {
    const options = ["p/a", "p/b", "p/c", "p/d"];
    expect(groupByFavorites(options, ["p/d", "p/gone", "p/b"])).toEqual({ starred: ["p/d", "p/b"], rest: ["p/a", "p/c"] });
    expect(groupByFavorites(options, [])).toEqual({ starred: [], rest: options });
  });

  test("stored data survives a round trip and corrupt data reads as empty", () => {
    const store = memory();
    writeFavorites(["p/a", "p/b"], store);
    expect(readFavorites(store)).toEqual(["p/a", "p/b"]);
    store.setItem("harness.favorite-models", "not json");
    expect(readFavorites(store)).toEqual([]);
    store.setItem("harness.favorite-models", JSON.stringify(["p/a", 7, "", "p/a", null]));
    expect(readFavorites(store)).toEqual(["p/a"]);
  });

  test("a stored list longer than the cap is cut on read", () => {
    const store = memory();
    store.setItem("harness.favorite-models", JSON.stringify(Array.from({ length: 40 }, (_, index) => `p/m${index}`)));
    expect(readFavorites(store)).toHaveLength(30);
  });

  test("unavailable storage never throws: reads are empty and writes are dropped", () => {
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(readFavorites(broken)).toEqual([]);
    expect(() => writeFavorites(["p/a"], broken)).not.toThrow();
  });
});
