import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
const out = "dist/demo", from = "node_modules/@electric-sql/pglite/dist/";
const pack = (f: string) => gzipSync(readFileSync(from + f), { level: 9 }).toString("base64");
export default defineConfig({
  root: "src/demo", base: "./", build: { outDir: "../../" + out, emptyOutDir: true, target: "es2023" },
  plugins: [react(), { name: "database-files", closeBundle() {
    for (const f of readdirSync(out + "/assets")) if (/\.(wasm|data)$|\.gz$/.test(f)) rmSync(`${out}/assets/${f}`); // replaced by the two files below
    mkdirSync(out, { recursive: true });
    writeFileSync(out + "/pg-wasm.js", `(globalThis.__pg??={}).wasm="${pack("pglite.wasm")}";globalThis.__pg.initdb="${pack("initdb.wasm")}";\n`);
    writeFileSync(out + "/pg-data.js", `(globalThis.__pg??={}).data="${pack("pglite.data")}";\n`);
  } }],
});
