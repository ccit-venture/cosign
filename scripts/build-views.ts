import { readdirSync, statSync, readFileSync, writeFileSync } from "fs";
import { join, relative } from "path";
import { Eta } from "eta";

/**
 * Precompile semua template `views/**\/*.eta.html` jadi fungsi siap-pakai.
 *
 * Cloudflare Workers melarang `eval`/`new Function`, dan `eta` mengompilasi
 * template lewat `new Function` saat runtime. Jadi kompilasinya dipindah ke
 * build time: script ini memakai `compileToString()` lalu menulis fungsi hasil
 * kompilasi ke `src/views.generated.ts`, sehingga Worker cukup memanggil
 * `eta.loadTemplate(name, fn)` tanpa mengompilasi apa pun.
 *
 * Name template = path relatif dari `views/` tanpa `.eta.html` dengan awalan
 * `/` — persis seperti yang dipakai `layout()`/`include()`, mis.
 * `/layouts/homepage`, `/partials/errors`, `homepage/index`.
 */
const ROOT = join(import.meta.dir, "..");
const VIEWS = join(ROOT, "views");
const TARGET = join(ROOT, "src", "views.generated.ts");

/** Konfigurasi harus sama dengan yang dipakai saat render (lihat src/worker.ts). */
export const VIEW_CONFIG = { autoEscape: true, varName: "it" } as const;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

export function viewBundle(): { name: string; source: string }[] {
  return walk(VIEWS)
    .filter((file) => file.endsWith(".eta.html"))
    .map((file) => ({
      name: "/" + relative(VIEWS, file).replace(/\\/g, "/").replace(/\.eta\.html$/, ""),
      source: readFileSync(file, "utf8"),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function renderBundleModule(): string {
  const compiler = new Eta(VIEW_CONFIG);
  const entries = viewBundle()
    .map(({ name, source }) => {
      const body = compiler.compileToString(source);
      return `  ${JSON.stringify(name)}: function (it, options) {${body}},`;
    })
    .join("\n");

  return `// @ts-nocheck — berkas hasil generate (kode template sudah dikompilasi Eta).
// AUTO-GENERATED oleh scripts/build-views.ts — jangan diedit manual.
// Jalankan: bun run views:build
//
// Template Eta yang sudah dikompilasi di build time. Worker tidak mengizinkan
// evaluasi kode dari string, jadi fungsi dibuat di sini lalu didaftarkan lewat
// eta.loadTemplate() saat boot.
export type CompiledTemplate = (this: any, it: any, options?: any) => string;

const TEMPLATES: Record<string, CompiledTemplate> = {
${entries}
};

/**
 * Eta memanggil layout()/include() dengan path berawalan garis miring
 * (contoh: /layouts/homepage) sementara controller merender name tanpa awalan
 * (contoh: homepage/index). Di filesystem perbedaan itu tidak masalah karena
 * resolvePath menormalkannya; di peta template name harus persis, jadi
 * keduanya didaftarkan.
 */
export const VIEW_TEMPLATES: Record<string, CompiledTemplate> = {
  ...TEMPLATES,
  ...Object.fromEntries(
    Object.entries(TEMPLATES).map(([name, template]) => [name.slice(1), template])
  ),
};
`;
}

if (import.meta.main) {
  const count = viewBundle().length;
  writeFileSync(TARGET, renderBundleModule());
  console.log(`✔ ${count} template dikompilasi → src/views.generated.ts`);
}
