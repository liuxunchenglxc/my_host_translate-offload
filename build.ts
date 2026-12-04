const outputDir = new URL("./public/", import.meta.url);
const outputJs = new URL("app.bundle.js", outputDir);
await Deno.mkdir(outputDir, { recursive: true });
const command = new Deno.Command(Deno.execPath(), {
  args: [
    "bundle",
    "--platform=browser",
    "--minify",
    "--output",
    outputJs.pathname,
    new URL("./frontend/app.js", import.meta.url).pathname,
  ],
  stdout: "inherit",
  stderr: "inherit",
});
const result = await command.output();
if (!result.success) Deno.exit(result.code || 1);
const cssPath = new URL("app.bundle.css", outputDir);
try {
  await Deno.stat(cssPath);
} catch {
  throw new Error("Deno bundle did not emit app.bundle.css; verify the CSS import and Deno version.");
}
console.log(`Frontend JS and CSS bundles written to ${outputDir.pathname}`);
