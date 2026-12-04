/**
 * What leaves your machine (src/jev.ts): with `jev.showSent` or JEVMEM_SHOW_SENT=1, every request to TypeSafe is
 * kept in `.jevmem/sent.jsonl` byte for byte as it was handed to the network, the key replaced in the headers; secrets
 * are already masked in it; a cached answer sends and keeps nothing; `jevmem sent` and `--show-sent` print it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { noul } from "@typesafe-ai/sdk";
import { createJev, formatSent, readSent, SENT_KEEP, sentFile, setSentPrinter } from "../src/jev.js";
import { main } from "../src/cli-main.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-sent-")));

function fakeFetch(wire: { url: string; body: string; headers: any }[]) {
  return async (url: string, init?: RequestInit) => {
    wire.push({ url, body: String(init?.body), headers: init?.headers });
    return new Response(JSON.stringify({ model: "jev-test", answers: { q: { type: "noul", noul: 0.5 } }, usage: { input_tokens: 10, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
}

afterEach(() => {
  delete process.env.JEVMEM_SHOW_SENT;
  setSentPrinter(null);
});

describe("what leaves your machine", () => {
  it("keeps each request exactly as sent, with the key replaced; secrets in it are already masked", async () => {
    const root = tmp();
    const wire: { url: string; body: string; headers: any }[] = [];
    const jev = createJev({ root, apiKey: "ts-secret-key-123", fetch: fakeFetch(wire), cache: false, showSent: true });
    await jev.call({ tool_call: { command: "DB_PASSWORD=hunter2hunter2 psql -c 'select 1'" } }, { q: noul("Does it?") }, { label: "guard" });
    const sent = readSent(root);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.label).toBe("guard");
    expect(sent[0]!.url).toBe(wire[0]!.url);
    expect(sent[0]!.body).toBe(wire[0]!.body); // the same bytes
    expect(sent[0]!.body).not.toContain("hunter2");
    expect(sent[0]!.body).toContain("[REDACTED]");
    expect(JSON.stringify(sent[0])).not.toContain("ts-secret-key-123");
    expect(Object.entries(sent[0]!.headers).find(([k]) => /^authorization$/i.test(k))?.[1]).toBe("Bearer <your TypeSafe key, not shown>");
    const shown = formatSent(sent[0]!);
    expect(shown).toMatch(/^--- sent .* \(guard\), \d+ bytes\nPOST https:\/\/api\.typesafe\.ai\/v1\/systemone\n/);
    expect(shown).toContain('"questions"');
  });

  it("off by default; on from the project's config or JEVMEM_SHOW_SENT=1; a cached answer keeps nothing", async () => {
    const root = tmp();
    const wire: any[] = [];
    await createJev({ root, apiKey: "k", fetch: fakeFetch(wire), cache: false }).call("a", { q: noul("x") }, { label: "decide" });
    expect(fs.existsSync(sentFile(root))).toBe(false);
    fs.writeFileSync(path.join(root, "jevmem.config.json"), JSON.stringify({ jev: { showSent: true } }));
    const cached = createJev({ root, apiKey: "k", fetch: fakeFetch(wire) });
    await cached.call("b", { q: noul("x") }, { label: "recall" });
    await cached.call("b", { q: noul("x") }, { label: "recall" }); // served from the cache: nothing sent
    expect(readSent(root).map((e) => e.label)).toEqual(["recall"]);
    fs.writeFileSync(path.join(root, "jevmem.config.json"), "{}");
    process.env.JEVMEM_SHOW_SENT = "1";
    await createJev({ root, apiKey: "k", fetch: fakeFetch(wire), cache: false }).call("c", { q: noul("x") }, { label: "gate" });
    expect(readSent(root).map((e) => e.label)).toEqual(["recall", "gate"]);
    expect(wire).toHaveLength(3);
  });

  it("keeps the most recent requests only", async () => {
    const root = tmp();
    const jev = createJev({ root, apiKey: "k", fetch: fakeFetch([]), cache: false, showSent: true });
    for (let i = 0; i <= SENT_KEEP * 2; i++) await jev.call(`s${i}`, { q: noul("x") }, { label: "decide" });
    const kept = readSent(root);
    expect(kept.length).toBe(SENT_KEEP);
    expect(kept.at(-1)!.body).toContain(`s${SENT_KEEP * 2}`);
  });

  it("jevmem sent prints the last ones, and says how to turn the copy on when there is none", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "jevmem.config.json"), "{}");
    let out = "";
    const io = { out: (s: string) => void (out += s), err: () => {}, cwd: root };
    expect(await main(["sent"], io)).toBe(0);
    expect(out).toMatch(/No copy kept\. Turn it on with "jev": \{ "showSent": true \}/);
    const jev = createJev({ root, apiKey: "k", fetch: fakeFetch([]), cache: false, showSent: true });
    await jev.call("first", { q: noul("x") }, { label: "decide" });
    await jev.call("second", { q: noul("x") }, { label: "guard" });
    out = "";
    expect(await main(["sent"], io)).toBe(0);
    expect(out).toMatch(/\(guard\)/);
    expect(out).not.toMatch(/first/);
    out = "";
    expect(await main(["sent", "-n", "2", "--json"], io)).toBe(0);
    expect(out.trim().split("\n").map((l) => JSON.parse(l).label)).toEqual(["decide", "guard"]);
  });

  it("--show-sent prints each request as it goes out", async () => {
    const root = tmp();
    let err = "";
    setSentPrinter((e) => void (err += formatSent(e)));
    process.env.JEVMEM_SHOW_SENT = "1";
    await createJev({ root, apiKey: "k", fetch: fakeFetch([]), cache: false }).call("hello", { q: noul("x") }, { label: "guard" });
    expect(err).toMatch(/--- sent .*\(guard\)/);
    expect(err).toContain('"state": "hello"');
  });
});
