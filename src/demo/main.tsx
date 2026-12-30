// The whole application, server and database included, running inside the page on made-up data.
import { PGlite } from "@electric-sql/pglite";
import { createRoot } from "react-dom/client";
import schema from "../../db/schema.sql?raw";
import { sampleApp } from "../server/setup";
import { App } from "../web/App";
import { env } from "../web/api";
import "../web/styles.css";

const parts = (globalThis as any).__pg as Record<"wasm" | "initdb" | "data", string>;
const unpack = async (k: keyof typeof parts) => new Response(new Blob([Uint8Array.from(atob(parts[k]), (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
const boot = document.getElementById("boot")!;
try {
  const [wasm, initdb, data] = await Promise.all([unpack("wasm"), unpack("initdb"), unpack("data")]);
  const pg = await PGlite.create({ pgliteWasmModule: await WebAssembly.compile(wasm), initdbWasmModule: await WebAssembly.compile(initdb), fsBundle: new Blob([data]) });
  boot.textContent = "Creating sample cases…";
  const today = new Intl.DateTimeFormat("en-CA").format(new Date());
  const { app } = await sampleApp(pg, schema, { baseUrl: "", today, key: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))), seed: true });
  env.demo = true;
  env.send = async (path, init) => app.request("http://trial" + path, init);
  env.save = async (name, blob) => {
    const box = document.createElement("dialog"), csv = /\.(csv|json)$/.test(name);
    box.style.cssText = "max-width:min(900px,92vw);border:1px solid #d5dde4;border-radius:12px;padding:22px;font:inherit";
    const h = document.createElement("h2"), p = document.createElement(csv ? "pre" : "p"), b = document.createElement("button");
    h.textContent = name; p.textContent = csv ? await blob.text() : "The installed app downloads this file. This trial only holds a sample document.";
    p.style.cssText = "overflow:auto;max-height:60vh;font-size:14px"; b.textContent = "Close"; b.className = "btn"; b.onclick = () => box.close(); box.onclose = () => box.remove();
    box.append(h, p, b); document.body.append(box); box.showModal();
  };
  createRoot(document.getElementById("root")!).render(<><p className="trial">Trial version with made-up data. Changes are lost when you reload.</p><App /></>);
} catch (e) {
  console.error(e); boot.textContent = "The trial couldn't start in this browser. " + (e as Error).message;
}
