import { transform } from "sucrase";

/** Iframes that render artifacts must use this sandbox and nothing broader. */
export const IFRAME_SANDBOX = "allow-scripts";

export function compileReactArtifact(source: string): string {
  let code = source.trim();
  if (!/export\s+default/.test(code)) {
    code = `export default function Artifact() {\n  return (\n    ${code}\n  );\n}`;
  }
  const compiled = transform(code, {
    transforms: ["typescript", "jsx"],
    jsxRuntime: "classic",
    production: true,
  }).code;
  const js = compiled
    .replace(/export\s+default\s+/, "const __artifactDefault = ")
    .replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="referrer" content="no-referrer" />
<style>html,body,#root{margin:0;height:100%;}body{font-family:Georgia,serif;}</style>
</head>
<body>
<div id="root"></div>
<script src="/vendor/react.production.min.js"></script>
<script src="/vendor/react-dom.production.min.js"></script>
<script>
${js}
const __comp = __artifactDefault;
ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(__comp));
</script>
</body>
</html>`;
}

export function htmlArtifact(source: string): string {
  const body = source.includes("<html")
    ? source
    : `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;height:100%;}</style></head><body>${source}</body></html>`;
  return body.replace(/<\/script/gi, "</script");
}
