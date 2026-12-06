/**
 * Builds a minimal valid design page for tests: the manifest block plus a
 * body. `body` may use any field of `manifest.schema`.
 */
export function templateHtml(
  manifest: Record<string, unknown>,
  body = '<main><h1>Test design</h1></main>',
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Test design</title>
<script type="application/json" id="wc-manifest">${JSON.stringify(manifest)}</script>
</head>
<body>
${body}
</body>
</html>
`;
}
